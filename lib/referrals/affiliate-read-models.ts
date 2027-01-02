import {leaderboard} from "./sharing-reports";
import {policy,getSharing} from "./sharing";
import {isReferralV2Enabled} from "./referral-env";
/**
 * Read models shared by REST, MCP and the account page. Member views never include another person's
 * identity: a conversion is shown by date, plan and amounts, never by buyer name or email.
 */
import { and, desc, eq, sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db";
import { affiliateConversions, affiliatePayoutItems, affiliatePayoutBatches, affiliatePayoutMethods, commissionLedger, affiliateLinks } from "@/lib/db/schema";
import { tierForProductId } from "@/lib/membership/tiers";
import { affiliateBalances, affiliateBalancesMany, bucketBalanceSql, LEDGER_BUCKETS, type LedgerBalances } from "./commission-ledger";
import { affiliateStanding, affiliateStandings, listAffiliates, type AffiliateRow } from "./affiliates";
import { clickCounts, listLinks, type AffiliateLinkRow } from "./affiliate-links";
import { activePayoutMethod, payoutMethodView } from "./affiliate-payouts";
import { maxCommissionBps } from "./program-math";
import { getActiveRules } from "./program-rules";
import type { AffiliateConversionStatus, AffiliateStatus, ProgramRules } from "./types";

export function programView(version: number, rules: ProgramRules) {
  return {
    rulesVersion: version,
    currency: rules.currency,
    levels: rules.levels,
    eligiblePlans: rules.eligiblePlans,
    attributionWindowDays: rules.attributionWindowDays,
    holdDays: rules.holdDays,
    payoutThresholdMinor: rules.payoutThresholdMinor,
    payoutFees: { paypalServiceFeeBps: rules.paypalServiceFeeBps, bankVnServiceFeeBps: rules.bankVnServiceFeeBps },
    termsVersion: rules.termsVersion,
    invariant: "discountBps*10000 + (10000-discountBps)*commissionBps <= budgetBps*10000",
  };
}

export async function getProgram(db: AppDb) {
  const { version, rules } = await getActiveRules(db);
  const program=programView(version,rules);
  if(!isReferralV2Enabled())return program;
  const {settings,version:sharingVersion}=await policy(db);
  return {...program,sharing:{leaderboard:await leaderboard(db),version:sharingVersion,tiers:settings.tiers,defaultDiscountBps:2000,products:"all",excluded:settings.products.filter(p=>p.excluded).map(p=>p.productId),repeatPurchases:true,renewals:false}};
}

export function linkView(link: AffiliateLinkRow, origin: string, budgetBps: number, clicks: number, conversions: number) {
  const url = new URL(`/r/${link.code}`, origin);
  return {
    id: link.id,
    code: link.code,
    url: url.toString(),
    label: link.label,
    discountBps: link.discountBps,
    /** Commission new checkouts get under today's budget (the discount is clamped to the budget). */
    commissionBps: maxCommissionBps(Math.min(link.discountBps, budgetBps), budgetBps),
    destinationPath: link.destinationPath,
    utmCampaign: link.utmCampaign,
    status: link.status,
    version: link.version,
    clicks,
    conversions,
    createdAt: link.createdAt.toISOString(),
    updatedAt: link.updatedAt.toISOString(),
  };
}

async function conversionsPerLink(db: AppDb, affiliateId: string): Promise<Map<string, number>> {
  const rows = await db
    .select({ linkId: sql<string>`a.link_id`, count: sql<number>`count(*)` })
    .from(sql`${affiliateConversions} c join affiliate_attributions a on a.id = c.attribution_id`)
    .where(sql`c.affiliate_id = ${affiliateId} and c.status != 'reversed'`)
    .groupBy(sql`a.link_id`);
  const counts=new Map(rows.map((row) => [row.linkId, Number(row.count)]));
  const shared=await db.all<{linkId:string,total:number}>(sql`select json_extract(q.snapshot,'$.linkId') linkId,count(*) total from affiliate_conversions c join affiliate_quotes q on q.id=c.attribution_id where c.affiliate_id=${affiliateId} and c.status!='reversed' group by linkId`);
  for(const row of shared) if(row.linkId)counts.set(row.linkId,(counts.get(row.linkId)??0)+row.total);
  return counts;
}

export async function listLinkViews(db: AppDb, affiliate: AffiliateRow, origin: string, now = new Date()) {
  const [links, standing] = await Promise.all([listLinks(db, affiliate.id), affiliateStanding(db, affiliate, now)]);
  const [clicks, conversions] = await Promise.all([clickCounts(db, links.map((link) => link.id)), conversionsPerLink(db, affiliate.id)]);
  const sharing=isReferralV2Enabled()?await getSharing(db,affiliate.id):null;
  return links.map((link) => ({...linkView(link, origin, standing.budgetBps, clicks.get(link.id) ?? 0, conversions.get(link.id) ?? 0),
    ...(sharing?{sharing:{c:sharing.c,d:sharing.d,s:sharing.links.find(l=>l.linkId===link.id)?.s??sharing.s}}:{})}));
}

export function getLinkView(db: AppDb, affiliate: AffiliateRow, link: AffiliateLinkRow, origin: string, now = new Date()) {
  return affiliateStanding(db, affiliate, now).then((standing) => linkView(link, origin, standing.budgetBps, 0, 0));
}

export async function affiliateSummary(db: AppDb, affiliate: AffiliateRow, now = new Date()) {
  const [standing, balances, method] = await Promise.all([
    affiliateStanding(db, affiliate, now),
    affiliateBalances(db, affiliate.id),
    activePayoutMethod(db, affiliate.id),
  ]);
  return {
    ...(isReferralV2Enabled()?{sharing:await getSharing(db,affiliate.id)}:{}),
    affiliateId: affiliate.id,
    status: affiliate.status,
    termsVersion: affiliate.termsVersion,
    joinedAt: affiliate.createdAt.toISOString(),
    level: standing.level.key,
    qualifyingCustomers: standing.customers,
    nextLevel: standing.next ? { key: standing.next.level.key, customersNeeded: standing.next.customersNeeded } : null,
    incentiveBasis: standing.basis,
    budgetBps: standing.budgetBps,
    balances: balancesView(balances),
    payoutMethod: payoutMethodView(method),
  };
}

export function balancesView(balances: LedgerBalances) {
  return Object.fromEntries(LEDGER_BUCKETS.map((bucket) => [`${bucket}Minor`, balances[bucket]])) as Record<`${keyof LedgerBalances}Minor`, number>;
}

export async function listConversions(db: AppDb, affiliateId: string, limit = 50) {
  const rows = await db
    .select()
    .from(affiliateConversions)
    .where(eq(affiliateConversions.affiliateId, affiliateId))
    .orderBy(desc(affiliateConversions.paidAt))
    .limit(limit);
  return rows.map((row) => ({
    id: row.id,
    plan: tierForProductId(row.polarProductId),
    currency: row.currency,
    netMinor: row.netMinor,
    discountMinor: row.discountMinor,
    commissionBps: row.commissionBps,
    commissionMinor: row.commissionMinor,
    refundedNetMinor: row.refundedNetMinor,
    status: row.status,
    paidAt: row.paidAt.toISOString(),
    maturesAt: row.maturesAt.toISOString(),
  }));
}

/**
 * Member view of the affiliate's ledger. Entries written by an operator (holds, adjustments) carry the
 * operator's free-text reason, which is internal: members get `reason: null` for those. System reasons
 * (for example `refund`) are kept. The shape is the same for every entry.
 */
export async function listLedger(db: AppDb, affiliateId: string, limit = 100) {
  const rows = await db
    .select()
    .from(commissionLedger)
    .where(eq(commissionLedger.affiliateId, affiliateId))
    .orderBy(desc(commissionLedger.createdAt))
    .limit(limit);
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    from: row.fromBucket,
    to: row.toBucket,
    amountMinor: row.amountMinor,
    currency: row.currency,
    conversionId: row.conversionId,
    payoutItemId: row.payoutItemId,
    reason: row.actorUserId ? null : row.reason,
    createdAt: row.createdAt.toISOString(),
  }));
}

