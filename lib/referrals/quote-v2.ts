import { affiliateQuotes } from "@/lib/db/affiliate-schema";
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db";
import type { SepayOrder } from "@/lib/payments/sepay-orders";
import { affiliateConversions } from "@/lib/db/schema";
import { isReferralV2Enabled, getReferralBinding, optedOutOfTracking } from "./referral-env";
import { ReferralError } from "./referral-errors";
import { policy, getSharing, checkPrice } from "./sharing";
import { ratio, sharingPrice } from "./sharing-math";
import { qualifiesForSharing, assertEligibleUser, findAffiliateById } from "./affiliates";
import { findActiveLinkByCode } from "./affiliate-links";
import { deviceHashFor, readVisitorId } from "./risk-signals";
import { touches } from "./touches";
import { getActiveRules } from "./program-rules";
import { evaluateConversionRisk, riskHoldReason } from "./fraud-heuristics";
import type { PolarOrderForReferral } from "./affiliate-conversions";

type QuoteInput = {
  request: Request;
  buyerUserId: string;
  productId: string;
  provider: "polar" | "sepay";
  currency: "usd" | "vnd";
  priceMinor: number;
  cartKey?: string;
  referralCode?: string;
  quoteId?: string;
  campaign?: string;
};
type Quote = Omit<QuoteInput, "request" | "referralCode" | "quoteId" | "campaign"> &
  ReturnType<typeof sharingPrice> & {
    affiliateId: string;
    linkId: string | null;
    linkVersion: number;
    touchId?:string|null;
    mapping: string | null;
    level: string;
    c: number;
    d: number;
    s: number;
    policyVersion: number;
    deviceHash: string | null;
  };
type Binding = {
  id: string;
  snapshot: string;
  confirmed_at: number;
  discount_id: string | null;
  order_id: string | null;
  settled_at: number | null;
  fx_id: string | null;
  review: string | null;
};
const loadQuote = (db: AppDb, id: string) =>
  db.get<Binding>(sql`select * from affiliate_quotes where id=${id} and confirmed_at is not null`);

export async function hasReferralSource(db: AppDb, request: Request, buyerUserId: string) {
  return (await touches(db, request, buyerUserId, Date.now())).length > 0;
}

export async function createReferralQuote(db: AppDb, input: QuoteInput) {
  if (!isReferralV2Enabled() || getReferralBinding("AFFILIATE_NEW_QUOTES_DISABLED") === "true") return null;
  const { request, buyerUserId, productId, provider, currency, priceMinor } = input;
  const now = Date.now();
  const published = await policy(db);
  const product = published.settings.products.find((p) => p.productId === productId && p.currency === currency);
  if (product?.excluded) return null;
  const candidates: {
    affiliateId: string;
    linkId: string | null;
    linkVersion: number;
    touchId?:string|null;
    mapping: string | null;
    rate: number | null;
    expires: number;
  }[] = [];
  const matches = published.settings.mappings
    .filter((m) => m.campaign === input.campaign && m.start <= now && now < m.end)
    .sort((a, b) => b.priority - a.priority);
  const mapped = (replace: boolean) =>
    matches
      .filter((m) => m.replace === replace)
      .map((m) => ({ affiliateId: m.affiliateId, linkId: null, linkVersion: 0, mapping: m.campaign, rate: m.c, expires: m.end }));
  candidates.push(...mapped(true));
  const codes = await touches(db, request, buyerUserId, now);
  if (input.referralCode) codes.unshift({ code: input.referralCode, expires: now + 86400000 });
  for (const candidate of codes) {
    const link = await findActiveLinkByCode(db, candidate.code);
    if (link)
      candidates.push({
        affiliateId: link.affiliateId,
        linkId: link.id,
        linkVersion: link.version,
        mapping: null,
        rate: null,
        touchId:candidate.touchId,
        expires: candidate.expires,
      });
  }
  candidates.push(...mapped(false));
  for (const source of candidates) {
    const { affiliateId, linkId, linkVersion, mapping } = source;
    const owner = await findAffiliateById(db, affiliateId);
    if (!owner || owner.termsVersion !== "2026-11-02" || owner.status !== "active" || owner.userId === buyerUserId) continue;
    try {
      await assertEligibleUser(db, owner.userId);
      await assertEligibleUser(db, buyerUserId);
    } catch (e) {
      if (e instanceof ReferralError) continue;
      throw e;
    }
    if (!(await qualifiesForSharing(db, owner.userId, published.settings.invitations))) continue;
    const standing = await getSharing(db, affiliateId, published, now);
    const c = source.rate ?? standing.c,
      d = standing.d,
      s = standing.links.find((l) => l.linkId === linkId)?.s ?? standing.s;
    checkPrice(priceMinor, c, d, product);
    const amounts = sharingPrice(priceMinor, c, d, s);
    const snapshot: Quote = {
      buyerUserId,
      productId,
      cartKey: input.cartKey,
      provider,
      currency,
      priceMinor,
      affiliateId,
      linkId,
      linkVersion,
      mapping,
      touchId:source.touchId??null,
      level: standing.level,
      c,
      d,
      s,
      policyVersion: published.version,
      deviceHash: optedOutOfTracking(request) ? null : await deviceHashFor(readVisitorId(request)),
      ...amounts,
    };
    const serialized = JSON.stringify(snapshot);
    if (input.quoteId) {
      const claimed = await db.get(
        sql`update affiliate_quotes set confirmed_at=${now} where id=${input.quoteId} and buyer_id=${buyerUserId} and snapshot=${serialized} and expires_at>${now} and confirmed_at is null returning id`,
      );
      if (claimed) return { id: input.quoteId, ...amounts, confirmed: true };
    }
    const id = "v2:" + crypto.randomUUID();
    await db.run(
      sql`insert into affiliate_quotes(id,affiliate_id,buyer_id,provider,snapshot,created_at,expires_at) values(${id},${affiliateId},${buyerUserId},${provider},${serialized},${now},${Math.min(now + 900000, source.expires)})`,
    );
    return { id, ...amounts, confirmed: false };
  }
  return null;
}

