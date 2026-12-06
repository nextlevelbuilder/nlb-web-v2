import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createProgram } from "../src/cli.js";
import { dateFromRecordingName, groupRecordings, nextWeekNumber, recordingStatuses, slugifyTitle, tusUpload, type CourseVideo } from "../src/api/courses-client.js";

const BASE = "https://staging.nextlevelbuilder.io";
const KEY = "nlb_live_coursestest";
const UID = "abcdefabcdefabcdefabcdefabcdefab";
const UPLOAD_URL = "https://upload.videodelivery.net/tus/abc";

const published = [
  { id: "1", slug: "nlb-weekly-40-x", title: "NLB Weekly #40: X", description: "", locale: "vi", weekNumber: 40, durationSec: 3600, priceCents: 900, currency: "usd", thumbnailUrl: null, publishedAt: "2026-10-11T00:00:00.000Z" }
];

function recording(name = "record-261107.mp4", bytes = 10) {
  const dir = mkdtempSync(join(tmpdir(), "nlb-courses-"));
  const file = join(dir, name);
  writeFileSync(file, Buffer.alloc(bytes, 1));
  return file;
}

type Route = (url: URL, init: RequestInit) => Response | undefined;

/** Answers each request with the first route that returns a response; records every call. */
function server(...routes: Route[]) {
  return vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    for (const route of routes) {
      const res = route(url, init);
      if (res) return res;
    }
    return Response.json({ error: "unexpected", code: "unexpected" }, { status: 500 });
  });
}

const on = (method: string, path: string, res: () => Response): Route => (url, init) =>
  (init.method ?? "GET") === method && url.pathname === path ? res() : undefined;

function tusRoutes(size: number): Route[] {
  return [
    (url, init) => (url.href === UPLOAD_URL && init.method === "HEAD" ? new Response(null, { status: 200, headers: { "Upload-Offset": "0" } }) : undefined),
    (url, init) => (url.href === UPLOAD_URL && init.method === "PATCH" ? new Response(null, { status: 204, headers: { "Upload-Offset": String(size) } }) : undefined)
  ];
}

async function run(args: string[], fetchFn: ReturnType<typeof server>) {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const err = vi.spyOn(console, "error").mockImplementation(() => {});
  const deps = { fetchFn: fetchFn as unknown as typeof fetch, sleep: async () => {} };
  await createProgram({ courses: deps }).parseAsync(["node", "nlb", "courses", ...args, "--api-key", KEY, "--url", BASE]);
  return { log, err, json: () => JSON.parse(String(log.mock.calls.at(-1)?.[0])) };
}

const calls = (fetchFn: ReturnType<typeof server>) =>
  fetchFn.mock.calls.map(([u, i]) => `${(i as RequestInit | undefined)?.method ?? "GET"} ${new URL(String(u)).pathname}`);
const bodyOf = (fetchFn: ReturnType<typeof server>, method: string, path: string) => {
  const hit = fetchFn.mock.calls.find(([u, i]) => (i as RequestInit).method === method && new URL(String(u)).pathname === path);
  return JSON.parse(String((hit![1] as RequestInit).body));
};

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = 0;
});

describe("course helpers", () => {
  it("derives slug, date and next week the way existing videos are named", () => {
    expect(slugifyTitle("NLB Weekly #43: Grok bot và công ty một người")).toBe("nlb-weekly-43-grok-bot-va-cong-ty-mot-nguoi");
    expect(slugifyTitle("NLB Weekly #41: Bài học triển khai AI cho doanh nghiệp")).toBe("nlb-weekly-41-bai-hoc-trien-khai-ai-cho-doanh-nghiep");
    expect(dateFromRecordingName("G:\\records\\record-261031.mp4")).toBe("2026-10-31");
    expect(dateFromRecordingName("talk.mp4")).toBeUndefined();
    expect(nextWeekNumber([{ weekNumber: 40 }, { weekNumber: null }, { weekNumber: 12 }])).toBe(41);
  });

  it("resumes a tus upload from the server offset after a failed chunk", async () => {
    const file = recording("clip.mp4", 8);
    let patches = 0;
    const fetchFn = vi.fn(async (_u: string | URL | Request, init: RequestInit = {}) => {
      if (init.method === "HEAD") return new Response(null, { headers: { "Upload-Offset": patches === 0 ? "0" : "4" } });
      patches++;
      if (patches === 2) return new Response("boom", { status: 500 });
      const offset = Number((init.headers as Record<string, string>)["Upload-Offset"]);
      return new Response(null, { status: 204, headers: { "Upload-Offset": String(offset + 4) } });
    });
    await tusUpload(file, UPLOAD_URL, { fetchFn: fetchFn as unknown as typeof fetch, chunkBytes: 4 });
    const offsets = fetchFn.mock.calls.filter(([, i]) => i?.method === "PATCH").map(([, i]) => (i!.headers as Record<string, string>)["Upload-Offset"]);
    expect(offsets).toEqual(["0", "4", "4"]);
    for (const [, init] of fetchFn.mock.calls) expect((init!.headers as Record<string, string>).Authorization).toBeUndefined();
  });
});

