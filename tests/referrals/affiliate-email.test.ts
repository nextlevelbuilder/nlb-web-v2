import { expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { drainAffiliateEmail, deliverAffiliateEmail } from "@/lib/referrals/affiliate-email";
import { affiliateBalances, recordLedgerMove } from "@/lib/referrals/commission-ledger";
import { seedAffiliate } from "./referral-fixtures";

it("delivers a bilingual approval once despite a duplicate movement, sender failure and racing cron calls", async () => {
  const { affiliate, user } = await seedAffiliate();
  const db = getDb();
  const move = {
    affiliateId: affiliate.id,
    kind: "maturation",
    from: "pending",
    to: "available",
    currency: "usd",
    amountMinor: 1000,
    idempotencyKey: "mature",
  } as const;
  await recordLedgerMove(db, move);
  await recordLedgerMove(db, move);
  const origin = "https://example.invalid";
  await deliverAffiliateEmail(db, { NEXT_PUBLIC_APP_URL: origin, AFFILIATE_EMAIL_ENABLED: "true" });
  const send = vi.fn().mockRejectedValueOnce(new Error("sender offline")).mockResolvedValue(undefined);
  const now = Date.now() + 60_000;
  await Promise.all([drainAffiliateEmail(db, origin, send, now), drainAffiliateEmail(db, origin, send, now)]);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][0].email).toBe(user.email);
  expect(send.mock.calls[0][0].text).toContain("Hoa hồng");
  expect(send.mock.calls[0][0].text).toContain("Referral commission");
  expect((await affiliateBalances(db, affiliate.id)).available).toBe(1000);
  await drainAffiliateEmail(db, origin, send, now + 3600000);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[0][0].key).toBe(send.mock.calls[1][0].key);
  expect((await drainAffiliateEmail(db, origin, send, now + 7200000)).claimed).toBe(0);
});

it("enqueues tier changes in the same transaction and omits sensitive details", async () => {
  const { affiliate } = await seedAffiliate();
  const db = getDb();
  const now = Date.now() + 60_000;
  await db.run(sql`INSERT INTO affiliate_tier_history VALUES ('test-tier',${affiliate.id},'Pro',100000,${now})`);
  const send = vi.fn();
  expect((await drainAffiliateEmail(db, "https://example.invalid", send, now)).sent).toBe(1);
  expect(send.mock.calls[0][0].text).toContain("lên hạng");
  expect(send.mock.calls[0][0].text).not.toContain(affiliate.id);
});
