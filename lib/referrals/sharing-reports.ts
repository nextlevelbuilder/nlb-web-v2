import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db";

export async function summaryMetrics(db: AppDb, now = Date.now()) {
  const from = now - 30 * 86400000;
  return db.get(sql`with totals as (select
 (select count(*) from affiliate_link_clicks where created_at>=${from}) clicks,
 count(*) sales,
 coalesce(sum(c.net_minor-c.refunded_net_minor),0) revenue,
 coalesce(sum(c.refunded_net_minor),0) refunds,
 coalesce(sum(c.commission_minor-coalesce((select sum(amount_minor) from commission_ledger l where l.conversion_id=c.id and kind='reversal'),0)),0) commission,
 coalesce(sum(case when c.status='held' then 1 else 0 end),0) held,
 (select count(*) from affiliate_quotes where review='missing_fx') missingFx,
 (select count(*) from affiliate_email_outbox where dead_at is not null) failedEmails,
 (select round(avg(paid_at-created_at)/3600000,1) from affiliate_withdrawals where status='completed' and paid_at>=${from}) payoutHours,
 (select coalesce(sum(max(0,-balance)),0) from (select affiliate_id,sum(case when to_bucket='available' then amount_minor else -amount_minor end) balance from commission_ledger where to_bucket='available' or from_bucket='available' group by affiliate_id)) debt,
 coalesce(sum(case when q.provider='polar' then json_extract(q.snapshot,'$.shared') else cast(json_extract(q.snapshot,'$.shared')*100/fx.vnd_per_usd as integer) end),0) shared,
 count(distinct case when c.status!='reversed' then json_extract(q.snapshot,'$.touchId') end) convertedClicks
 from affiliate_conversions c join affiliate_quotes q on q.id=c.attribution_id left join affiliate_fx fx on fx.id=q.fx_id where c.paid_at>=${from})
 select *, round(100.0*convertedClicks/nullif(clicks,0),2) conversionRate,round(100.0*refunds/nullif(revenue+refunds,0),2) refundRate, round(100.0*held/nullif(sales,0),2) holdRate, revenue-commission as beforeCosts from totals`);
}

/** Closed set of columns. Never include payees, buyer IDs, campaign strings or free text. */
export async function sharingCSV(db: AppDb, affiliateId?: string) {
  const rows = await db.all<
    Record<string, string | number>
  >(sql`select c.id,c.paid_at,c.status,c.currency,c.net_minor,c.refunded_net_minor,c.commission_minor,
 coalesce((select sum(amount_minor) from commission_ledger l where l.conversion_id=c.id and kind='reversal'),0) reversed_minor
 from affiliate_conversions c where ${affiliateId ? sql`c.affiliate_id=${affiliateId}` : sql`1=1`} order by c.paid_at desc,c.id desc limit 5000`);
  const fields = ["id", "paid_at", "status", "currency", "net_minor", "refunded_net_minor", "commission_minor", "reversed_minor"];
  const cell = (value: string | number) =>
    '"' +
    String(value)
      .replace(/^[\s=+@-]/, "'$&")
      .replaceAll('"', '""') +
    '"';
  return new Response([fields.join(","), ...rows.map((row) => fields.map((f) => cell(row[f])).join(","))].join("\r\n"), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": "attachment; filename=commissions.csv",
      "Cache-Control": "private, no-store",
    },
  });
}

/** Public ranking names only. No financial amounts or identifiers leave this query. */
export function leaderboard(db:AppDb){
 return db.all<{name:string}>(sql`select u.name from affiliate_leaderboard_consent opt
 join affiliates a on a.id=opt.affiliate_id join users u on u.id=a.user_id
 join affiliate_conversions c on c.affiliate_id=a.id where a.status='active' and u.banned=0 and c.status='available' and substr(c.attribution_id,1,3)='v2:'
 group by a.id having sum(c.net_minor-c.refunded_net_minor)>0 order by sum(c.net_minor-c.refunded_net_minor) desc,a.id limit 20`);
}
