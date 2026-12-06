import { closeSync, openSync, readSync, statSync } from "node:fs";

export class CoursesApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "CoursesApiError";
    this.status = status;
    this.code = code;
  }
}

/** The title becomes the Polar product name, which Polar limits to 64 characters; the API rejects longer titles. */
export const COURSE_VIDEO_TITLE_MAX = 64;

/** Renders zod issues from a `validation_failed` body as ` (title: …; slug: …)` so the failing field is visible. */
function formatIssues(details: unknown): string {
  if (!Array.isArray(details)) return "";
  const parts = details
    .map((issue: { path?: unknown; message?: unknown }) => {
      if (typeof issue?.message !== "string") return null;
      const path = Array.isArray(issue.path) ? issue.path.join(".") : "";
      return path ? `${path}: ${issue.message}` : issue.message;
    })
    .filter((part): part is string => part !== null);
  return parts.length ? ` (${parts.join("; ")})` : "";
}

export interface CourseVideo {
  id: string;
  slug: string;
  title: string;
  description: string;
  locale: string;
  weekNumber: number | null;
  durationSec: number;
  priceCents: number;
  currency: string;
  thumbnailUrl: string | null;
  publishedAt: string | null;
  hasTranscript?: boolean;
  /** From the "Diễn giả: <name> · YYYY-MM-DD" line (servers that predate the field omit it). */
  speaker?: string | null;
  recordedOn?: string | null;
  status?: string;
  streamUid?: string | null;
}

export interface CourseVideoInput {
  slug: string;
  title: string;
  description?: string;
  locale?: "en" | "vi";
  weekNumber?: number | null;
  streamUid?: string | null;
  durationSec?: number;
  priceCents: number;
  currency?: string;
  thumbnailUrl?: string | null;
}

export interface TranscriptPage {
  slug: string;
  title: string;
  totalChars: number;
  offset: number;
  content: string;
  nextOffset: number | null;
}

export interface TranscriptSearch {
  slug: string;
  title: string;
  query: string;
  matches: Array<{ offset: number; text: string }>;
}

export interface StreamUpload {
  streamUid: string;
  uploadUrl: string;
}

export interface StreamUploadStatus {
  streamUid: string;
  state: string;
  pctComplete: number | null;
  readyToStream: boolean;
  requireSignedUrls: boolean;
  durationSec: number;
  errorReason: string | null;
}

export interface CoursesClientOptions {
  baseUrl: string;
  apiKey?: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

/** Talks to the admin course routes under `/api/courses/*` (not part of the public `/api/v1` contract). */
export class NlbCoursesClient {
  private readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: CoursesClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.apiKey = options.apiKey?.trim() || undefined;
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? 20000;
  }

  listVideos(): Promise<CourseVideo[]> {
    return this.request<CourseVideo[]>("GET", "/api/courses/videos", undefined, false);
  }

  createUpload(input: { name: string; sizeBytes: number; maxDurationSec?: number }): Promise<StreamUpload> {
    return this.request<StreamUpload>("POST", "/api/courses/uploads", input);
  }

  getUpload(streamUid: string): Promise<StreamUploadStatus> {
    return this.request<StreamUploadStatus>("GET", `/api/courses/uploads/${encodeURIComponent(streamUid)}`);
  }

  createVideo(input: CourseVideoInput): Promise<CourseVideo> {
    return this.request<CourseVideo>("POST", "/api/courses/videos", input);
  }

  updateVideo(slug: string, changes: Record<string, unknown>): Promise<CourseVideo> {
    return this.request<CourseVideo>("PATCH", `/api/courses/videos/${encodeURIComponent(slug)}`, changes);
  }

  publishVideo(slug: string): Promise<CourseVideo> {
    return this.request<CourseVideo>("POST", `/api/courses/videos/${encodeURIComponent(slug)}/publish`);
  }

  getTranscriptPage(slug: string, offset = 0, limit?: number): Promise<TranscriptPage> {
    const params = new URLSearchParams({ offset: String(offset) });
    if (limit) params.set("limit", String(limit));
    return this.request<TranscriptPage>("GET", `/api/courses/videos/${encodeURIComponent(slug)}/transcript?${params}`);
  }

  searchTranscript(slug: string, query: string): Promise<TranscriptSearch> {
    return this.request<TranscriptSearch>("GET", `/api/courses/videos/${encodeURIComponent(slug)}/transcript?${new URLSearchParams({ q: query })}`);
  }

