// Shared helpers for the course recording scripts: chunked Gemini transcription through multix,
// merging chunk transcripts into one markdown file, and a small worker pool.
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Audio is split into 10-minute chunks: short enough that Gemini transcribes to the end of each one. */
export const CHUNK_SECONDS = 600;

export const TRANSCRIBE_PROMPT =
  "Transcribe this Vietnamese audio verbatim, in Vietnamese with full diacritics. Keep product, tool and person names exactly as spoken. " +
  "Start every paragraph with its [mm:ss] offset from the start of this audio. Do not summarise, translate or add headings.";

/** Runs a command, keeping stdout out of the console; rejects with the tail of stderr on a non-zero exit. */
export function run(cmd, cmdArgs, { stdout = false } = {}) {
  return new Promise((resolve, reject) => {
    // multix is a .cmd shim on Windows, which needs a shell to start.
    const child = spawn(cmd, cmdArgs, { stdio: ["ignore", stdout ? "pipe" : "ignore", "pipe"], shell: process.platform === "win32" && cmd === "multix" });
    let out = "";
    let err = "";
    child.stdout?.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(`${cmd} exited ${code}: ${err.slice(-300)}`))));
  });
}

const pad = (n) => String(n).padStart(2, "0");
export const stamp = (sec) => `${pad(Math.floor(sec / 3600))}:${pad(Math.floor((sec % 3600) / 60))}:${pad(sec % 60)}`;

/** True when a multix output file holds a successful result. */
export const isDone = (file) => existsSync(file) && readFileSync(file, "utf8").includes("Status: success");

/** The model's answer inside a multix output file (the text after its `Result:` line). */
export const resultOf = (file) => readFileSync(file, "utf8").split(/^Result:\s*$/m).pop().trim();

/** Runs one multix Gemini analysis into `output`, retrying up to three times; skips work already done. */
export async function geminiAnalyze(files, prompt, output) {
  if (isDone(output)) return;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await run("multix", ["gemini", "analyze", "--files", ...files, "--prompt", JSON.stringify(prompt), "--output", output]);
      if (isDone(output)) return;
    } catch (err) {
      if (attempt === 3) throw err;
    }
  }
  throw new Error(`Gemini analysis failed for ${files.join(", ")}`);
}

/** Transcribes `part-NN.mp3` into `part-NN.md` next to it. */
export const transcribeChunk = (part) => geminiAnalyze([part], TRANSCRIBE_PROMPT, part.replace(/\.mp3$/, ".md"));

/** Converts the [mm:ss] or [h:mm:ss] marks of one chunk into absolute [hh:mm:ss] marks. */
export function absoluteMarks(text, baseSeconds) {
  return text.replace(/\[(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\]/g, (_m, h, m, s) => `[${stamp(baseSeconds + Number(h ?? 0) * 3600 + Number(m) * 60 + Number(s))}]`);
}

/** Sorted `part-NN.md` chunk transcripts in a directory. */
export const chunkFiles = (dir) => readdirSync(dir).filter((f) => /^part-\d+\.md$/.test(f)).sort();

/** Joins the chunk transcripts of `dir` into one markdown transcript headed by `title`. */
export function mergeChunkTranscripts(dir, title) {
  const sections = chunkFiles(dir).map((file) => absoluteMarks(resultOf(join(dir, file)), Number(/part-(\d+)/.exec(file)[1]) * CHUNK_SECONDS));
  return `# ${title}\n\n${sections.join("\n\n")}\n`;
}

/** Runs `worker` over `items` with at most `size` in flight. */
export async function pool(items, size, worker) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) await worker(items[next++]);
  }));
}
