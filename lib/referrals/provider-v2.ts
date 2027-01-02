import type { AppDb } from "@/lib/db";
import { isReferralV2Enabled } from "./referral-env";
import { ratio } from "./sharing-math";
import { ReferralError } from "./referral-errors";

export { referralFields } from "./checkout-fields";

type Selection = { campaign?: string; referralCode?: string; quoteId?: string; withoutReferral?: boolean };
export type BoundOffer = {
  attributionId: string;
  discountId: string | null;
  buyerUserId: string;
  priceMinor: number;
  buyerPays: number;
};

export function polarOfferMetadata(offer: BoundOffer) {
  return { nlb_aff_attr: offer.attributionId, nlb_aff_quote: offer.attributionId, nlb_user_id: offer.buyerUserId };
}

/** Never send a buyer to a checkout whose actual pre-tax charge differs from their accepted quote. */
export function verifyPolarOffer(
  offer: BoundOffer,
  checkout: {
    amount: number;
    currency: string;
    discountId: string | null;
    discountAmount: number;
    netAmount: number;
  },
) {
  if (
    checkout.amount !== offer.priceMinor ||
    checkout.currency.toLowerCase() !== "usd" ||
    checkout.discountId !== offer.discountId ||
    checkout.discountAmount !== offer.priceMinor - offer.buyerPays ||
    checkout.netAmount !== offer.buyerPays
  ) {
    throw new ReferralError(409, "conflict", "Checkout price changed. Request a new quote.");
  }
}

type Decision = { response: Response; offer?: never } | { response?: never; offer: BoundOffer | null };

function unavailable(): Decision {
  return {
    response: Response.json(
      { code: "quote_unavailable", error: "The referral offer is unavailable. Retry or choose regular checkout." },
      { status: 409 },
    ),
  };
}

/** A competing Live member offer may be percentage-based. Label this comparison as an estimate. */
async function estimateMemberPrice(id: string, price: number): Promise<number | null> {
  try {
    const { polar } = await import("@/lib/polar");
    const discount = await polar.discounts.get({ id });
    if (discount.startsAt && discount.startsAt.getTime() > Date.now()) return null;
    if (discount.endsAt && discount.endsAt.getTime() <= Date.now()) return null;
    if (discount.maxRedemptions != null && discount.redemptionsCount >= discount.maxRedemptions) return null;
    if ("basisPoints" in discount) return Math.max(0, price - ratio(price, discount.basisPoints, 10000));
    if (discount.currency.toLowerCase() === "usd") return Math.max(0, price - discount.amount);
  } catch {
    // The buyer can always inspect the member price on Polar before paying.
  }
  return null;
}

/** A buyer must explicitly accept a fresh server quote before any checkout or bank order is created. */
export async function prepareReferralOffer(
  db: AppDb,
  request: Request,
  buyerUserId: string,
  productId: string,
  selection: Selection,
  options: { cartKey?: string; amountVnd?: number; memberDiscountId?: string | null } = {},
): Promise<Decision> {
  const { quoteId, referralCode, withoutReferral, campaign } = selection;
  if (withoutReferral) return { offer: null };
  if (!isReferralV2Enabled()) return quoteId ? unavailable() : { offer: null };
  const bank = options.amountVnd !== undefined;

  try {
    const { bindDiscount, createReferralQuote, hasReferralSource } = await import("./quote-v2");
    if (!quoteId && !campaign && !referralCode && !(await hasReferralSource(db, request, buyerUserId))) return { offer: null };
    let priceMinor = options.amountVnd;
    if (priceMinor === undefined) {
      const { polar } = await import("@/lib/polar");
      const product = await polar.products.get({ id: productId });
      const prices = product.prices.filter((price) => !price.isArchived);
      const price = prices[0];
      if (
        product.isArchived ||
        prices.length !== 1 ||
        price.amountType !== "fixed" ||
        price.priceCurrency.toLowerCase() !== "usd"
      )
        return unavailable();
      priceMinor = price.priceAmount;
    }
    if (!Number.isSafeInteger(priceMinor) || priceMinor <= 0) return unavailable();
    const currency = bank ? "vnd" : "usd";
    const quote = await createReferralQuote(db, {
      request,
      buyerUserId,
      productId,
      provider: bank ? "sepay" : "polar",
      currency,
      priceMinor,
      referralCode,
      quoteId,
      campaign,
      cartKey: options.cartKey,
    });
    if (!quote) return quoteId ? unavailable() : { offer: null };
    if (!quote.confirmed || quote.id !== quoteId) {
      // Only buyer-safe fields, never the affiliate's rate, earnings, or identity.
      const preview = {
        id: quote.id,
        currency,
        priceMinor,
        baseDiscount: quote.baseDiscount,
        shared: quote.shared,
        buyerPays: quote.buyerPays,
        memberDiscount: Boolean(options.memberDiscountId),
        memberPriceEstimate: options.memberDiscountId ? await estimateMemberPrice(options.memberDiscountId, priceMinor) : null,
      };
      return {
        response: Response.json(
          { code: "quote_confirmation_required", quote: preview },
          { status: 409, headers: { "Cache-Control": "no-store" } },
        ),
      };
    }

    let discountId: string | null = null;
    if (!bank && quote.discount > 0) {
      const { polar } = await import("@/lib/polar");
      const discount = await polar.discounts.create({
        type: "fixed",
        duration: "once",
        name: "NLB referral",
        amount: quote.discount,
        currency: "usd",
        products: [productId],
        maxRedemptions: 1,
        endsAt: new Date(Date.now() + 60 * 60_000),
        metadata: { nlb_aff_quote: quote.id },
      });
      discountId = discount.id;
      await bindDiscount(db, quote.id, discountId);
    }
    return { offer: { attributionId: quote.id, discountId, priceMinor, buyerUserId, buyerPays: quote.buyerPays } };
  } catch (error) {
    console.warn("Referral price unavailable", { code: error instanceof ReferralError ? error.code : "quote_unavailable" });
    return unavailable();
  }
}
