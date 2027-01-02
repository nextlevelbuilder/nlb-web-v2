import { getTranslations } from "next-intl/server";
import { getDb } from "@/lib/db";
import { getSharing, policy } from "@/lib/referrals/sharing";
import { findAffiliateByUser } from "@/lib/referrals/affiliates";
import { affiliateBalances } from "@/lib/referrals/commission-ledger";
import { listLinkViews } from "@/lib/referrals/affiliate-read-models";
import { siteUrl } from "@/lib/seo";
import { formatBps, formatDate, formatMoney } from "./affiliate-format";

export type Sharing = Awaited<ReturnType<typeof getSharing>>;
export async function SharingTiers({ locale }: { locale: string }) {
  const t = await getTranslations({ locale, namespace: "affiliateSharing" });
  const { settings } = await policy(getDb());
  return (
    <ol className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
      {settings.tiers.map((tier) => (
        <li key={tier.level} className="surface-panel min-w-0 space-y-2 break-words p-4">
          <h3 className="font-display text-step-xl">{tier.level}</h3>
          <span className="block text-step-sm text-ink-2">{t("revenue")}</span>
          <strong className="num-tab">{formatMoney(tier.thresholdMinor, "usd", locale)}</strong>
          <span className="block text-step-sm text-ink-2">{t("rate")}</span>
          <strong className="num-tab text-primary">{formatBps(tier.c, locale)}</strong>
        </li>
      ))}
    </ol>
  );
}

export async function SharingOverview({ locale, sharing, compact = false }: { locale: string; sharing: Sharing; compact?: boolean }) {
  const t = await getTranslations({ locale, namespace: "affiliateSharing" });
  const labels = await getTranslations({ locale, namespace: "affiliateAccount.standing" });
  const money = (n: number) => formatMoney(n, "usd", locale);
  const threshold = sharing.nextThresholdMinor;
  const rateSource = sharing.source === "manual" ? "manual" : sharing.source === "personal" ? "personal" : "automatic";
  return (
    <div className="space-y-4">
      <dl className="grid gap-4 sm:grid-cols-3">
        {[
          [labels("level"), sharing.level],
          [t("revenue"), money(sharing.revenueMinor)],
          [t("rate"), formatBps(sharing.c, locale)],
        ].map(([k, v]) => (
          <div key={k} className="min-w-0 break-words">
            <dt className="mono-label text-ink-3">{k}</dt>
            <dd className="num-tab font-display text-step-xl text-primary">{v}</dd>
            {k === t("rate") && <dd className="text-step-xs text-ink-2">{t(rateSource)}</dd>}
          </div>
        ))}
      </dl>
      <div className="space-y-2">
        <progress
          className="block h-2 w-full accent-primary"
          aria-label={labels("progressLabel")}
          value={threshold ? Math.min(threshold, Math.max(0, sharing.revenueMinor)) : 1}
          max={threshold ?? 1}
        />
        <p className="text-step-sm text-ink-2">{threshold ? t("next", { amount: money(threshold) }) : labels("top")}</p>
      </div>
      {!compact && sharing.history.length > 0 && (
        <details>
          <summary className="cursor-pointer text-step-sm">{t("history")}</summary>
          <ol className="divide-y divide-line text-step-sm">
            {sharing.history.map((h) => (
              <li key={h.threshold} className="flex flex-wrap justify-between gap-2 py-2">
                <strong>{h.level}</strong>
                {formatDate(new Date(h.createdAt).toISOString(), locale)}
              </li>
            ))}
          </ol>
        </details>
      )}
    </div>
  );
}

export async function AccountSharingSummary({ locale, userId }: { locale: string; userId: string }) {
  const t = await getTranslations({ locale, namespace: "affiliateAccount" });
  const labels = await getTranslations({ locale, namespace: "affiliateSharing" });
  const db = getDb();
  const load = async () => {
    const affiliate = await findAffiliateByUser(db, userId);
    if (!affiliate) return null;
    const [sharing, balances, links] = await Promise.all([
      getSharing(db, affiliate.id),
      affiliateBalances(db, affiliate.id),
      listLinkViews(db, affiliate, siteUrl()),
    ]);
    return { affiliate, sharing, balances, links };
  };
  const result = await load().catch(() => undefined);
  if (result === undefined) return <p role="alert">{t("loadError")}</p>;
  if (result === null) return <p className="text-step-sm text-ink-2">{labels("entry")}</p>;
  const { affiliate, sharing, balances, links } = result;
  const money = (n: number) => formatMoney(n, "usd", locale);
  const metrics = [
    [t("links.clicks"), links.reduce((n, l) => n + l.clicks, 0)],
    [t("links.conversions"), links.reduce((n, l) => n + l.conversions, 0)],
    [t("balances.pending"), money(balances.pending)],
    [t("balances.available"), money(Math.max(0, balances.available))],
    [t("balances.paid"), money(balances.paid)],
  ];
  if (balances.available < 0) metrics.push([labels("debt"), money(-balances.available)]);
  return (
    <div className="space-y-5 border-t border-line pt-5">
      {affiliate.status !== "active" && <p role="alert">{t("suspended")}</p>}
      <SharingOverview locale={locale} sharing={sharing} compact />
      <dl className="grid gap-3 min-[420px]:grid-cols-2 md:grid-cols-3 lg:grid-cols-5">
        {metrics.map(([k, v]) => (
          <div key={k} className="min-w-0 break-words rounded-sm border border-line p-3">
            <dt className="text-step-xs text-ink-2">{k}</dt>
            <dd className="num-tab text-step-base font-medium">{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
