import { afterEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { referralSelection } from "@/components/checkout/checkout-fetch";
import { getDb } from "@/lib/db";
import { courseVideos } from "@/lib/db/schema";
import { PRODUCT_IDS } from "@/lib/polar";
import { changeSplit } from "@/lib/referrals/sharing";
import { verifyPolarOffer } from "@/lib/referrals/provider-v2";
import { seedSharingAffiliateWithLink, seedUser } from "./referral-fixtures";

vi.hoisted(() => {
  process.env.SEPAY_ENABLED = "true";
  process.env.SEPAY_WEBHOOK_API_KEY = "mock-payment-provider";
  process.env.SEPAY_BANK_ACCOUNT = "test";
  process.env.SEPAY_BANK_CODE = "test";
  process.env.SEPAY_USD_VND_RATE = "26000";
});
const { checkout, discounts, products, session } = vi.hoisted(() => ({
  checkout: vi.fn(),
  discounts: vi.fn(),
  products: vi.fn(),
  session: vi.fn(),
}));
vi.mock("@polar-sh/sdk", () => ({
  Polar: class {
    checkouts = { create: checkout };
    discounts = { create: discounts };
    products = { get: products };
  },
}));
vi.mock("@polar-sh/sdk/webhooks", () => ({
  validateEvent: vi.fn().mockReturnValue(true),
  WebhookVerificationError: class WebhookVerificationError extends Error {},
}));
vi.mock("@/lib/discord", () => ({ sendDiscordSalesNotification: vi.fn().mockResolvedValue(true) }));
vi.mock("@/lib/auth", () => ({ getAuth: () => ({ api: { getSession: session } }) }));
vi.mock("@/lib/auth-api-key", () => ({ resolveCaller: session }));

async function setupOffer() {
  const { affiliate, link } = await seedSharingAffiliateWithLink();
  await changeSplit(getDb(), affiliate.id, { s: 5000, version: 0 });
  const buyer = await seedUser("offer-buyer");
  session.mockResolvedValue({ user: buyer });
  vi.stubEnv("AFFILIATES_ENABLED", "true");
  vi.stubEnv("AFFILIATE_SHARING_ENABLED", "true");
  products.mockResolvedValue({ prices: [{ amountType: "fixed", priceCurrency: "usd", priceAmount: 10000 }] });
  discounts.mockResolvedValue({ id: "fixed-once" });
  checkout.mockResolvedValue({
    id: "chk",
    url: "https://checkout.test",
    amount: 10000,
    currency: "usd",
    discountId: "fixed-once",
    discountAmount: 2800,
    netAmount: 7200,
  });
  return { referralCode: link.code, buyer };
}

function post(body: object) {
  return new Request("https://nlb.test/api/checkout", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}
afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("two-sided checkout", () => {
  it.each([PRODUCT_IDS.PREMIUM_ANNUAL, PRODUCT_IDS.VIP_QUARTERLY, PRODUCT_IDS.PUBLISHING_TOOLKIT_STANDARD])(
    "requires confirmation for %s and binds an exact single-use fixed discount",
    async (productId) => {
      const { POST } = await import("@/app/api/checkout/route");
      const { referralCode, buyer } = await setupOffer();
      const first = await POST(post({ productId, referralCode }));
      expect(first.status).toBe(409);
      const { quote } = await first.json();
      expect(quote).toMatchObject({ baseDiscount: 2000, shared: 800, buyerPays: 7200 });
      expect(quote).not.toHaveProperty("commission");
      expect(checkout).not.toHaveBeenCalled();
      expect(discounts).not.toHaveBeenCalled();
      const next = await POST(post({ productId, referralCode, quoteId: quote.id }));
      expect(next.status).toBe(200);
      expect(discounts).toHaveBeenCalledWith(
        expect.objectContaining({ type: "fixed", amount: 2800, products: [productId], duration: "once", maxRedemptions: 1 }),
      );
      expect(checkout.mock.calls[0][0]).toMatchObject({
        allowDiscountCodes: false,
        metadata: { nlb_aff_attr: quote.id, nlb_user_id: buyer.id },
      });
      const replay = await POST(post({ productId, referralCode, quoteId: quote.id }));
      expect(replay.status).toBe(409);
      expect(checkout).toHaveBeenCalledOnce();
    },
  );
  it("quotes course video purchases before creating a Polar checkout", async () => {
    const { POST } = await import("@/app/api/courses/videos/[slug]/checkout/route");
    const { referralCode } = await setupOffer();
    const slug = "quote-course";
    await getDb()
      .insert(courseVideos)
      .values({ slug, title: "Test", priceCents: 10000, status: "published", polarProductId: "course" });
    const context = { params: Promise.resolve({ slug }) };
    const preview = await POST(post({ referralCode }), context);
    expect(preview.status).toBe(409);
    const { quote } = await preview.json();
    const response = await POST(post({ referralCode, quoteId: quote.id }), context);
    expect(response.status).toBe(200);
    expect(checkout.mock.calls[0][0]).toMatchObject({ metadata: { nlb_aff_quote: quote.id, productSlug: slug } });
  });
  it("binds a bank order and VietQR to the exact buyer-confirmed VND amount", async () => {
    const { POST } = await import("@/app/api/checkout/sepay/route");
    const { referralCode } = await setupOffer();
    const input = { referralCode, sku: "premium_quarterly" };
    const preview = await POST(post(input));
    expect(preview.status).toBe(409);
    const { quote } = await preview.json();
    expect(quote).toMatchObject({ priceMinor: 3822000, buyerPays: 2751840, currency: "vnd" });
    const response = await POST(post({ ...input, quoteId: quote.id }));
    expect(response.status).toBe(201);
    const order = await response.json();
    expect(order.amountVnd).toBe(quote.buyerPays);
    expect(new URL(order.qrUrl).searchParams.get("amount")).toBe(String(quote.buyerPays));
    expect(await getDb().get(sql`select referral_quote_id from sepay_orders where order_code=${order.orderCode}`)).toEqual({
      referral_quote_id: quote.id,
    });
    expect(checkout).not.toHaveBeenCalled();
    const { POST: receive } = await import("@/app/api/webhooks/sepay/route");
    await getDb().run(
      sql`insert into affiliate_fx(id,vnd_per_usd,effective_at,source,created_at) values('fx1',26000,1,'test',1)`,
    );
    const receivePayment = () =>
      receive(
        new Request("https://nlb.test/api/webhooks/sepay", {
          method: "POST",
          headers: { authorization: "Apikey mock-payment-provider", "content-type": "application/json" },
          body: JSON.stringify({ id: "transfer1", transferType: "in", transferAmount: order.amountVnd, code: order.orderCode }),
        }),
      );
    expect((await receivePayment()).status).toBe(200);
    expect((await receivePayment()).status).toBe(200);
    expect(
      await getDb().all(sql`select net_minor,commission_minor from affiliate_conversions where attribution_id=${quote.id}`),
    ).toEqual([{ net_minor: 10584, commission_minor: 1176 }]);
  });
  it("keeps Live seat allocation behind confirmed pricing and explicit recording consent", async () => {
    const { seedOnSaleEvent, asCaller } = await import("../live-api/live-api-fixtures");
    const { POST } = await import("@/app/api/v1/live/events/[slug]/checkout/route");
    vi.stubEnv("LIVE_ENABLED", "true");
    const { referralCode, buyer } = await setupOffer();
    session.mockResolvedValue(asCaller(buyer, "session"));
    const event = await seedOnSaleEvent();
    const context = { params: Promise.resolve({ slug: event.slug }) };
    const input = { referralCode, recordingConsent: true };
    const preview = await POST(post(input), context);
    expect(preview.status).toBe(409);
    const { quote } = await preview.json();
    expect(await getDb().get(sql`select id from live_ticket_reservations where user_id=${buyer.id}`)).toBeUndefined();
    const response = await POST(post({ ...input, quoteId: quote.id }), context);
    expect(response.status).toBe(200);
    expect(checkout.mock.calls[0][0]).toMatchObject({ metadata: { nlb_aff_quote: quote.id, eventId: event.id } });
  });
  it.each([true, false])(
    "verifies the settled Polar buyer independently of the checkout metadata (same owner: %s)",
    async (sameOwner) => {
      const { POST } = await import("@/app/api/checkout/route");
      const { POST: receive } = await import("@/app/api/webhooks/polar/route");
      const { referralCode, buyer } = await setupOffer();
      const productId = PRODUCT_IDS.PREMIUM_ANNUAL;
      const request = { productId, referralCode };
      const { quote } = await (await POST(post(request))).json();
      expect((await POST(post({ ...request, quoteId: quote.id }))).status).toBe(200);
      const payer = sameOwner ? buyer : await seedUser("different-owner");
      const paid = Date.now() + 1000;
      const data = {
        id: "order-" + quote.id,
        product_id: productId,
        discount_id: "fixed-once",
        metadata: checkout.mock.calls[0][0].metadata,
        customer_email: "  " + payer.email.toUpperCase() + " ",
        status: "paid",
        billing_reason: "subscription_create",
        subtotal_amount: 10000,
        net_amount: 7200,
        discount_amount: 2800,
        total_amount: 7200,
        currency: "usd",
        created_at: new Date(paid - 60_000).toISOString(),
        modified_at: new Date(paid).toISOString(),
      };
      const response = await receive(
        new Request("https://nlb.test/api/webhooks/polar", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "webhook-id": crypto.randomUUID(),
            "webhook-timestamp": "1700000000",
            "webhook-signature": "v1,dummy",
          },
          body: JSON.stringify({ type: "order.paid", data }),
        }),
      );
      expect(response.status).toBe(200);
      const rows = await getDb().all(
        sql`select buyer_user_id,paid_at,matures_at from affiliate_conversions where attribution_id=${quote.id}`,
      );
      expect(rows).toEqual(sameOwner ? [{ buyer_user_id: buyer.id, paid_at: paid, matures_at: paid + 30 * 86400000 }] : []);
    },
  );

  it("carries explicit no-cookie codes and campaigns without persisting or treating invalid codes as offers", () => {
    expect(referralSelection("?ref=TEST-99&ref_manual=1&utm_campaign=spring")).toEqual({ referralCode: "test-99", campaign: "spring" });
    expect(referralSelection("?ref=bad!&coupon=approved")).toEqual({ campaign: "approved" });
    expect(referralSelection("?foo=bar")).toEqual({});
  });

  it("refuses a checkout link if Polar reports a different charge", () => {
    const offer = { priceMinor: 999, discountId: "d", buyerPays: 700, attributionId: "q", buyerUserId: "u" };
    expect(() =>
      verifyPolarOffer(offer, { amount: 999, currency: "usd", discountAmount: 300, discountId: "d", netAmount: 699 }),
    ).toThrow("price changed");
  });
});