export async function listAffiliatePayouts(db: AppDb, affiliateId: string) {
  const rows = await db
    .select({ item: affiliatePayoutItems, period: affiliatePayoutBatches.period, batchStatus: affiliatePayoutBatches.status })
    .from(affiliatePayoutItems)
    .innerJoin(affiliatePayoutBatches, eq(affiliatePayoutBatches.id, affiliatePayoutItems.batchId))
    .where(eq(affiliatePayoutItems.affiliateId, affiliateId))
    .orderBy(desc(affiliatePayoutBatches.period));
  return rows.map(({ item, period, batchStatus }) => payoutItemView(item, period, batchStatus));
}

export function payoutItemView(item: typeof affiliatePayoutItems.$inferSelect, period?: string, batchStatus?: string) {
  return {
    id: item.id,
    batchId: item.batchId,
    period,
    batchStatus,
    affiliateId: item.affiliateId,
    methodType: item.methodType,
    grossMinor: item.grossMinor,
    serviceFeeMinor: item.serviceFeeMinor,
    withholdingMinor: item.withholdingMinor,
    serviceFeeBps: item.serviceFeeBps,
    withholdingBps: item.withholdingBps,
    netMinor: item.netMinor,
    status: item.status,
    payoutCurrency: item.payoutCurrency,
    fxRate: item.fxRate,
    payoutAmountMinor: item.payoutAmountMinor,
    providerFeeMinor: item.providerFeeMinor,
    externalReference: item.externalReference,
    paidAt: item.paidAt?.toISOString() ?? null,
  };
}

