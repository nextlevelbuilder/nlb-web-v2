import { referralFields, referralCheckoutConflict } from "./referrals/checkout-fields";
import { zodToJsonSchema } from "zod-to-json-schema";
import { z } from "zod";
import { TrafficEventSchema } from "@nextlevelbuilder/contracts";
import { createCourseVideoSchema, updateCourseVideoSchema, courseCheckoutSchema, createCourseUploadSchema } from "./courses/course-video-schemas";
import { putTranscriptSchema } from "./courses/course-transcript-service";
import { chatLeadSchema } from "./chat/chat-lead-service";
import { onboardingProfileSchema } from "./onboarding/status";
import { openApiSpec } from "./openapi";
import { livePaths, liveSchemas } from "./live/openapi";
import { affiliatePaths, affiliateSchemas } from "./referrals/openapi";
import { evidencePaths } from "./builder-league/openapi/evidence";

// Non-versioned site integrations are discoverable here without making them part of the stable v1 contract.
const siteRoutes = [
  ["get", "/openapi.json", "Full HTTP API specification"],
  ["get", "/api/openapi.json", "Published API specification"],
  ["get", "/api/docs", "Redirect to the API reference"],
  ["get", "/api/markdown", "Render a page as Markdown"],
  ["get", "/api/admin/chat-leads", "List chat leads", "admin"],
  ["get", "/api/admin/onboarding/jobs", "List onboarding jobs", "admin"],
  ["post", "/api/admin/onboarding/jobs", "Retry onboarding work", "admin"],
  ["get", "/api/auth/{all}", "Better Auth session and OAuth handlers"],
  ["post", "/api/auth/{all}", "Better Auth authentication handlers"],
  ["get", "/api/chat/catalog", "Read website offers for chat"],
  ["get", "/api/chat/status", "Check chat availability"],
  ["post", "/api/chat/leads", "Submit a chat lead"],
  ["get", "/api/dewee/{path}", "Read from the chat widget gateway"],
  ["post", "/api/dewee/{path}", "Send a chat widget request"],
  ["options", "/api/dewee/{path}", "Chat gateway preflight"],
  ["post", "/api/checkout", "Start a Polar checkout"],
  ["post", "/api/checkout/sepay", "Start a bank transfer checkout", "caller"],
  ["get", "/api/checkout/sepay/{code}", "Read bank transfer checkout status", "caller"],
  ["post", "/api/courses/uploads", "Create a course upload", "admin"],
  ["get", "/api/courses/uploads/{uid}", "Read upload status", "admin"],
  ["get", "/api/courses/videos", "List published course videos"],
  ["post", "/api/courses/videos", "Create a draft video", "admin"],
  ["get", "/api/courses/videos/{slug}", "Read a course video"],
  ["patch", "/api/courses/videos/{slug}", "Edit a course video", "admin"],
  ["post", "/api/courses/videos/{slug}/checkout", "Start a video checkout", "caller"],
  ["post", "/api/courses/videos/{slug}/publish", "Publish a video", "admin"],
  ["post", "/api/courses/videos/{slug}/token", "Request authorized playback", "caller"],
  ["get", "/api/courses/videos/{slug}/transcript", "Read a video transcript", "caller"],
  ["put", "/api/courses/videos/{slug}/transcript", "Update a video transcript", "admin"],
  ["post", "/api/onboarding/profile", "Save onboarding profile", "member"],
  ["post", "/api/onboarding/retry", "Retry onboarding", "member"],
  ["get", "/api/onboarding/status", "Read onboarding progress", "member"],
  ["post", "/api/onboarding/upgrade", "Start a membership upgrade", "member"],
  ["delete", "/api/onboarding/connections/{provider}", "Disconnect a provider", "member"],
  ["get", "/api/onboarding/discord/start", "Start Discord linking", "member"],
  ["get", "/api/onboarding/discord/callback", "Complete Discord linking"],
  ["post", "/api/onboarding/telegram/join-link", "Issue a Telegram invite", "member"],
  ["post", "/api/onboarding/telegram/link", "Link Telegram", "member"],
  ["post", "/api/traffic", "Record site traffic"],
  ["post", "/api/traffic/posthog", "Capture a page view"],
  ["get", "/api/traffic/realtime", "Read aggregate traffic"],
  ["post", "/api/telegram/webhook", "Receive Telegram updates", "webhook"],
  ["post", "/api/webhooks/polar", "Receive Polar events", "webhook"],
  ["post", "/api/webhooks/sepay", "Receive SePay events", "webhook"],
  ["post", "/api/webhooks/ekyc/sumsub", "Receive verification events", "webhook"],
] as const;