describe("recordings on disk", () => {
  const listed = (week: number, date: string, extra: Partial<CourseVideo> = {}): CourseVideo =>
    ({ ...published[0], slug: `w${week}`, weekNumber: week, description: `Tóm tắt.\n\nDiễn giả: Cường Võ · ${date}`, ...extra });

  it("groups split sessions and ignores transcripts, chats and audio", () => {
    const sessions = groupRecordings([
      "record-261107-02.mkv", "record-261107-01.mp4", "record-261121.mp4", "record-261121.vtt", "record-261205-chat.txt",
      "record-261205.m4a", "record-261205.mp4", "nlb-week-01-251108.mp4", "desktop.ini"
    ]);
    expect(sessions).toEqual([
      { key: "261107", date: "2026-11-07", parts: ["record-261107-01.mp4", "record-261107-02.mkv"] },
      { key: "261121", date: "2026-11-21", parts: ["record-261121.mp4"] },
      { key: "261205", date: "2026-12-05", parts: ["record-261205.mp4"] }
    ]);
  });

  it("matches sessions to published videos by date and numbers the rest in date order", () => {
    const sessions = groupRecordings(["record-261031.mp4", "record-261107.mp4", "record-261121.mp4", "record-261128.mp4"]);
    // recordedOn wins; servers without it fall back to the speaker line.
    const statuses = recordingStatuses(sessions, [listed(43, "2026-10-31"), listed(44, "1999-01-01", { recordedOn: "2026-11-21" })]);
    expect(statuses.map((s) => [s.session.key, s.video?.weekNumber ?? null, s.suggestedWeek])).toEqual([
      ["261031", 43, null],
      // Older than the newest published recording: the week is a human call.
      ["261107", null, null],
      ["261121", 44, null],
      ["261128", null, 45]
    ]);
  });

  it("lists pending sessions with the files to publish", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nlb-records-"));
    for (const name of ["record-261031.mp4", "record-261107-01.mp4", "record-261107-02.mkv"]) writeFileSync(join(dir, name), "");
    const fetchFn = server(on("GET", "/api/courses/videos", () => Response.json({ data: [listed(43, "2026-10-31", { hasTranscript: true })] })));
    const { json } = await run(["pending", dir, "--json"], fetchFn);
    expect(json()).toEqual([
      { date: "2026-10-31", files: [join(dir, "record-261031.mp4")], published: { weekNumber: 43, slug: "w43", hasTranscript: true }, suggestedWeek: null },
      { date: "2026-11-07", files: [join(dir, "record-261107-01.mp4"), join(dir, "record-261107-02.mkv")], published: null, suggestedWeek: 44 }
    ]);
  });
});

