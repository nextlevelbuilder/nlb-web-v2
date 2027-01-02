import {leaderboard} from "@/lib/referrals/sharing-reports";
import {getDb} from "@/lib/db";
import { getTranslations } from "next-intl/server";
import { ArrowRight } from "lucide-react";
import { Link } from "@/i18n/navigation";
import ChapterPlate from "@/components/constellation/chapter-plate";
import { Button } from "@/components/ui/button";
import { buildFaqPageJsonLd } from "@/lib/home/home-faq";
import { siteUrl, localizedPath, serializeJsonLd } from "@/lib/seo";
import { breadcrumbJsonLd } from "@/lib/structured-data";
import { AFFILIATE_PLATE_COORD, AFFILIATE_PLATE_NUMERAL } from "./affiliate-plate";
import { SharingTiers } from "./sharing-overview";

export async function SharingLanding({ locale }: { locale: string }) {
  const t = await getTranslations({ locale, namespace: "affiliates" });
  const v = await getTranslations({ locale, namespace: "affiliateSharing" });
  const leaders=await leaderboard(getDb());
  const labels=await getTranslations({locale,namespace:"sharingAdmin"});
  const faq = (["rules", "progress", "example", "payout"] as const).map((k, i) => ({ question: v("q" + (i + 1)), answer: v(k) }));
  const jsonLd = [
    breadcrumbJsonLd(
      [
        { name: "Next Level Builders", path: "/" },
        { name: t("navLabel"), path: "/affiliates" },
      ],
      locale,
    ),
    buildFaqPageJsonLd(faq, siteUrl() + localizedPath("/affiliates", locale)),
  ];
  return (
    <main id="main" className="sky-backdrop flex-1 pb-section-sm">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(jsonLd) }} />
      <div className="wrap">
        <header className="page-head">
          <ChapterPlate numeral={AFFILIATE_PLATE_NUMERAL} name={t("plateName")} coord={AFFILIATE_PLATE_COORD} />
          <h1 className="h1-page">{v("title")}</h1>
          <p className="lede">{v("meta")}</p>
          <p className="mt-4 max-w-[64ch] text-step-sm text-ink-2">{v("eligibility")}</p>
          <div className="mt-8 flex flex-wrap items-center gap-5">
            <Button asChild size="lg" className="h-auto min-h-[52px] max-w-full gap-2 whitespace-normal py-3">
              <Link href="/account/referrals">
                {t("ctaJoin")}
                <ArrowRight aria-hidden />
              </Link>
            </Button>
            <Link href="/policies/affiliate-agreement" className="link-arrow text-step-sm">
              {t("ctaAgreement")}
            </Link>
          </div>
          <p role="note" className="mt-6 max-w-[64ch] text-step-sm text-ink-2">
            {t("earlyAccess")}
          </p>
        </header>
        <div className="space-y-section-sm">
          <section className="space-y-6">
            <h2 className="h-section">{v("head")}</h2>
            <p className="max-w-[64ch] text-step-base text-ink-2">{v("rules")}</p>
            <p className="surface-panel max-w-[64ch] border-l-2 border-l-primary p-5 text-step-base">{v("example")}</p>
          </section>
          <section className="space-y-6">
            <h2 className="h-section">{v("levels")}</h2>
            <p className="max-w-[64ch] text-step-base text-ink-2">{v("progress")}</p>
            <SharingTiers locale={locale} />
          </section>
          {leaders.length>0&&<section className="space-y-4"><h2 className="h-section">{labels("ranking")}</h2>
            <ol className="list-decimal space-y-2 pl-6">{leaders.map(({name},i)=><li className="break-words" key={i}>{name}</li>)}</ol></section>}
          <section className="space-y-5">
            <h2 className="h-section">{t("faq.title")}</h2>
            <div className="max-w-3xl divide-y divide-line border-y border-line">
              {faq.map(({ question, answer }) => (
                <details key={question}>
                  <summary className="min-h-11 cursor-pointer py-4 text-step-base">{question}</summary>
                  <p className="pb-5 text-step-sm text-ink-2">{answer}</p>
                </details>
              ))}
            </div>
            <p className="max-w-3xl text-step-sm text-ink-2">{t("rules.disclose")}</p>
          </section>
        </div>
      </div>
    </main>
  );
}
