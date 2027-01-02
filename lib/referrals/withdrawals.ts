import { sql } from "drizzle-orm";
import { z } from "zod";
import type { AppDb } from "@/lib/db";
import { decryptSecret, encryptSecret, hashToken } from "@/lib/crypto/secret-box";
import { activePayoutMethod, serviceFeeBpsFor, withholdingBpsFor } from "./affiliate-payouts";
import type { AffiliateRow } from "./affiliates";
import { affiliateBalances, bucketBalanceSql } from "./commission-ledger";
import { getActiveRules } from "./program-rules";
import { isAffiliatePayoutsEnabled } from "./referral-env";
import { referralInvalid, referralNotFound, ReferralError } from "./referral-errors";

const conflict = (message: string) => new ReferralError(409, "conflict", message);
const previewAad = (id: string) => "withdrawal-preview:" + id;
const receiptAad = (id: string) => "withdrawal-receipt:" + id;
export const withdrawalId = z.string().regex(/^wd_[a-f0-9-]{36}$/);
export const grossInput = z.number().int().positive().max(1_000_000_000);
const idOnly = z.object({ id: withdrawalId }).strict();

export async function previewWithdrawal(db: AppDb, affiliate: AffiliateRow, grossMinor: number, now = Date.now()) {
  const [{ rules, version }, method, balances] = await Promise.all([
    getActiveRules(db),
    activePayoutMethod(db, affiliate.id),
    affiliateBalances(db, affiliate.id),
  ]);
  const thresholdMinor = Math.max(5000, rules.payoutThresholdMinor);
  if (affiliate.status !== "active") throw new ReferralError(403, "affiliate_suspended", "Account suspended");
  if (!grossInput.safeParse(grossMinor).success || grossMinor < thresholdMinor) throw referralInvalid("Below withdrawal threshold");
  if (balances.available < grossMinor) throw new ReferralError(409, "nothing_to_pay", "Insufficient available balance");
  if (!method) throw new ReferralError(422, "payout_method_required", "Set up your payout method first");
  const feeBps = serviceFeeBpsFor(rules, method.type);
  const taxBps = withholdingBpsFor({ rules, version }, method);
  if (taxBps === null) throw new ReferralError(422, "withholding_rule_missing", "Withholding rule not yet approved");
  const feeMinor = Number((BigInt(grossMinor) * BigInt(feeBps)) / BigInt(10000));
  const taxMinor = Number((BigInt(grossMinor) * BigInt(taxBps)) / BigInt(10000));
  const netMinor = grossMinor - feeMinor - taxMinor;
  if (netMinor <= 0) throw referralInvalid("Payout net must be positive");
  let fx: { id: string; rate: number; effectiveAt: number; source: string } | undefined;
  if (method.type === "bank_vn") {
    const verified = await db.get(sql`select id from affiliate_verifications where affiliate_id=${affiliate.id} and status='verified'`);
    if (!verified) throw new ReferralError(422, "verification_required", "Identity verification required");
    fx = await db.get(
      sql`select id,vnd_per_usd as rate,effective_at as effectiveAt,source from affiliate_fx where effective_at<=${now} order by effective_at desc limit 1`,
    );
    if (!fx) throw conflict("No approved VND exchange rate");
  }
  const payoutMinor = fx ? Number((BigInt(netMinor) * BigInt(fx.rate)) / BigInt(100)) : netMinor;
  if (!Number.isSafeInteger(payoutMinor) || payoutMinor <= 0) throw referralInvalid("Invalid payout amount");
  const values = {
    grossMinor,
    feeBps,
    feeMinor,
    taxBps,
    taxMinor,
    netMinor,
    thresholdMinor,
    version,
    methodId: method.id,
    fx: fx ?? null,
    payoutCurrency: fx ? "vnd" : "usd",
    payoutMinor,
  };
  const expiresAt = now + 10 * 60_000;
  const token = await encryptSecret(JSON.stringify({ values, expiresAt, id: "wd_" + crypto.randomUUID() }), undefined, previewAad(affiliate.id));
  return { ...values, token, expiresAt };
}

