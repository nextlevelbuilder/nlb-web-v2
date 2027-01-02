import { useSyncExternalStore } from "react";
import type { Quote } from "./referral-quote-dialog";

/** Explicit attribution still works without cookies. Only carry the current page's offer, never store it. */
export function referralSelection(search: string) {
  const params = new URLSearchParams(search);
  const code = params.get("ref")?.toLowerCase();
  const campaign = (params.get("campaign") ?? params.get("coupon") ?? params.get("utm_campaign"))?.trim();
  return {
    ...(code && /^[a-z0-9-]{4,32}$/.test(code) ? { referralCode: code } : {}),
    ...(campaign && campaign.length <= 128 ? { campaign } : {}),
  };
}

/** Carry explicit no-cookie codes across the bank-transfer page and sign-in handoff. */
function subscribeToLocation(onChange:()=>void){
 window.addEventListener("popstate",onChange);
 return ()=>window.removeEventListener("popstate",onChange);
}

export function useOfferQuery() {
  return useSyncExternalStore(subscribeToLocation, () => {
    const { referralCode, campaign } = referralSelection(window.location.search);
    const params = new URLSearchParams();
    if (referralCode) {
      params.set("ref", referralCode);
      params.set("ref_manual", "1");
    }
    if (campaign) params.set("campaign", campaign);
    return params.toString();
  }, ()=>"");
}

/** Only repeat the original same-origin JSON operation after an explicit choice. */
export async function checkoutFetch(path: string, init: RequestInit): Promise<Response> {
  if (typeof window !== "undefined" && typeof init.body === "string") {
    const explicit = referralSelection(window.location.search);
    if (explicit.referralCode || explicit.campaign) {
      init = { ...init, body: JSON.stringify({ ...explicit, ...JSON.parse(init.body) }) };
    }
  }
  let response = await fetch(path, init);
  while (response.status === 409 && typeof init.body === "string") {
    const result: { code?: string; quote?: Quote } | null = await response
      .clone()
      .json()
      .catch(() => null);
    if (result?.code !== "quote_confirmation_required" && result?.code !== "quote_unavailable") break;
    const { confirmReferral } = await import("./referral-quote-dialog");
    const choice = await confirmReferral(result.quote ?? null);
    if (choice === "cancel") return new Response(null, { status: 204 });
    const confirmation = choice === "accept" ? { quoteId: result.quote?.id } : { withoutReferral: true };
    response = await fetch(path, { ...init, body: JSON.stringify({ ...JSON.parse(init.body), ...confirmation }) });
  }
  return response;
}