const bodies: Record<string, z.ZodTypeAny> = {
  "post /api/admin/onboarding/jobs": z.object({ id: z.string().min(1).max(64) }),
  "post /api/chat/leads": chatLeadSchema,
  "post /api/checkout": z.object({
    productId: z.string(), customerEmail: z.string().email().optional(), productSlug: z.string().optional(),
    locale: z.enum(["en", "vi"]).optional(), ...referralFields,
  }),
  "post /api/checkout/sepay": z.object({
    ...referralFields,
    sku: z.enum(["premium_quarterly", "premium_annual", "vip_quarterly", "vip_annual", "publishing_toolkit"]).optional(),
    courseVideoSlug: z.string().optional(), locale: z.enum(["en", "vi"]).optional(),
  }).describe("Pass exactly one of sku or courseVideoSlug"),
  "post /api/courses/uploads": createCourseUploadSchema,
  "post /api/courses/videos": createCourseVideoSchema,
  "patch /api/courses/videos/{slug}": updateCourseVideoSchema,
  "post /api/courses/videos/{slug}/checkout": courseCheckoutSchema.extend(referralFields),
  "put /api/courses/videos/{slug}/transcript": putTranscriptSchema,
  "post /api/onboarding/profile": onboardingProfileSchema,
  "post /api/traffic": TrafficEventSchema,
  "post /api/traffic/posthog": z.object({ visitorId: z.string().uuid(), path: z.string() }),
};

const sitePaths: Record<string, Record<string, unknown>> = {};
for (const [method, path, summary, access] of siteRoutes) {
  const session = access === "admin" || access === "member" || access === "caller";
  const keys = access === "caller" || (access === "admin" && path !== "/api/admin/onboarding/jobs");
  const body = bodies[method + " " + path];
  (sitePaths[path] ??= {})[method] = {
    summary, tags: ["Website integrations"],
    ...(session ? { security: [{ SessionAuth: [] }, ...(keys ? [{ BearerAuth: [] }, { ApiKeyAuth: [] }] : [])], description: access === "admin" ? "Administrator access required." : "Member access required." } : {}),
    ...(access === "webhook" ? { description: "Provider callback. Requires provider-specific authentication." } : {}),
    parameters: Array.from(path.matchAll(/\{(\w+)\}/g), ([, name]) => ({ name, in: "path", required: true, schema: { type: "string" } })),
    ...(body ? { requestBody: { content: { "application/json": { schema: zodToJsonSchema(body, { $refStrategy: "none" }) } } } } : {}),
    responses: {
      default: { description: summary },
      ...(method === "post" && path.includes("/checkout") ? { "409": referralCheckoutConflict } : {}),
      ...(session ? { "401": { description: "Sign in required" }, "403": { description: "Permission or entitlement required" } } : {}),
      ...(body ? { "400": { description: "Invalid input" } } : {}),
    },
  };
}

const evidence = evidencePaths["/api/v1/builder-evidence/{id}"] as { patch: Record<string, unknown> };
export const fullOpenApiSpec = {
  ...openApiSpec,
  info: { ...openApiSpec.info, title: "Next Level Builders HTTP API",
    description: "Complete HTTP route inventory. Live and affiliate operations depend on deployment flags. Website integrations include callbacks and catch-all handlers outside the stable v1 contract." },
  paths: {
    ...openApiSpec.paths, ...livePaths, ...affiliatePaths, ...sitePaths,
    "/api/v1/builder-evidence/{id}": { ...evidence, post: { ...evidence.patch, operationId: "postBuilderEvidenceEdit" } },
  },
  components: { ...openApiSpec.components, schemas: { ...openApiSpec.components.schemas, ...liveSchemas, ...affiliateSchemas } },
};
