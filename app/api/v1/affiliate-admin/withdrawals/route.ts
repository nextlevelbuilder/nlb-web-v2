import { ok } from "@/lib/builder-league/http";
import { hashToken } from "@/lib/crypto/secret-box";
import { withLiveIdempotency } from "@/lib/live/http/live-request-context";
import { requireOperator } from "@/lib/operators/operator-guard";
import { runAffiliateOperatorRoute } from "@/lib/referrals/http/affiliate-operator-route";
import { checkWithdrawalFeature, requireKey, withdrawalPage } from "@/lib/referrals/http/withdrawal-http";
import { referralInvalid } from "@/lib/referrals/referral-errors";
import { applyFinanceDecision, financeInput, withdrawalId, withdrawalReceipt } from "@/lib/referrals/withdrawals";

export function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const receipt = params.get("receipt");
  return runAffiliateOperatorRoute({
    request,
    action: receipt ? "affiliate.withdrawal.receipt" : "affiliate.withdrawal.list",
    sessionOnly: !!receipt,
    prepare: async () => {
      checkWithdrawalFeature();
      return { resource: "affiliate:withdrawals", args: Object.fromEntries(params) };
    },
    run: async ({ db }) => (receipt ? withdrawalReceipt(db, withdrawalId.parse(receipt)) : withdrawalPage(db, params)),
  });
}

export function POST(request: Request) {
  return runAffiliateOperatorRoute({
    request,
    action: "affiliate.withdrawal.transition",
    sessionOnly: true,
    prepare: async () => {
      checkWithdrawalFeature();
      const key = requireKey(request);
      if (Number(request.headers.get("content-length")) > 530000) throw referralInvalid("Receipt too large");
      const text = await request.text();
      if (text.length > 530000) throw referralInvalid("Receipt too large");
      const input = financeInput.parse(
        await Promise.resolve()
          .then(() => JSON.parse(text))
          .catch(() => null),
      );
      return {
        resource: "affiliate:withdrawal:" + input.id,
        args: { action: input.action, digest: await hashToken(text), key },
        text,
        input,
        details: { action: input.action },
      };
    },
    run: async ({ db, subject, now }, { resource, args, text, input }, grant) => {
      if (input.action !== "reject")
        await requireOperator({ db, subject, domain: "commerce", action: "commerce.withdrawal." + input.action, resource, args, now });
      return withLiveIdempotency(request, db, grant.actorUserId, text, async () =>
        ok(await applyFinanceDecision(db, grant.actorUserId, input, now.getTime())),
      );
    },
  });
}
