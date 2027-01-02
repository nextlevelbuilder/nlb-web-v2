"use client";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { affiliateRequest } from "./affiliate-api";

export default function RankingChoice({ initial }: { initial: boolean }) {
 const t=useTranslations("sharingAdmin");
 const [visible,setVisible]=useState(initial);
 const [busy,setBusy]=useState(false);
 const [failed,setFailed]=useState(false);
 async function change(listed:boolean){
   setBusy(true);setFailed(false);
   try{await affiliateRequest("/api/v1/affiliates/sharing","PATCH",{listed});setVisible(listed);}
   catch{setFailed(true);}finally{setBusy(false);}
 }
 return <div><label className="flex items-center gap-3 text-step-sm"><input className="h-5 w-5" type="checkbox" checked={visible} disabled={busy} onChange={e=>change(e.target.checked)}/>{t("optIn")}</label>
 {failed&&<p role="alert">{t("failed")}</p>}</div>;
}
