import { sql } from "drizzle-orm";
import { z } from "zod";
import { encodeCursor, ok, parseCursor, parseLimit } from "@/lib/builder-league/http";
import { getDb, type AppDb } from "@/lib/db";
import { readJsonObject, withLiveIdempotency } from "@/lib/live/http/live-request-context";
import { isReferralV2Enabled, isAffiliatePayoutsEnabled } from "../referral-env";
import { referralInvalid, referralNotFound } from "../referral-errors";
import { cancelWithdrawal, grossInput, previewWithdrawal, reserveWithdrawal, withdrawalId, withdrawalReceipt } from "../withdrawals";
import { assertSessionCaller, requireAffiliateCaller, requireEnrolledAffiliate } from "./referral-request-context";
import { withReferralErrors } from "./referral-http-errors";

export function checkWithdrawalFeature() {
  if (!isReferralV2Enabled()) throw referralNotFound("Withdrawals");
}
export function requireKey(request: Request) {
  return z
    .string()
    .regex(/^[!-~]{1,128}$/)
    .parse(request.headers.get("idempotency-key"));
}

export function memberWithdrawal(request: Request, operation: "list" | "preview" | "create" | "cancel") {
  return withReferralErrors(async () => {
    checkWithdrawalFeature();
    const db = getDb();
    const { caller, userId } = await requireAffiliateCaller(request, db);
    const affiliate = await requireEnrolledAffiliate(db, userId);
    if (operation === "list") {
      const params = new URL(request.url).searchParams;
      if (params.has("receipt")) {
        assertSessionCaller(caller);
        return withdrawalReceipt(db, withdrawalId.parse(params.get("receipt")), affiliate.id);
      }
      return withdrawalPage(db, params, affiliate.id);
    }
    const { text, body } = await readJsonObject(request);
    if (operation === "preview") {
      const { grossMinor } = z.object({ grossMinor: grossInput }).strict().parse(body);
      return ok(await previewWithdrawal(db, affiliate, grossMinor));
    }
    const key = requireKey(request);
    return withLiveIdempotency(request, db, userId, text, async () => {
      if (operation === "cancel") {
        const { id } = z.object({ id: withdrawalId }).strict().parse(body);
        return ok(await cancelWithdrawal(db, affiliate, id));
      }
      const { token } = z
        .object({ token: z.string().min(32).max(4096) })
        .strict()
        .parse(body);
      return ok(await reserveWithdrawal(db, affiliate, token, key));
    });
  });
}

export type WithdrawalView = {
  id: string;
  status: string;
  createdAt: number;
  grossMinor: number;
  feeMinor: number;
  taxMinor: number;
  netMinor: number;
  payoutCurrency: string;
  payoutMinor: number;
  fxRate: number;
  reference: string | null;
  paidAt: number | null;
  allocatedMinor: number;
  affiliateId?: string;
  approvalId?: string;
  approvalStatus?: string;
  reason?: string;
  method?: string;
};
const csvFields = [
  "id",
  "createdAt",
  "status",
  "grossMinor",
  "feeMinor",
  "taxMinor",
  "netMinor",
  "payoutMinor",
  "payoutCurrency",
  "fxRate",
  "allocatedMinor",
  "paidAt",
  "reference",
] as const;
const csvCell = (value: unknown) =>
  '"' +
  String(value ?? "")
    .replace(/^[=+@-]/, "'$&")
    .replaceAll('"', '""') +
  '"';

export async function withdrawalPage(db: AppDb, params: URLSearchParams, affiliateId?: string) {
  const cursor = parseCursor(params.get("cursor"));
  const status = params.get("status");
  const id = params.has("id") ? withdrawalId.parse(params.get("id")) : null;
  const month = params.get("month");
  if (month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw referralInvalid("Expected YYYY-MM");
  const csv = params.get("format") === "csv";
  const limit = csv ? 1000 : parseLimit(params.get("limit"), 20, 100);
  const rows = await db.all<WithdrawalView>(sql`select w.id,w.status,w.created_at createdAt,w.gross_minor grossMinor,
    w.fee_minor feeMinor,w.tax_minor taxMinor,w.net_minor netMinor,w.payout_currency payoutCurrency,
    w.payout_minor payoutMinor,w.fx_rate fxRate,w.paid_at paidAt,
    case when w.status='completed' then w.transfer_ref end reference,
    (select sum(amount_minor) from affiliate_withdrawal_allocations where withdrawal_id=w.id) allocatedMinor
    ${affiliateId ? sql`` : sql`, w.affiliate_id affiliateId,w.reason,m.type method,o.id approvalId,o.status approvalStatus,w.transfer_ref reconciliationRef`}
    from affiliate_withdrawals w
    ${
      affiliateId
        ? sql``
        : sql`join affiliate_payout_methods m on m.id=w.method_id
      left join operator_approvals o on o.id=(select id from operator_approvals
        where resource='affiliate:payout_batch:'||w.id and action='affiliate.payout.approve' and status in ('approved','pending')
        and expires_at>${Date.now()} order by created_at desc limit 1)`
    }
    where 1=1
    ${affiliateId ? sql`and w.affiliate_id=${affiliateId}` : sql``}
    ${status ? sql`and w.status=${status}` : sql``}
    ${id ? sql`and w.id=${id}` : sql``}
    ${month ? sql`and strftime('%Y-%m',w.created_at/1000,'unixepoch')=${month}` : sql``}
    ${cursor ? sql`and (w.created_at,w.id)<(${cursor.at},${cursor.id})` : sql``}
    order by w.created_at desc,w.id desc limit ${limit + 1}`);
  if (id && !rows.length) throw referralNotFound("Withdrawal");
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  const nextCursor = rows.length > limit && last ? encodeCursor({ at: last.createdAt, id: last.id }) : null;
  if (csv) {
    const headers = new Headers({
      "content-type": "text/csv; charset=utf-8",
      "cache-control": "private, no-store",
      "content-disposition": "attachment; filename=withdrawals.csv",
    });
    if (nextCursor) headers.set("x-next-cursor", nextCursor);
    return new Response([csvFields.join(","), ...items.map((row) => csvFields.map((k) => csvCell(row[k])).join(","))].join("\r\n"), { headers });
  }
  const allocations = id
    ? await db.all(
        sql`select conversion_id conversionId,amount_minor amountMinor from affiliate_withdrawal_allocations where withdrawal_id=${id}`,
      )
    : undefined;
  const history = id
    ? await db.all(sql`select status,at from affiliate_withdrawal_history_log where withdrawal_id=${id} order by at`)
    : undefined;
  return ok({ items, nextCursor, allocations, history, payoutsEnabled: isAffiliatePayoutsEnabled() });
}
