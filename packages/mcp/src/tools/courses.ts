import { z, type ZodType, type ZodTypeDef } from "zod";
import { ToolError, type ToolContext } from "../tool-context.js";
import type { McpToolDefinition, resolveToolEnv } from "./index.js";

type ResolveToolEnv = typeof resolveToolEnv;

const credentialArgs = { api_key: z.string().optional(), api_url: z.string().optional() };
const credentialProps = {
  api_key: { type: "string", description: "NLB admin API key; otherwise uses the configured NLB_API_KEY (ignored for OAuth calls)" },
  api_url: { type: "string", description: "Allowed directory API endpoint (optional)" }
};

const ADMIN_NOTE = "Requires an admin identity (OAuth mcp:write as an admin, or an admin API key).";
const slugSchema = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Expected a lowercase-hyphen slug").max(120);
const streamUidSchema = z.string().regex(/^[a-f0-9]{32}$/, "Expected 32 lowercase hex characters");
const slugProp = { type: "string", pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$", maxLength: 120, description: "Video slug, e.g. nlb-weekly-41-bai-hoc-trien-khai-ai-cho-doanh-nghiep" };
const streamUidProp = { type: "string", pattern: "^[a-f0-9]{32}$", description: "Stream video uid (from course_create_upload)" };

const videoFieldProps = {
  title: { type: "string", minLength: 3, maxLength: 64, description: "3–64 characters (it becomes the Polar product name), e.g. \"NLB Weekly #41: …\"" },
  description: { type: "string", maxLength: 5000, description: "Summary, then a blank line and \"Diễn giả: <name> · YYYY-MM-DD\"" },
  locale: { type: "string", enum: ["en", "vi"], description: "Default vi" },
  weekNumber: { type: ["integer", "null"], minimum: 0, maximum: 1000 },
  streamUid: { type: ["string", "null"], pattern: "^[a-f0-9]{32}$" },
  durationSec: { type: "integer", minimum: 0, description: "From course_get_upload once ready" },
  priceCents: { type: "integer", minimum: 50, description: "Minor units; NLB Weekly recordings use 900 (9 USD). Locked once published." },
  currency: { type: "string", pattern: "^[a-zA-Z]{3}$", description: "Default usd" },
  thumbnailUrl: { type: ["string", "null"], description: "https URL or null" }
};

function parseArgs<T>(schema: ZodType<T, ZodTypeDef, unknown>, args: unknown, tool: string): T {
  const result = schema.safeParse(args);
  if (!result.success) {
    const details = result.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }));
    throw new ToolError(`Invalid arguments for ${tool}: ${details.map((d) => (d.path ? `${d.path}: ${d.message}` : d.message)).join("; ")}`, { details });
  }
  return result.data;
}

interface CourseCall {
  method: "GET" | "POST" | "PATCH" | "PUT";
  path: string;
  body?: unknown;
  /** Public reads never borrow the server's configured API key. */
  anonymous?: boolean;
  /** Replaces the admin-oriented hint on 401/403. */
  authHint?: string;
}

async function courseRequest(
  resolveEnv: ResolveToolEnv,
  args: { api_key?: string; api_url?: string },
  context: ToolContext | undefined,
  call: CourseCall
): Promise<unknown> {
  const { apiUrl, apiKey } = resolveEnv(args, context);
  const headers: Record<string, string> = { Accept: "application/json" };
  if (apiKey && !call.anonymous) {
    headers.Authorization = `Bearer ${apiKey}`;
    headers["x-api-key"] = apiKey;
  }
  if (call.body !== undefined) headers["Content-Type"] = "application/json";
  const response = await (context?.fetch ?? fetch)(`${apiUrl}${call.path}`, {
    method: call.method,
    headers,
    body: call.body !== undefined ? JSON.stringify(call.body) : undefined,
    signal: AbortSignal.timeout(20000)
  });
  const text = await response.text();
  let json: unknown;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = undefined;
  }
  if (!response.ok) {
    // Courses routes answer `{ error, code, details? }`.
    const body = json as { error?: unknown; code?: unknown; details?: unknown } | undefined;
    const code = typeof body?.code === "string" ? body.code : undefined;
    const baseMessage = typeof body?.error === "string" ? body.error : (text.trim().slice(0, 500) || response.statusText || "Request failed");
    // Name the failing fields of a `validation_failed` body, e.g. "title: Title must be at most 64 characters …".
    const issues = Array.isArray(body?.details)
      ? (body.details as Array<{ path?: unknown; message?: unknown }>)
          .filter((issue) => typeof issue?.message === "string")
          .map((issue) => (Array.isArray(issue.path) && issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : String(issue.message)))
      : [];
    const message = issues.length ? `${baseMessage} (${issues.join("; ")})` : baseMessage;
    const data: Record<string, unknown> = { status: response.status };
    if (code) data.code = code;
    if (body?.details !== undefined) data.details = body.details;
    if (response.status === 401 || response.status === 403) {
      data.hint = call.authHint ?? (context?.oauth
        ? "The NLB API rejected this OAuth identity; course management requires an admin account connected with mcp:write."
        : "Course management requires an admin account API key (api_key or NLB_API_KEY).");
    }
    throw new ToolError(`Courses API error (HTTP ${response.status}${code ? ` ${code}` : ""}: ${message})`, data);
  }
  if (json === undefined) throw new Error(`Courses API returned a non-JSON response for ${call.path}`);
  return json;
}

