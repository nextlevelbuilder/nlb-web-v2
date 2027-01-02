import { z } from "zod";
import { zipSync, strToU8 } from "fflate";
import { env } from "@/lib/env";
import { ok } from "@/lib/builder-league/http";
import { operatorDomainResource, runOperatorRoute } from "@/lib/operators/http/operator-route";
import { OperatorServiceError } from "@/lib/operators/operator-service-error";

type Kind = "orders" | "invoices";
const querySchema = z.object({
  from: z.string().date(), to: z.string().date(),
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  limit: z.coerce.number().int().min(1).max(20).default(20),
  format: z.enum(["json", "zip"]).default("json"),
}).strict().refine(q => q.from <= q.to, "from must not be after to");
type Query = z.infer<typeof querySchema>;

const orderSchema = z.object({
  id: z.string().uuid(), created_at: z.string().datetime({ offset: true }), status: z.string(), paid: z.boolean(),
  currency: z.string(), subtotal_amount: z.number(), discount_amount: z.number(),
  tax_amount: z.number(), total_amount: z.number(), refunded_amount: z.number(),
  billing_reason: z.string(), invoice_number: z.string().nullable(), is_invoice_generated: z.boolean(),
  customer: z.object({ email: z.string(), organization_id: z.string() }).passthrough(),
  product: z.object({ name: z.string() }).passthrough().nullish(),
}).passthrough();
type Order = z.infer<typeof orderSchema>;

function row(o: Order, kind: Kind) {
  return {
    id: o.id, created_at: o.created_at, status: o.status, paid: o.paid,
    customer_email: o.customer.email, product: o.product?.name ?? "", currency: o.currency,
    subtotal: o.subtotal_amount, discount: o.discount_amount, tax: o.tax_amount,
    total: o.total_amount, refunded: o.refunded_amount, billing_reason: o.billing_reason,
    invoice_number: o.invoice_number, is_invoice_generated: o.is_invoice_generated,
    pdf: kind === "invoices" && o.is_invoice_generated ? `invoices/${o.id}.pdf` : null,
  };
}

function csv(rows: ReturnType<typeof row>[]) {
  const cell = (v: unknown) => {
    const value = String(v ?? "");
    const prefix = typeof v === "string" && /^[\s]*[=+@-]/.test(v) ? "'" : "";
    return '"' + prefix + value.replaceAll('"', '""') + '"';
  };
  const header = "id,created_at,status,paid,customer_email,product,currency,subtotal,discount,tax,total,refunded,billing_reason,invoice_number,is_invoice_generated,pdf";
  return strToU8("\uFEFF" + [header, ...rows.map(r => Object.values(r).map(cell).join(","))].join("\r\n") + "\r\n");
}

async function readPolar(path: string, signal: AbortSignal) {
  const base = env.POLAR_SERVER === "sandbox" ? "https://sandbox-api.polar.sh" : "https://api.polar.sh";
  const res = await fetch(base + path, {
    signal, cache: "no-store", redirect: "error",
    headers: { Authorization: `Bearer ${env.POLAR_ACCESS_TOKEN}`, "User-Agent": "nlb-polar-export/1.0" },
  });
  if (!res.ok) throw new Error("Polar request failed");
  return res.json();
}

async function pdf(id: string, signal: AbortSignal) {
  const { url } = z.object({ url: z.string().url() }).parse(await readPolar(`/v1/orders/${id}/invoice`, signal));
  if (new URL(url).protocol !== "https:") throw new Error("Invalid invoice URL");
  const res = await fetch(url, { signal, cache: "no-store", redirect: "error" });
  if (!res.ok || !res.body) throw new Error("Invoice unavailable");
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 2_000_000) {
      await reader.cancel();
      throw new Error("Invoice too large");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  if (new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-") throw new Error("Invalid PDF");
  return bytes;
}

export async function polarPage(kind: Kind, q: Query) {
  if (!env.POLAR_ACCESS_TOKEN || !env.POLAR_ORG_ID || env.POLAR_ORG_ID.startsWith("00000000-0000-0000-0000-")) {
    throw new OperatorServiceError(503, "polar_unavailable", "Polar is not configured");
  }
  const signal = AbortSignal.timeout(45000);
  const start = Date.parse(q.from + "T00:00:00+07:00");
  const end = Date.parse(q.to + "T00:00:00+07:00") + 86400000;
  // Polar uses strict comparisons at microsecond precision on both ends.
  const after = new Date(start - 1).toISOString().replace(".999Z", ".999999Z");
  const params = new URLSearchParams({
    organization_id: env.POLAR_ORG_ID, created_after: after,
    created_before: new Date(end).toISOString(), sorting: "created_at", page: String(q.page), limit: String(q.limit),
  });
  try {
    const { items, pagination } = z.object({
      items: z.array(orderSchema).max(q.limit),
      pagination: z.object({ max_page: z.number(), total_count: z.number() }),
    }).parse(await readPolar("/v1/orders/?" + params, signal));
    if (items.some(o => o.customer.organization_id !== env.POLAR_ORG_ID)) throw new Error("Organization mismatch");
    const orders = items.filter(o => Date.parse(o.created_at) >= start && Date.parse(o.created_at) < end);
    const rows = orders.map(o => row(o, kind));
    const download = new URLSearchParams({ from: q.from, to: q.to, page: String(q.page), limit: String(q.limit), format: "zip" });
    const meta = {
      page: q.page, total: pagination.total_count, nextPage: q.page < pagination.max_page ? q.page + 1 : null,
      downloadPath: `/api/v1/operator/commerce/polar/${kind}?${download}`,
    };
    if (q.format === "json") return ok({ ...meta, rows });
    const files: Record<string, Uint8Array> = {
      "orders.json": strToU8(JSON.stringify(orders, null, 2)), "orders.csv": csv(rows),
      "manifest.json": strToU8(JSON.stringify(meta)),
    };
    if (kind === "invoices") {
      files["invoices.csv"] = csv(rows.filter(r => r.invoice_number || r.pdf));
      let size = 0;
      for (const r of rows) {
        if (!r.pdf) continue;
        const bytes = await pdf(r.id, signal);
        size += bytes.length;
        if (size > 12000000) throw new OperatorServiceError(422, "export_too_large", "Reduce limit and retry");
        files[r.pdf] = bytes;
      }
    }
    return new Response(new Uint8Array(zipSync(files, { level: 0 })), { headers: {
      "Cache-Control": "private, no-store", "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="polar-${kind}-${q.from}-${q.to}-${q.page}.zip"`,
    } });
  } catch (err) {
    if (err instanceof OperatorServiceError) throw err;
    throw new OperatorServiceError(502, "polar_export_failed", "Could not complete the Polar export. Retry with a smaller limit.");
  }
}

export function exportPolar(request: Request, kind: Kind) {
  return runOperatorRoute({
    request, domain: "commerce", adminOnly: true, action: `commerce.polar.${kind}.export`,
    prepare: async () => {
      const query = querySchema.parse(Object.fromEntries(new URL(request.url).searchParams));
      return { resource: operatorDomainResource("commerce"), args: query, query };
    },
    run: async (_, { query }) => polarPage(kind, query),
  });
}
