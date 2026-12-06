#!/usr/bin/env node
// Prepares NLB Weekly recordings for publishing, so an agent reads a short digest instead of a 100k-character transcript.
//
//   npm run courses:prepare -- <dir> [--dates 261121,261128] [--concurrency 4] [--no-draft]
//
// For every session in <dir> that is not on /courses yet (or every session named in --dates):
//   1. joins a split recording (record-YYMMDD-01.mp4 + record-YYMMDD-02.mkv) into record-YYMMDD.mp4;
//   2. cuts the audio into 10-minute chunks and transcribes them in parallel with multix/Gemini;
//   3. merges them into transcript.md with absolute [hh:mm:ss] marks;
//   4. summarises each chunk into a few bullets (digest.md) and drafts the topic, speaker and description
//      in the house style (draft.json), both with Gemini.
// Output lands in .recordings/record-YYMMDD/ (git-ignored); every step is skipped when its output exists, so an
// interrupted run continues. Then review draft.json and publish with
//   npm run courses:publish -- <video> --draft <draft.json> --transcript-file <transcript.md>
//
// Needs ffmpeg/ffprobe and multix (GEMINI_API_KEY). NLB_API_URL picks the site (default production). No API key is needed.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CHUNK_SECONDS, chunkFiles, geminiAnalyze, mergeChunkTranscripts, pool, resultOf, run, stamp, transcribeChunk } from "./lib/recording-transcripts.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const option = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const dir = args.find((a, i) => !a.startsWith("--") && !args[i - 1]?.match(/^--(dates|concurrency)$/));
if (!dir || !existsSync(dir)) {
  console.error("usage: npm run courses:prepare -- <recordings-dir> [--dates YYMMDD,…] [--concurrency 4] [--no-draft]");
  process.exit(1);
}
const onlyDates = option("dates", "").split(",").map((d) => d.trim()).filter(Boolean);
const concurrency = Number(option("concurrency", "4"));

// The CLI owns the recording grouping and the catalogue matching; build it once (fixed command, no user input).
const build = spawnSync("npm run build --silent -w @nextlevelbuilder/contracts -w @nextlevelbuilder/cli", { cwd: root, stdio: "inherit", shell: true });
if (build.status !== 0) process.exit(build.status ?? 1);
const { COURSE_VIDEO_TITLE_MAX, NlbCoursesClient, groupRecordings, recordedOnOf, recordingStatuses } = await import(pathToFileURL(join(root, "packages/cli/dist/api/courses-client.js")).href);

const apiUrl = (process.env.NLB_API_URL || "https://nextlevelbuilder.io").replace(/\/+$/, "");
const published = await new NlbCoursesClient({ baseUrl: apiUrl }).listVideos();
const statuses = recordingStatuses(groupRecordings(readdirSync(dir)), published).filter(({ session, video }) =>
  onlyDates.length ? onlyDates.includes(session.key) : !video
);
if (!statuses.length) {
  console.log("Nothing to prepare: every recording in this folder is on /courses (pass --dates YYMMDD to redo one).");
  process.exit(0);
}

const SPEAKERS = "Cường Võ (Zoom: Media EGANY), Duy Nguyễn (Zoom: Zuey), Việt Trần (200Lab, Zoom: 200lab Education), Toàn Tony";
const DIGEST_PROMPT =
  "Đây là transcript 10 phút của một buổi NLB Weekly (cộng đồng Next Level Builders). Tóm tắt thành 3–5 gạch đầu dòng tiếng Việt có dấu, " +
  "mỗi gạch một ý cụ thể dưới 30 từ (ai nói gì, công cụ, con số, kết luận). Cuối cùng thêm một dòng \"Tên riêng: …\" liệt kê tên người, sản phẩm, công cụ đúng như nghe được. " +
  "Không mở đầu, không kết luận chung chung.";

const ffmpegEncoders = spawnSync("ffmpeg", ["-hide_banner", "-encoders"], { encoding: "utf8" }).stdout ?? "";
const videoCodec = ffmpegEncoders.includes("h264_nvenc") ? ["-c:v", "h264_nvenc", "-preset", "p5", "-cq", "26"] : ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23"];

const durationOf = (file) => Math.round(Number(spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file], { encoding: "utf8" }).stdout.trim()) || 0);