/**
 * Ledger-to-provider reconciliation: per conversion, the provider order amounts next to the ledger
 * (accrued, reversed and where the rest sits), plus program-wide checks that must all hold:
 * - every conversion's ledger accrual equals its commission;
 * - reversals never exceed the commission;
 * - the `paid` bucket equals the sum of payout items recorded as paid;
 * - the `payout_locked` bucket equals the sum of pending payout items;
 * - no affiliate has a negative `pending`, `held` or `payout_locked` bucket (`available` may be
 *   negative: a refund after payout is recovered from future earnings);
 * - no conversion that left `pending` (matured, held or reversed) still has money in `pending`.
 */
export async function reconciliationReport(db: AppDb, input: { since?: Date; until?: Date } = {}) {
  const conditions = [
    input.since ? sql`${affiliateConversions.paidAt} >= ${input.since.getTime()}` : undefined,
    input.until ? sql`${affiliateConversions.paidAt} < ${input.until.getTime()}` : undefined,
  ].filter(Boolean);
  const conversions = await db
    .select({
      conversion: affiliateConversions,
      accrued: sql<number>`coalesce((select sum(amount_minor) from commission_ledger l where l.conversion_id = affiliate_conversions.id and l.kind = 'accrual'), 0)`,
      reversed: sql<number>`coalesce((select sum(amount_minor) from commission_ledger l where l.conversion_id = affiliate_conversions.id and l.kind = 'reversal'), 0)`,
    })
    .from(affiliateConversions)
    .where(conditions.length ? and(...(conditions as ReturnType<typeof sql>[])) : undefined)
    .orderBy(desc(affiliateConversions.paidAt))
    .limit(1000);

  const lines = conversions.map(({ conversion, accrued, reversed }) => {
    const issues: string[] = [];
    if (Number(accrued) !== conversion.commissionMinor) issues.push("accrual_mismatch");
    if (Number(reversed) > conversion.commissionMinor) issues.push("over_reversed");
    if (conversion.status === "held") issues.push(`held:${conversion.holdReason ?? "review"}`);
    return {
      conversionId: conversion.id,
      affiliateId: conversion.affiliateId,
      polarOrderId: conversion.polarOrderId,
      currency: conversion.currency,
      subtotalMinor: conversion.subtotalMinor,
      discountMinor: conversion.discountMinor,
      netMinor: conversion.netMinor,
      taxMinor: conversion.taxMinor,
      refundedNetMinor: conversion.refundedNetMinor,
      commissionMinor: conversion.commissionMinor,
      accruedMinor: Number(accrued),
      reversedMinor: Number(reversed),
      status: conversion.status,
      issues,
    };
  });

  const bucketRows = await db
    .select({ bucket: sql<string>`bucket`, total: sql<number>`sum(delta)` })
    .from(
      sql`(select to_bucket as bucket, amount_minor as delta from commission_ledger where to_bucket is not null
          union all select from_bucket as bucket, -amount_minor as delta from commission_ledger where from_bucket is not null)`
    )
    .groupBy(sql`bucket`);
  const buckets = Object.fromEntries(LEDGER_BUCKETS.map((bucket) => [bucket, 0])) as Record<string, number>;
  for (const row of bucketRows) buckets[row.bucket] = Number(row.total) || 0;
  const [items] = await db
    .select({
      paid: sql<number>`coalesce(sum(case when status = 'paid' then gross_minor end), 0)`,
      locked: sql<number>`coalesce(sum(case when status = 'pending' then gross_minor end), 0)`,
    })
    .from(affiliatePayoutItems);
  const negativeRows = await db
    .select({ affiliateId: sql<string>`affiliate_id`, bucket: sql<string>`bucket`, total: sql<number>`sum(delta)` })
    .from(
      sql`(select affiliate_id, to_bucket as bucket, amount_minor as delta from commission_ledger where to_bucket in ('pending', 'held', 'payout_locked')
          union all select affiliate_id, from_bucket as bucket, -amount_minor as delta from commission_ledger where from_bucket in ('pending', 'held', 'payout_locked'))`
    )
    .groupBy(sql`affiliate_id`, sql`bucket`)
    .having(sql`sum(delta) < 0`)
    .limit(1000);
  const negativeBuckets = negativeRows.map((row) => ({ affiliateId: row.affiliateId, bucket: row.bucket, balanceMinor: Number(row.total) }));
  const pendingBalance = bucketBalanceSql("conversion", sql`${affiliateConversions.id}`, "pending");
  const strandedRows = await db
    .select({ conversionId: affiliateConversions.id, affiliateId: affiliateConversions.affiliateId, status: affiliateConversions.status, pending: sql<number>`${pendingBalance}` })
    .from(affiliateConversions)
    .where(and(sql`${affiliateConversions.status} != 'pending'`, sql`${pendingBalance} != 0`))
    .limit(1000);
  const strandedPending = strandedRows.map((row) => ({ conversionId: row.conversionId, affiliateId: row.affiliateId, status: row.status, pendingMinor: Number(row.pending) }));
  const checks = {
    paidMatchesItems: buckets.paid === Number(items?.paid ?? 0),
    lockedMatchesItems: buckets.payout_locked === Number(items?.locked ?? 0),
    conversionsBalanced: lines.every((line) => !line.issues.some((issue) => issue === "accrual_mismatch" || issue === "over_reversed")),
    bucketsNonNegative: negativeBuckets.length === 0,
    noPendingAfterTransition: strandedPending.length === 0,
  };
  return {
    generatedAt: new Date().toISOString(),
    buckets,
    payoutItems: { paidMinor: Number(items?.paid ?? 0), lockedMinor: Number(items?.locked ?? 0) },
    checks,
    negativeBuckets,
    strandedPending,
    conversions: lines,
  };
}

