import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { resolveCaller } from "@/lib/auth-api-key";
import { getDb } from "@/lib/db";
import { authorize, subjectFromCaller } from "@/lib/access/authorize";
import { isReferralV2Enabled } from "@/lib/referrals/referral-env";
import SharingAdmin from "@/components/affiliates/sharing-admin";

export const metadata = { robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";
export default async function ReferralManagement() {
  if (!isReferralV2Enabled()) notFound();
  const db = getDb();
  const caller = await resolveCaller(await headers(), db);
  if (caller?.authType !== "session") notFound();
  const decision = await authorize(
    { subject: subjectFromCaller(caller), action: "manage", resource: { kind: "operator", domain: "affiliate" } },
    { db },
  );
  if (!decision.allow) notFound();
  const t = await getTranslations("sharingAdmin");
  return (
    <main className="wrap space-y-8 py-32">
      <h1 className="h-section">{t("title")}</h1>
      <SharingAdmin />
    </main>
  );
}
