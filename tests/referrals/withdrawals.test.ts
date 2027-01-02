import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { affiliateConversions } from "@/lib/db/schema";
import { setPayoutMethod, approvePayoutBatch, cancelPayoutBatch, markPayoutItemPaid } from "@/lib/referrals/affiliate-payouts";
import { affiliateBalances, recordLedgerMove } from "@/lib/referrals/commission-ledger";
import {
  applyFinanceDecision,
  cancelWithdrawal,
  previewWithdrawal,
  reserveWithdrawal,
  withdrawalReceipt,
} from "@/lib/referrals/withdrawals";
import { seedAffiliate, TEST_ENCRYPTION_KEY } from "./referral-fixtures";

beforeEach(() => {
  vi.stubEnv("ONBOARDING_ENCRYPTION_KEY", TEST_ENCRYPTION_KEY);
  vi.stubEnv("AFFILIATES_ENABLED", "true");
  vi.stubEnv("AFFILIATE_SHARING_ENABLED", "false");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

async function seed() {
  const db = getDb();
  const { affiliate } = await seedAffiliate();
  await setPayoutMethod(db, affiliate.id, { type: "paypal", paypalEmail: "test@example.com", residency: "other", payeeType: "individual" });
  const ids = [];
  for (const amount of [3500, 3800]) {
    const id = crypto.randomUUID();
    ids.push(id);
    const date = new Date(Date.now() - 10000 + amount);
    await db.insert(affiliateConversions).values({
      id,
      affiliateId: affiliate.id,
      attributionId: id,
      buyerUserId: id,
      polarOrderId: id,
      polarProductId: id,
      currency: "usd",
      subtotalMinor: amount * 10,
      discountMinor: 0,
      netMinor: amount * 10,
      taxMinor: 0,
      commissionBps: 1000,
      commissionMinor: amount,
      status: "available",
      paidAt: date,
      maturesAt: date,
    });
    await recordLedgerMove(db, {
      affiliateId: affiliate.id,
      conversionId: id,
      kind: "maturation",
      from: null,
      to: "available",
      amountMinor: amount,
      currency: "usd",
      idempotencyKey: id,
    });
  }
  vi.stubEnv("AFFILIATE_SHARING_ENABLED", "true");
  const preview = await previewWithdrawal(db, affiliate, 5000);
  return { db, affiliate, ids, preview };
}

it("reserves one partial withdrawal at the threshold, allocates FIFO and cancels only once", async () => {
  const { db, affiliate, ids, preview } = await seed();
  await expect(previewWithdrawal(db, affiliate, 4999)).rejects.toMatchObject({ code: "invalid_input" });
  expect(preview).toMatchObject({ grossMinor: 5000, feeMinor: 1000, netMinor: 4000, payoutMinor: 4000 });
  const second = await previewWithdrawal(db, affiliate, 5000);
  const results = await Promise.allSettled([
    reserveWithdrawal(db, affiliate, preview.token, "one"),
    reserveWithdrawal(db, affiliate, second.token, "two"),
  ]);
  const success = results.filter((r) => r.status === "fulfilled");
  expect(success).toHaveLength(1);
  const { id } = success[0].value;
  expect(await affiliateBalances(db, affiliate.id)).toMatchObject({ available: 2300, payout_locked: 5000 });
  expect(
    await db.all(
      sql`select conversion_id,amount_minor from affiliate_withdrawal_allocations where withdrawal_id=${id} order by amount_minor desc`,
    ),
  ).toEqual([
    { conversion_id: ids[0], amount_minor: 3500 },
    { conversion_id: ids[1], amount_minor: 1500 },
  ]);
  await expect(cancelPayoutBatch(db, id, "other")).rejects.toMatchObject({ code: "invalid_transition" });
  await cancelWithdrawal(db, affiliate, id);
  await expect(cancelWithdrawal(db, affiliate, id)).rejects.toMatchObject({ code: "conflict" });
  expect(await affiliateBalances(db, affiliate.id)).toMatchObject({ available: 7300, payout_locked: 0 });
});

it("freezes a reserved commission on late refund until review", async () => {
  const { db, affiliate, ids, preview } = await seed();
  const { id } = await reserveWithdrawal(db, affiliate, preview.token, "one");
  await recordLedgerMove(db, {
    affiliateId: affiliate.id,
    conversionId: ids[0],
    kind: "reversal",
    from: "available",
    to: null,
    amountMinor: 1000,
    currency: "usd",
    idempotencyKey: "rev-" + id,
  });
  expect(await db.get(sql`select status from affiliate_withdrawals where id=${id}`)).toEqual({ status: "review" });
  await expect(cancelWithdrawal(db, affiliate, id)).rejects.toBeTruthy();
  await applyFinanceDecision(db, "third", { action: "reject", id, reason: "Refund before approval" });
  expect(await affiliateBalances(db, affiliate.id)).toMatchObject({ available: 6300, payout_locked: 0 });
});

it("requires independent evidence, reconciles timeout by exact reference and prevents double pay", async () => {
  const { db, affiliate, preview } = await seed();
  const { id } = await reserveWithdrawal(db, affiliate, preview.token, "one");
  await db.run(sql`insert into operator_approvals(id,action,resource,args_hash,reason,requested_by,decided_by,status,expires_at)
    values(${id},'affiliate.payout.approve',${"affiliate:payout_batch:" + id},'test','test','requester','reviewer','consumed',9999999999999)`);
  await approvePayoutBatch(db, id, { actorUserId: "requester", approvalId: id });
  const input = {
    action: "complete" as const,
    reason: "Receipt verified",
    id,
    proof: btoa("%PDF-1.4 test only receipt sandbox"),
    reference: "demo-" + id,
    amountMinor: 4000,
    currency: "usd" as const,
    paidAt: new Date().toISOString(),
  };
  await expect(applyFinanceDecision(db, "other", input)).rejects.toMatchObject({ code: "payouts_disabled" });
  vi.stubEnv("AFFILIATE_PAYOUTS_ENABLED", "true");
  await expect(
    markPayoutItemPaid(db, id, { externalReference: "invalid", payoutCurrency: "usd", payoutAmountMinor: 4000 }, "other"),
  ).rejects.toMatchObject({ code: "invalid_transition" });
  await expect(applyFinanceDecision(db, "reviewer", input)).rejects.toMatchObject({ code: "invalid_transition" });
  await expect(applyFinanceDecision(db, affiliate.userId, input)).rejects.toMatchObject({ code: "not_found" });
  await applyFinanceDecision(db, "other", { action: "timeout", reason: "provider timeout", id, reference: input.reference });
  await expect(applyFinanceDecision(db, "other", { ...input, reference: "different" })).rejects.toMatchObject({ code: "conflict" });
  await applyFinanceDecision(db, "other", input);
  await expect(applyFinanceDecision(db, "other", input)).rejects.toMatchObject({ code: "invalid_transition" });
  expect(await affiliateBalances(db, affiliate.id)).toMatchObject({ available: 2300, paid: 5000, payout_locked: 0 });
  await expect(withdrawalReceipt(db, id, "another")).rejects.toMatchObject({ code: "not_found" });
  expect(await (await withdrawalReceipt(db, id, affiliate.id)).text()).toBe(atob(input.proof));
  expect(
    await db.all(sql`select kind from affiliate_email_outbox where affiliate_id=${affiliate.id} and kind like 'withdrawal_%'`),
  ).toHaveLength(4);
});

it("blocks a paid transition on an approved refunded allocation even when other sales cover it; pins payout method", async () => {
  const { db, affiliate, preview, ids } = await seed();
  const { id } = await reserveWithdrawal(db, affiliate, preview.token, "freeze");
  await db.run(sql`insert into operator_approvals(id,action,resource,args_hash,reason,requested_by,decided_by,status,expires_at)
    values(${id},'affiliate.payout.approve',${"affiliate:payout_batch:" + id},'test','test','requester','reviewer','consumed',9999999999999)`);
  await approvePayoutBatch(db, id, { actorUserId: "requester", approvalId: id });
  await expect(
    setPayoutMethod(db, affiliate.id, { type: "paypal", paypalEmail: "another@example.com", residency: "other", payeeType: "individual" }),
  ).rejects.toMatchObject({ code: "conflict" });
  await recordLedgerMove(db, {
    affiliateId: affiliate.id,
    conversionId: ids[0],
    kind: "reversal",
    from: "available",
    to: null,
    amountMinor: 300,
    currency: "usd",
    idempotencyKey: "freeze-" + id,
  });
  vi.stubEnv("AFFILIATE_PAYOUTS_ENABLED", "true");
  await expect(
    applyFinanceDecision(db, "other", {
      action: "complete",
      reason: "Receipt verified",
      id,
      proof: btoa("%PDF-1.4 test only receipt sandbox"),
      reference: "demo-" + id,
      amountMinor: 4000,
      currency: "usd",
      paidAt: new Date().toISOString(),
    }),
  ).rejects.toMatchObject({ code: "conflict" });
  expect(await affiliateBalances(db, affiliate.id)).toMatchObject({ available: 2000, paid: 0, payout_locked: 5000 });
});
