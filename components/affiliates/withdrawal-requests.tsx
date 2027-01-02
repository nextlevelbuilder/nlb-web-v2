"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import type { WithdrawalView } from "@/lib/referrals/http/withdrawal-http";
import type { previewWithdrawal } from "@/lib/referrals/withdrawals";
import { fieldClass, labelClass } from "./affiliate-link-form";

const adminBase = "/api/v1/affiliate-admin";
const memberBase = "/api/v1/affiliates";
const statuses = ["pending", "processing", "review", "completed", "cancelled", "rejected", "failed"] as const;
type Page = { items: WithdrawalView[]; nextCursor: string | null; payoutsEnabled: boolean };
type Preview = Awaited<ReturnType<typeof previewWithdrawal>>;

async function request<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(path, {
    signal,
    cache: "no-store",
    ...(body
      ? { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() }, body: JSON.stringify(body) }
      : {}),
  });
  const result = await res.json();
  if (!res.ok) throw new Error(result.error?.code || "error");
  return result.data;
}

async function proofText(file: File) {
  if (!file.size || file.size > 380000) throw new Error("error");
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(new Error("error"));
    reader.readAsDataURL(file);
  });
}

export default function WithdrawalRequests({ admin = false }: { admin?: boolean }) {
  const t = useTranslations("withdrawal");
  const locale = useLocale();
  const router = useRouter();
  const path = (admin ? adminBase : memberBase) + "/withdrawals";
  const [amount, setAmount] = useState("50.00");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [month, setMonth] = useState("");
  const [cursor, setCursor] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [page, setPage] = useState<Page | null>(null);
  const query = new URLSearchParams({ status, month, cursor }).toString();
  const usd = (value: number) => new Intl.NumberFormat(locale, { style: "currency", currency: "USD" }).format(value / 100);
  const money = (p: Pick<WithdrawalView, "payoutCurrency" | "payoutMinor">) =>
    p.payoutCurrency === "usd" ? usd(p.payoutMinor) : p.payoutMinor.toLocaleString(locale) + " ₫";
  const reload = () => {
    setCursor("");
    setRefresh((x) => x + 1);
    router.refresh();
  };
  useEffect(() => {
    const controller = new AbortController();
    request<Page>(path + "?" + query, undefined, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setPage(result);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError("error");
      });
    return () => controller.abort();
  }, [path, query, refresh]);

  async function run(fn: () => Promise<void>, write = true) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await fn();
      if (write) {
        setPreview(null);
        reload();
      }
    } catch (caught) {
      const code = caught instanceof Error ? caught.message : "error";
      setError(
        ["nothing_to_pay", "payout_method_required", "withholding_rule_missing", "verification_required"].includes(code)
          ? code
          : admin
            ? "unavailable"
            : "error",
      );
    } finally {
      setBusy(false);
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (preview)
      void run(async () => {
        await request(path, { token: preview.token });
      });
    else
      void run(async () => {
        const [whole, decimal = ""] = amount.replace(",", ".").split(".");
        setPreview(await request<Preview>(path + "/preview", { grossMinor: Number(whole + decimal.padEnd(2, "0")) }));
      }, false);
  }
  return (
    <section className="surface-panel min-w-0 space-y-6 p-4 sm:p-7">
      {!admin && (
        <form className="space-y-4" onSubmit={submit}>
          <h2 className="h-section">{t("title")}</h2>
          <p className="text-step-sm text-ink-2">{t("hint")}</p>
          <label className={labelClass}>
            {t("gross")}
            <input
              className={fieldClass + " mt-2 max-w-xs"}
              disabled={busy}
              type="text"
              inputMode="decimal"
              pattern="[0-9]+([.,][0-9]{1,2})?"
              maxLength={11}
              value={amount}
              onChange={(e) => {
                setAmount(e.target.value);
                setPreview(null);
              }}
              required
            />
          </label>
          {preview && (
            <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {[
                [t("gross"), usd(preview.grossMinor)],
                [t("fee"), usd(preview.feeMinor)],
                [t("tax"), usd(preview.taxMinor)],
                [t("net"), money(preview)],
              ].map(([label, value]) => (
                <div key={label}>
                  <dt className="text-step-xs text-ink-2">{label}</dt>
                  <dd className="font-mono tabular-nums">{value}</dd>
                </div>
              ))}
              {preview.fx && (
                <div>
                  <dt>{t("fx")}</dt>
                  <dd>1 USD = {preview.fx.rate.toLocaleString(locale)} ₫</dd>
                </div>
              )}
            </dl>
          )}
          <Button type="submit" loading={busy}>
            {t(preview ? "submit" : "preview")}
          </Button>
        </form>
      )}
      {error && (
        <p role="alert" className="text-step-sm">
          {t(error)}{" "}
          {error === "verification_required" && (
            <Button
              onClick={() =>
                void run(async () => {
                  const { url } = await request<{ url: string | null }>(memberBase + "/verification", { locale });
                  if (url) window.location.assign(url);
                })
              }
            >
              {t("verify")}
            </Button>
          )}
        </p>
      )}
      {admin && page && !page.payoutsEnabled && (
        <p role="status" className="border-l-2 border-primary pl-3">
          {t("disabled")}
        </p>
      )}
      <div className="flex flex-wrap items-end gap-3">
        <select
          className={fieldClass + " max-w-xs"}
          aria-label={t("all")}
          value={status}
          onChange={(e) => {
            setCursor("");
            setStatus(e.target.value);
          }}
        >
          <option value="">{t("all")}</option>
          {statuses.map((s) => (
            <option key={s} value={s}>
              {t(s)}
            </option>
          ))}
        </select>
        <label className={labelClass}>
          {t("period")}
          <input
            type="month"
            className={fieldClass}
            value={month}
            onChange={(e) => {
              setCursor("");
              setMonth(e.target.value);
            }}
          />
        </label>
        <Button variant="outline" disabled={busy} onClick={reload}>
          {t("refresh")}
        </Button>
        <a className="py-2 text-primary underline" href={path + "?" + query + "&format=csv"}>
          {t("csv")}
        </a>
      </div>
      {!page && !error && <p role="status">{t("load")}</p>}
      {page?.items.length === 0 && <p className="text-ink-2">{t("empty")}</p>}
      {page?.items.map((row) => (
        <article key={row.id} className="space-y-3 border-t border-line pt-4 [overflow-wrap:anywhere]">
          <div className="flex flex-wrap justify-between gap-2">
            <strong>
              {usd(row.grossMinor)} → {money(row)}
            </strong>
            <span className="text-step-sm">
              {new Date(row.createdAt).toLocaleDateString(locale)} · {t(row.status)}
            </span>
          </div>
          <p className="font-mono text-step-xs text-ink-2">
            {row.id} {row.method} {row.reference}
          </p>
          <div className="flex flex-wrap gap-4 text-step-sm">
            <a className="text-primary underline" href={path + "?id=" + row.id} target="_blank" rel="noreferrer">
              {t("detail")}
            </a>
            {row.status === "completed" && (
              <a href={path + "?receipt=" + row.id} className="text-primary underline">
                {t("receipt")}
              </a>
            )}
            {!admin && row.status === "pending" && (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => {
                  if (window.confirm(t("confirm")))
                    void run(async () => {
                      await request(path + "/cancel", { id: row.id });
                    });
                }}
              >
                {t("cancel")}
              </Button>
            )}
          </div>
          {admin && <FinanceControls row={row} enabled={page.payoutsEnabled} busy={busy} run={run} />}
        </article>
      ))}
      {page?.nextCursor && (
        <Button variant="outline" onClick={() => setCursor(page.nextCursor ?? "")}>
          {t("next")}
        </Button>
      )}
    </section>
  );
}

