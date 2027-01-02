import BankRefundReview from "@/components/affiliates/bank-refund-review";
import { Link } from "@/i18n/navigation";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { resolveCaller } from "@/lib/auth-api-key";
import { getDb } from "@/lib/db";
import { authorize, subjectFromCaller } from "@/lib/access/authorize";
import { isReferralV2Enabled } from "@/lib/referrals/referral-env";
import WithdrawalRequests from "@/components/affiliates/withdrawal-requests";

export const metadata = { robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";
export default async function WithdrawalFinance() {
  if (!isReferralV2Enabled()) notFound();
  const db = getDb();
  const caller = await resolveCaller(await headers(), db);
  if (caller?.authType !== "session") notFound();
  const decision = await authorize(
    { subject: subjectFromCaller(caller), action: "manage", resource: { kind: "operator", domain: "affiliate" } },
    { db },
  );
  if (!decision.allow) notFound();
  const finance=await authorize({subject:subjectFromCaller(caller),action:"manage",resource:{kind:"operator",domain:"commerce"}},{db});
  const t = await getTranslations("withdrawal");
  return (
    <main className="wrap space-y-8 py-32">
      <Link className="text-primary underline" href="/account/referrals/manage">{t("manage")}</Link>
      <h1 className="h-section">{t("finance")}</h1>
      <WithdrawalRequests admin />
      {finance.allow&&<BankRefundReview/>}
    </main>
  );
}
