import { z, type ZodType, type ZodTypeDef } from "zod";
import type { AffiliateCall } from "./affiliates.js";
import type { McpToolDefinition } from "./index.js";

type Mode = "member" | "operator";
type Schema = McpToolDefinition["inputSchema"];
type Define = <T>(
  mode: Mode,
  name: string,
  description: string,
  schema: Schema,
  parse: ZodType<T, ZodTypeDef, unknown>,
  build: (args: T) => AffiliateCall,
) => McpToolDefinition;

const path = "/api/v1/affiliates/withdrawals";
const id = z.string().regex(/^wd_[a-f0-9-]{36}$/);
const key = z.string().regex(/^[!-~]{1,128}$/);
const statuses = ["pending", "processing", "review", "completed", "cancelled", "rejected", "failed"] as const;
const query = z
  .object({
    id: id.optional(),
    month: z
      .string()
      .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
      .optional(),
    cursor: z.string().max(512).optional(),
    status: z.enum(statuses).optional(),
  })
  .strict();
const idField = { type: "string", pattern: "^wd_[a-f0-9-]{36}$" };
const keyField = { type: "string", minLength: 1, maxLength: 128, description: "Stable idempotency key. Reuse for retries of this write only." };
const filters = {
  id: idField,
  month: { type: "string", description: "UTC request month YYYY-MM" },
  cursor: { type: "string" },
  status: { type: "string", enum: [...statuses] },
};

export function withdrawalTools(define: Define, schema: (mode: Mode, properties: Record<string, unknown>, required?: string[]) => Schema) {
  return [
    define(
      "member",
      "affiliate_list_withdrawals",
      "Read your withdrawal history or specify id for one request with status history and FIFO allocations. Receipts stay on the website.",
      schema("member", filters),
      query,
      (a) => ({ method: "GET", path, query: a }),
    ),
    define(
      "operator",
      "affiliate_admin_list_withdrawals",
      "Read the withdrawal queue, including review holds. Use id for FIFO allocations. Review, evidence upload and payment confirmation require the signed-in finance page /account/referrals/finance.",
      schema("operator", filters),
      query,
      (a) => ({ method: "GET", path: "/api/v1/affiliate-admin/withdrawals", query: a }),
    ),
    define(
      "member",
      "affiliate_preview_withdrawal",
      "Preview an owner-only withdrawal in USD cents. Returns the rate, fees, withholding, net and ten-minute confirmation token. Show all amounts to the owner before confirming.",
      schema("member", { grossMinor: { type: "integer", minimum: 5000, maximum: 1000000000 } }, ["grossMinor"]),
      z.object({ grossMinor: z.number().int().min(5000).max(1000000000) }).strict(),
      (body) => ({ method: "POST", path: path + "/preview", body }),
    ),
    define(
      "member",
      "affiliate_create_withdrawal",
      "Create an owner-only withdrawal and reserve the previewed amount. Requires the owner's explicit approval of that preview. Transfers are manual.",
      schema("member", { token: { type: "string", description: "Preview confirmation token" }, idempotency_key: keyField }, [
        "token",
        "idempotency_key",
      ]),
      z.object({ token: z.string().min(32).max(4096), idempotency_key: key }).strict(),
      ({ token, idempotency_key }) => ({ method: "POST", path, body: { token }, idempotencyKey: idempotency_key }),
    ),
    define(
      "member",
      "affiliate_cancel_withdrawal",
      "Cancel an owner-only pending withdrawal and release the reservation. Requires the owner's explicit confirmation.",
      schema("member", { id: idField, idempotency_key: keyField }, ["id", "idempotency_key"]),
      z.object({ id, idempotency_key: key }).strict(),
      ({ id, idempotency_key }) => ({ method: "POST", path: path + "/cancel", body: { id }, idempotencyKey: idempotency_key }),
    ),
  ];
}
