"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import type { PreviewProduct } from "@/lib/referrals/preview-products";
import type { Sharing } from "./sharing-overview";
import { affiliateRequest } from "./affiliate-api";
import { useAffiliateErrorMessage } from "./use-affiliate-error";
import { formatBps, formatMoney } from "./affiliate-format";
import { fieldClass } from "./affiliate-link-form";

const endpoint = "/api/v1/affiliates/sharing";
type Preview = { baseDiscount: number; shared: number; discount: number; commission: number; buyerPays: number };

export function SharingEditor({
  initial,
  links,
  products,
}: {
  initial: Sharing;
  links: { id: string; code: string; status: string }[];
  products: PreviewProduct[];
}) {
  const locale = useLocale();
  const t = useTranslations("affiliateSharing");
  const errors = useTranslations("affiliateAccount.errors");
  const errorMessage = useAffiliateErrorMessage();
  const router = useRouter();
  const [sharing, setSharing] = useState(initial);
  const [linkId, setLinkId] = useState("");
  const [example, setExample] = useState(0);
  const [input, setInput] = useState(String(initial.s / 100));
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState("");
  const [failure, setFailure] = useState("");
  const current = sharing.links.find((l) => l.linkId === linkId);
  const s = Math.round(Number(input) * 100);
  const valid = /^\d{1,3}(?:\.\d{0,2})?$/.test(input) && s <= 10000;
  const product = products[example] ?? products[0];
  const money = (minor: number) => formatMoney(minor, product.currency, locale);
  const url = endpoint + "/preview?priceMinor=" + product.priceMinor + "&s=" + s;
  const [result, setResult] = useState<{ url: string; value: Preview | null }>();
  const preview = result?.url === url && valid ? result.value : undefined;
  useEffect(() => {
    if (!valid) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(url, { credentials: "same-origin", cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error();
        const { data } = await response.json();
        if (!controller.signal.aborted) setResult({ url, value: data });
      } catch {
        if (!controller.signal.aborted) setResult({ url, value: null });
      }
    }, 260);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [url, valid]);

  function edit(value: string) {
    setInput(value);
    setStatus("");
    setFailure("");
  }
  async function save(value: number | null) {
    if (saving || (!valid && value !== null) || (linkId && !current)) return;
    setSaving(true);
    setFailure("");
    setStatus("");
    try {
      const next = await affiliateRequest<Sharing>(endpoint, "PATCH", {
        linkId: linkId || undefined,
        version: current?.version ?? sharing.version,
        s: value,
      });
      setSharing(next);
      setInput(String((next.links.find((l) => l.linkId === linkId)?.s ?? next.s) / 100));
      setStatus(t("saved"));
      router.refresh();
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }
  return (
    <section aria-labelledby="sharing-title" className="surface-panel space-y-5 p-5 sm:p-8">
      <h2 id="sharing-title" className="font-display text-step-xl">
        {t("head")}
      </h2>
      <p className="max-w-[66ch] text-step-sm text-ink-2">{t("explain")}</p>
      <fieldset disabled={saving} className="grid min-w-0 gap-6 md:grid-cols-2">
        <div className="min-w-0 space-y-4">
          <label className="block text-step-sm">
            {t("where")}
            <select
              className={fieldClass + " mt-2"}
              value={linkId}
              onChange={(e) => {
                const id = e.target.value;
                setLinkId(id);
                edit(String((sharing.links.find((l) => l.linkId === id)?.s ?? sharing.s) / 100));
              }}
            >
              <option value="">{t("default")}</option>
              {links
                .filter((l) => l.status !== "archived")
                .map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.code}
                  </option>
                ))}
            </select>
          </label>
          {current && <p className="text-step-xs text-ink-2">{current.s === null ? t("inherit") : t("custom")}</p>}
          <label className="flex items-center justify-between gap-3 text-step-sm">
            {t("split")}
            <input
              type="number"
              min={0}
              max={100}
              step="0.01"
              className={fieldClass + " max-w-24"}
              value={input}
              aria-invalid={!valid}
              onChange={(e) => edit(e.target.value)}
            />
          </label>
          <input
            aria-label={t("split")}
            type="range"
            min={0}
            max={10000}
            step={1}
            value={valid ? s : 0}
            aria-valuetext={formatBps(valid ? s : 0, locale)}
            className="h-7 w-full accent-primary"
            onChange={(e) => edit(String(Number(e.target.value) / 100))}
          />
          <div className="flex flex-wrap gap-1.5">
            {[0, 25, 50, 75, 100].map((p) => (
              <Button
                type="button"
                size="sm"
                variant={s === p * 100 ? "default" : "outline"}
                key={p}
                onClick={() => edit(String(p))}
                aria-pressed={s === p * 100}
              >
                {p}%
              </Button>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" loading={saving} disabled={!preview} onClick={() => save(s)}>
              {t("save")}
            </Button>
            <Button type="button" variant="outline" onClick={() => save(null)}>
              {t("reset")}
            </Button>
          </div>
          <p role="status" className="text-step-sm text-success empty:hidden">
            {status}
          </p>
          <p role="alert" className="text-step-sm text-destructive empty:hidden">
            {failure || (!valid ? errors("invalid_input", { detail: "0–100%" }) : "")}
          </p>
        </div>
        <div className="min-w-0 space-y-4 rounded-sm border border-line bg-canvas-deep p-4">
          <label className="block text-step-sm">
            {t("preview")}
            <select value={example} className={fieldClass + " mt-2"} onChange={(e) => setExample(Number(e.target.value))}>
              {products.map((p, i) => (
                <option value={i} key={i}>
                  {p.title} {p.period ? t(p.period) : ""} · {p.currency.toUpperCase()}
                </option>
              ))}
            </select>
          </label>
          <div aria-live="polite" aria-busy={valid && preview === undefined}>
            {preview ? (
              <>
                <dl className="divide-y divide-line text-step-sm">
                  {(["amount", "baseDiscount", "shared", "discount", "buyerPays", "commission"] as const).map((k) => (
                    <div key={k} className="flex flex-wrap justify-between gap-1 py-2">
                      <dt>{t(k === "baseDiscount" ? "base" : k)}</dt>
                      <dd className={"num-tab " + (k === "commission" ? "font-semibold text-primary" : "")}>
                        {money(k === "amount" ? product.priceMinor : preview[k])}
                      </dd>
                    </div>
                  ))}
                </dl>
                <p className="mt-2 text-step-xs text-ink-2">
                  {t("retained", { rate: formatBps(Math.floor((sharing.c * (10000 - s)) / 10000), locale) })}
                </p>
              </>
            ) : preview === null ? (
              <p role="alert">{errors("generic")}</p>
            ) : null}
          </div>
        </div>
      </fieldset>
    </section>
  );
}