const enc = encodeURIComponent;

const ListArgs = z.object({ compact: z.boolean().optional(), ...credentialArgs }).strict();
const FindRecordingsArgs = z.object({
  dates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD")).min(1).max(60),
  ...credentialArgs
}).strict();

interface CatalogueVideo {
  slug: string;
  title: string;
  description: string;
  weekNumber: number | null;
  durationSec: number;
  hasTranscript?: boolean;
  speaker?: string | null;
  recordedOn?: string | null;
}

/** Recording date of a listed video: the API's recordedOn, else the date on its "Diễn giả: … · YYYY-MM-DD" line. */
const recordedOnOf = (v: CatalogueVideo) => v.recordedOn ?? /(?:Diễn giả|Speakers?)\s*:[^\n]*·\s*(\d{4}-\d{2}-\d{2})\s*$/imu.exec(v.description)?.[1] ?? null;

/** The catalogue without descriptions: a few hundred bytes per video instead of a paragraph. */
const compactVideo = (v: CatalogueVideo) => ({
  weekNumber: v.weekNumber,
  slug: v.slug,
  title: v.title,
  recordedOn: recordedOnOf(v),
  speaker: v.speaker ?? null,
  durationSec: v.durationSec,
  hasTranscript: Boolean(v.hasTranscript)
});

const nextWeek = (videos: CatalogueVideo[]) => videos.reduce((max, v) => Math.max(max, v.weekNumber ?? 0), 0) + 1;
const CreateUploadArgs = z.object({
  name: z.string().trim().min(1).max(200),
  size_bytes: z.number().int().min(1),
  max_duration_sec: z.number().int().min(1).max(21600).optional(),
  ...credentialArgs
}).strict();
const UploadStatusArgs = z.object({ stream_uid: streamUidSchema, ...credentialArgs }).strict();
const CreateVideoArgs = z.object({ video: z.object({ slug: slugSchema }).passthrough(), ...credentialArgs }).strict();
const UpdateVideoArgs = z.object({ slug: slugSchema, changes: z.record(z.unknown()), ...credentialArgs }).strict();
const SlugArgs = z.object({ slug: slugSchema, ...credentialArgs }).strict();
const GetTranscriptArgs = z.object({
  slug: slugSchema,
  offset: z.number().int().min(0).optional(),
  max_chars: z.number().int().min(1).max(50000).optional(),
  query: z.string().trim().min(2).max(200).optional(),
  ...credentialArgs
}).strict();
const SetTranscriptArgs = z.object({
  slug: slugSchema,
  content: z.string().min(1),
  source: z.string().trim().min(1).max(40).optional(),
  ...credentialArgs
}).strict();

const TRANSCRIPT_HINT =
  "Transcripts are for members who bought the video or have an active Premium/VIP plan: connect the NLB MCP server with OAuth (mcp:read) as that account, or pass its API key. Plans: https://nextlevelbuilder.io/#pricing.";

/**
 * Builds the Courses tools over `/api/courses/*`. The admin tools reserve a signed-only Stream upload,
 * read its processing status, register the video as a draft and publish it (which creates the Polar product).
 * The web validates every body and checks the admin role, so the tools only shape arguments.
 */
