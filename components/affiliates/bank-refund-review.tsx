"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";

const endpoint = "/api/v1/affiliate-admin/bank-refunds";
type Proposal = {
  id: string;
  conversion_id: string;
  ref: string;
  reason: string;
  amount_vnd: number;
  previous_vnd: number;
  reversed_usd: number;
  refunded_usd: number;
};
async function load() {
  const response = await fetch(endpoint, { cache: "no-store" });
  if (!response.ok) throw new Error(String(response.status));
  return (await response.json()).data.proposals as Proposal[];
}

export default function BankRefundReview() {
  const t = useTranslations("refundReview");
  const [items, setItems] = useState<Proposal[]>([]);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  useEffect(() => {
    load()
      .then(setItems)
      .catch(() => setFeedback(t("failed")));
  }, [t]);
  async function send(method: "POST" | "PATCH", body: object) {
    setBusy(true);
    setFeedback("");
    try {
      const response = await fetch(endpoint, {
        method,
        headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error();
      setItems(await load());
      setFeedback(t(method === "POST" ? "proposed" : "recorded"));
      return true;
    } catch {
      setFeedback(t("failed"));
      return false;
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="surface-panel space-y-5 p-5">
      <h2 className="h-section">{t("title")}</h2>
      <p className="text-step-sm text-ink-2">{t("info")}</p>
      <form
        className="grid gap-4 sm:grid-cols-2"
        onSubmit={async (e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const values = Object.fromEntries(new FormData(form));
          if (await send("POST", { ...values, amountVnd: Number(values.amountVnd) })) form.reset();
        }}
      >
        {(["conversionId", "amountVnd", "ref", "reason"] as const).map((name) => (
          <label className="space-y-1" key={name}>
            {t(name)}
            <input
              className="block w-full rounded-sm border border-line bg-surface p-3"
              required
              type={name === "amountVnd" ? "number" : "text"}
              min={1}
              name={name}
              maxLength={name === "reason" ? 300 : 120}
            />
          </label>
        ))}
        <Button type="submit" disabled={busy}>
          {t("submit")}
        </Button>
      </form>
      <p role="status">{feedback}</p>
      {items.map((p) => (
        <div key={p.id} className="space-y-3 break-words border-t border-line py-4">
          <p>
            {p.conversion_id} · {p.ref} · {p.reason}
          </p>
          <p className="num-tab">
            {p.previous_vnd.toLocaleString()} + {p.amount_vnd.toLocaleString()} VND
          </p>
          <p>{t("total", { refund: p.refunded_usd, commission: p.reversed_usd })}</p>
          <Button type="button" disabled={busy} variant="outline" onClick={() => send("PATCH", { id: p.id })}>
            {t("confirm")}
          </Button>
        </div>
      ))}
    </section>
  );
}
