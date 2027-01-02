"use client";
import { useState, useEffect } from "react";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import SharingJobs from "./sharing-jobs";
import { Button } from "@/components/ui/button";
import type { Policy } from "@/lib/referrals/sharing";

type Report = {
  settings: Policy;
  version: number;
  reviews: { id: string; review: string; provider: string }[];
  proposals: { id: string; actor: string; settings: string; reason: string }[];
  history: { version: number; reason: string; settings: string }[];
  metrics: Record<string, number>;
  members: { id: string; status: string }[];
  orders: { id: string; status: string; net: number; affiliate: string; reason: string | null }[];
};
const endpoint = "/api/v1/affiliate-admin/";
async function call(path: string, method = "GET", body?: unknown) {
  const response = await fetch(endpoint + path, {
    method,
    body: body ? JSON.stringify(body) : undefined,
    headers: { "content-type": "application/json", "Idempotency-Key": crypto.randomUUID() },
    cache: "no-store",
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error?.message || response.statusText);
  return result.data as Report;
}

const field = "w-full rounded-sm border border-line bg-surface p-3 text-step-sm";
export default function SharingAdmin() {
  const t = useTranslations("sharingAdmin");
  const [report, setReport] = useState<Report>();
  const [draft, setDraft] = useState<Policy>();
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let current = true;
    call("sharing")
      .then((r) => {
        if (current) {
          setReport(r);
          setDraft(r.settings);
        }
      })
      .catch((e) => setError(e.message));
    return () => {
      current = false;
    };
  }, []);
  async function submit(path: string, method: string, body: unknown) {
    setBusy(true);
    setError("");
    try {
      await call(path, method, body);
      const r = await call("sharing");
      setReport(r);
      setDraft(r.settings);
      setReason("");
    } catch (e) {
      setError(e instanceof Error ? e.message : t("failed"));
    } finally {
      setBusy(false);
    }
  }
  const found = (s: string) => s.toLowerCase().includes(filter.toLowerCase());
  if (!report || !draft) return <p role="status">{error || t("loading")}</p>;
  const valid = reason.trim().length >= 3 && !busy;
  function edit<K extends keyof Policy>(key: K, value: Policy[K]) {
    setDraft((prev) => (prev ? { ...prev, [key]: value } : prev));
  }
  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <Link className="link-arrow" href="/account/referrals/finance">
          {t("finance")} →
        </Link>
        <a className="link-arrow" href={endpoint + "sharing?format=csv"}>
          {t("csv")}
        </a>
      </div>
      <p className="text-step-sm text-ink-2">{t("period")}</p>
      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {Object.entries(report.metrics).map(([key, value]) => (
          <div key={key} className="surface-panel p-4">
            <dt className="text-step-sm">{t(key)}</dt>
            <dd className="num-tab text-step-xl">{value ?? "—"}</dd>
          </div>
        ))}
      </dl>
      <SharingJobs/>
      <details className="surface-panel p-4">
        <summary className="cursor-pointer">
          {t("reviews")} ({report.reviews.length})
        </summary>
        {report.reviews.map((q) => (
          <p className="break-all" key={q.id}>
            {q.id} · {q.provider} · {q.review}
          </p>
        ))}
      </details>
      <label className="block">
        {t("reason")}
        <input className={field} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
      </label>
      {error && (
        <p role="alert" className="break-words">
          {error}
        </p>
      )}
      <details className="surface-panel space-y-4 p-4">
        <summary className="cursor-pointer">
          {t("rules")} · v{report.version}
        </summary>
        <p className="text-step-sm">{t("hint")}</p>
        {draft.tiers.map((tier, i) => (
          <div key={i} className="grid gap-2 sm:grid-cols-3">
            {(["level", "thresholdMinor", "c"] as const).map((k) => (
              <label key={k}>
                {t(k)}
                <input
                  className={field}
                  type={k === "level" ? "text" : "number"}
                  value={tier[k]}
                  onChange={(e) =>
                    edit(
                      "tiers",
                      draft.tiers.map((x, j) => (i === j ? { ...tier, [k]: k === "level" ? e.target.value : e.target.valueAsNumber } : x)),
                    )
                  }
                />
              </label>
            ))}
          </div>
        ))}
        <Button variant="outline" onClick={() => edit("tiers", [...draft.tiers, { level: "", thresholdMinor: 0, c: 0 }])}>
          {t("add")}
        </Button>
        {(["members", "mappings", "products", "invitations", "fx"] as const).map((key) => (
          <label className="block" key={key}>
            {t(key)}
            <textarea
              key={report.version + key + JSON.stringify(report.settings[key])}
              className={field + " font-mono"}
              rows={4}
              defaultValue={JSON.stringify(draft[key], null, 2)}
              onChange={(e) => {
                try {
                  edit(key, JSON.parse(e.target.value));
                  e.target.setCustomValidity("");
                } catch {
                  e.target.setCustomValidity(t("failed"));
                }
              }}
            />
          </label>
        ))}
        <Button
          disabled={!valid}
          onClick={(e) => {
            if (!e.currentTarget.parentElement?.querySelector("textarea:invalid"))
              void submit("sharing", "POST", { reason, settings: draft, version: report.version });
            else setError(t("failed"));
          }}
        >
          {t("propose")}
        </Button>
      </details>
      <section className="space-y-3">
        <h2 className="h-section">{t("pending")}</h2>
        {!report.proposals.length && <p>{t("empty")}</p>}
        {report.proposals.map((p) => (
          <details key={p.id} className="surface-panel p-4">
            <summary className="cursor-pointer break-words">
              {p.reason} · {p.actor}
            </summary>
            <div className="grid gap-4 py-3 md:grid-cols-2">
              {[report.settings, JSON.parse(p.settings)].map((value, i) => (
                <div key={i}>
                  <h3>{t(i ? "after" : "before")}</h3>
                  <pre className="max-h-96 overflow-auto text-step-xs">{JSON.stringify(value, null, 2)}</pre>
                </div>
              ))}
            </div>
            <Button disabled={busy} onClick={() => submit("sharing", "PATCH", { id: p.id })}>
              {t("approve")}
            </Button>
          </details>
        ))}
      </section>
      <details>
        <summary className="cursor-pointer">{t("history")}</summary>
        {report.history.map((h) => (
          <details key={h.version}>
            <summary>
              v{h.version} · {h.reason}
            </summary>
            <pre className="overflow-auto text-step-xs">{JSON.stringify(JSON.parse(h.settings), null, 2)}</pre>
          </details>
        ))}
      </details>
      <label className="block">
        {t("filter")}
        <input className={field} value={filter} onChange={(e) => setFilter(e.target.value)} />
      </label>
      <section className="space-y-3">
        <h2 className="h-section">{t("members")}</h2>
        {report.members
          .filter((m) => found(m.id + " " + m.status))
          .map((m) => (
            <div key={m.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-line py-3">
              <span className="break-all">
                {m.id} · {m.status}
              </span>
              <Button
                disabled={!valid}
                variant="outline"
                onClick={() =>
                  submit("affiliates/" + encodeURIComponent(m.id) + (m.status === "active" ? "/suspend" : "/reinstate"), "POST", { reason })
                }
              >
                {t(m.status === "active" ? "suspend" : "restore")}
              </Button>
            </div>
          ))}
      </section>
      <section>
        <h2 className="h-section">{t("orders")}</h2>
        {report.orders
          .filter((o) => found(o.id + " " + o.affiliate + " " + o.status))
          .map((o) => (
            <div key={o.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-line py-3">
              <p className="break-all">
                {o.id} · {o.affiliate} · {o.status} · {o.net} ¢ {o.reason}
              </p>
              {["held", "pending"].includes(o.status) && (
                <Button
                  disabled={!valid}
                  variant="outline"
                  onClick={() =>
                    submit(
                      "conversions/" + encodeURIComponent(o.id) + (o.status === "held" ? "/release" : "/hold"),
                      "POST",
                      o.status === "held" ? {} : { reason },
                    )
                  }
                >
                  {t(o.status === "held" ? "release" : "hold")}
                </Button>
              )}
            </div>
          ))}
      </section>
    </div>
  );
}
