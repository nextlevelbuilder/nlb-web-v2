import { sql } from "drizzle-orm";
import { z } from "zod";
import type { AppDb } from "@/lib/db";
import { TIERS, sharingPrice } from "./sharing-math";
import { ReferralError, referralInvalid, referralNotFound } from "./referral-errors";

const rate = z.number().int().min(0).max(10000);
const id = z.string().min(1).max(180);
const windowFields = { start: z.number().int().nonnegative(), end: z.number().int().positive() };
export const policySchema = z
  .object({
    tiers: z
      .array(z.object({ level: id, thresholdMinor: z.number().int().nonnegative(), c: rate }))
      .min(1)
      .max(24),
    members: z
      .array(z.object({ affiliateId: id, ...windowFields, c: rate.nullable(), d: rate.nullable(), manual: z.string().nullable() }))
      .max(500),
    mappings: z
      .array(
        z.object({ campaign: id, affiliateId: id, ...windowFields, c: rate.nullable(), replace: z.boolean(), priority: z.number().int() }),
      )
      .max(500),
    products: z
      .array(
        z.object({
          productId: id,
          currency: z.enum(["usd", "vnd"]),
          excluded: z.boolean(),
          priceMinor: z.number().int().positive(),
          minimum: z.number().int().nonnegative(),
          costMinor: z.number().int().nonnegative(),
          cap: rate,
        }),
      )
      .max(500),
    invitations: z.array(id).max(500),
    fx: z.object({ vndPerUsd: z.number().int().positive(), effectiveAt: z.number().int().positive(), source: id }).nullable(),
  })
  .strict();
export type Policy = z.infer<typeof policySchema>;
export type Published = { version: number; settings: Policy };
export async function policy(db: AppDb): Promise<Published> {
  const row = await db.get<{ version: number; settings: string }>(
    sql`select version,settings from affiliate_sharing_policy order by version desc limit 1`,
  );
  return row
    ? { version: row.version, settings: policySchema.parse(JSON.parse(row.settings)) }
    : { version: 0, settings: { tiers: TIERS, members: [], products: [], mappings: [], invitations: [], fx: null } };
}

export function validatePolicy(p: Policy) {
  if (
    p.tiers[0].thresholdMinor !== 0 ||
    new Set(p.tiers.map((t) => t.level)).size !== p.tiers.length ||
    p.tiers.some((t, i) => i > 0 && t.thresholdMinor <= p.tiers[i - 1].thresholdMinor)
  )
    throw referralInvalid("Use unique tiers in ascending order from zero");
  const overlap = (a: { start: number; end: number }, b: { start: number; end: number }) => a.start < b.end && b.start < a.end;
  if (
    [...p.members, ...p.mappings].some((x) => x.end <= x.start) ||
    p.members.some(
      (a, i) =>
        (a.manual !== null && !p.tiers.some((t) => t.level === a.manual)) ||
        p.members.slice(i + 1).some((b) => a.affiliateId === b.affiliateId && overlap(a, b)),
    ) ||
    p.mappings.some((a, i) => p.mappings.slice(i + 1).some((b) => a.campaign === b.campaign && a.priority === b.priority && overlap(a, b)))
  )
    throw referralInvalid("Invalid or overlapping effective windows or unknown manual tier");
  if (new Set(p.products.map((p) => JSON.stringify([p.productId, p.currency]))).size !== p.products.length)
    throw referralInvalid("Duplicate product");
  const maxC = Math.max(...p.tiers.map((t) => t.c), ...p.members.map((m) => m.c ?? 0), ...p.mappings.map((m) => m.c ?? 0));
  const maxD = Math.max(2000, ...p.members.map((m) => m.d ?? 0));
  for (const product of p.products) if (!product.excluded) checkPrice(product.priceMinor, maxC, maxD, product);
}

export function checkPrice(price: number, c: number, d: number, product?: Policy["products"][number]) {
  const worst = sharingPrice(price, c, d, 10000);
  const min = Math.max(product?.minimum ?? 1, product?.costMinor ?? 0, 1);
  if (worst.merchantNet < min || BigInt(worst.discount) * BigInt(10000) > BigInt(price) * BigInt(product?.cap ?? 10000))
    throw new ReferralError(422, "over_budget", "Discount exceeds the cap or leaves less than " + min + " minor units");
}

export async function getSharing(db: AppDb, affiliateId: string, published?: Published, now = Date.now()) {
  const { settings } = published ?? (await policy(db));
  const [listed,earned, history, shares, links] = await Promise.all([
    db.get(sql`select 1 from affiliate_leaderboard_consent where affiliate_id=${affiliateId}`),
    db.get<{ amount: number }>(
      sql`select coalesce(sum(net_minor-refunded_net_minor),0) amount from affiliate_conversions where affiliate_id=${affiliateId} and status='available' and substr(attribution_id,1,3)='v2:'`,
    ),
    db.all<{ level: string; threshold: number; createdAt: number }>(
      sql`select level,threshold_minor as threshold,created_at as createdAt from affiliate_tier_history where affiliate_id=${affiliateId} order by threshold_minor desc`,
    ),
    db.all<{ linkId: string; s: number | null; version: number }>(
      sql`select link_id as linkId,s,version from affiliate_shares where affiliate_id=${affiliateId}`,
    ),
    db.all<{ id: string }>(sql`select id from affiliate_links where affiliate_id=${affiliateId}`),
  ]);
  const revenueMinor = earned?.amount ?? 0;
  const high = Math.max(revenueMinor, history[0]?.threshold ?? 0);
  const tier = settings.tiers.filter((t) => t.thresholdMinor <= high).at(-1)!;
  const member = settings.members.find((m) => m.affiliateId === affiliateId && m.start <= now && now < m.end);
  const manual = settings.tiers.find((t) => t.level === member?.manual);
  const account = shares.find((x) => !x.linkId);
  return {
    level: manual?.level ?? tier.level,
    listed:Boolean(listed),
    autoLevel: tier.level,
    history,
    revenueMinor,
    nextThresholdMinor: settings.tiers.find((t) => t.thresholdMinor > high)?.thresholdMinor ?? null,
    c: member?.c ?? manual?.c ?? tier.c,
    d: member?.d ?? 2000,
    s: account?.s ?? 0,
    version: account?.version ?? 0,
    source: member?.c != null ? "personal" : manual ? "manual" : "automatic",
    links: links.map((l) => shares.find((x) => x.linkId === l.id) ?? { linkId: l.id, s: null, version: 0 }),
  };
}

export const splitSchema = z.object({ linkId: id.optional(), s: rate.nullable(), version: z.number().int().nonnegative() }).strict();
export async function changeSplit(db: AppDb, affiliateId: string, input: z.infer<typeof splitSchema>) {
  const { linkId = "", s, version } = splitSchema.parse(input);
  if (linkId && !(await db.get(sql`select 1 from affiliate_links where id=${linkId} and affiliate_id=${affiliateId}`)))
    throw referralNotFound("Link");
  const row = await db.get(sql`insert into affiliate_shares(affiliate_id,link_id,s,version,updated_at)
 select ${affiliateId},${linkId},${s},${version + 1},${Date.now()} where ${version}=0 or exists(select 1 from affiliate_shares where affiliate_id=${affiliateId} and link_id=${linkId} and version=${version})
 on conflict(affiliate_id,link_id) do update set s=excluded.s,version=excluded.version,updated_at=excluded.updated_at where affiliate_shares.version=${version} returning version`);
  if (!row) throw new ReferralError(409, "conflict", "Split changed. Reload and try again.");
  return getSharing(db, affiliateId);
}
