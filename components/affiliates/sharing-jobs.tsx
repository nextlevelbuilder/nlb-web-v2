"use client";

import { useState, useEffect } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";

const endpoint = "/api/v1/affiliate-admin/jobs";
type Status = { due: number; missingFx: number; failed: { eventKey: string; kind: string; attempts: number }[] };
async function load() {
  const r = await fetch(endpoint, { cache: "no-store" });
  if (!r.ok) throw new Error();
  return (await r.json()).data as Status;
}
export default function SharingJobs() {
  const t = useTranslations("sharingAdmin");
  const [data, setData] = useState<Status>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    load()
      .then(setData)
      .catch(() => setFailed(true));
  }, []);
  async function retry(job: string, eventKey?: string) {
    setBusy(true);
    setFailed(false);
    try {
      const r = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({ job, eventKey }),
      });
      if (!r.ok) throw new Error();
      setData(await load());
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="surface-panel space-y-4 p-4">
      <summary className="cursor-pointer">{t("jobs")}</summary>
      {failed && <p role="alert">{t("failed")}</p>}
      {data && (
        <>
          <div className="flex flex-wrap gap-3">
            <Button variant="outline" disabled={busy || !data.due} onClick={() => retry("mature")}>
              {t("mature")} · {data.due}
            </Button>
            <Button variant="outline" disabled={busy || !data.missingFx} onClick={() => retry("fx")}>
              {t("retryFx")} · {data.missingFx}
            </Button>
          </div>
          {data.failed.length > 0 && <p className="text-step-sm">{t("emailWarning")}</p>}
          {data.failed.map((m) => (
            <div key={m.eventKey} className="flex flex-wrap gap-2">
              <span className="break-all">
                {m.kind} · {m.eventKey} · {m.attempts}
              </span>
              <Button variant="outline" disabled={busy} onClick={() => retry("email", m.eventKey)}>
                {t("retryEmail")}
              </Button>
            </div>
          ))}
        </>
      )}
    </details>
  );
}