  /** The whole transcript, following `nextOffset` page by page. */
  async getTranscript(slug: string): Promise<string> {
    let offset: number | null = 0;
    let content = "";
    while (offset !== null) {
      const page: TranscriptPage = await this.getTranscriptPage(slug, offset, 50000);
      content += page.content;
      offset = page.nextOffset;
    }
    return content;
  }

  setTranscript(slug: string, content: string, source?: string): Promise<{ slug: string; totalChars: number; source: string; updatedAt: string }> {
    return this.request("PUT", `/api/courses/videos/${encodeURIComponent(slug)}/transcript`, { content, ...(source ? { source } : {}) });
  }

  private async request<T>(method: string, path: string, body?: unknown, authed = true): Promise<T> {
    if (authed && !this.apiKey) throw new Error("An API key is required (an admin key for uploads, publishing and transcript-set): pass --api-key, set NLB_API_KEY, or run 'nlb config set api-key'.");
    const headers: Record<string, string> = { Accept: "application/json" };
    if (authed && this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
      headers["x-api-key"] = this.apiKey;
    }
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const url = `${this.baseUrl}${path}`;
    let response: Response;
    try {
      response = await this.fetchFn(url, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs)
      });
    } catch (err) {
      throw new Error(`Network request to ${url} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    const text = await response.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = undefined;
    }
    if (!response.ok) {
      // Course routes answer `{ error, code, details? }`.
      const err = json as { error?: unknown; code?: unknown; details?: unknown } | undefined;
      const code = typeof err?.code === "string" ? err.code : undefined;
      const message =
        response.status === 401
          ? "Sign-in required: the API key is missing, invalid or revoked."
          : response.status === 403
            ? "Course management requires an admin account API key."
            : (typeof err?.error === "string" ? err.error : response.statusText || "request failed") + formatIssues(err?.details);
      throw new CoursesApiError(response.status, `API Error (HTTP ${response.status}${code ? ` ${code}` : ""}: ${message})`, code);
    }
    const data = (json as { data?: unknown } | undefined)?.data;
    if (data === undefined) throw new Error(`API returned an unexpected response for ${path}`);
    return data as T;
  }
}

/** 50 MiB: Stream wants tus chunks in multiples of 256 KiB. */
export const TUS_CHUNK_BYTES = 256 * 1024 * 200;

export interface TusUploadOptions {
  fetchFn?: typeof fetch;
  chunkBytes?: number;
  maxAttempts?: number;
  onProgress?: (uploadedBytes: number, totalBytes: number) => void;
}

/**
 * Sends a file to a one-time tus upload URL (from `createUpload`). The URL carries its own authorization,
 * so no credentials are sent. Resumes from the server's offset when a chunk fails, so a rerun continues too.
 */
export async function tusUpload(filePath: string, uploadUrl: string, options: TusUploadOptions = {}): Promise<void> {
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const chunkBytes = options.chunkBytes ?? TUS_CHUNK_BYTES;
  const maxAttempts = options.maxAttempts ?? 5;
  const size = statSync(filePath).size;
  const tus = { "Tus-Resumable": "1.0.0" };

  const serverOffset = async (): Promise<number | undefined> => {
    try {
      const head = await fetchFn(uploadUrl, { method: "HEAD", headers: tus });
      const value = head.headers.get("upload-offset");
      return value === null ? undefined : Number(value);
    } catch {
      return undefined;
    }
  };

  let offset = (await serverOffset()) ?? 0;
  const fd = openSync(filePath, "r");
  try {
    while (offset < size) {
      const length = Math.min(chunkBytes, size - offset);
      const chunk = Buffer.alloc(length);
      readSync(fd, chunk, 0, length, offset);
      let lastError = "";
      let advanced = false;
      for (let attempt = 1; attempt <= maxAttempts && !advanced; attempt++) {
        try {
          const res = await fetchFn(uploadUrl, {
            method: "PATCH",
            headers: { ...tus, "Upload-Offset": String(offset), "Content-Type": "application/offset+octet-stream" },
            body: chunk
          });
          if (res.status === 204) {
            offset = Number(res.headers.get("upload-offset") ?? offset + length);
            advanced = true;
            break;
          }
          lastError = `HTTP ${res.status} ${(await res.text()).slice(0, 200)}`;
        } catch (err) {
          lastError = err instanceof Error ? err.message : String(err);
        }
        const recovered = await serverOffset();
        if (recovered !== undefined && recovered !== offset) {
          offset = recovered;
          advanced = true;
        }
      }
      if (!advanced) throw new Error(`Upload stopped at byte ${offset} of ${size}: ${lastError}`);
      options.onProgress?.(offset, size);
    }
  } finally {
    closeSync(fd);
  }
}

/** ASCII slug from a (Vietnamese) title: "NLB Weekly #41: Bài học" -> "nlb-weekly-41-bai-hoc". */
export function slugifyTitle(title: string): string {
  return title
    .replace(/[đĐ]/g, "d")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120)
    .replace(/-+$/g, "");
}

/** Recording date from a `record-YYMMDD.mp4` file name, as YYYY-MM-DD. */
export function dateFromRecordingName(filePath: string): string | undefined {
  const match = /record-(\d{2})(\d{2})(\d{2})/i.exec(filePath.split(/[\\/]/).pop() ?? "");
  if (!match) return undefined;
  const [, yy, mm, dd] = match;
  const date = `20${yy}-${mm}-${dd}`;
  return Number.isNaN(Date.parse(`${date}T00:00:00Z`)) ? undefined : date;
}

/** Next NLB Weekly number: one past the highest published week. */
export function nextWeekNumber(videos: Pick<CourseVideo, "weekNumber">[]): number {
  return videos.reduce((max, v) => Math.max(max, v.weekNumber ?? 0), 0) + 1;
}

/** Recording date of a published video: the API's `recordedOn`, else the date on its "Diễn giả: … · YYYY-MM-DD" line. */
export function recordedOnOf(video: Pick<CourseVideo, "description"> & { recordedOn?: string | null }): string | null {
  if (video.recordedOn) return video.recordedOn;
  return /(?:Diễn giả|Speakers?)\s*:[^\n]*·\s*(\d{4}-\d{2}-\d{2})\s*$/imu.exec(video.description)?.[1] ?? null;
}

/** `record-YYMMDD.mp4`, or one part of a split session: `record-YYMMDD-01.mp4`, `record-YYMMDD-02.mkv`. */
const RECORDING_FILE = /^record-(\d{6})(?:-(\d{1,2}))?\.(?:mp4|mkv|mov|m4v|webm)$/i;

/** One NLB Weekly session found on disk; `parts` holds more than one file when the recording was split. */
export interface RecordingSession {
  /** YYMMDD, as in the file name. */
  key: string;
  /** YYYY-MM-DD. */
  date: string;
  /** File names in playback order. */
  parts: string[];
}

/** Groups recording file names into sessions, oldest first. Other files (transcripts, chat logs, audio) are ignored. */
export function groupRecordings(fileNames: string[]): RecordingSession[] {
  const sessions = new Map<string, { date: string; parts: Array<{ name: string; order: number }> }>();
  for (const name of fileNames) {
    const match = RECORDING_FILE.exec(name);
    const date = match ? dateFromRecordingName(name) : undefined;
    if (!match || !date) continue;
    const session = sessions.get(match[1]) ?? { date, parts: [] };
    session.parts.push({ name, order: match[2] ? Number(match[2]) : 0 });
    sessions.set(match[1], session);
  }
  return [...sessions.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, s]) => ({ key, date: s.date, parts: s.parts.sort((a, b) => a.order - b.order).map((p) => p.name) }));
}

export interface RecordingStatus {
  session: RecordingSession;
  /** The published video recorded that day, if any. */
  video: CourseVideo | null;
  /**
   * Week number to publish an unpublished session with: one past the highest published week, counting up in date order.
   * Null when the session is older than the newest published recording (pick the week by hand).
   */
  suggestedWeek: number | null;
}

/** Matches sessions on disk to published videos by recording date and suggests week numbers for the rest. */
export function recordingStatuses(sessions: RecordingSession[], videos: CourseVideo[]): RecordingStatus[] {
  const byDate = new Map<string, CourseVideo>();
  for (const v of videos) {
    const date = recordedOnOf(v);
    if (date) byDate.set(date, v);
  }
  const newestPublished = [...byDate.keys()].sort().pop() ?? "";
  let next = nextWeekNumber(videos);
  return sessions.map((session) => {
    const video = byDate.get(session.date) ?? null;
    const suggestedWeek = video || session.date < newestPublished ? null : next++;
    return { session, video, suggestedWeek };
  });
}

/** Fields a prepared `draft.json` may supply to `publish-recording`. */
export interface RecordingDraft {
  topic?: string;
  title?: string;
  speaker?: string;
  description?: string;
  /** Null when prepare could not suggest one; publish-recording then requires --week. */
  week?: number | null;
}
