import { qualifiesForSharing } from "@/lib/referrals/affiliates";
import { customers, orders } from "@/lib/db/schema";
import { proposeRefund, confirmRefund } from "@/lib/referrals/refund-review";
import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { sepayOrders } from "@/lib/db/schema";
import { syncReferralOrder, matureConversions } from "@/lib/referrals/affiliate-conversions";
import { affiliateBalances } from "@/lib/referrals/commission-ledger";
import { recordTouch, touches } from "@/lib/referrals/touches";
import { bindDiscount, createReferralQuote, syncSepayReferral } from "@/lib/referrals/quote-v2";
import { getSharing, changeSplit } from "@/lib/referrals/sharing";
import { sharingPrice, allocateSharing } from "@/lib/referrals/sharing-math";
import { seedSharingAffiliateWithLink, seedUser, paidOrder, DAY, TEST_ENCRYPTION_KEY } from "./referral-fixtures";

afterEach(() => vi.unstubAllEnvs());
async function seed() {
  const seeded = await seedSharingAffiliateWithLink();
  const buyer = await seedUser("buyer");
  vi.stubEnv("AFFILIATES_ENABLED", "true");
  vi.stubEnv("AFFILIATE_SHARING_ENABLED", "true");
  vi.stubEnv("TRAFFIC_HASH_SECRET", TEST_ENCRYPTION_KEY);
  vi.stubEnv("ONBOARDING_ENCRYPTION_KEY", TEST_ENCRYPTION_KEY);
  const input = {
    request: new Request("https://example.test"),
    buyerUserId: buyer.id,
    referralCode: seeded.link.code,
    productId: "course",
    priceMinor: 10000,
    provider: "polar",
    currency: "usd",
  } as const;
  return { ...seeded, buyer, input };
}

it("conserves budget from 0 to 100%, including odd prices and mixed eligibility", () => {
  for (const [s, paid, commission] of [
    [0, 8000, 2000],
    [5000, 7000, 1000],
    [10000, 6000, 0],
  ]) {
    expect(sharingPrice(10000, 2500, 2000, s)).toMatchObject({ buyerPays: paid, commission, merchantNet: 6000 });
  }
  expect(sharingPrice(999, 0, 0, 10000).buyerPays).toBe(999);
  for (const n of [1, 99, 999, 9999999999999]) {
    let last = sharingPrice(n, 3333, 2000, 0);
    for (let s = 0; s <= 10000; s += 25) {
      const p = sharingPrice(n, 3333, 2000, s);
      expect(p.discount + p.commission).toBe(p.baseDiscount + p.pool);
      expect(p.commission <= last.commission && p.buyerPays <= last.buyerPays).toBe(true);
      last = p;
    }
  }
  const rows = allocateSharing(
    [1, 2, 3, 4].map((i) => ({ id: String(i), amount: 333, eligible: i !== 4 })),
    2500,
    2000,
    5000,
  );
  expect(rows[3].buyerPays).toBe(333);
  expect(rows.reduce((t, x) => t + x.commission, 0)).toBe(100);
  expect(rows.reduce((t, x) => t + x.buyerPays, 0)).toBe(1033);
});

it("binds the click for exactly one day and separates statistics from attribution", async () => {
  const { link, buyer, input } = await seed();
  const db = getDb(),
    now = Date.now();
  const cookie = await recordTouch(db, input.request, link, "visitor", now);
  await recordTouch(db, input.request, link, "visitor", now + 1);
  const request = new Request(input.request, { headers: { cookie: "nlb_aff=" + cookie } });
  expect(await touches(db, input.request, buyer.id, now)).toHaveLength(0);
  expect(await touches(db, request, buyer.id, now + 1)).toHaveLength(1);
  expect(await touches(db, input.request, buyer.id, now + DAY - 1)).toHaveLength(1);
  expect(await touches(db, request, buyer.id, now + DAY)).toHaveLength(0);
  expect(await db.all(sql`select id from affiliate_link_clicks where link_id=${link.id}`)).toHaveLength(1);
});