describe("nlb courses publish-recording", () => {
  const args = ["--title", "Chủ đề mới", "--speaker", "Duy Nguyễn", "--description", "Tóm tắt buổi.", "--json"];

  it("uploads, waits for Stream, registers and publishes with the house conventions", async () => {
    const file = recording();
    let polls = 0;
    const fetchFn = server(
      on("GET", "/api/courses/videos", () => Response.json({ data: published })),
      on("POST", "/api/courses/uploads", () => Response.json({ data: { streamUid: UID, uploadUrl: UPLOAD_URL } }, { status: 201 })),
      on("GET", `/api/courses/uploads/${UID}`, () =>
        Response.json({ data: { streamUid: UID, state: polls++ ? "ready" : "inprogress", pctComplete: 50, readyToStream: polls > 1, requireSignedUrls: true, durationSec: 5400, errorReason: null } })
      ),
      on("POST", "/api/courses/videos", () => Response.json({ data: {} }, { status: 201 })),
      on("POST", "/api/courses/videos/nlb-weekly-41-chu-de-moi/publish", () => Response.json({ data: { ...published[0], slug: "nlb-weekly-41-chu-de-moi" } })),
      ...tusRoutes(10)
    );
    const { json } = await run(["publish-recording", file, ...args], fetchFn);
    expect(json()).toMatchObject({ success: true, streamUid: UID });
    expect(bodyOf(fetchFn, "POST", "/api/courses/uploads")).toEqual({ name: "41 - 2026-11-07 - Duy Nguyễn - Chủ đề mới", sizeBytes: 10 });
    expect(bodyOf(fetchFn, "POST", "/api/courses/videos")).toEqual({
      slug: "nlb-weekly-41-chu-de-moi",
      title: "NLB Weekly #41: Chủ đề mới",
      description: "Tóm tắt buổi.\n\nDiễn giả: Duy Nguyễn · 2026-11-07",
      locale: "vi",
      weekNumber: 41,
      priceCents: 900,
      currency: "usd",
      thumbnailUrl: null,
      streamUid: UID,
      durationSec: 5400
    });
    expect(calls(fetchFn).at(-1)).toBe("POST /api/courses/videos/nlb-weekly-41-chu-de-moi/publish");
  });

  it("is idempotent: skips published slugs and refreshes a draft left by an earlier run", async () => {
    const already = server(on("GET", "/api/courses/videos", () => Response.json({ data: [...published, { ...published[0], slug: "nlb-weekly-41-chu-de-moi", weekNumber: 41 }] })));
    const first = await run(["publish-recording", recording(), ...args, "--week", "41"], already);
    expect(first.json()).toMatchObject({ alreadyPublished: true });
    expect(calls(already)).toEqual(["GET /api/courses/videos"]);
    vi.restoreAllMocks();

    const draft = server(
      on("GET", "/api/courses/videos", () => Response.json({ data: published })),
      on("GET", `/api/courses/uploads/${UID}`, () => Response.json({ data: { streamUid: UID, state: "ready", pctComplete: 100, readyToStream: true, requireSignedUrls: true, durationSec: 60, errorReason: null } })),
      on("POST", "/api/courses/videos", () => Response.json({ error: "taken", code: "slug_taken" }, { status: 409 })),
      on("PATCH", "/api/courses/videos/nlb-weekly-41-chu-de-moi", () => Response.json({ data: {} })),
      on("POST", "/api/courses/videos/nlb-weekly-41-chu-de-moi/publish", () => Response.json({ data: published[0] }))
    );
    await run(["publish-recording", recording(), ...args, "--stream-uid", UID], draft);
    expect(calls(draft)).not.toContain("POST /api/courses/uploads");
    expect(bodyOf(draft, "PATCH", "/api/courses/videos/nlb-weekly-41-chu-de-moi")).toMatchObject({ streamUid: UID, durationSec: 60 });
    expect(bodyOf(draft, "PATCH", "/api/courses/videos/nlb-weekly-41-chu-de-moi").slug).toBeUndefined();
  });

  it("dry run writes nothing and refuses a video that is not signed-only", async () => {
    const dry = server(on("GET", "/api/courses/videos", () => Response.json({ data: published })));
    const { json } = await run(["publish-recording", recording(), ...args, "--dry-run"], dry);
    expect(json()).toMatchObject({ dryRun: true, video: { slug: "nlb-weekly-41-chu-de-moi" } });
    expect(calls(dry)).toEqual(["GET /api/courses/videos"]);
    vi.restoreAllMocks();

    const open = server(
      on("GET", "/api/courses/videos", () => Response.json({ data: published })),
      on("GET", `/api/courses/uploads/${UID}`, () => Response.json({ data: { streamUid: UID, state: "ready", pctComplete: 100, readyToStream: true, requireSignedUrls: false, durationSec: 60, errorReason: null } }))
    );
    const res = await run(["publish-recording", recording(), ...args, "--stream-uid", UID], open);
    expect(res.json()).toMatchObject({ success: false });
    expect(res.json().error).toContain("not signed-only");
    expect(process.exitCode).toBe(1);
  });

  it("takes the topic, speaker, summary and week from a draft and stores the transcript under the final title", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nlb-draft-"));
    const draftFile = join(dir, "draft.json");
    const transcriptFile = join(dir, "transcript.md");
    writeFileSync(draftFile, JSON.stringify({ topic: "Chủ đề nháp", speaker: "Cường Võ", description: "Tóm tắt nháp.", week: 45 }));
    writeFileSync(transcriptFile, "# NLB Weekly · 2026-11-07\n\n[00:00:01] Xin chào\n");
    const slug = "nlb-weekly-45-chu-de-nhap";
    const fetchFn = server(
      on("GET", "/api/courses/videos", () => Response.json({ data: published })),
      on("GET", `/api/courses/uploads/${UID}`, () => Response.json({ data: { streamUid: UID, state: "ready", pctComplete: 100, readyToStream: true, requireSignedUrls: true, durationSec: 60, errorReason: null } })),
      on("POST", "/api/courses/videos", () => Response.json({ data: {} }, { status: 201 })),
      on("POST", `/api/courses/videos/${slug}/publish`, () => Response.json({ data: { ...published[0], slug } })),
      on("PUT", `/api/courses/videos/${slug}/transcript`, () => Response.json({ data: { slug, totalChars: 40, source: "gemini", updatedAt: "2026-12-05T00:00:00.000Z" } }))
    );
    const { json } = await run(["publish-recording", recording(), "--draft", draftFile, "--transcript-file", transcriptFile, "--stream-uid", UID, "--json"], fetchFn);
    expect(json()).toMatchObject({ success: true, transcriptChars: 40 });
    expect(bodyOf(fetchFn, "POST", "/api/courses/videos")).toMatchObject({
      slug,
      title: "NLB Weekly #45: Chủ đề nháp",
      description: "Tóm tắt nháp.\n\nDiễn giả: Cường Võ · 2026-11-07",
      weekNumber: 45
    });
    expect(bodyOf(fetchFn, "PUT", `/api/courses/videos/${slug}/transcript`)).toEqual({ content: "# NLB Weekly #45: Chủ đề nháp\n\n[00:00:01] Xin chào\n", source: "gemini" });
    expect(calls(fetchFn).at(-1)).toBe(`PUT /api/courses/videos/${slug}/transcript`);
  });

  it("fills in a missing transcript when the video is already published", async () => {
    const transcriptFile = join(mkdtempSync(join(tmpdir(), "nlb-draft-")), "transcript.md");
    writeFileSync(transcriptFile, "# x\n\n[00:00:01] A\n");
    const slug = "nlb-weekly-41-chu-de-moi";
    const fetchFn = server(
      on("GET", "/api/courses/videos", () => Response.json({ data: [...published, { ...published[0], slug, weekNumber: 41, hasTranscript: false }] })),
      on("PUT", `/api/courses/videos/${slug}/transcript`, () => Response.json({ data: { slug, totalChars: 20, source: "gemini", updatedAt: "2026-12-05T00:00:00.000Z" } }))
    );
    const { json } = await run(["publish-recording", recording(), ...args, "--week", "41", "--transcript-file", transcriptFile], fetchFn);
    expect(json()).toMatchObject({ alreadyPublished: true, transcriptChars: 20 });
    expect(calls(fetchFn)).toEqual(["GET /api/courses/videos", `PUT /api/courses/videos/${slug}/transcript`]);
  });

  it("refuses a second video for a date or week that is already published under another slug", async () => {
    const taken = { ...published[0], slug: "nlb-weekly-41-chu-de-cu", weekNumber: 41, description: "Tóm tắt.\n\nDiễn giả: Duy Nguyễn · 2026-11-07" };
    const fetchFn = server(on("GET", "/api/courses/videos", () => Response.json({ data: [...published, taken] })));
    const sameDate = await run(["publish-recording", recording(), ...args, "--week", "42"], fetchFn);
    expect(sameDate.json().error).toContain("already published as nlb-weekly-41-chu-de-cu");
    vi.restoreAllMocks();
    const sameWeek = await run(["publish-recording", recording("record-261114.mp4"), ...args, "--week", "41"], fetchFn);
    expect(sameWeek.json().error).toContain("already published as nlb-weekly-41-chu-de-cu");
    expect(calls(fetchFn).every((c) => c === "GET /api/courses/videos")).toBe(true);
  });

  it("requires a topic and speaker from the flags or the draft, and an existing transcript file", async () => {
    const fetchFn = server(on("GET", "/api/courses/videos", () => Response.json({ data: published })));
    const noTopic = await run(["publish-recording", recording(), "--speaker", "X", "--description", "Y", "--json"], fetchFn);
    expect(noTopic.json().error).toContain("--title");
    vi.restoreAllMocks();
    const missing = await run(["publish-recording", recording(), ...args, "--transcript-file", join(tmpdir(), "no-such-transcript.md")], fetchFn);
    expect(missing.json().error).toContain("Transcript file not found");
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("rejects a title over the 64-character Polar limit before uploading", async () => {
    const fetchFn = server(on("GET", "/api/courses/videos", () => Response.json({ data: published })));
    // "NLB Weekly #41: " is 16 characters, so the topic may use 48.
    const res = await run(["publish-recording", recording(), ...args, "--title", "x".repeat(49)], fetchFn);
    expect(res.json()).toMatchObject({ success: false });
    expect(res.json().error).toContain("the limit is 64");
    expect(res.json().error).toContain("at most 48 characters");
    expect(calls(fetchFn)).toEqual(["GET /api/courses/videos"]);
  });

  it("names the failing field of a validation error", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "nlb-courses-")), "video.json");
    writeFileSync(file, JSON.stringify({ slug: "x-y", title: "x".repeat(65), priceCents: 900 }));
    const fetchFn = server(
      on("POST", "/api/courses/videos", () =>
        Response.json(
          { error: "Invalid request data", code: "validation_failed", details: [{ path: ["title"], message: "Title must be at most 64 characters (the Polar product name limit)" }] },
          { status: 400 }
        )
      )
    );
    const { json } = await run(["create", file, "--json"], fetchFn);
    expect(json()).toMatchObject({ success: false, status: 400, code: "validation_failed" });
    expect(json().error).toContain("title: Title must be at most 64 characters");
  });

  it("surfaces admin errors from the API", async () => {
    const fetchFn = server(on("POST", "/api/courses/videos/x/publish", () => Response.json({ error: "Forbidden", code: "forbidden" }, { status: 403 })));
    const { json } = await run(["publish", "x", "--json"], fetchFn);
    expect(json()).toMatchObject({ success: false, status: 403, code: "forbidden" });
    expect(json().error).toContain("admin account");
  });
});

