import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { AppDb } from "@/lib/db";
import { affiliateConversions, affiliateBankRefunds } from "@/lib/db/affiliate-schema";
import { reversalStep } from "./affiliate-conversions";
import { reversalTarget } from "./program-math";
import { ratio } from "./sharing-math";
import { ReferralError, referralInvalid, referralNotFound } from "./referral-errors";

export const refundEvidence = z
  .object({
    conversionId: z.string().min(1).max(128),
    amountVnd: z.number().int().positive().safe(),
    ref: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9._:/-]{4,120}$/),
    reason: z.string().trim().min(3).max(300),
  })
  .strict();
export const refundConfirmation = z.object({ id: z.string().uuid() }).strict();

export async function proposeRefund(db: AppDb, actor: string, input: z.infer<typeof refundEvidence>, now = Date.now()) {
  const { conversionId, amountVnd, ref, reason } = refundEvidence.parse(input);
  const row = await db.get<{ paid: number; previous: number; rate: number; commission: number }>(sql`
 select s.amount_vnd paid, f.vnd_per_usd rate,c.commission_minor commission,
 (select coalesce(sum(amount_vnd),0) from affiliate_bank_refunds r where r.conversion_id=c.id and r.decided_at is not null) previous
 from affiliate_conversions c join affiliate_quotes q on q.id=c.attribution_id
 join affiliate_fx f on f.id=q.fx_id join sepay_orders s on s.referral_quote_id=q.id join affiliates a on a.id=c.affiliate_id
 where c.id=${conversionId} and q.provider='sepay' and s.status='paid' and s.received_amount_vnd=s.amount_vnd
 and q.order_id='sepay:'||s.id and c.polar_order_id=q.order_id and ${actor} not in (c.buyer_user_id,a.user_id)`);
  if (!row) throw referralNotFound("Settled bank conversion");
  const cumulative = row.previous + amountVnd;
  if (cumulative > row.paid) throw referralInvalid("Refund exceeds original payment");
  const [proposal] = await db
    .insert(affiliateBankRefunds)
    .values({
      id: crypto.randomUUID(),
      conversionId,
      ref,
      reason,
      amountVnd,
      previousVnd: row.previous,
      requestedBy: actor,
      expiresAt: now + 900000,
      refundedUsd: ratio(cumulative, 100, row.rate),
      reversedUsd: reversalTarget(row.commission, row.paid, cumulative),
    })
    .returning();
  return proposal;
}

export async function confirmRefund(db: AppDb, actor: string, id: string, now = new Date()) {
  const [proposal] = await db.select().from(affiliateBankRefunds).where(eq(affiliateBankRefunds.id, id));
  const conflict = () => new ReferralError(409, "conflict", "Use a current proposal, a unique bank reference and an independent reviewer");
  if (!proposal || proposal.decidedAt || proposal.expiresAt <= +now || proposal.requestedBy === actor) throw conflict();
  const { conversionId, refundedUsd, reversedUsd } = proposal;
  // The trigger on this first statement aborts the entire batch for duplicate refs,
  // changed cumulative totals, expired previews or a beneficiary acting as reviewer.
  const decision = db
    .update(affiliateBankRefunds)
    .set({ decidedAt: +now, decidedBy: actor })
    .where(eq(affiliateBankRefunds.id, id))
    .returning();
  const update = db
    .update(affiliateConversions)
    .set({
      refundedNetMinor: refundedUsd,
      updatedAt: now,
      status: sql`case when ${proposal.previousVnd + proposal.amountVnd}=(select json_extract(snapshot,'$.buyerPays') from affiliate_quotes where id=affiliate_conversions.attribution_id) then 'reversed' else status end`,
    })
    .where(eq(affiliateConversions.id, conversionId));
  try {
    const [rows] = await db.batch([
      decision,
      update,
      ...(["pending", "held", "available"] as const).map((bucket) => reversalStep(db, conversionId, reversedUsd, bucket, now)),
    ]);
    return rows[0];
  } catch (e) {
    const message = String(e) + " " + String((e as Error)?.cause);
    if (/refund review conflict|refund decision is final|UNIQUE constraint failed: affiliate_bank_refunds/.test(message)) throw conflict();
    throw e;
  }
}