/** Link owned by the affiliate, for member routes. */
export async function findOwnLink(db: AppDb, affiliateId: string, linkId: string): Promise<AffiliateLinkRow | null> {
  const [row] = await db.select().from(affiliateLinks).where(and(eq(affiliateLinks.id, linkId), eq(affiliateLinks.affiliateId, affiliateId))).limit(1);
  return row ?? null;
}

/**
 * Operator view of affiliate accounts with level, budget and balances. Account ids only, no names or
 * emails. Standing and balances come from grouped queries, not two or three queries per affiliate.
 */
export async function listAffiliatesForOperators(db: AppDb, input: { status?: AffiliateStatus; limit?: number } = {}, now = new Date()) {
  const [rows, active] = await Promise.all([listAffiliates(db, input), getActiveRules(db)]);
  const [standings, balances] = await Promise.all([affiliateStandings(db, rows, now, active), affiliateBalancesMany(db, rows.map((row) => row.id))]);
  return rows.map((affiliate) => {
    const standing = standings.get(affiliate.id)!;
    return {
      affiliateId: affiliate.id,
      userId: affiliate.userId,
      status: affiliate.status,
      suspendedReason: affiliate.suspendedReason,
      termsVersion: affiliate.termsVersion,
      joinedAt: affiliate.createdAt.toISOString(),
      level: standing.level.key,
      qualifyingCustomers: standing.customers,
      incentiveBasis: standing.basis,
      budgetBps: standing.budgetBps,
      balances: balancesView(balances.get(affiliate.id)!),
    };
  });
}

