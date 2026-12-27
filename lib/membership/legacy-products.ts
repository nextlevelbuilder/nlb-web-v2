/**
 * Products from before the current catalogue that some subscriptions still bill on. Like early-bird,
 * they grant their plan for entitlement only. The ids exist only in the production Polar organization.
 * Kept apart from `lib/polar.ts`: these are fixed ids, not server configuration.
 */
export const LEGACY_MEMBERSHIP_PRODUCT_IDS: Readonly<Record<"premium" | "vip", readonly string[]>> = {
  // "Early Birds (Yearly)", priced like Premium early-bird.
  premium: ["34561659-7e9b-4c76-80a8-082a2b1cc95e"],
  vip: [],
};
