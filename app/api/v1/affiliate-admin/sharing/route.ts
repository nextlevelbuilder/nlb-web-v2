import { summaryMetrics, sharingCSV } from "@/lib/referrals/sharing-reports";
import { z } from "zod";
import { sql } from "drizzle-orm";
import { ok } from "@/lib/builder-league/http";
import { readJsonObject } from "@/lib/live/http/live-request-context";
import { runAffiliateOperatorRoute } from "@/lib/referrals/http/affiliate-operator-route";
import { policy, policySchema, validatePolicy } from "@/lib/referrals/sharing";
import { ReferralError } from "@/lib/referrals/referral-errors";

export async function GET(request: Request) {
  return runAffiliateOperatorRoute({
    request,
    action: "affiliate.sharing.read",
    prepare: async () => ({ resource: "affiliate:sharing", args: {} }),
    run: async ({ db }) =>
      new URL(request.url).searchParams.get("format") === "csv"
        ? sharingCSV(db)
        : ok({
            ...(await policy(db)),
            metrics: await summaryMetrics(db),
            members: await db.all(sql`select id,status from affiliates order by created_at desc limit 100`),
            orders: await db.all(
              sql`select id,status,net_minor as net,affiliate_id as affiliate,hold_reason as reason from affiliate_conversions order by paid_at desc limit 100`,
            ),
            reviews: await db.all(
              sql`select id,review,provider,settled_at from affiliate_quotes where review is not null order by created_at desc limit 100`,
            ),
            history: await db.all(
              sql`select version,settings,reason,created_at,actor from affiliate_sharing_policy order by version desc limit 30`,
            ),
            proposals: await db.all(
              sql`select id,version,settings,reason,actor,expires_at from affiliate_sharing_proposals where expires_at>${Date.now()} and version>(select coalesce(max(version),0) from affiliate_sharing_policy) limit 25`,
            ),
          }),
  });
}

const proposal = z
  .object({ version: z.number().int().nonnegative(), settings: policySchema, reason: z.string().trim().min(3).max(500) })
  .strict();
export async function POST(request: Request) {
  return runAffiliateOperatorRoute({
    request,
    sessionOnly: true,
    action: "affiliate.sharing.propose",
    prepare: async () => {
      const data = proposal.parse((await readJsonObject(request)).body);
      validatePolicy(data.settings);
      return { resource: "affiliate:sharing", args: { version: data.version }, data };
    },
    run: async ({ db, now }, { data }, grant) => {
      const current = await policy(db);
      if (current.version !== data.version) throw new ReferralError(409, "conflict", "Reload policy");
      const id = crypto.randomUUID();
      const expires = now.getTime() + 900000;
      await db.run(
        sql`insert into affiliate_sharing_proposals values(${id},${JSON.stringify(data.settings)},${grant.actorUserId},${data.reason},${data.version + 1},${expires})`,
      );
      return ok({ id, expires, before: current.settings, after: data.settings });
    },
  });
}
export async function PATCH(request: Request) {
  return runAffiliateOperatorRoute({
    request,
    sessionOnly: true,
    action: "affiliate.sharing.confirm",
    prepare: async () => {
      const { id } = z
        .object({ id: z.string().uuid() })
        .strict()
        .parse((await readJsonObject(request)).body);
      return { resource: "affiliate:sharing", args: { id }, id };
    },
    run: async ({ db, now }, { id }, grant) => {
      const actor = grant.actorUserId;
      const at = now.getTime();
      const result = await db.run(sql`insert into affiliate_sharing_policy(version,settings,actor,reason,created_at)
 select version,settings,${actor},reason,${at} from affiliate_sharing_proposals where id=${id} and actor<>${actor} and expires_at>${at} and version=(select coalesce(max(version),0)+1 from affiliate_sharing_policy)`);
      if (!result.meta.changes) throw new ReferralError(409, "conflict", "A second operator must approve an unexpired, current proposal");
      return ok(await policy(db));
    },
  });
}