export function operatorAffiliateView(affiliate: AffiliateRow) {
  return {
    affiliateId: affiliate.id,
    userId: affiliate.userId,
    status: affiliate.status,
    suspendedReason: affiliate.suspendedReason,
    updatedAt: affiliate.updatedAt.toISOString(),
  };
}

/** Operator view of one conversion (review, hold and release). Includes the buyer account id for fraud review. */
export function operatorConversionView(row: typeof affiliateConversions.$inferSelect) {
  return {
    id: row.id,
    affiliateId: row.affiliateId,
    buyerUserId: row.buyerUserId,
    polarOrderId: row.polarOrderId,
    plan: tierForProductId(row.polarProductId),
    currency: row.currency,
    netMinor: row.netMinor,
    discountMinor: row.discountMinor,
    commissionBps: row.commissionBps,
    commissionMinor: row.commissionMinor,
    refundedNetMinor: row.refundedNetMinor,
    status: row.status,
    holdReason: row.holdReason,
    paidAt: row.paidAt.toISOString(),
    maturesAt: row.maturesAt.toISOString(),
  };
}

export async function listConversionsForOperators(db: AppDb, input: { status?: AffiliateConversionStatus; limit?: number } = {}) {
  const rows = await db
    .select()
    .from(affiliateConversions)
    .where(input.status ? eq(affiliateConversions.status, input.status) : undefined)
    .orderBy(desc(affiliateConversions.paidAt))
    .limit(input.limit ?? 50);
  return rows.map(operatorConversionView);
}

export function payoutBatchView(batch: typeof affiliatePayoutBatches.$inferSelect) {
  return {
    id: batch.id,
    period: batch.period,
    currency: batch.currency,
    status: batch.status,
    rulesVersion: batch.rulesVersion,
    thresholdMinor: batch.thresholdMinor,
    createdBy: batch.createdBy,
    approvedBy: batch.approvedBy,
    approvedAt: batch.approvedAt?.toISOString() ?? null,
    cancelledAt: batch.cancelledAt?.toISOString() ?? null,
    createdAt: batch.createdAt.toISOString(),
  };
}

/** A batch with its items. Payout details stay sealed; only the method type is shown. */
export function payoutBatchDetailView(batch: typeof affiliatePayoutBatches.$inferSelect, items: Array<typeof affiliatePayoutItems.$inferSelect>) {
  const totals = items.reduce(
    (sum, item) => ({ grossMinor: sum.grossMinor + item.grossMinor, netMinor: sum.netMinor + item.netMinor }),
    { grossMinor: 0, netMinor: 0 }
  );
  return { ...payoutBatchView(batch), totals: { items: items.length, ...totals }, items: items.map((item) => payoutItemView(item, batch.period, batch.status)) };
}

/** A payout item and the payout method it was locked with (also when that method was replaced since). */
export async function findPayoutItemWithMethod(db: AppDb, itemId: string) {
  const [row] = await db
    .select({ item: affiliatePayoutItems, method: affiliatePayoutMethods })
    .from(affiliatePayoutItems)
    .innerJoin(affiliatePayoutMethods, eq(affiliatePayoutMethods.id, affiliatePayoutItems.payoutMethodId))
    .where(eq(affiliatePayoutItems.id, itemId))
    .limit(1);
  return row ?? null;
}
