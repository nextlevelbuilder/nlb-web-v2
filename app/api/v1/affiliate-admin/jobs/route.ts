import { sql } from "drizzle-orm";
import { z } from "zod";
import { ok } from "@/lib/builder-league/http";
import { readJsonObject, withLiveIdempotency } from "@/lib/live/http/live-request-context";
import { runAffiliateOperatorRoute } from "@/lib/referrals/http/affiliate-operator-route";
import { requireKey } from "@/lib/referrals/http/withdrawal-http";
import { retrySharingFx } from "@/lib/referrals/referral-cron";
import { matureDueConversions } from "@/lib/referrals/affiliate-conversions";

export function GET(request: Request) {
  return runAffiliateOperatorRoute({
    request,
    action: "affiliate.jobs.read",
    prepare: async () => ({ resource: "affiliate:jobs", args: {} }),
    run: async ({ db, now }) =>
      ok({
        due:
          (await db.get<{ n: number }>(sql`select count(*) n from affiliate_conversions where status='pending' and matures_at<=${+now}`))
            ?.n ?? 0,
        missingFx: (await db.get<{ n: number }>(sql`select count(*) n from affiliate_quotes where review='missing_fx'`))?.n ?? 0,
        failed: await db.all(
          sql`select event_key as eventKey,kind,dead_at as failedAt,attempts from affiliate_email_outbox where dead_at is not null and sent_at is null order by dead_at limit 100`,
        ),
      }),
  });
}
const jobs = z.discriminatedUnion("job", [
  z.object({ job: z.literal("fx") }).strict(),
  z.object({ job: z.literal("mature") }).strict(),
  z.object({ job: z.literal("email"), eventKey: z.string().min(1).max(200) }).strict(),
]);
export function POST(request: Request) {
  return runAffiliateOperatorRoute({
    request,
    action: "affiliate.jobs.retry",
    prepare: async () => {
      const key = requireKey(request);
      const { text, body } = await readJsonObject(request);
      const job = jobs.parse(body);
      return { resource: "affiliate:jobs", args: { ...job, key }, job, text };
    },
    run: async ({ db, now }, { job, text }, grant) =>
      withLiveIdempotency(request, db, grant.actorUserId, text, async () => {
        if (job.job === "mature") return ok({ matured: await matureDueConversions(db, now) });
        if (job.job === "fx") return ok(await retrySharingFx(db));
        const result = await db.run(
          sql`update affiliate_email_outbox set dead_at=null,attempts=0,lease=null,due_at=${+now} where event_key=${job.eventKey} and sent_at is null and dead_at is not null`,
        );
        return ok({ requeued: result.meta.changes });
      }),
  });
}