export function createCourseTools(resolveEnv: ResolveToolEnv): McpToolDefinition[] {
  return [
    {
      name: "course_list_videos",
      description: "List published course videos (NLB Weekly recordings and others) with slug, title, description, weekNumber, recordedOn, speaker, duration, price and hasTranscript (members with access can read it with course_get_transcript). Pass compact: true to drop descriptions and prices (much smaller); use the full list only to imitate the description style. Public; no auth required.",
      inputSchema: {
        type: "object",
        properties: { compact: { type: "boolean", description: "Only weekNumber, slug, title, recordedOn, speaker, durationSec and hasTranscript, plus nextWeekNumber" }, ...credentialProps }
      },
      handler: async (args, context) => {
        const a = parseArgs(ListArgs, args, "course_list_videos");
        const result = await courseRequest(resolveEnv, a, context, { method: "GET", path: "/api/courses/videos", anonymous: true });
        if (!a.compact) return result;
        const videos = (result as { data: CatalogueVideo[] }).data;
        return { data: videos.map(compactVideo), nextWeekNumber: nextWeek(videos) };
      }
    },
    {
      name: "course_find_recordings",
      description: "Check which NLB Weekly recording dates are already on /courses: for each YYYY-MM-DD returns the published video (weekNumber, slug, title, hasTranscript) or null, plus nextWeekNumber for the rest. Use it before publishing record-YYMMDD files (YYMMDD 261121 is 2026-11-21). Public; no auth required.",
      inputSchema: {
        type: "object",
        properties: {
          dates: { type: "array", items: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" }, minItems: 1, maxItems: 60, description: "Recording dates, e.g. [\"2026-11-21\"]" },
          ...credentialProps
        },
        required: ["dates"]
      },
      handler: async (args, context) => {
        const a = parseArgs(FindRecordingsArgs, args, "course_find_recordings");
        const videos = ((await courseRequest(resolveEnv, a, context, { method: "GET", path: "/api/courses/videos", anonymous: true })) as { data: CatalogueVideo[] }).data;
        const byDate = new Map(videos.map((v) => [recordedOnOf(v), v] as const));
        const recordings = a.dates.map((date) => {
          const v = byDate.get(date);
          return { date, video: v ? { weekNumber: v.weekNumber, slug: v.slug, title: v.title, hasTranscript: Boolean(v.hasTranscript) } : null };
        });
        return { data: { recordings, nextWeekNumber: nextWeek(videos) } };
      }
    },
    {
      name: "course_get_transcript",
      description: "Read the verbatim transcript of a course video (Vietnamese, paragraphs prefixed with [hh:mm:ss]). Pages by characters: read from offset 0 and follow data.nextOffset until it is null. Pass query to get only the matching paragraphs (case- and diacritic-insensitive) with their offsets. Videos with a transcript show hasTranscript: true in course_list_videos. Requires an account that bought the video or has an active Premium/VIP plan (OAuth mcp:read, or that account's API key).",
      inputSchema: {
        type: "object",
        properties: {
          slug: slugProp,
          offset: { type: "integer", minimum: 0, description: "Character offset; default 0" },
          max_chars: { type: "integer", minimum: 1, maximum: 50000, description: "Page size; default 20000" },
          query: { type: "string", minLength: 2, maxLength: 200, description: "Return only paragraphs containing this text" },
          ...credentialProps
        },
        required: ["slug"]
      },
      handler: async (args, context) => {
        const a = parseArgs(GetTranscriptArgs, args, "course_get_transcript");
        const params = new URLSearchParams();
        if (a.offset !== undefined) params.set("offset", String(a.offset));
        if (a.max_chars !== undefined) params.set("limit", String(a.max_chars));
        if (a.query) params.set("q", a.query);
        const qs = params.size ? `?${params}` : "";
        return courseRequest(resolveEnv, a, context, { method: "GET", path: `/api/courses/videos/${enc(a.slug)}/transcript${qs}`, authHint: TRANSCRIPT_HINT });
      }
    },
    {
      name: "course_set_transcript",
      description: `Create or replace the transcript of a course video (markdown, paragraphs prefixed with [hh:mm:ss]). ${ADMIN_NOTE}`,
      inputSchema: {
        type: "object",
        properties: {
          slug: slugProp,
          content: { type: "string", description: "Full transcript markdown" },
          source: { type: "string", maxLength: 40, description: "Where it came from, e.g. gemini or manual" },
          ...credentialProps
        },
        required: ["slug", "content"]
      },
      handler: async (args, context) => {
        const a = parseArgs(SetTranscriptArgs, args, "course_set_transcript");
        const body = { content: a.content, ...(a.source ? { source: a.source } : {}) };
        return courseRequest(resolveEnv, a, context, { method: "PUT", path: `/api/courses/videos/${enc(a.slug)}/transcript`, body });
      }
    },
    {
      name: "course_create_upload",
      description: `Step 1 of publishing a course video: reserve a signed-only Cloudflare Stream video and get a one-time tus upload URL. Send the file to data.uploadUrl with the tus protocol (\`nlb courses put <file> <uploadUrl>\` does it), then poll course_get_upload. The URL needs no credentials. ${ADMIN_NOTE}`,
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", maxLength: 200, description: "Stream dashboard name, e.g. \"41 - 2026-10-17 - Cường Võ\"" },
          size_bytes: { type: "integer", minimum: 1, description: "Exact file size in bytes" },
          max_duration_sec: { type: "integer", minimum: 1, maximum: 21600, description: "Default 21600 (6 h)" },
          ...credentialProps
        },
        required: ["name", "size_bytes"]
      },
      handler: async (args, context) => {
        const a = parseArgs(CreateUploadArgs, args, "course_create_upload");
        const body = { name: a.name, sizeBytes: a.size_bytes, ...(a.max_duration_sec ? { maxDurationSec: a.max_duration_sec } : {}) };
        return courseRequest(resolveEnv, a, context, { method: "POST", path: "/api/courses/uploads", body });
      }
    },
    {
      name: "course_get_upload",
      description: `Step 2: read the Stream processing status of an upload: state (pendingupload, queued, inprogress, ready, error), readyToStream, requireSignedUrls and durationSec. Register the video once state is ready. ${ADMIN_NOTE}`,
      inputSchema: { type: "object", properties: { stream_uid: streamUidProp, ...credentialProps }, required: ["stream_uid"] },
      handler: async (args, context) => {
        const a = parseArgs(UploadStatusArgs, args, "course_get_upload");
        return courseRequest(resolveEnv, a, context, { method: "GET", path: `/api/courses/uploads/${enc(a.stream_uid)}` });
      }
    },
    {
      name: "course_create_video",
      description: `Step 3: register a draft course video. The server re-confirms signed-only playback on Stream. A taken slug fails with 409 slug_taken. ${ADMIN_NOTE}`,
      inputSchema: {
        type: "object",
        properties: {
          video: { type: "object", properties: { slug: slugProp, ...videoFieldProps }, required: ["slug", "title", "priceCents"] },
          ...credentialProps
        },
        required: ["video"]
      },
      handler: async (args, context) => {
        const a = parseArgs(CreateVideoArgs, args, "course_create_video");
        return courseRequest(resolveEnv, a, context, { method: "POST", path: "/api/courses/videos", body: a.video });
      }
    },
    {
      name: "course_update_video",
      description: `Change fields of a course video (partial): title, description, weekNumber, durationSec, thumbnailUrl, streamUid, or status draft/archived. Price and currency are locked once published. ${ADMIN_NOTE}`,
      inputSchema: {
        type: "object",
        properties: {
          slug: slugProp,
          changes: { type: "object", properties: { ...videoFieldProps, status: { type: "string", enum: ["draft", "archived"] } } },
          ...credentialProps
        },
        required: ["slug", "changes"]
      },
      handler: async (args, context) => {
        const a = parseArgs(UpdateVideoArgs, args, "course_update_video");
        return courseRequest(resolveEnv, a, context, { method: "PATCH", path: `/api/courses/videos/${enc(a.slug)}`, body: a.changes });
      }
    },
    {
      name: "course_publish_video",
      description: `Step 4: publish a draft video. Creates its one-time Polar product (idempotent) and lists it on /courses. ${ADMIN_NOTE}`,
      inputSchema: { type: "object", properties: { slug: slugProp, ...credentialProps }, required: ["slug"] },
      handler: async (args, context) => {
        const a = parseArgs(SlugArgs, args, "course_publish_video");
        return courseRequest(resolveEnv, a, context, { method: "POST", path: `/api/courses/videos/${enc(a.slug)}/publish` });
      }
    }
  ];
}