export async function bindDiscount(db: AppDb, id: string, discountId: string) {
  const bound = await db.get(
    sql`update affiliate_quotes set discount_id=${discountId} where id=${id} and provider='polar' and confirmed_at is not null and discount_id is null and order_id is null returning id`,
  );
  if (!bound) throw new ReferralError(409, "conflict", "Discount already bound");
}

async function accrue(
  db: AppDb,
  binding: Binding,
  q: Quote,
  orderId: string,
  paidAt: number,
  tax: number,
  now: Date,
  fx?: { id: string; vnd_per_usd: number },
) {
  const usd = (amount: number) => (fx ? ratio(amount, 100, fx.vnd_per_usd) : amount);
  const { rules } = await getActiveRules(db);
  const reason = riskHoldReason(
    await evaluateConversionRisk(db, rules, { affiliateId: q.affiliateId, buyerUserId: q.buyerUserId, deviceHash: q.deviceHash, now }),
  );
  const insert = db
    .insert(affiliateConversions)
    .values({
      attributionId: binding.id,
      affiliateId: q.affiliateId,
      buyerUserId: q.buyerUserId,
      polarOrderId: orderId,
      polarProductId: q.productId,
      currency: "usd",
      subtotalMinor: usd(q.priceMinor),
      discountMinor: usd(q.priceMinor) - usd(q.buyerPays),
      netMinor: usd(q.buyerPays),
      taxMinor: tax,
      commissionBps: q.c,
      commissionMinor: usd(q.commission),
      status: reason ? "held" : "pending",
      holdReason: reason,
      paidAt: new Date(paidAt),
      maturesAt: new Date(paidAt + 30 * 86400000),
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing()
    .returning();
  const [rows] = await db.batch([
    insert,
    db
      .update(affiliateQuotes)
      .set({ review: null, fxId: fx?.id ?? null })
      .where(sql`id=${binding.id} and order_id=${orderId} and fx_id is null`),
  ]);
  return rows[0];
}

export async function settlePolarQuote(db: AppDb, id: string, order: PolarOrderForReferral, now: Date) {
  const binding = await loadQuote(db, id);
  if (!binding || !order.id) return null;
  const q: Quote = JSON.parse(binding.snapshot);
  if (
    q.provider !== "polar" ||
    (order.verifiedBuyerId !== undefined && order.verifiedBuyerId !== q.buyerUserId) ||
    order.metadata?.nlb_user_id !== q.buyerUserId ||
    q.productId !== (order.product_id ?? order.product?.id) ||
    q.currency !== order.currency?.toLowerCase() ||
    q.priceMinor !== order.subtotal_amount ||
    q.discount !== order.discount_amount ||
    q.buyerPays !== (order.net_amount ?? q.priceMinor - q.discount) ||
    (order.discount_id ?? null) !== binding.discount_id ||
    (q.discount > 0 && !binding.discount_id)
  ) {
    await db.run(sql`update affiliate_quotes set review='provider_mismatch' where id=${id} and order_id is null`);
    return null;
  }
  const paid = Date.parse(order.paid_at ?? "");
  return accrue(
    db,
    binding,
    q,
    order.id,
    Number.isFinite(paid) && paid >= binding.confirmed_at ? paid : now.getTime(),
    order.tax_amount ?? 0,
    now,
  );
}

export async function syncSepayReferral(db: AppDb, order: SepayOrder, quoteId: string) {
  const binding = await loadQuote(db, quoteId);
  if (!binding || binding.fx_id || order.status !== "paid" || !order.paidAt) return;
  const q: Quote = JSON.parse(binding.snapshot);
  if (
    q.provider !== "sepay" ||
    order.userId !== q.buyerUserId ||
    order.productRef !== q.productId ||
    order.amountVnd !== q.buyerPays ||
    order.receivedAmountVnd !== q.buyerPays
  ) {
    await db.run(sql`update affiliate_quotes set review='provider_mismatch' where id=${quoteId} and order_id is null`);
    return;
  }
  const id = "sepay:" + order.id;
  const paid = order.paidAt.getTime();
  const fx = await db.get<{ id: string; vnd_per_usd: number }>(
    sql`select * from affiliate_fx where effective_at<=${paid} order by effective_at desc limit 1`,
  );
  if (!fx) {
    await db.run(
      sql`update affiliate_quotes set review='missing_fx',order_id=${id},settled_at=${paid} where id=${quoteId} and order_id is null`,
    );
    return;
  }
  if (!binding.order_id || binding.order_id === id) await accrue(db, binding, q, id, paid, 0, new Date(), fx);
}
