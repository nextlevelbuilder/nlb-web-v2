import { z } from "zod";

export const referralFields = {
  campaign: z.string().trim().min(1).max(128).optional(),
  referralCode: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]{4,32}$/)
    .optional(),
  quoteId: z.string().min(1).max(128).optional(),
  withoutReferral: z.boolean().optional(),
};

export const referralCheckoutProperties = {
  campaign: { type: "string", maxLength: 128 },
  referralCode: { type: "string", pattern: "^[a-zA-Z0-9-]{4,32}$" },
  quoteId: { type: "string", maxLength: 128, description: "Send quote.id after the buyer confirms the current price." },
  withoutReferral: { type: "boolean", description: "Only after the buyer chooses regular checkout instead of the offer." },
};

export const referralCheckoutConflict = {
  description:
    "quote_confirmation_required returns the buyer-only quote before any payment. Show the price and repeat the request with quoteId after confirmation, or withoutReferral when explicitly declined. For quote_unavailable, retry or let the buyer choose regular pricing.",
  content: {
    "application/json": {
      schema: {
        type: "object",
        properties: {
          code: { type: "string" },
          quote: {
            type: "object",
            properties: {
              id: { type: "string" },
              currency: { type: "string", enum: ["usd", "vnd"] },
              priceMinor: { type: "integer" },
              baseDiscount: { type: "integer" },
              shared: { type: "integer" },
              buyerPays: { type: "integer" },
              memberDiscount: { type: "boolean" },
              memberPriceEstimate: { type: "integer", nullable: true },
            },
          },
        },
      },
    },
  },
};
