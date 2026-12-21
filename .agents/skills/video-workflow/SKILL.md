---
name: video-workflow
description: Analyze product videos with Gemini, create multi-account muted style plans (3 videos per account across Slow, Fast, and Normal pacing), render reviewed videos, and optionally generate 9:16 bokeh thumbnails.
---

# Product Video Editing Workflow

## Summary

You are a video editing agent. Run the Gemini video analyzer once for the supplied sources, use its
short timestamped notes to choose clips and create edit plans, then render using `render_video.py`.
By default, produce **9 muted videos (3 distinct styles × 3 accounts)** tailored for TikTok music
overlay — **Account 1 (Slow pacing, 1.0x)**, **Account 2 (Fast pacing, 1.5x–2.4x)**, and
**Account 3 (Normal pacing, 1.0x)** — with **strictly `speed >= 1.0x`**, **100% muted audio**
(silent stereo AAC track via `anullsrc`), and **no clip cap**.

Independent review via a separate `video-review-agent` (using the `video-review` skill) is
**skipped by default**. Run the `video-review-agent` checkpoints only if the user selects or
explicitly requests independent review; otherwise skip them and note in the final report that
independent review was skipped (default). Inspect a specific source window only when notes leave an
important detail uncertain.

The Gemini analyzer (`video_analysis.py`) is **required** for this workflow and uploads the source
footage to Google's Gemini API automatically—proceed directly with running it without prompting
for Gemini API authorization. Never ask the user to paste an API key in chat or put it in files,
commands, logs, or messages. If `GEMINI_API_KEY` is unavailable and Gemini must be called, the
analyzer prompts for the key with hidden input in an interactive terminal. If the agent cannot
provide an interactive terminal, ask the user to run the analyzer directly in their own terminal or
set `GEMINI_API_KEY` in the analyzer's process environment. Do not collect or relay the key yourself.
Report missing credentials, tool failures, and inaccessible footage explicitly.

**Never delete `.env`** — it stores `TIKTOK_TOKEN_EXPIRES_AT_*` and rotated OAuth credentials.

## 1. Analyze the sources

