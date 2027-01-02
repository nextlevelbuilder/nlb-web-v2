import { z } from "zod";
import { getDb } from "@/lib/db";
import { ok } from "@/lib/builder-league/http";
import { requireAffiliateCaller, requireEnrolledAffiliate } from "@/lib/referrals/http/referral-request-context";
import { withReferralErrors } from "@/lib/referrals/http/referral-http-errors";
import { getSharing } from "@/lib/referrals/sharing";
import { sharingPrice } from "@/lib/referrals/sharing-math";
import { isReferralV2Enabled } from "@/lib/referrals/referral-env";
import { referralNotFound } from "@/lib/referrals/referral-errors";

export async function GET(request: Request) {
  return withReferralErrors(async () => {
    if (!isReferralV2Enabled()) throw referralNotFound("Sharing");
    const db = getDb();
    const { userId } = await requireAffiliateCaller(request, db);
    const affiliate = await requireEnrolledAffiliate(db, userId);
    const { c, d } = await getSharing(db, affiliate.id);
    const { priceMinor, s } = z
      .object({ priceMinor: z.coerce.number().int().positive().safe(), s: z.coerce.number().int().min(0).max(10000) })
      .parse(Object.fromEntries(new URL(request.url).searchParams));
    return ok(sharingPrice(priceMinor, c, d, s));
  });
}