function FinanceControls({
  row,
  enabled,
  busy,
  run,
}: {
  row: WithdrawalView;
  enabled: boolean;
  busy: boolean;
  run: (fn: () => Promise<void>) => Promise<void>;
}) {
  const t = useTranslations("withdrawal");
  if (!["pending", "review", "processing"].includes(row.status)) return null;
  const id = row.id;
  function execute(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const action = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value");
    if (!action || !window.confirm(t("confirm"))) return;
    const fields = new FormData(e.currentTarget);
    const reason = fields.get("reason");
    const reference = fields.get("reference");
    void run(async () => {
      if (action === "reviewer")
        await request(adminBase + "/approvals", { action: "affiliate.payout.approve", target: { batchId: id }, reason });
      else if (action === "approve") await request(adminBase + "/approvals/" + row.approvalId + "/decision", { decision: "approve" });
      else if (action === "process") await request(adminBase + "/payouts/batches/" + id + "/approve", { approvalId: row.approvalId });
      else
        await request(adminBase + "/withdrawals", {
          id,
          action,
          reason,
          ...(action !== "reject" ? { reference } : {}),
          ...(action === "complete"
            ? {
                proof: await proofText(fields.get("proof") as File),
                amountMinor: Number(fields.get("amountMinor")),
                currency: row.payoutCurrency,
                paidAt: new Date(String(fields.get("paidAt"))).toISOString(),
              }
            : {}),
        });
    });
  }
  return (
    <form className="grid gap-3 sm:grid-cols-2" onSubmit={execute}>
      <p className="font-mono text-step-xs sm:col-span-2">
        {row.affiliateId} · {row.reason}
      </p>
      <label className={labelClass}>
        {t("reason")}
        <input className={fieldClass} name="reason" minLength={3} maxLength={300} required />
      </label>
      {row.status !== "pending" && (
        <>
          <label className={labelClass}>
            {t("ref")}
            <input className={fieldClass} name="reference" maxLength={120} />
          </label>
          {enabled && (
            <>
              <label className={labelClass}>
                {t("amount")} ({row.payoutCurrency.toUpperCase()})
                <input className={fieldClass} name="amountMinor" type="number" min={1} step={1} />
              </label>
              <label className={labelClass}>
                {t("paid")}
                <input className={fieldClass} type="datetime-local" name="paidAt" />
              </label>
              <label className={labelClass}>
                {t("proof")}
                <input className={fieldClass} type="file" name="proof" accept=".pdf,.png" />
              </label>
              <a className="text-primary underline" href={adminBase + "/payouts/items/" + id + "/details"} target="_blank" rel="noreferrer">
                {t("details")}
              </a>
            </>
          )}
        </>
      )}
      <div className="flex flex-wrap gap-2 sm:col-span-2">
        {row.status === "pending" && (
          <Button disabled={busy} value={row.approvalStatus === "approved" ? "process" : row.approvalId ? "approve" : "reviewer"}>
            {t(row.approvalStatus === "approved" ? "process" : row.approvalId ? "approve" : "reviewer")}
          </Button>
        )}
        {row.status !== "processing" && (
          <Button variant="outline" disabled={busy} value="reject">
            {t("reject")}
          </Button>
        )}
        {row.status !== "pending" && (
          <>
            {row.status === "processing" && (
              <Button variant="outline" disabled={busy} value="timeout">
                {t("timeout")}
              </Button>
            )}
            <Button variant="outline" disabled={busy} value="failed">
              {t("failure")}
            </Button>
            <Button disabled={busy || !enabled} value="complete">
              {t("complete")}
            </Button>
          </>
        )}
      </div>
    </form>
  );
}