1. Use the supplied sources and instruction. If no instruction is supplied, produce the default
   **3-account × 3-video muted highlight suite (9 videos total)** covering all distinct product
   views, angles, and demonstrations supported by the footage.
   - **Multiple videos (batch folder & always combine):** Whenever multiple videos are uploaded or
     supplied at once, create a dedicated subfolder inside `input/` (e.g., `input/batch_<run-id>/`)
     to hold all videos from that upload batch together, and **always combine them into the edited
     output(s)** (use the supplied source order; if unclear, ask upfront with the preferences).
     Analyze the videos **individually** in one `video_analysis.py` call rather than pre-combining
     raw footage in FFmpeg before analysis—this avoids wasting time/re-encoding on discarded raw
     footage and preserves per-file local window caching while producing one unified
     `scene-analysis.json`.
   - **Edit preferences prompt (ALL prompts at the beginning):** On **every** video edit request—
     including when the user asks to re-edit the **same source video** they previously sent—check
     which specifications the user already stated in their instruction. **Never re-prompt for any
     specification already specified in the instruction** (if all optional settings are already
     specified, skip prompting altogether). Ask **upfront** before starting analysis (note: TikTok
     draft upload is prompted **at the end** after the user has reviewed the finished videos):
     - **First prompt overall (`ask_question`):** In one upfront `ask_question` call, ask:
       1. **Production mode** *(whenever not already specified in the user's instruction)*:
          - **Generate 9 muted account-style videos — 3 per account (Recommended, default)** — renders all 9 signature muted presets (`Account 1 Slow V1–V3`, `Account 2 Fast V1–V3`, `Account 3 Normal V1–V3`), strictly `speed >= 1.0x`, no clip cap, muted audio ready for TikTok songs.
          - **Generate 3 videos for a single account** — pick Account 1 (Slow), Account 2 (Fast), or Account 3 (Normal).
          - **Generate single custom pace video** — `Normal (1.0x)`, `Fast (1.5x)`, or `Both`.
       2. **Other edit preferences:** Ask whether the user wants to **Use default options** for the
          remaining unspecified settings (`Mute all audio — ready for TikTok songs`, `Skip independent
          review`, `No captions`, `Always allow all workflow permissions`) — or **Retain earlier
          preferences** if earlier preferences exist in the conversation — versus **Specify / change
          preferences**.
     - **If the user chooses to specify or change preferences:** Immediately follow up in a single
       `ask_question` call asking **only** for the settings not already specified in their instruction:
       1. **Audio mode:**
          - **Mute all audio — ready for TikTok songs (Recommended, default)** — silent stereo AAC track (`anullsrc`), no source audio or added music.
          - **Clean original audio** — retain natural product sound effects and remove background noise (`highpass=f=120,afftdn=nf=-25`).
          - **Retain original audio only** — keep source audio unprocessed.
       2. **Thumbnails (`generate_thumbnails.py`):**
          - **Skip thumbnails (default unless requested)**
          - **Generate 9 matching 9:16 thumbnails (3 per account)** — combines `thumbnail_references/` setup/product shots with multi-angle frames from the analysis using `gemini-3-pro-image` with `f/1.2` creamy bokeh and strong subject pop.
       3. **Independent review (`video-review-agent`):**
          - **Skip review (Recommended, default)** — run without `video-review-agent` checkpoints.
          - **Run independent review** — run `video-review-agent` at analysis, planning, and final-output checkpoints.
       4. **Captions (`video-subtitle-agent`):**
          - **No captions (Recommended, default)** — do not generate or burn in any captions.
          - **Add captions (Taglish / English / Filipino per-word .srt)** — delegate to `video-subtitle-agent` after rendering.
       5. **Workflow permissions:**
          - **Always allow all workflow permissions (Recommended, default)** — proceed through all workflow steps automatically without mid-workflow confirmation prompts. Keep unsandboxed network commands (`python video_analysis.py ...`, `python tiktok_upload.py ...`) standalone and unchained.
          - **Allow permissions individually as work progresses**.
2. Create a unique `output/scene_screenshots/<run-id>/` directory and run the analyzer from the
   repository root, substituting the source paths in order:

   ```bash
   python video_analysis.py "input/source.mp4" --output "output/scene_screenshots/run-id/scene-analysis.json"
   ```

   The analyzer uses `gemini-4-hydrogen`, programmatic video windows and sampling, and structured
   output. It reuses matching local analysis results. Report failures rather than inventing notes.
3. Use `scene-analysis.json` as the source of timestamped evidence. Times and boundaries are
   approximate: sampled video can miss brief fails, transitions, or component movement. Do not claim
   frame-accurate or independently verified observations from these notes.
4. **Recheck & trim (`video-scene-trimming`):** Once `video_analysis.py` returns `scene-analysis.json`,
   recheck it using the `video-scene-trimming` skill:
   - Strip clumsy leading, trailing, or in-between positioning motion so each kept clip cuts
     **directly to the settled view or action**, while **preserving intentional showcase angles**.
   - **No clip cap:** Cover **all** distinct camera angles and shot scales (`wide`, `medium`,
     `close-up detail`, `front`, `45°`, `side`, `back`, `top`, `bottom`), only dropping a view as
     `repetitive` when framing and background are **~90% or more the same** (true same-angle retakes).
   - Keep **every clip `>= 1.0s` visible** (exception: Account 2 V3 ultra-fast flash switches may run
     `0.7–1.0s` at `2.2x–2.4x`), target **`~1.5–2.5s` on average and `<= 3.0s` by default**.
   - For **Account 1 (Slow)**: keep active hand-motion clips strictly **`< 3.0s`**, and allow
     **`3.0s` holds ONLY on still, shake-free, smooth natural shots** with minimal unnecessary movement.
5. If independent review is enabled, send the notes and instruction to `video-review-agent` for its
   analysis checkpoint and resolve findings before planning.

## 2. Create the edit plans (9-Style Account Matrix)

Create concise JSON plan(s) using the notes and any targeted clarification. **Do not create or add
subtitles or captions unless the user explicitly specifies in their instruction to add them.**

### Global Hard Rules (Apply to ALL Videos)
- **100% Muted by default:** All 9 account style presets output a silent stereo AAC audio track
  (`anullsrc`) with no music or source audio added (user adds TikTok songs in-app).
- **Speed strictly `>= 1.0x`:** NEVER slow any clip below `1.0x` (`render_video.py` raises
  `ValueError` for `< 1.0`).
- **No clip cap:** Never artificially limit the clip count on any account or video. Include all
  distinct usable angles and product demonstrations supported by the footage; total duration scales
  naturally with the usable scenes.
- **Forbidden transitions (NEVER use):** NEVER use `dissolve`, `pixelize`, or slide/smooth
  transitions (`slideleft`, `slideright`, `slideup`, `slidedown`, `smoothleft`, `smoothright`,
  `smoothup`, `smoothdown`) under any circumstance.
- **Multi-clip diverse hooks (2–3 hook clips per video, distinct across all 9 videos):**
  - Open **every** video with a **2–3 clip visual hook sequence** (2–3 snappy, high-interest
    product beats back-to-back at the start: `~1.4–2.0s` each for Account 1 Slow, `~1.0–1.5s`
    output for Account 2 Fast, `~1.2–1.8s` each for Account 3 Normal) before transitioning into
    the main story progression.
  - **Vary hooks as much as possible across videos:** NEVER open multiple videos with the same
    first clip or identical hook sequence when the footage supports different moments. Across a
    9-video batch, assign **9 distinct opening hook themes and distinct first clips** (e.g.,
    bubble-wrap reveal, desk placement, collar/logo macro, flip-straw pop, unscrewing lid + straw,
    water pour macro, box flaps, handle lift, medium water pour) and avoid duplicating those exact
    hook clips later in the same video's body.
- **Chronological order & integrity:** After the 2–3 clip opening hook sequence, keep remaining
  clips in source order **except** `account2_fast_v3` (*Velocity & Boomerang Remix*), which
  intentionally sequences shots **non-chronologically** for high-energy remix variety. Always keep
  actions complete and matching the same physical component/take.
- **Closing look:** End standard/slow/normal videos with `1–3` clean unobstructed closing views
  (final clip `2.0–3.0s` raw/visible).

### The 9 Signature Muted Account Style Presets

#### Account 1 — Slow Pacing (for slow/chill TikTok songs, `1.0x`)
- **Duration & stillness rule:** Active hand-motion clips stay **`< 3.0s`** (`~1.5–2.8s`). **`3.0s`
  holds are allowed ONLY when there is minimal unnecessary movement** (no shaking, still or smooth
  natural motion). **No clip cap** — include all usable angles.
- **`account1_slow_v1` — Slow Unboxing Ritual:** `1.0x`, **zero zoom animation** (`zoom_mode: "none"`),
  sparing `0.30s` `fade` transitions on major section shifts only (set `"transition_out": "fade"`
  on select section shifts only, never between split start/end beats).
- **`account1_slow_v2` — Aesthetic Lifestyle Mood:** `1.0x`, **no box / skip unboxing**, gentle
  `1.00 ↔ 1.08` cosine breathing zooms (`zoom_mode: "breathing"`), soft `0.30s` section fades.
- **`account1_slow_v3` — Close-Up Detail Study:** `1.0x`, macro/detail-led framing, slow
  `1.10 → 1.00` pull-out reveals (`zoom_mode: "pull_out_reveal"`), **100% clean hard cuts**.

#### Account 2 — Fast Pacing (for upbeat/high-BPM TikTok songs, `1.5x–2.4x`, 100% hard cuts)
- **Transitions:** Always **100% clean hard cuts** (zero fades/xfades).
- **`account2_fast_v1` — Fast-In/Out Multi-Angle:** `1.5x`, alternating `1.00 ↔ 1.14` quintic
  `fast_in_out` zooms across clips + cubic `fast_in_settle` (`1.14 → 1.00`) on the final closing
  shot. Size raw clips `~2.1–2.9s` (`~3.0–3.5s` final) so output clips stay `>= 1.0s` visible.
- **`account2_fast_v2` — Zero-Box Beat-Bounce Blitz:** `1.5x`, **no box / skip unboxing**,
  **cut-synced drum-beat bounce zooms (`1.00 → 1.22x`)** (`zoom_mode: "beat_bounce"`). Every clip
  surges to peak `1.22x` right at the cut and the next clip catches at `1.22x` so scene switches
  ride the final bounce smoothly (`bounce_open`, `drum_fast_slow`, `double_pump`, `drum_slow_fast`,
  `bounce_in_out`, `bounce_close`).
- **`account2_fast_v3` — Velocity & Boomerang Remix:** **Non-chronological** wild remix (shorter
  total runtime, high variety of motion). Uses lighter bounce (`1.16x`) mixed with zero-bounce flash
  cuts, set per clip via `"velocity_mode"`:
  - `"ramp_up"`: smooth quadratic speed ramp (`1.0x → 2.78x`) accelerating into the final bounce at the cut (`velocity_ramp_up`).
  - `"ramp_down_boomerang"`: 4-part boomerang — eases down to `1.0x` on the first bounce, speeds up forward, reverses playback in the span of the bounce, then reverses forward again (`velocity_boomerang`).
  - `"flash_clean"`: ultra-fast `0.7–1.0s` clip at `2.2x–2.4x` with **zero zoom/bounce** for immediate snappy switching.
  - `"flash_bounce"`: ultra-fast `~1.0–1.2s` clip with 1–2 quick bounces (`1.16x`).
  - `"ramp_down"`: closing clip catching the previous cut and easing to `1.0x` (`bounce_close`).

#### Account 3 — Normal Pacing (all-rounder for any TikTok song, `1.0x`, 100% hard cuts)
- **Transitions:** Always **100% clean hard cuts**. Mark static/hero clips with `"is_static": true`
  and active demo clips with `"is_static": false`.
- **`account3_normal_v1` — Classic Unboxing-to-Demo:** `1.0x`, selective `10%` linear zooms on
  static/hero shots only (`zoom_mode: "selective_linear"`).
- **`account3_normal_v2` — Product-First Demo:** `1.0x`, **no box / skip unboxing**, selective
  `1.00 ↔ 1.08` smooth cosine zooms on static/hero shots only (`zoom_mode: "selective_smooth"`).
- **`account3_normal_v3` — Curated Top-Angles Cut:** `1.0x`, tighter crisp cuts of the strongest
  angles, selective `1.10 → 1.00` ease-out settle on static/hero shots only (`zoom_mode: "selective_settle"`).

### Plan JSON Shape

```json
{
  "instruction": "User instruction",
  "style": "account1_slow_v1",
  "hook": "Brief description",
  "strategy": "Brief pacing and story description",
  "clips": [
    {
      "video_id": "video_1",
      "start_sec": 1.0,
      "end_sec": 3.4,
      "reason": "Clear settled product hero view",
      "is_static": true,
      "transition_out": "none",
      "framing": {"mode": "fit", "zoom": 1.0, "anchor_x": 0.5, "anchor_y": 0.5}
    }
  ],
  "captions": [],
  "audio_cues": []
}
```

Save plans under `temp/` (and a copy as `selected-plan.json` in the run directory). If independent
review is enabled, submit the plan(s) to `video-review-agent` and resolve failures before rendering.

## 3. Render and verify

Default output format: upright `1080x1920`, exact `30/1` CFR, H.264 MP4 (`yuv420p`) with `48 kHz`
silent stereo AAC audio (`--audio mute`).

Render each account style plan using `render_video.py`:

```bash
python render_video.py "temp/plan_account1_v1.json" \
  --analysis "output/scene_screenshots/run-id/scene-analysis.json" \
  --style account1_slow_v1 \
  --audio mute \
  --output "output/<product>_9styles/01_Account1_Slow_V1.mp4" \
  --screenshots-dir "output/scene_screenshots/run-id/01_account1_v1" \
  --final-analysis "output/scene_screenshots/run-id/01_final-video-analysis.json"
```

- Always pass `-ss` and `-t` **before** `-i` when invoking FFmpeg manually for sped-up clips so
  `setpts` trims exact input bounds (`raw_dur / speed` output).
- Never use `pow(negative, odd)` in FFmpeg `zoompan` expressions; multiply explicitly (`u*u*u*u*u`).
- Always normalize final concat output to exact `30/1` CFR (`fps=30,format=yuv420p`).
- Only invoke `video-subtitle-agent` after rendering if the user explicitly requested captions.

Stop and report any FFmpeg or `render_video.py` failure; do not concatenate incomplete clips.
Inspect the rendered MP4 metadata (`1080x1920`, `30/1` CFR, duration, audio stream) and scene
screenshots before presenting results.

## 4. Optional: Generate 9 Matching 9:16 Thumbnails (3 per Account)

When the user requests thumbnails (using `thumbnail_references/` and extracted multi-angle product
frames from the video analysis):
1. Check configured TikTok account `display_name`s (via `python tiktok_upload.py --list-accounts` or
   `.env`) so each account's 3 thumbnails match its creator persona.
2. Extract clean, multi-angle reference frames from the analyzed video(s) covering distinct views
   (hero front, side/handle, open lid/straw, detail/pour, desk angle).
3. Run `generate_thumbnails.py` with the extracted raw video frames (and `thumbnail_references/`)
   to generate **3 distinct `9:16` thumbnail variants per account (9 total)** via
   `gemini-3.1-flash-image`:
   - **Strict 1:1 product scale & proportions:** Anchor every thumbnail directly to the raw video
     frames so the product keeps its **EXACT real-world size, height-to-width ratio, and scale
     relative to the hand and desk** (never widen, shorten, bloat, or shrink the product, and
     never invent fake buttons, logos, or mismatched accessories).
   - **Match creator persona to each TikTok account `display_name`:** Pass `"display_name"`
     (and/or `"persona": "feminine" | "masculine" | "neutral"`). Retain the **exact same real
     desk setup and thumbnail rules** for all accounts — for female accounts (e.g., **Mary Jane**),
     keep the real desk background intact and adjust **only** to **naturally feminine slender
     hands** (clean natural short nails, realistic skin, no flashy jewelry) and **clean, soft
     neutral-white background lighting** (no heavy orange cast, no blue tint). For male accounts
     (e.g., **Armando**, **Jayson**), keep warm-amber minimalist desk lighting and natural
     masculine hands.
   - Enforce **strong shallow depth-of-field (`85mm f/1.2` creamy bokeh)** on all blurred-background
     shots so the background melts smoothly and the **product pops sharply** with crisp micro-contrast
     and natural edge/rim separation.
   - Ensure every shot fits the product's real narrative and use-case cleanly.

## 5. User review & TikTok draft upload (post-render two-step prompt)

Once final rendering (and optional thumbnails / captions / review) is complete:
1. Present the finished video path(s) (and Google Drive preview links if uploaded) and prompt the
   user via `ask_question` to **review the rendered videos** before deciding on TikTok upload.
2. **After** the user confirms they want to upload to TikTok, run `python tiktok_upload.py --list-accounts`
   and prompt via `ask_question` for target account(s) and caption language (`Taglish (Recommended, default)`,
   `English`, `Filipino`).
3. Follow `tiktok-draft-upload`:
   - Write **1 single short, relatable, curiosity-driven sentence per video (no fluff, no salesy/corny
     wording, no emojis, no em-dashes)** + **max 5 all-lowercase hashtags**, always presented in
     individual copyable ` ```text ... ``` ` blocks.
   - Upload via `python tiktok_upload.py "<final_video>" --account <id>`.
   - **Never delete `.env`**. If TikTok returns `spam_risk_too_many_pending_share`, report which
     videos succeeded vs which are queued, and tell the user to open/clear pending inbox draft
     notifications in the TikTok app before retrying the remaining uploads.