export async function reserveWithdrawal(db: AppDb, affiliate: AffiliateRow, token: string, key: string, now = Date.now()) {
  const preview = await decryptSecret(token, undefined, previewAad(affiliate.id))
    .then((raw) => JSON.parse(raw))
    .catch(() => null);
  if (!preview || preview.expiresAt <= now) throw conflict("Refresh the withdrawal preview");
  const { token: unused, expiresAt: expiry, ...p } = await previewWithdrawal(db, affiliate, preview.values.grossMinor, now);
  void unused;
  void expiry;
  if (JSON.stringify(p) !== JSON.stringify(preview.values)) throw conflict("Fees or payout method changed, refresh preview");
  const id: string = preview.id;
  // SQL checks current balances and eligibility at write time. Trigger 0013 writes the matching
  // lock, allocations, batch, item, audit and notification or aborts the entire statement.
  const claim = sql`insert into affiliate_withdrawals
    (id,affiliate_id,method_id,gross_minor,fee_minor,tax_minor,fee_bps,tax_bps,net_minor,payout_currency,payout_minor,
      fx_id,fx_rate,rules_version,threshold_minor,actor_id,request_key,created_at,updated_at)
    select ${id},a.id,m.id,${p.grossMinor},${p.feeMinor},${p.taxMinor},${p.feeBps},${p.taxBps},${p.netMinor},${p.payoutCurrency},${p.payoutMinor},
      ${p.fx?.id ?? null},${p.fx?.rate ?? 1},${p.version},${p.thresholdMinor},a.user_id,${await hashToken(key)},${now},${now}
    from affiliates a join affiliate_payout_methods m on a.id=m.affiliate_id
    where a.id=${affiliate.id} and a.user_id=${affiliate.userId} and a.status='active' and m.id=${p.methodId} and m.status='active'
      and ${bucketBalanceSql("affiliate", affiliate.id, "available")}>=${p.grossMinor}
      and coalesce((select max(version) from affiliate_program_rules),0)=${p.version}
      and (m.type='paypal' or (exists(select 1 from affiliate_verifications where affiliate_id=a.id and status='verified')
       and (select id from affiliate_fx where effective_at<=${now} order by effective_at desc limit 1)=${p.fx?.id ?? null}))
      and not exists(select 1 from affiliate_withdrawals where affiliate_id=a.id and status='review')
    on conflict do nothing returning id`;
  const row = await db.get<{ id: string }>(claim).catch((e) => {
    if (String(e.cause ?? e).includes("unallocated withdrawal")) throw conflict("Commission allocation needs review");
    throw e;
  });
  if (!row) throw conflict("Balance or eligibility changed, refresh preview");
  return row;
}

export async function cancelWithdrawal(db: AppDb, affiliate: AffiliateRow, id: string, now = Date.now()) {
  const row = await db.get<{ id: string }>(sql`update affiliate_withdrawals set status='cancelled',actor_id=${affiliate.userId},updated_at=${now}
    where id=${id} and affiliate_id=${affiliate.id} and status='pending' returning id`);
  if (!row) throw conflict("Only your own pending withdrawal can be cancelled");
  return row;
}

const explanation = z.string().trim().min(3).max(300);
const reference = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9._:/-]{4,120}$/);
export const financeInput = z.discriminatedUnion("action", [
  idOnly.extend({ action: z.literal("reject"), reason: explanation }),
  idOnly.extend({ action: z.literal("timeout"), reason: explanation, reference }),
  idOnly.extend({ action: z.literal("failed"), reason: explanation, reference }),
  idOnly.extend({
    action: z.literal("complete"),
    reason: explanation,
    reference,
    paidAt: z.string().datetime(),
    currency: z.enum(["usd", "vnd"]),
    amountMinor: z.number().int().positive().safe(),
    proof: z
      .string()
      .min(32)
      .max(520000)
      .regex(/^[a-zA-Z0-9+/]+={0,2}$/),
  }),
]);

