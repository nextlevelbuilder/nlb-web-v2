---
name: nlb-course-video-publish
description: Internal NLB admin skill. Publish NLB Weekly session recordings as paid course videos on nextlevelbuilder.io — find what is pending in a recordings folder, prepare each session with one command (join split files, chunked Gemini transcript, digest and a house-style draft), confirm, then upload signed-only to Cloudflare Stream, publish (creates the Polar product) and store the transcript.
user-invocable: true
when_to_use: "Use when an NLB admin wants to post new NLB Weekly recordings (record-YYMMDD.mp4, or split record-YYMMDD-01/-02) to the Courses page, review which recordings are already up, or asks how to upload a course video."
category: internal-ops
keywords: [nextlevelbuilder, courses, nlb-weekly, cloudflare-stream, polar, upload, admin, transcript]
argument-hint: "<recordings-dir | record-YYMMDD.mp4...> [--staging]"
metadata:
  author: Next Level Builders
  version: "0.2.0"
  repository: "https://github.com/nextlevelbuilder/nlb-web-v2"
  internal: true
---

# NLB course video publish (`nlb-course-video-publish`)

Internal skill for NLB admins. It turns NLB Weekly recordings into published course videos with the conventions of the catalogue on `/courses`. Background and the access model: [docs/courses.md](../../docs/courses.md).

The heavy work (ffmpeg, transcription, summarising) runs in scripts and Gemini, not in the agent's context. **Do not read `part-*.md` or `transcript.md`, and do not spawn agents to read them**: `draft.json` plus `digest.md` (about 10k characters for two hours) hold everything needed to review a listing. Always read both: a draft can be fluent and wrong.

## Requirements

- `ffmpeg`/`ffprobe` and `multix` with `GEMINI_API_KEY`.
- An **admin** API key in `NLB_API_KEY` for publishing only. In this repo the production key is `NLB_WEB_ADMIN_API_KEY_PRODUCTION` in `.env`: `set -a; . ./.env; set +a; export NLB_API_KEY="$NLB_WEB_ADMIN_API_KEY_PRODUCTION"`. Never echo it.
- Run from a checkout of the `dev` branch (or newer) so the CLI matches the server's validation.

## Conventions (match the existing catalogue)

| Field | Rule | Example |
|---|---|---|
| Week | Highest published `weekNumber` + 1, in recording-date order. Whether a session without a recording keeps its number is not settled (the catalogue skips #19, but 14/11/2026 took none): ask the user when there is a gap. | `44`, `45`, `46` for 07/11, 21/11, 28/11 |
| Title | `NLB Weekly #<week>: <topic>`; at most 64 characters (Polar product name limit), so the topic gets about 48 | `NLB Weekly #45: Offer B2B, định giá dự án và quản lý kỳ vọng` |
| Slug | ASCII of the title (the CLI derives it) | `nlb-weekly-45-offer-b2b-dinh-gia-du-an-va-quan-ly-ky-vong` |
| Description | 2–3 sentences of concrete content, then `Diễn giả: <name> · YYYY-MM-DD` (the CLI appends it) | |
| Price | `900` (9 USD), `usd`, locale `vi`. Locked once published. | |
| Files | `record-YYMMDD.mp4`; a split session is `record-YYMMDD-01.mp4`, `record-YYMMDD-02.mkv`, … | |

Speakers with diacritics: Cường Võ (Zoom "Media EGANY"), Duy Nguyễn ("Zuey"), Việt Trần (200Lab, "200lab Education"), Toàn Tony.

## Workflow

```text
[1. Pending] -> [2. Prepare] -> [3. Review drafts] -> [4. Confirm] -> [5. Publish] -> [6. Verify]
```

1. **Pending**: `node packages/cli/bin/nlb.js courses pending "<dir>"` (build once with `npm run build -w @nextlevelbuilder/contracts -w @nextlevelbuilder/cli`) lists each session as published (#week, slug, transcript) or pending with a suggested week. Sessions older than the newest published one get no suggestion. MCP: `course_find_recordings` with the dates.
2. **Prepare**: `npm run courses:prepare -- "<dir>"` (or `--dates 261121,261128`). For each pending session it joins split parts, transcribes 10-minute chunks in parallel, writes `.recordings/record-YYMMDD/transcript.md`, `digest.md` and `draft.json` (topic, speaker, description, week, uncertain names, video path, duration), and prints a short summary with the title length. Reruns reuse finished steps; delete `draft*` in the session folder to redraft. `--dates` also prepares a published session (to fill a missing transcript); never publish such a draft as a new video, `publish-recording` refuses a date or week that is already published.
3. **Review**: read `draft.json` and `digest.md` (mandatory). Check that the speaker leads the digest's sections and that every claim of the description appears in it; a draft with the wrong speaker or topic has read fluently before. Fix the topic (title ≤ 64), speaker and description in `draft.json`; check the names listed under `uncertainNames`. Avoid wording that could embarrass a named person or product.
4. **Confirm** titles, speakers, week numbers and the 9 USD price with the user in one question unless they already approved them. Ask about gaps in the week numbers (a session that was not recorded).
5. **Publish**, oldest first: `npm run courses:publish -- <video> --draft <draft.json> --transcript-file <transcript.md>` (add `--dry-run` first when unsure). `<video>` is the `video` path in `draft.json` (the joined file for split sessions). The command uploads with tus, waits for Stream, registers, publishes and stores the transcript under the final title. It is idempotent:
   - an already published slug is skipped, and a missing transcript is filled in;
   - if it stops after the upload, rerun with the printed `--stream-uid <uid>`;
   - a draft left by a failed run is refreshed instead of failing on `slug_taken`.
6. **Verify**: `nlb courses pending "<dir>"` shows every session as published with a transcript; `/vi/courses/<slug>` answers 200. Fix a published description with `course_update_video` or `PATCH /api/courses/videos/<slug>`.

Use `--url https://staging.nextlevelbuilder.io` (CLI) or `NLB_API_URL` (scripts) with the staging admin key to rehearse.

## MCP path

`course_find_recordings` / `course_list_videos` with `compact: true` → `course_create_upload` → `nlb courses put <file> <uploadUrl>` (an agent cannot stream a multi-GB file through MCP) → `course_get_upload` until `ready` → `course_create_video` with `durationSec` → `course_publish_video` → `course_set_transcript`.

## Safety

- Publishing creates a real Polar product and is visible to everyone; confirm first (step 4).
- Do not edit D1 or Stream directly; if a fix needs that, ask the user and back up first.
- Never print or commit `.env*`, `.dev.vars`, API keys or the one-time upload URL.

## Report

For each video: week, slug, URL (`https://nextlevelbuilder.io/courses/<slug>`), duration, transcript stored, and any uncertain names.
