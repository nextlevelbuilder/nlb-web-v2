import {sql} from "drizzle-orm";
import {z} from "zod";
import { sharingCSV } from "@/lib/referrals/sharing-reports";
import { getDb } from "@/lib/db";
import { ok } from "@/lib/builder-league/http";
import { readJsonObject, withLiveIdempotency } from "@/lib/live/http/live-request-context";
import { requireActiveAffiliate } from "@/lib/referrals/affiliates";
import { requireAffiliateCaller, requireEnrolledAffiliate } from "@/lib/referrals/http/referral-request-context";
import { withReferralErrors } from "@/lib/referrals/http/referral-http-errors";
import { changeSplit, getSharing, splitSchema } from "@/lib/referrals/sharing";
import { isReferralV2Enabled } from "@/lib/referrals/referral-env";
import { referralNotFound } from "@/lib/referrals/referral-errors";

export async function GET(request: Request) {
  return withReferralErrors(async () => {
    if (!isReferralV2Enabled()) throw referralNotFound("Sharing");
    const db = getDb();
    const { userId } = await requireAffiliateCaller(request, db);
    const affiliate = await requireEnrolledAffiliate(db, userId);
    if (new URL(request.url).searchParams.get("format") === "csv") return sharingCSV(db, affiliate.id);
    return ok(await getSharing(db, affiliate.id));
  });
}
export async function PATCH(request: Request) {
  return withReferralErrors(async () => {
    if (!isReferralV2Enabled()) throw referralNotFound("Sharing");
    const db = getDb();
    const { userId } = await requireAffiliateCaller(request, db);
    const { body, text } = await readJsonObject(request);
    if("listed" in body){
      const {listed}=z.object({listed:z.boolean()}).strict().parse(body);
      const owner=await requireEnrolledAffiliate(db,userId);
      if(listed)await requireActiveAffiliate(db,userId);
      await db.run(listed?sql`insert or ignore into affiliate_leaderboard_consent values(${owner.id},${Date.now()})`:sql`delete from affiliate_leaderboard_consent where affiliate_id=${owner.id}`);
      return ok({listed});
    }
    const affiliate = await requireActiveAffiliate(db, userId);
    const input = splitSchema.parse(body);
    return withLiveIdempotency(request, db, userId, text, async () => ok(await changeSplit(db, affiliate.id, input)));
  });
}
