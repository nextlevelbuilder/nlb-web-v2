import { sql, eq } from "drizzle-orm";
import { sepayOrders } from "@/lib/db/schema";
import { syncSepayReferral } from "./quote-v2";
/**
 * Affiliate housekeeping, run from the `scheduled` handler in worker.ts: commissions whose refund hold
 * has passed move from `pending` to `available`. It rides on the existing hourly trigger, runs whatever
 * `AFFILIATES_ENABLED` says (accrued commission must mature even while new attribution is paused), and
 * is idempotent: each conversion is claimed and moved in one atomic batch and keyed in the ledger.
 *
 * Query budget: at most `MATURATION_MAX_ROUNDS` batches of two statements each (up to
 * `MATURATION_BATCH_SIZE` conversions per batch), far below D1's limit of 1000 queries per invocation.
 * A larger backlog drains over the following hourly runs.
 */
import { deliverAffiliateEmail, type AffiliateEmailEnv } from "./affiliate-email";
import { createDb, type AppDb } from "@/lib/db";
import { matureDueConversions } from "./affiliate-conversions";

/** The hourly trigger already declared in wrangler.jsonc (`triggers.crons`). */
export const REFERRAL_CRON = "17 * * * *";

export async function runReferralCron(env: { DB: D1Database } & AffiliateEmailEnv, now = new Date()): Promise<{ matured: number }> {
  const db = createDb(env.DB);
  const matured = await matureDueConversions(db, now);
  await deliverAffiliateEmail(db, env).catch(() => console.error("Affiliate email worker unavailable"));
  await db.run(
    sql`delete from affiliate_touches where id in (select id from affiliate_touches where expires_at<=${now.getTime()} limit 500)`,
  );
  await retrySharingFx(db);
  return { matured };
}

export async function retrySharingFx(db: AppDb) {
  const pending = await db.all<{ id: string; order_id: string }>(
    sql`select id,order_id from affiliate_quotes q where review='missing_fx' and exists(select 1 from affiliate_fx where effective_at<=q.settled_at) order by settled_at limit 25`,
  );
  let resolved = 0;
  for (const row of pending) {
    try {
      const [order] = await db
        .select()
        .from(sepayOrders)
        .where(eq(sepayOrders.id, row.order_id.slice(6)));
      if (order) await syncSepayReferral(db, order, row.id);
      if (await db.get(sql`select 1 from affiliate_quotes where id=${row.id} and fx_id is not null and review is null`)) resolved++;
      else if (!order) await db.run(sql`update affiliate_quotes set review='order_missing' where id=${row.id} and review='missing_fx'`);
    } catch {
      console.error("Referral FX retry failed", { quoteId: row.id });
    }
  }
  return { attempted: pending.length, resolved, unresolved: pending.length - resolved };
}