it("revalidates changes, freezes confirmed terms, accepts repeat orders and refunds after day 30", async () => {
  const { affiliate, link, input, buyer, user } = await seed();
  const db = getDb();
  expect(await createReferralQuote(db, { ...input, buyerUserId: user.id })).toBeNull();
  const initial = await createReferralQuote(db, input);
  await changeSplit(db, affiliate.id, { s: 10000, version: 0 });
  await expect(changeSplit(db, affiliate.id, { s: 0, version: 0 })).rejects.toThrow();
  await changeSplit(db, affiliate.id, { s: 0, linkId: link.id, version: 0 });
  expect((await createReferralQuote(db, input))?.commission).toBe(1600);
  await changeSplit(db, affiliate.id, { s: null, linkId: link.id, version: 1 });
  expect((await createReferralQuote(db, { ...input, quoteId: initial!.id }))?.confirmed).toBe(false);
  const at = new Date(Date.now() + 1000);
  for (const [productId, priceMinor] of [
    ["course", 200000],
    ["membership", 10000],
  ] as const) {
    const args = { ...input, priceMinor, productId };
    const preview = await createReferralQuote(db, args);
    const q = (await createReferralQuote(db, { ...args, quoteId: preview!.id }))!;
    expect(q.confirmed).toBe(true);
    await bindDiscount(db, q.id, productId);
    if (productId === "course") await changeSplit(db, affiliate.id, { version: 1, s: 0 });
    const order = paidOrder({
      orderId: productId,
      productId,
      buyerUserId: buyer.id,
      discountId: productId,
      attributionId: q.id,
      net: q.buyerPays,
      discount: q.discount,
    });
    expect(await syncReferralOrder(db, { ...order, billing_reason: "subscription_cycle" }, at)).toBe("ignored");
    await Promise.all([syncReferralOrder(db, order, at), syncReferralOrder(db, order, at)]);
    if (productId === "membership") {
      expect((await affiliateBalances(db, affiliate.id)).pending).toBe(1600);
      await matureConversions(db, new Date(+at + 30 * DAY - 1));
      expect((await affiliateBalances(db, affiliate.id)).available).toBe(0);
      await matureConversions(db, new Date(+at + 30 * DAY));
      expect((await affiliateBalances(db, affiliate.id)).available).toBe(1600);
      expect(await getSharing(db, affiliate.id)).toMatchObject({ level: "Pro", revenueMinor: 136000 });
      await syncReferralOrder(db, { ...order, status: "refunded" }, at);
      expect((await affiliateBalances(db, affiliate.id)).available).toBe(0);
    }
  }
});

it("waits for approved FX, then posts VND exactly once in USD cents", async () => {
  const { affiliate, input, buyer } = await seed();
  const db = getDb();
  const args = { ...input, priceMinor: 2500000, provider: "sepay", currency: "vnd" } as const;
  const preview = await createReferralQuote(db, args);
  const q = (await createReferralQuote(db, { ...args, quoteId: preview!.id }))!;
  const [order] = await db
    .insert(sepayOrders)
    .values({
      userId: buyer.id,
      email: buyer.email,
      productKind: "course_video",
      productName: "Course",
      productRef: "course",
      orderCode: "NLBTESTORDER1",
      amountVnd: q.buyerPays,
      receivedAmountVnd: q.buyerPays,
      status: "paid",
      paidAt: new Date(),
      referralQuoteId: q.id,
    })
    .returning();
  await syncSepayReferral(db, order, q.id);
  expect((await affiliateBalances(db, affiliate.id)).pending).toBe(0);
  await db.run(sql`insert into affiliate_fx values('test-rate',25000,1,'test',1)`);
  await syncSepayReferral(db, order, q.id);
  await syncSepayReferral(db, order, q.id);
  expect((await affiliateBalances(db, affiliate.id)).pending).toBe(1600);

  const [customer] = await db.insert(customers).values({ email: buyer.email, userId: buyer.id }).returning();
  await db
    .insert(orders)
    .values({
      customerId: customer.id,
      polarOrderId: "sepay_" + order.orderCode,
      polarProductId: "course",
      productName: "Course",
      amount: String(order.amountVnd),
      currency: "vnd",
      status: "paid",
    });
  expect(await qualifiesForSharing(db, buyer.id, [])).toBe(true);
  const conversion = await db.get<{ id: string }>(sql`select id from affiliate_conversions where attribution_id=${q.id}`);
  const conversionId = conversion!.id;
  const first = await proposeRefund(db, "one", { conversionId, amountVnd: 900001, ref: "bank-001", reason: "partial return" });
  const stale = await proposeRefund(db, "one", { conversionId, amountVnd: 900000, ref: "bank-002", reason: "other refund" });
  expect(first.refundedUsd).toBe(3600);
  expect(first.reversedUsd).toBe(721);
  await expect(confirmRefund(db, "one", first.id)).rejects.toMatchObject({ status: 409 });
  await expect(confirmRefund(db, buyer.id, first.id)).rejects.toThrow();
  await Promise.allSettled([confirmRefund(db, "two", first.id), confirmRefund(db, "two", first.id)]);
  await expect(confirmRefund(db, "two", stale.id)).rejects.toThrow();
  expect((await affiliateBalances(db, affiliate.id)).pending).toBe(879);
  await db.run(sql`insert into affiliate_fx values('new-rate',28000,2,'test',2)`);
  await matureConversions(db, new Date(Date.now() + 31 * DAY));
  const last = await proposeRefund(db, "one", { conversionId, amountVnd: 1099999, ref: "bank-003", reason: "remaining balance" });
  expect(last.refundedUsd).toBe(8000);
  await confirmRefund(db, "two", last.id);
  expect(await qualifiesForSharing(db, buyer.id, [])).toBe(false);
  expect((await affiliateBalances(db, affiliate.id)).available).toBe(0);
  expect((await getSharing(db, affiliate.id)).revenueMinor).toBe(0);
  await expect(proposeRefund(db, "one", { conversionId, amountVnd: 1, ref: "bank-004", reason: "excess" })).rejects.toThrow();
});
