import { sql } from "drizzle-orm";
import { ok } from "@/lib/builder-league/http";
import { readJsonObject, withLiveIdempotency } from "@/lib/live/http/live-request-context";
import { requireOperator } from "@/lib/operators/operator-guard";
import { hashToken } from "@/lib/crypto/secret-box";
import { runAffiliateOperatorRoute } from "@/lib/referrals/http/affiliate-operator-route";
import { requireKey } from "@/lib/referrals/http/withdrawal-http";
import { confirmRefund, proposeRefund, refundEvidence, refundConfirmation } from "@/lib/referrals/refund-review";

export async function GET(request: Request) {
  return runAffiliateOperatorRoute({
    request,
    action: "affiliate.refund.list",
    sessionOnly: true,
    prepare: async () => ({ resource: "affiliate:refunds", args: {} }),
    run: async ({ db, subject, now }, plan) => {
      await requireOperator({ db, subject, domain: "commerce", action: "commerce.refund.list", ...plan, now });
      return ok({
        proposals: await db.all(
          sql`select id,conversion_id,ref,previous_vnd,amount_vnd,reversed_usd,refunded_usd,reason,requested_by,expires_at from affiliate_bank_refunds where decided_at is null and expires_at>${+now} order by expires_at desc limit 100`,
        ),
      });
    },
  });
}
function decide(request: Request, confirm: boolean) {
  return runAffiliateOperatorRoute({
    request,
    action: confirm ? "affiliate.refund.confirm" : "affiliate.refund.propose",
    sessionOnly: true,
    prepare: async () => {
      const key = requireKey(request);
      const { body, text } = await readJsonObject(request);
      const input = confirm ? refundConfirmation.parse(body) : refundEvidence.parse(body);
      return { resource: "affiliate:refunds", args: { key, digest: await hashToken(text) }, text, input };
    },
    run: async ({ db, subject, now }, { resource, args, input, text }, grant) => {
      await requireOperator({
        db,
        subject,
        domain: "commerce",
        action: confirm ? "commerce.refund.confirm" : "commerce.refund.propose",
        resource,
        args,
        now,
      });
      return withLiveIdempotency(request, db, grant.actorUserId, text, async () =>
        ok(
          "id" in input
            ? await confirmRefund(db, grant.actorUserId, input.id, now)
            : await proposeRefund(db, grant.actorUserId, input, +now),
        ),
      );
    },
  });
}
export const POST = (request: Request) => decide(request, false);
export const PATCH = (request: Request) => decide(request, true);
