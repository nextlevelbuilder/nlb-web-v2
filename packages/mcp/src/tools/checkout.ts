import type { McpToolDefinition, resolveToolEnv } from "./index.js";
import { ToolError } from "../tool-context.js";

export const offerProperties = {
  referral_code: { type: "string", description: "Referral code supplied by the buyer" },
  campaign: { type: "string", description: "Referral campaign code" },
  quote_id: { type: "string", description: "Only after the buyer confirms quote.id and the amount" },
  without_referral: { type: "boolean", description: "Only if the buyer explicitly declines the offer" },
};

export const offerBody = (args: Record<string, unknown>) => ({
  referralCode: typeof args.referral_code === "string" ? args.referral_code : undefined,
  campaign: typeof args.campaign === "string" ? args.campaign : undefined,
  quoteId: typeof args.quote_id === "string" ? args.quote_id : undefined,
  withoutReferral: args.without_referral === true ? true : undefined,
});

const products = {
  create_course_checkout: "Create a Polar checkout for a published course video.",
  create_live_checkout: "Hold a seat and create a Polar checkout. The buyer must explicitly consent to recording before use.",
  create_sepay_checkout:
    "Start a VND bank transfer. Pass one sku or course_video_slug. Open checkoutUrl on the website for transfer instructions.",
  create_studio_checkout: "Start a Polar checkout for an existing Studio product. Does not submit the revision.",
};

export function createBuyerCheckoutTools(resolveEnv: typeof resolveToolEnv): McpToolDefinition[] {
  return Object.entries(products).map(([name, description]) => {
    const bank = name === "create_sepay_checkout";
    const live = name === "create_live_checkout";
    const studio = name === "create_studio_checkout";
    return {
      name,
      description:
        description +
        " Requires mcp:write. For quote_confirmation_required, show the quote and await the buyer's choice before repeating with quote_id or without_referral.",
      inputSchema: {
        type: "object",
        properties: {
          ...offerProperties,
          locale: { type: "string", enum: ["en", "vi"] },
          ...(bank
            ? {
                sku: {
                  type: "string",
                  enum: ["premium_quarterly", "premium_annual", "vip_quarterly", "vip_annual", "publishing_toolkit"],
                },
                course_video_slug: { type: "string" },
              }
            : { slug: { type: "string" } }),
          ...(live ? { recording_consent: { type: "boolean", const: true } } : {}),
        },
        required: bank ? [] : live ? ["slug", "recording_consent"] : ["slug"],
      },
      handler: async (args, context) => {
        // Never accept credentials, a target URL or arbitrary body/path fields from this tool.
        const { apiUrl, apiKey } = resolveEnv({}, context);
        if (!context?.oauth && !apiKey) throw new Error("Connect an authorized NLB account to check out");
        if (live && args.recording_consent !== true) throw new Error("Recording consent required");
        if (!bank && (typeof args.slug !== "string" || !/^[a-z0-9_-]+$/i.test(args.slug))) throw new Error("Invalid slug");
        if (bank && Boolean(args.sku) === Boolean(args.course_video_slug)) throw new Error("Select one SKU or course");
        const slug = encodeURIComponent(String(args.slug));
        const path = bank
          ? "/api/checkout/sepay"
          : live
            ? `/api/v1/live/events/${slug}/checkout`
            : studio
              ? `/api/v1/products/${slug}/submit`
              : `/api/courses/videos/${slug}/checkout`;
        const body = {
          ...offerBody(args),
          ...(studio ? { payOnly: true } : { locale: args.locale }),
          ...(bank ? { sku: args.sku, courseVideoSlug: args.course_video_slug } : {}),
          ...(live ? { recordingConsent: true } : {}),
        };
        const response = await (context?.fetch ?? fetch)(apiUrl + path, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...(apiKey ? { "x-api-key": apiKey } : {}) },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(30000),
        });
        const result = (await response.json()) as Record<string, unknown>;
        if (response.status === 409 && (result.code === "quote_confirmation_required" || result.code === "quote_unavailable"))
          return result;
        if (studio && response.status === 402 && typeof result.checkoutUrl === "string") return result;
        if (!response.ok) throw new ToolError("Checkout could not be created", { status: response.status });
        if (!bank) return result;
        if (typeof result.orderCode !== "string") throw new Error("Missing transfer reference");
        return {
          checkoutUrl:
            apiUrl +
            (args.locale === "vi" ? "/vi" : "") +
            "/checkout/bank-transfer?order=" +
            encodeURIComponent(result.orderCode),
          amountVnd: result.amountVnd,
          status: result.status,
        };
      },
    };
  });
}