/** Joins the parts of a split session into one 1080p H.264/AAC file. */
async function joinParts(inputs, out) {
  const filters = inputs.map((_, i) =>
    `[${i}:v]scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30[v${i}];[${i}:a]aresample=48000,aformat=channel_layouts=stereo[a${i}]`
  );
  const concat = `${inputs.map((_, i) => `[v${i}][a${i}]`).join("")}concat=n=${inputs.length}:v=1:a=1[v][a]`;
  await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...inputs.flatMap((f) => ["-i", f]), "-filter_complex", `${filters.join(";")};${concat}`,
    "-map", "[v]", "-map", "[a]", ...videoCodec, "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", out]);
}

/** Mono 16 kHz audio of all parts, cut into 10-minute part-NN.mp3 chunks. */
async function cutAudio(inputs, out) {
  const filter = inputs.length > 1
    ? `${inputs.map((_, i) => `[${i}:a]aresample=16000,aformat=channel_layouts=mono[a${i}]`).join(";")};${inputs.map((_, i) => `[a${i}]`).join("")}concat=n=${inputs.length}:v=0:a=1[a]`
    : "[0:a]aresample=16000,aformat=channel_layouts=mono[a]";
  for (const f of readdirSync(out).filter((name) => /^part-\d+\.mp3$/.test(name))) rmSync(join(out, f));
  await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...inputs.flatMap((f) => ["-i", f]), "-filter_complex", filter, "-map", "[a]",
    "-b:a", "24k", "-f", "segment", "-segment_time", String(CHUNK_SECONDS), "-reset_timestamps", "1", join(out, "part-%02d.mp3")]);
}

/** The JSON object inside a model answer, with or without a code fence. */
function parseJsonAnswer(text) {
  const body = text.replace(/^[\s\S]*?```(?:json)?\s*/i, "").replace(/```[\s\S]*$/, "");
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  return JSON.parse(body.slice(start, end + 1));
}

const report = [];