export async function applyFinanceDecision(db: AppDb, actor: string, input: z.infer<typeof financeInput>, now = Date.now()) {
  const { id, action, reason } = input;
  const ownerCheck = sql`affiliate_id not in (select id from affiliates where user_id=${actor})`;
  const existing = await db.get<{
    status: string;
    approvedBy: string | null;
    ref: string | null;
    createdAt: number;
    amount: number;
    currency: string;
    affiliateId: string;
  }>(sql`
    select status,approved_by approvedBy,transfer_ref ref,created_at createdAt,payout_minor amount,payout_currency currency,affiliate_id affiliateId
    from affiliate_withdrawals where id=${id} and ${ownerCheck}`);
  if (!existing) throw referralNotFound("Withdrawal");
  const stateError = () => new ReferralError(409, "invalid_transition", "Request has changed or is not eligible for this operation");
  const ref = action === "reject" ? null : input.reference;
  const condition = sql`id=${id} and ${ownerCheck} and status=${existing.status} and (transfer_ref is null or transfer_ref=${ref})`;
  if (action === "reject" || action === "timeout" || action === "failed") {
    if (action === "reject" && (existing.approvedBy || !["pending", "review"].includes(existing.status))) throw stateError();
    if (action === "timeout" && existing.status !== "processing") throw stateError();
    if (action === "failed" && (!existing.approvedBy || !["processing", "review"].includes(existing.status))) throw stateError();
    const status = action === "reject" ? "rejected" : action === "timeout" ? "review" : "failed";
    const row = await db.get<{ id: string }>(sql`update affiliate_withdrawals set status=${status},actor_id=${actor},
      reason=${reason},transfer_ref=${ref},updated_at=${now} where ${condition} returning id`);
    if (!row) throw stateError();
    return row;
  }
  if (!isAffiliatePayoutsEnabled()) throw new ReferralError(403, "payouts_disabled", "Recording payouts is disabled");
  if (!existing.approvedBy || existing.approvedBy === actor || !["processing", "review"].includes(existing.status)) throw stateError();
  const paidAt = Date.parse(input.paidAt);
  if (!Number.isFinite(paidAt) || paidAt < existing.createdAt || paidAt > now) throw referralInvalid("Invalid transfer date");
  const bytes = Buffer.from(input.proof, "base64");
  if (!bytes.subarray(0, 5).equals(Buffer.from("%PDF-")) && !bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")))
    throw referralInvalid("Receipt must be PDF or PNG");
  const receipt = await encryptSecret(input.proof, undefined, receiptAad(id));
  const row = await db.get<{ id: string }>(sql`update affiliate_withdrawals set status='completed',actor_id=${actor},reason=${reason},
    transfer_ref=${ref},paid_at=${paidAt},receipt=${receipt},updated_at=${now}
    where ${condition} and coalesce(reason,'') != 'refund'
      and not exists(
        select 1 from affiliate_withdrawal_allocations a join affiliate_conversions c on c.id=a.conversion_id
        where a.withdrawal_id=${id} and (c.status!='available' or c.commission_minor -
          (select coalesce(sum(l.amount_minor),0) from commission_ledger l where l.conversion_id=c.id and l.kind='reversal')
          < (select sum(f.amount_minor) from affiliate_withdrawal_allocations f join affiliate_withdrawals w on w.id=f.withdrawal_id
             where f.conversion_id=c.id and w.status in ('processing','pending','review','completed'))))
      and payout_currency=${input.currency} and payout_minor=${input.amountMinor}
      and exists(select 1 from affiliate_payout_items i where i.id=${id} and i.status='pending')
      and exists(select 1 from affiliates a join affiliate_payout_methods m on a.id=m.affiliate_id
        where a.id=affiliate_withdrawals.affiliate_id and a.status='active' and m.id=affiliate_withdrawals.method_id and m.status='active'
          and (m.type='paypal' or exists(select 1 from affiliate_verifications v where v.affiliate_id=a.id and v.status='verified')))
      and gross_minor=(select sum(amount_minor) from affiliate_withdrawal_allocations where withdrawal_id=${id})
      and ${bucketBalanceSql("affiliate", existing.affiliateId, "payout_locked")}>=gross_minor
      and ${bucketBalanceSql("affiliate", existing.affiliateId, "available")}>=0
      and not exists(select 1 from affiliate_payout_items where external_reference=${ref})
    returning id`);
  if (!row) {
    await db.run(sql`update affiliate_withdrawals set status='review',actor_id=${actor},reason='payment mismatch',updated_at=${now}
      where id=${id} and status='processing'`);
    throw conflict("Payment mismatch, reconcile before proceeding");
  }
  return row;
}

export async function withdrawalReceipt(db: AppDb, id: string, affiliateId?: string) {
  const row = await db.get<{ receipt: string }>(sql`select receipt from affiliate_withdrawals where id=${id}
    and status='completed' ${affiliateId ? sql`and affiliate_id=${affiliateId}` : sql``}`);
  if (!row) throw referralNotFound("Receipt");
  const bytes = Buffer.from(await decryptSecret(row.receipt, undefined, receiptAad(id)), "base64");
  const ext = bytes[0] === 37 ? "pdf" : "png";
  return new Response(new Uint8Array(bytes), {
    headers: {
      "content-type": "application/octet-stream",
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      "content-disposition": `attachment; filename="receipt-${id}.${ext}"`,
    },
  });
}
