#!/usr/bin/env bun

/**
 * Export every Polar order of the organization to JSON + CSV and download
 * the invoice PDF of each paid order.
 *
 * Usage: bun scripts/export-polar-orders.ts [outDir]
 *   Env: POLAR_ACCESS_TOKEN, POLAR_ORG_ID, optional POLAR_SERVER=sandbox
 *   Default outDir: polar-export/<YYYY-MM-DD> (gitignored; holds customer data)
 *
 * Re-running skips invoice PDFs that already exist.
 */

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const TOKEN = process.env.POLAR_ACCESS_TOKEN;
const ORG = process.env.POLAR_ORG_ID;
const BASE =
  process.env.POLAR_SERVER === "sandbox"
    ? "https://sandbox-api.polar.sh"
    : "https://api.polar.sh";
const OUT =
  process.argv[2] ?? join("polar-export", new Date().toISOString().slice(0, 10));

type Order = Record<string, any>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function api(method: string, path: string): Promise<{ status: number; body: any }> {
  for (let attempt = 0; attempt < 6; attempt++) {
    const res = await fetch(BASE + path, {
      method,
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        Accept: "application/json",
        // Polar's Cloudflare rejects requests without a User-Agent.
        "User-Agent": "nlb-polar-export/1.0",
      },
    });
    if (res.status === 429) {
      await sleep(Number(res.headers.get("Retry-After") ?? 5) * 1000);
      continue;
    }
    const text = await res.text();
    let body: any = text;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {}
    return { status: res.status, body };
  }
  return { status: 429, body: "rate limited" };
}

function refundStatus(o: Order): "none" | "partial" | "full" {
  const refunded = o.refunded_amount ?? 0;
  const total = o.total_amount ?? 0;
  if (refunded <= 0) return "none";
  return total > 0 && refunded >= total ? "full" : "partial";
}

function csvCell(v: unknown): string {
  const s = v == null ? "" : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

async function fetchOrders(): Promise<Order[]> {
  const orders: Order[] = [];
  for (let page = 1; ; page++) {
    const { status, body } = await api(
      "GET",
      `/v1/orders/?organization_id=${ORG}&limit=100&page=${page}`,
    );
    if (status !== 200) throw new Error(`orders page ${page}: ${status} ${JSON.stringify(body).slice(0, 300)}`);
    orders.push(...body.items);
    if (page >= body.pagination.max_page) return orders;
  }
}

async function invoiceUrl(id: string): Promise<string | null> {
  let r = await api("GET", `/v1/orders/${id}/invoice`);
  if (r.status !== 200) {
    // Invoice not generated yet: request it, then poll.
    await api("POST", `/v1/orders/${id}/invoice`);
    for (let i = 0; i < 10 && r.status !== 200; i++) {
      await sleep(2000);
      r = await api("GET", `/v1/orders/${id}/invoice`);
    }
  }
  return r.status === 200 ? r.body.url : null;
}

async function main() {
  if (!TOKEN || !ORG) {
    console.error("POLAR_ACCESS_TOKEN and POLAR_ORG_ID must be set");
    process.exit(1);
  }
  mkdirSync(join(OUT, "invoices"), { recursive: true });

  const orders = await fetchOrders();
  writeFileSync(join(OUT, "orders.json"), JSON.stringify(orders, null, 1));

  const header = [
    "id", "created_at", "status", "paid", "customer_email", "product", "currency",
    "subtotal", "discount", "tax", "total", "refunded", "refund_status",
    "billing_reason", "invoice_number",
  ];
  const rows = orders.map((o) =>
    [
      o.id, o.created_at, o.status, o.paid, o.customer?.email, o.product?.name, o.currency,
      o.subtotal_amount, o.discount_amount, o.tax_amount, o.total_amount, o.refunded_amount,
      refundStatus(o), o.billing_reason, o.invoice_number,
    ].map(csvCell).join(","),
  );
  // BOM so Excel opens UTF-8 correctly.
  writeFileSync(join(OUT, "orders.csv"), "﻿" + [header.join(","), ...rows].join("\r\n") + "\r\n");
  console.log(`orders: ${orders.length}`);

  let ok = 0, skipped = 0, failed = 0;
  for (const o of orders) {
    if (!o.paid && !["paid", "refunded", "partially_refunded"].includes(o.status)) {
      skipped++;
      continue;
    }
    const file = join(OUT, "invoices", `${o.invoice_number ?? o.id}.pdf`);
    if (existsSync(file)) {
      ok++;
      continue;
    }
    const url = await invoiceUrl(o.id);
    if (!url) {
      failed++;
      console.warn(`invoice unavailable: ${o.id}`);
      continue;
    }
    const res = await fetch(url);
    if (!res.ok) {
      failed++;
      console.warn(`invoice download failed: ${o.id} ${res.status}`);
      continue;
    }
    writeFileSync(file, new Uint8Array(await res.arrayBuffer()));
    ok++;
  }
  console.log(`invoices ok=${ok} skipped_unpaid=${skipped} failed=${failed} -> ${OUT}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