describe("nlb courses transcript", () => {
  const SLUG = "nlb-weekly-41-x";
  const path = `/api/courses/videos/${SLUG}/transcript`;

  it("follows nextOffset to read the whole transcript into a file", async () => {
    const pages: Record<string, unknown> = {
      "0": { slug: SLUG, title: "T", totalChars: 12, offset: 0, content: "[00:00:01] A\n\n", nextOffset: 14 },
      "14": { slug: SLUG, title: "T", totalChars: 26, offset: 14, content: "[00:10:00] B\n", nextOffset: null }
    };
    const fetchFn = server((url, init) =>
      (init.method ?? "GET") === "GET" && url.pathname === path ? Response.json({ data: pages[url.searchParams.get("offset")!] }) : undefined
    );
    const out = join(mkdtempSync(join(tmpdir(), "nlb-transcript-")), "t.md");
    const { json } = await run(["transcript", SLUG, "--out", out, "--json"], fetchFn);
    expect(json()).toMatchObject({ slug: SLUG, file: out });
    expect(readFileSync(out, "utf8")).toBe("[00:00:01] A\n\n[00:10:00] B\n");
    expect(calls(fetchFn)).toEqual([`GET ${path}`, `GET ${path}`]);
  });

  it("uploads a transcript file as an admin", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "nlb-transcript-")), "t.md");
    writeFileSync(file, "[00:00:01] Xin chào");
    const fetchFn = server(on("PUT", path, () => Response.json({ data: { slug: SLUG, totalChars: 19, source: "gemini", updatedAt: "2026-10-31T00:00:00.000Z" } })));
    await run(["transcript-set", SLUG, file, "--source", "gemini", "--json"], fetchFn);
    expect(bodyOf(fetchFn, "PUT", path)).toEqual({ content: "[00:00:01] Xin chào", source: "gemini" });
  });
});