for (const { session, video: existing, suggestedWeek } of statuses) {
  const out = resolve(".recordings", `record-${session.key}`);
  mkdirSync(out, { recursive: true });
  const inputs = session.parts.map((p) => resolve(dir, p));
  const merged = inputs.length > 1 ? join(out, `record-${session.key}.mp4`) : inputs[0];
  const tag = `[${session.date}]`;
  try {
    // The video join (slow) runs beside the audio work; transcription only needs the audio.
    const videoJob = inputs.length > 1 && !existsSync(join(out, "video.done"))
      ? (console.log(`${tag} joining ${inputs.length} parts`), joinParts(inputs, merged).then(() => writeFileSync(join(out, "video.done"), "")))
      : Promise.resolve();
    // Hold a join failure until the audio work is done, then report it for this session only.
    let joinError;
    videoJob.catch((err) => (joinError = err));
    if (!existsSync(join(out, "audio.done"))) {
      await cutAudio(inputs, out);
      writeFileSync(join(out, "audio.done"), "");
    }
    const chunks = readdirSync(out).filter((f) => /^part-\d+\.mp3$/.test(f)).map((f) => join(out, f));
    console.log(`${tag} transcribing ${chunks.length} chunks`);
    await pool(chunks, concurrency, transcribeChunk);
    writeFileSync(join(out, "transcript.md"), mergeChunkTranscripts(out, `NLB Weekly · ${session.date}`));

    let draft;
    if (!flag("no-draft")) {
      // One short digest per chunk keeps the whole session (including its last part) in view for the draft.
      const files = chunkFiles(out);
      await pool(files, concurrency, async (file) => {
        const text = join(out, file.replace(/\.md$/, ".txt"));
        writeFileSync(text, resultOf(join(out, file)));
        await geminiAnalyze([text], DIGEST_PROMPT, join(out, file.replace(/^part-/, "digest-")));
      });
      const digest = files.map((file) => {
        const start = Number(/part-(\d+)/.exec(file)[1]) * CHUNK_SECONDS;
        return `## [${stamp(start)}–${stamp(start + CHUNK_SECONDS)}]\n${resultOf(join(out, file.replace(/^part-/, "digest-")))}`;
      }).join("\n\n");
      writeFileSync(join(out, "digest.md"), `# NLB Weekly · ${session.date}\n\n${digest}\n`);

      const weekLabel = suggestedWeek ?? existing?.weekNumber ?? "NN";
      const topicMax = COURSE_VIDEO_TITLE_MAX - `NLB Weekly #${weekLabel}: `.length;
      // Style examples: the latest listings, never this session's own (a redo would just copy it back).
      const examples = published.filter((v) => recordedOnOf(v) !== session.date).slice(-5).map((v) => `Tiêu đề: ${v.title}\nMô tả:\n${v.description}`).join("\n\n");
      // One plain-text input: multix reads .txt reliably, and the model sees the digest and the examples together.
      writeFileSync(join(out, "draft-input.txt"), `=== DIGEST CỦA BUỔI ${session.date} ===\n\n${digest}\n\n=== CÁC MỤC ĐÃ ĐĂNG (CHỈ ĐỂ THAM KHẢO VĂN PHONG, KHÔNG LẤY NỘI DUNG) ===\n\n${examples}\n`);
      const draftPrompt =
        `Phần DIGEST tóm tắt từng 10 phút của buổi NLB Weekly ngày ${session.date}; phần CÁC MỤC ĐÃ ĐĂNG chỉ để học văn phong. ` +
        `Soạn mục cho buổi này CHỈ từ nội dung DIGEST. Trả về DUY NHẤT một JSON: {"topic": "...", "speaker": "...", "description": "...", "uncertainNames": ["..."]}. ` +
        `topic: cụm tiếng Việt ngắn nêu chủ đề chính, tối đa ${topicMax} ký tự. description: 2–3 câu cụ thể bao quát cả buổi kể cả phần cuối, không có dòng "Diễn giả", ` +
        `không nêu chuyện có thể làm ai khó xử, bỏ con số khi các đoạn mâu thuẫn. speaker: chỉ họ tên người dẫn và nói chính trong DIGEST, viết đúng dấu, không ghi chú; diễn giả quen thuộc (tài khoản Zoom trong ngoặc): ${SPEAKERS}. ` +
        `uncertainNames: tên riêng trong DIGEST có thể bị nghe nhầm.`;
      await geminiAnalyze([join(out, "draft-input.txt")], draftPrompt, join(out, "draft-answer.md"));
      const answer = parseJsonAnswer(resultOf(join(out, "draft-answer.md")));
      draft = {
        date: session.date,
        week: suggestedWeek ?? existing?.weekNumber ?? null,
        topic: String(answer.topic ?? "").trim(),
        // Names only: the hints carry Zoom account names in brackets, which must not reach the listing.
        speaker: String(answer.speaker ?? "").replace(/\s*\([^)]*\)/g, "").trim(),
        description: String(answer.description ?? "").trim(),
        uncertainNames: Array.isArray(answer.uncertainNames) ? answer.uncertainNames.map(String) : [],
        video: merged,
        transcript: join(out, "transcript.md"),
        durationSec: 0
      };
    }
    await videoJob.catch(() => {});
    if (joinError) throw joinError;
    if (draft) {
      draft.durationSec = durationOf(merged);
      writeFileSync(join(out, "draft.json"), `${JSON.stringify(draft, null, 2)}\n`);
    }
    report.push({ session, out, merged, draft, existing });
  } catch (err) {
    process.exitCode = 1;
    console.error(`${tag} FAILED: ${err instanceof Error ? err.message : err}`);
  }
}

for (const { session, out, merged, draft, existing } of report) {
  console.log(`\n${session.date}${existing ? ` (already published as #${existing.weekNumber}: update that video instead of publishing again)` : ""}`);
  console.log(`  video:      ${merged}`);
  console.log(`  transcript: ${join(out, "transcript.md")}`);
  if (!draft) continue;
  const title = `NLB Weekly #${draft.week ?? "?"}: ${draft.topic}`;
  console.log(`  draft:      ${join(out, "draft.json")} · ${Math.round(draft.durationSec / 60)} min`);
  console.log(`  title:      ${title} (${title.length}/${COURSE_VIDEO_TITLE_MAX}${title.length > COURSE_VIDEO_TITLE_MAX ? ", TOO LONG" : ""})`);
  console.log(`  speaker:    ${draft.speaker}${draft.week === null ? "   week: pick by hand (older than the newest published)" : ""}`);
  if (draft.uncertainNames.length) console.log(`  check:      ${draft.uncertainNames.join("; ")}`);
}
if (report.some((r) => r.draft && !r.existing)) {
  console.log("\nReview each draft.json (digest.md has the per-chunk detail), then:");
  console.log("  npm run courses:publish -- <video> --draft <draft.json> --transcript-file <transcript.md> [--dry-run]");
}
