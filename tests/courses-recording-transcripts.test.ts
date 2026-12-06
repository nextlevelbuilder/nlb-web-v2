import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { absoluteMarks, mergeChunkTranscripts, pool } from "../scripts/courses/lib/recording-transcripts.mjs";

describe("course recording transcripts", () => {
  it("turns chunk-relative marks into absolute [hh:mm:ss] marks", () => {
    expect(absoluteMarks("[00:05] A\n\n[9:59] B\n\n[1:02:03] C", 3600)).toBe("[01:00:05] A\n\n[01:09:59] B\n\n[02:02:03] C");
  });

  it("merges chunk transcripts in order, keeping only each model answer", () => {
    const dir = mkdtempSync(join(tmpdir(), "nlb-chunks-"));
    writeFileSync(join(dir, "part-01.md"), "[part-01.mp3]\nStatus: success\nResult:\n[00:10] Hai\n");
    writeFileSync(join(dir, "part-00.md"), "[part-00.mp3]\nStatus: success\nResult:\n[00:00] Một\n");
    writeFileSync(join(dir, "digest-00.md"), "Result:\nnot a transcript\n");
    expect(mergeChunkTranscripts(dir, "NLB Weekly · 2026-11-21")).toBe("# NLB Weekly · 2026-11-21\n\n[00:00:00] Một\n\n[00:10:10] Hai\n");
  });

  it("runs every item with bounded concurrency", async () => {
    let active = 0;
    let peak = 0;
    const done: number[] = [];
    await pool([1, 2, 3, 4, 5], 2, async (n: number) => {
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      done.push(n);
      active--;
    });
    expect(done.sort()).toEqual([1, 2, 3, 4, 5]);
    expect(peak).toBe(2);
  });
});
