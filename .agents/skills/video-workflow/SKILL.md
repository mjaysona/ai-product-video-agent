---
name: video-workflow
description: Analyze product videos with Gemini, create multi-account muted style plans (3 videos per account across Slow, Fast, and Normal pacing with diverse 2-3 clip hooks), and render reviewed videos (automatic thumbnail generation is disabled by default; opt-in only).
---

# Product Video Editing Workflow

## Summary

You are a video editing agent. Run the Gemini video analyzer once for the supplied sources, use its
short timestamped notes to choose clips and create edit plans, then render using `render_video.py`.
By default, produce **9 account-style videos (3 distinct styles × 3 accounts)** — **Account 1 (Armando — Slow pacing, 1.0x)**, **Account 2 (Jayson — Fast pacing, 1.5x–2.4x)**, and **Account 3 (Mary Jane — Normal pacing, 1.0x)** — with **distinct 2–3 clip opening hooks**, **strictly `speed >= 1.0x`**, **no clip cap**, and muted base renders (`anullsrc`), AND automatically delegate:
- **Cartesia `sonic-3.6` Taglish voiceover + minimalist lowercase `Inter Medium` soft-shadow word-by-word subtitles** (`--burn-subtitles` → `<stem>_VO_SUB.mp4`) on **Normal (20–45s) videos for Account 1 (Armando) and Account 3 (Mary Jane — Sanya)** via **`voiceover-agent`** (`video-voiceover` skill — keeping Short `10–15s`, Long `45s+`, and all Account 2 / Jayson videos visual/music-only unless overridden).
- **Thumbnails (`graphic-designer` / `product-thumbnails` skill) are DISABLED / SKIPPED by default** — do NOT automatically generate thumbnails unless the user explicitly asks for them.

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
   **3-account × 3-video highlight suite (9 videos total)** plus **Normal (20–45s) Cartesia voiceover + minimalist word subtitles for Armando & Mary Jane (via `voiceover-agent`)** covering all distinct product views, angles, and
   demonstrations supported by the footage (thumbnails skipped by default).
   - **Multiple videos (batch folder & always combine):** Whenever multiple videos are uploaded or
     supplied at once, create a dedicated subfolder inside `input/` (e.g., `input/batch_<run-id>/`)
     to hold all videos from that upload batch together, and **always combine them into the edited
     output(s)** (use the supplied source order; if unclear, ask upfront with the preferences).
     Analyze the videos **individually** in one `video_analysis.py` call rather than pre-combining
     raw footage in FFmpeg before analysis—this avoids wasting time/re-encoding on discarded raw
     footage and preserves per-file local window caching while producing one unified
     `scene-analysis.json`.
   - **Edit preferences prompt (ALWAYS FIRST — BEFORE checking/inspecting files):** On **every** video edit request—
     including when the user asks to re-edit the **same source video** they previously sent—**begin immediately by asking the options below via `ask_question` BEFORE checking, listing, or downloading any Drive or local files**.
     - **Skip-prompt shortcut:** If the user explicitly states **"use all recommended approach"** (or equivalent like "all recommended" / "use defaults"), **skip the questions altogether** and proceed immediately with all recommended defaults.
     - Otherwise, check which specifications the user already stated in their instruction and **never re-prompt for any specification already specified** (note: TikTok draft upload is prompted **at the end** after the user has reviewed the finished videos):
     - **First prompt overall (`ask_question`):** In one upfront `ask_question` call, ask:
       1. **Execution mode — Google Colab GPU vs. Cloud VM** *(whenever not already specified in the user's instruction)*:
          - **Use Google Colab GPU — `colab_pipeline.ipynb` (Recommended for full 9-video batches)** — I analyze the footage, build & validate all edit plans, stage them to Drive via `upload_to_drive.py --stage-colab`, and update `colab_pipeline.ipynb` in-place so you click **`Runtime → Run all`** once on a T4/L4 GPU (`h264_nvenc` ~2–3× faster, written directly into `<Product>/9 Styles/`, with auto-shutdown via `runtime.unassign()`).
          - **Run here on Cloud VM (Hands-free — best for quick 1–3 video tests)** — renders directly here on CPU (`libx264`) without needing to open a Colab tab (switch apps freely).
       2. **Production mode** *(whenever not already specified in the user's instruction)*:
          - **Generate 9 account-style videos + Normal VO/Subtitles for Armando & Mary Jane (Recommended, default)** — renders all 9 signature presets (`Account 1 Slow V1–V3`, `Account 2 Fast V1–V3`, `Account 3 Normal V1–V3`) with unique 1–3 clip hooks (2 ideal, never ugly/unboxing), mid-entry quick actions (zero empty frames), strictly `speed >= 1.0x`, no clip cap, and **Cartesia Taglish VO + minimalist soft-shadow word subtitles on Normal (20–45s) Armando & Mary Jane videos** via `voiceover-agent` (thumbnails skipped by default).
          - **Generate 3 videos for a single account** — pick Account 1 (Slow), Account 2 (Fast), or Account 3 (Normal).
          - **Generate single custom pace video** — `Normal (1.0x)`, `Fast (1.5x)`, or `Both`.
       3. **Other edit preferences:** Ask whether the user wants to **Use default options** for the
          remaining unspecified settings (`Base renders muted + Normal 20–45s Cartesia VO & minimalist word subtitles for Armando & Mary Jane`, `Skip thumbnails (disabled by default)`, `Skip independent review`, `Always allow all workflow permissions`) — or **Retain earlier preferences** if earlier
          preferences exist in the conversation — versus **Specify / change preferences**.
     - **If the user chooses to specify or change preferences:** Immediately follow up in a single
       `ask_question` call asking **only** for the settings not already specified in their instruction:
       1. **Audio & Voiceover mode:**
          - **Default: Muted base + Cartesia VO & minimalist word subtitles on Normal (20–45s) Armando & Mary Jane (Recommended, default)** — Short (`10–15s`), Long (`45s+`), and all Jayson videos stay muted for TikTok songs; Normal Armando & Mary Jane videos get `voiceover-agent` (`_VO_SUB.mp4`).
          - **Mute all audio — no voiceover** — silent stereo AAC track (`anullsrc`) on every video.
          - **Clean original audio** — retain natural product sound effects and remove background noise (`highpass=f=120,afftdn=nf=-25`).
          - **Retain original audio only** — keep source audio unprocessed.
       2. **Thumbnails (`graphic-designer` agent + `product-thumbnails` skill):**
          - **Skip thumbnails (Recommended, default — disabled in the meantime)** — do not auto-generate thumbnails.
          - **Generate thumbnails via `graphic-designer`** — only if explicitly requested.
       3. **Independent review (`video-review-agent`):**
          - **Skip review (Recommended, default)** — run without `video-review-agent` checkpoints.
          - **Run independent review** — run `video-review-agent` at analysis, planning, and final-output checkpoints.
       4. **Extra captions (`video-subtitle-agent`):**
          - **Only synced word subtitles on VO videos (Recommended, default)** — handled automatically by `voiceover-agent` (`Inter Medium` soft-shadow lowercase, 1.0s silence auto-clear).
          - **Add standalone captions to non-VO videos (`video-subtitle-agent`)** — generate/burn Taglish, English, or Filipino captions on muted videos.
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
   - Strip clumsy leading, trailing, or in-between positioning motion and any empty product-less
     frames, while **recognizing mid-entry product motion** (starting halfway into the entry **after
     the product has already entered the frame** and is landing/gliding into place — NEVER starting
     on empty frames or an empty-to-product jump cut) as a **valid quick action** (great for
     `0.8–1.2s` clips in Account 1 V1 and Account 3 V1), and **preserving intentional showcase
     angles**.
   - **No clip cap:** Cover **all** distinct camera angles and shot scales (`wide`, `medium`,
     `close-up detail`, `front`, `45°`, `side`, `back`, `top`, `bottom`), only dropping a view as
     `repetitive` when framing and background are **~90% or more the same** (true same-angle retakes).
   - Keep **every clip `>= 1.0s` visible** by default (exceptions: **`account1_slow_v1`** and
     **`account3_normal_v1`** strictly use **`0.8–1.2s` clips only**, and **`account2_fast_v3`**
     ultra-fast `"flash_clean"` switches run `0.7–1.0s` at `2.2x–2.4x`), targeting `~1.5–2.5s` on
     average and `<= 3.0s` for all other presets.
   - For **Account 1 V2 & V3 (Slow)**: keep active hand-motion clips strictly **`< 3.0s`**, and
     allow **`3.0s` holds ONLY on still, shake-free, smooth natural shots** with minimal unnecessary
     movement.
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
- **Product entry counts as a quick action (start mid-entry at `1.5x` — ZERO empty frames):**
  During scene analysis and clip selection across ALL accounts, a crisp product entry into frame
  counts as a legitimate **quick action**, **BUT NEVER start on empty frames before the product is
  shown** (and NEVER allow a clip to start empty and jump-cut to the product). Always trim
  `start_sec` **halfway into the action right AFTER the product has already entered the frame** and
  is gliding/landing smoothly into place, and render entry shots fast at **`1.5x`** (set
  `"is_entry": true` or `"speed": 1.5` — e.g., `~1.2–1.8s` raw @ `1.5x` → `0.8–1.2s` output for
  Account 1 V1 & Account 3 V1).
- **Same-angle multi-item / repeatable 1-by-1 action sequences (Consistency First, Duration-Aware):**
  When the footage contains **2 or more repeated takes** of the **exact same action** from the
  **exact same camera angle and camera position** where **only the item or step progresses** (e.g.,
  stacking Book 1 → 2 → 3 on a desk or shelf, opening Box 1 → 2 → 3, or dropping items into storage):
  1. **Strict visual consistency & NEVER skip items:** Every item in the same repeatable group MUST
     use the **same visual pattern** (never accidentally mix hand-entering items with late-trimmed
     "pop-in" items, never skip Book 2 or 3, and never leave a sequence half-done — even on `Short`
     cuts, **never force the `10–15s` target if completing the action clearly requires exceeding it**).
     Tag all takes in the group with the same `"action_sequence_group"` label.
  2. **Mandatory `0.1s` frame-strip timing check ($0) for EVERY repeatable group:** Run short zoomed
     `python render_video.py --sequence-sheet "<source.mp4>" --seq-start <s1> --seq-end <s2> --output "temp/seq_<group>.jpg"` strips so the printed cyan timestamps are directly legible via `view_file` (preventing `2 fps` Gemini drift or raw-cut flash frames).
  3. **Adapt the pattern to raw action duration + target cut (`Short` / `Normal` / `Long`):**
     - **Quick actions (`<= 1.5s` raw/item** — e.g., dropping items into a box, flipping lids): show
       **committed start → completion** for every item (`1.0x` Slow, `1.4x` Normal, `1.5x` Fast).
     - **Medium actions (`1.5–3.0s` raw/item** — e.g., placing books on a shelf, inserting watch cushions):
       - **`Normal` & `Long`:** show **full start → completion** sped up cleanly (`1.4x–1.8x`, bumping to **`1.7x–2.0x`** whenever the combined group would otherwise take `> 5s` so switching stays snappy and leaves room for other actions).
       - **`Short`:** use **consistent mid-entry → land** (`~0.6–0.9s`/item) or **consistent hand-free
         stop-motion pop-in** (`~0.4–0.5s`/item: empty → +1 → +2 → +3) when full motion would drag.
     - **Long / slow actions (`> 3.0s` raw/item** — e.g., assembly, threading straps, slow adjustments):
       do NOT force full raw length; pick **one** consistent shorthand across all items in the group:
       **mid-action → finish** (`~0.8–1.2s`/item), **uniform speed-up** (`1.8x–2.5x`), or **hand-free
       stop-motion progression** (`~0.4–0.6s`/item).
     - **Incomplete raw takes:** If the raw footage never finishes an action, drop that take or use
       only a clean settled result frame — never leave a clip hanging mid-action.
  4. **Keep related sequences in ONE unbroken block** (instant hard cuts between items, `0.2–0.3s`
     settle hold on the final item; on `account2_fast_v2` `beat_bounce`, `render_video.py` uses 1
     clean alternating zoom per clip).
- **STRICT Action Completion & Framing (applies to EVERY action clip — standalone OR repeatable):**
  - **If you commit to an action, you MUST finish it:** Any clip that starts a physical action
    (finger tracing cover text, hand opening/closing a lid, unlatching a clasp, rotating a product,
    placing an item) MUST stay until the action visually finishes cleanly. Never cut away mid-trace,
    mid-open, or mid-place, and never jump-cut from "hand about to place item" straight to "already
    placed" unless using a deliberate consistent stop-motion series.
  - **Never trust Gemini's `2 fps` timestamps blindly on action clips:** Because Gemini can drift
    `1–3s` (starting across a raw cut or ending before the fingers/hand finish), verify any
    standalone or repeatable action clip's exact start & completion frame with a short zoomed `0.1s`
    `render_video.py --sequence-sheet` strip before rendering.
  - **Flexible `Short` length:** `10–15s` is a guide, NOT a hard ceiling — if completing actions
    clearly needs `16–18s`, exceed `15s` cleanly rather than chopping off an action.
  - **Strip pre-action hand-fixing:** Trim setup fiddling/adjusting and start directly on the
    committed action.
  - **Prefer centered product framing (MANDATORY `$0` Pre-Plan Visual Centering Check):** Gemini's
    text notes do not evaluate framing or edge clipping and often mark a clipped take `keep: true`
    while marking a dead-centered take 3 seconds later `keep: false` (`repetitive`). Before building
    edit plans, render a quick `$0` crosshair contact sheet (1 midpoint frame per candidate segment,
    including nearby `repetitive` alternates) and inspect it via `view_file` so you always choose
    the **centered, unclipped take** across ALL clips (not just hooks).
  - **No shaky handheld camera or mid-clip camera jolts (MANDATORY `$0` Optical-Flow Camera Stability Gate):**
    Gemini's low-FPS analysis and single-frame centering sheets cannot see camera shake or mid-clip
    camera jolts. Before rendering, run `render_video.measure_clip_camera_stability()` across all
    unique planned clips (post-`edge_guard`) and reject or re-trim any clip with sustained camera
    shake (`p90_acc >= 1.5px` or `p90_rot >= 0.18°`) or a sudden camera jolt (`max_step >= 18px` or
    `max_rot >= 4.0°`).
- **Maximize clip diversity across BOTH accounts AND versions of the same account (TikTok Anti-Duplication):**
  - Never feed all 9 videos (or `V1`, `V2`, `V3` of the same account) the exact same body clip list
    in the same order — TikTok flags repetitive sequences both across accounts and especially across
    multiple uploads on the **same account**.
  - **Distribute alternate clean takes across accounts AND across `V1 / V2 / V3`:** Retain multiple
    good takes/angles (e.g., Shelf Angle 1 vs Shelf Angle 2, Desk Stack Take 1 vs Take 2, handheld
    vs tabletop) instead of discarding the runner-up take, and assign different takes to different
    accounts and versions (`V1` vs `V2` vs `V3`).
  - **Slice non-overlapping windows from long takes (`>= 5s`):** When a clean showcase or demo runs
    `5–11s`, give `V1`, `V2`, `V3` and Accounts 1–3 different non-overlapping sub-windows so they
    don't share identical frames.
  - **Give `V1`, `V2`, `V3` distinct story focuses & clip subsets** (and vary `Short` / `Normal` /
    `Long` beyond just hooks):
    - **V1:** Utility & action-led (core demos, opening, storage fill)
    - **V2:** Aesthetic & lifestyle-led (desk/room setup, styling, warm ambiance)
    - **V3:** Close-up detail & craft-led (textures, hardware/clasps/magnets, finishes, angles)
    Only share a single-take hero demo (like a unique `box_fill`) where it genuinely fits the
    story, surrounded by distinct hooks, alternate angles, and pacing.
- **Forbidden transitions (NEVER use):** NEVER use `dissolve`, `pixelize`, or slide/smooth
  transitions (`slideleft`, `slideright`, `slideup`, `slidedown`, `smoothleft`, `smoothright`,
  `smoothup`, `smoothdown`) under any circumstance.
- **Diverse, clean hooks (`1` min, `2` ideal, `3` max — NEVER ugly shots, NEVER box/plastic/unwrapping):**
  - Open every video with **`1–3` strong visual hook clips** — **`2` clips is ideal**, **`1` is the
    minimum**, and **`3` is the maximum** (use 3 ONLY when 3 genuinely strong, distinct hooks exist;
    never force 3 clips). Keep hook clips snappy (`0.8–1.2s` for Account 1 V1 & Account 3 V1,
    `~1.4–2.2s` for Account 1 V2–V3, `~1.0–1.5s` output for Account 2 Fast, `~1.2–2.0s` for
    Account 3 V2–V3).
  - **NEVER use ugly or poorly composed shots for hooks:** Strictly forbid unattractive, unclear,
    or awkwardly framed clips as hooks across ALL accounts — for example, overly zoomed-in partial
    shots showing only ~1/4 of the product (like an extreme close-up water pour into a tumbler rim
    where the product itself is barely visible), poor/dim/harsh lighting, or an uncentered /
    awkwardly cropped product. Every hook clip MUST be well-lit, well-centered, visually appealing,
    and clearly show the recognizable product.
  - **NEVER use unboxing, box flaps, or removing/unwrapping an item from plastic, bubble wrap, or a
    box as a hook:** Hooks must ONLY showcase the clean, unwrapped product itself (e.g., clean wide
    or medium pour, flip-straw pop, lid unscrew/straw reveal, handle carry, well-lit hero angle,
    clean product entry into frame, or settled hero placement).
  - **Always complete the action inside every hook clip:** Never cut a hook clip abruptly before a
    physical action finishes (for example, if setting the product onto a coaster/desk, hold until
    the product actually lands and settles cleanly on the surface).
  - **Vary hooks as much as possible across videos:** NEVER open multiple videos with the same
    first clip or identical hook sequence when the footage supports different moments. Avoid
    duplicating the exact hook clips later in the same video's body.
- **Chronological order & integrity:** After the 1–3 clip opening hook sequence, keep remaining
  clips in source order **except** `account2_fast_v3` (*Velocity & Boomerang Remix*), which
  intentionally sequences shots **non-chronologically** for high-energy remix variety. Always keep
  actions complete and matching the same physical component/take.
- **Zero boundary flash frames (edge scene-cut guard):** Ensure the first few frames and last few
  frames of EVERY clip belong to the exact same scene/action as the body of the clip—never let a
  clip start or end with a 1–5 frame lightning flash of an adjacent raw take. `render_video.py`
  automatically runs an FFmpeg scene-cut guard on every clip's leading/trailing edge window and
  trims inward past any stray raw cut before encoding.
- **Closing look:** End standard/slow/normal videos with `1–3` clean unobstructed closing views
  (final clip `2.0–3.0s` raw/visible, except `account1_slow_v1` and `account3_normal_v1` which keep
  every clip strictly `0.8–1.2s`).

### The 9 Signature Muted Account Style Presets

#### Account 1 — Slow Pacing (for slow/chill TikTok songs, `1.0x`)
- **No clip cap** — include all usable distinct angles.
- **`account1_slow_v1` — Snappy Action & Clean Showcase (`0.8–1.2s` Clips Only):** `1.0x`, **zero
  zoom animation** (`zoom_mode: "none"`), sparing `0.30s` `fade` transitions on major section
  shifts only (set `"transition_out": "fade"` on select section shifts only, never between split
  start/end beats):
  - **Strict `0.8–1.2s` clip duration ONLY:** Every single clip in `account1_slow_v1` MUST be
    **`0.8–1.2s`** long.
  - **Action clips:** Ensure the exact physical action of the scene is cleanly captured inside that
    `0.8–1.2s` clip (for product entries, start **halfway into the entry right AFTER the product
    has already entered the frame** and is landing/gliding into place — zero empty frames).
  - **No-action / showcase clips:** For scenes without an explicit action (just displaying the
    product), use ONLY the **consistent, steady part** of that clip — **no camera shaking, no
    product entering, and no product exiting** during the `0.8–1.2s` window.
- **`account1_slow_v2` — Aesthetic Lifestyle Mood:** `1.0x`, **no box / skip unboxing**, gentle
  `1.00 ↔ 1.08` cosine breathing zooms (`zoom_mode: "breathing"`), soft `0.30s` section fades.
  Active hand-motion clips `< 3.0s` (`~1.5–2.8s`); `3.0s` holds ONLY on still, shake-free shots.
- **`account1_slow_v3` — Close-Up Detail Study:** `1.0x`, macro/detail-led framing, slow
  `1.10 → 1.00` pull-out reveals (`zoom_mode: "pull_out_reveal"`), **100% clean hard cuts**.
  Active hand-motion clips `< 3.0s` (`~1.5–2.8s`); `3.0s` holds ONLY on still, shake-free shots.

#### Account 2 — Fast Pacing (for upbeat/high-BPM TikTok songs, `1.5x–2.4x`, 100% hard cuts)
- **Transitions:** Always **100% clean hard cuts** (zero fades/xfades).
- **`account2_fast_v1` — Fast-In/Out Multi-Angle:** `1.5x`, alternating `1.00 ↔ 1.14` quintic
  `fast_in_out` zooms across clips + cubic `fast_in_settle` (`1.14 → 1.00`) on the final closing
  shot. Size raw clips `~2.1–2.9s` (`~3.0–3.5s` final) so output clips stay `>= 1.0s` visible.
- **`account2_fast_v2` — Zero-Box Beat-Bounce Blitz:** `1.5x`, **no box / skip unboxing**,
  **cut-synced drum-beat bounce zooms (`1.00 → 1.22x`)** (`zoom_mode: "beat_bounce"`). Every normal
  `>= 1.0s` clip surges to peak `1.22x` right at the cut and the next clip catches at `1.22x` so
  scene switches ride the final bounce smoothly (`bounce_open`, `drum_fast_slow`, `double_pump`,
  `drum_slow_fast`, `bounce_in_out`, `bounce_close`). For rapid-cut `< 1.0s` or
  `action_sequence_group` clips, `render_video.py` automatically disables multi-pulse bounces and
  uses **1 single clean alternating zoom per clip** (`1.00 → 1.12` zoom in, then `1.12 → 1.00`
  zoom out) so fast cuts never feel dizzying.
- **`account2_fast_v3` — Velocity & Boomerang Remix:** **Non-chronological** wild remix (shorter
  total runtime, high variety of motion) with **at least 3–4 distinct reverse-playback
  (`"ramp_down_boomerang"`) scenarios** distributed across the edit (NEVER just 1 reverse clip!),
  while keeping **all related same-action sequences together in ONE single continuous block** (never
  split packing items into a bag across two separate parts of the timeline). Uses lighter bounce
  (`1.16x`) mixed with zero-bounce flash cuts, set per clip via `"velocity_mode"`:
  - `"ramp_up"`: smooth quadratic speed ramp (`1.0x → 2.78x`) accelerating into the final bounce at the cut (`velocity_ramp_up`).
  - `"ramp_down_boomerang"` (**minimum 3–4 clips per video**): 4-part reverse-playback boomerang — eases down to `1.0x` on the first bounce, speeds up forward, reverses playback in the span of the bounce, then reverses forward again (`velocity_boomerang`). Pick visually dynamic actions (pours, lid flips, handle lifts, product turns/entries, collar clips) so each reverse playback pops!
  - `"flash_clean"`: ultra-fast `0.7–1.0s` clip at `2.2x–2.4x` with **zero zoom/bounce** for immediate snappy switching.
  - `"flash_bounce"`: ultra-fast `~1.0–1.2s` clip with 1–2 quick bounces (`1.16x`).
  - `"ramp_down"`: closing clip catching the previous cut and easing to `1.0x` (`bounce_close`).

#### Account 3 — Normal Pacing (all-rounder for any TikTok song, `1.0x`, 100% hard cuts)
- **Transitions:** Always **100% clean hard cuts**. Mark static/hero clips with `"is_static": true`
  and active demo clips with `"is_static": false`.
- **`account3_normal_v1` — Snappy Action & Clean Showcase (`0.8–1.2s` Clips Only):** `1.0x`,
  selective `10%` linear zooms on static/hero shots only (`zoom_mode: "selective_linear"`), **100%
  hard cuts**, enforcing the **exact same `0.8–1.2s` clip rule as Account 1 Video 1**:
  - **Strict `0.8–1.2s` clip duration ONLY:** Every single clip in `account3_normal_v1` MUST be
    **`0.8–1.2s`** long.
  - **Action clips:** Capture the exact physical action cleanly inside `0.8–1.2s` (for product
    entries, start **halfway into the entry right AFTER the product is already in frame** — zero
    empty frames).
  - **No-action / showcase clips:** Use ONLY the **consistent, steady middle portion** — **no camera
    shaking, no product entering, and no product exiting**.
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
- **Flexible 3-Duration Reserve Video Library (18–27 videos per product, \$0 extra Gemini API cost):** For every one of the **9 account styles** (3 per account), build and render multi-duration reserve cuts from the same cached `scene-analysis.json`, scaling **Normal** and **Long** proportionally to the total natural duration (`T`) of unique, non-repetitive usable scenes (NEVER pad dead frames or repeat same-angle clips just to hit a fixed number):
  - **Rich footage (`T >= 50s`):**
    - **`Short` (`10–15s`, suffix `_Short.mp4`):** Punchy highlight cut built for high watch-through completion and replay loops.
    - **`Normal` (`25–42s`, suffix `_Normal.mp4`):** Balanced full-demo showcase (default primary cut for TikTok draft uploads).
    - **`Long` (`50s+`, suffix `_Long.mp4`):** Full angle-by-angle showcase.
  - **Medium footage (`30s <= T < 50s`, e.g., `T = 40s`):**
    - **`Short` (`10–15s`, suffix `_Short.mp4`):** Tightest punchy highlights.
    - **`Normal` (`~55–75%` of `T`, e.g., `22–30s`, suffix `_Normal.mp4`):** Balanced mid-length showcase (default primary draft upload).
    - **`Long` (`~90–100%` of `T`, e.g., `36–40s`, suffix `_Long.mp4`):** Full usable cut covering all distinct angles.
  - **Very short footage (`T < 30s`):** Generate **2 tiers only** — **`Short` (`10–13s`)** + **`Normal` (`18–28s`, full cut)** — skipping `Long` so two near-identical cuts are never produced.
  - **Minimum Separation & Anti-Duplicate Hook Diversity (Mandatory):** Keep at least **`~8–10s`** of real pacing/content separation between `Short`, `Normal`, and `Long`. Within each account style, `Short`, `Normal`, and `Long` **MUST each open with a DIFFERENT hook clip** (never reuse the exact same opening 2 seconds across duration tiers of the same style) and vary secondary clip order so TikTok never throttles reserve uploads as duplicate content. Keep continuous rapid same-angle multi-item action blocks intact inside every duration tier where they appear.
  - Save/upload all duration tiers inside `9 Styles/` (e.g., `01_Armando_Slow_V1_<Theme>_Short.mp4`, `..._Normal.mp4`, `..._Long.mp4`). When uploading TikTok drafts, upload **1 duration per style** (9 drafts per batch — **`Normal` by default**, or `Short` / `Long` if explicitly requested; for legacy `> 45s` folders containing only an unsuffixed original + `*_Short.mp4`, continue uploading the original).

Stop and report any FFmpeg or `render_video.py` failure; do not concatenate incomplete clips.
Inspect the rendered MP4 metadata (`1080x1920`, `30/1` CFR, duration, audio stream) and scene
screenshots before presenting results.

## 4. Generate 18 Unique 9:16 Thumbnails (DISABLED BY DEFAULT — Opt-In Only)

**Automatic thumbnail creation is currently disabled.** Skip this step by default and do NOT invoke
`graphic-designer` unless the user explicitly asks to generate thumbnails. When explicitly requested,
delegate thumbnail generation to the separate **`graphic-designer`** agent (`.agents/agents/graphic-designer.md`,
following `.agents/skills/product-thumbnails/SKILL.md`) right after rendering finishes:
1. Pass the analyzed source video(s), `scene-analysis.json`, product name, configured TikTok
   account `display_name`s, and target output directory (`output/<product>_thumbnails/`).
2. `graphic-designer` produces **18 genuinely unique `9:16` (`1080×1920`) whole-product thumbnails (2 per video, 6 per account)** at **$0 cost and zero rate limits**:
   - **No AI Generation / No Reference Backgrounds / No Fake Bokeh or Curves:** Keeps the original video lighting and background untouched, applying only gentle edge-preserving denoising (`fastNlMeansDenoisingColored`, `h=5`, `hColor=7`) for a clean, noiseless look.
   - **Main-Body-Only Dead-Centering (`x = 50%, y = 50%`):** Excludes hands, bag slings, and straps when measuring the product bounding box so the **main body** sits dead-center with `>= 12–15%` open L/R breathing margins inside TikTok's `3:4` safe zone.
   - **Whole-Product Exterior Only & Zero Duplicates:** Strictly bans open-interior / inside-of-bag shots, extreme macros, and duplicate/same-angle twins, verified on a single 6×3 crosshair contact sheet via `view_file` before delivery.

## 4.5. Google Drive Delivery Layout (`Product Videos/` Root — Option A)

Because Google Drive's `drive.file` OAuth scope blocks `gdrive` from creating subfolders inside
pre-existing user-created product folders (returning `404` / permission denied even when shared as
Editor), ALWAYS create an app-owned product output folder **directly inside the writable
`Product Videos/` root folder**, with `9 Styles/` and `Thumbnails/` as **siblings inside it**
(NEVER nest `Thumbnails/` inside `9 Styles/`):

```text
Product Videos/                          # writable root folder (--root-folder-id)
└── <Product Name> - Outputs/            # app-owned product output folder (always writable!)
    ├── 9 Styles/                        # 18–27 rendered videos (Short 10–15s, Normal 20–45s, Long 50s+)
    ├── Thumbnails/                      # sibling folder (NOT inside 9 Styles/)
    └── Captions.txt                     # mobile-ready captions uploaded by marketing-agent
```

Use [`upload_to_drive.py`](../../../upload_to_drive.py) to enforce this layout and update existing
files in-place without duplicates:

```bash
python upload_to_drive.py \
  --root-folder-id "<DRIVE_PRODUCT_VIDEOS_ROOT_ID>" \
  --product-name "<Product Name>" \
  --videos-dir "output/<product>_9styles" \
  --thumbnails-dir "output/<product>_thumbnails"
```

- **Google Colab GPU Acceleration (`colab_pipeline.ipynb` + `--stage-colab` + `--hwaccel auto`):**
  When the user chooses **Google Colab GPU** at the start of the run (recommended for full 18–27 video +
  9-thumbnail batches: ~2–3× faster via NVIDIA `h264_nvenc`, ~30s $0 optical GPU bokeh thumbnails
  via `colab_gpu_thumbnails.py`, and direct native write access to pre-existing Drive subfolders
  without `drive.file` prompts):
  1. Analyze footage, validate every edit plan with `render_video.validate_style_plan()`, and prepare
     dead-centered `9:16` thumbnail crops (when thumbnails are enabled).
  2. Stage plans + `scene-analysis.json` (+ optional `thumb_crops/`) and update `colab_pipeline.ipynb`
     in-place on Drive in one command:
     ```bash
     python upload_to_drive.py --stage-colab \
       --staging-root-id "<DRIVE_PRODUCT_VIDEOS_ROOT_ID>" \
       --product-name "<Product Folder Name>" \
       --plans-dir "temp/<product>_plans" \
       --analysis-file "output/scene_screenshots/<run-id>/scene-analysis.json" \
       --thumb-crops-dir "temp/thumb_src_<product>" \
       --colab-notebook-id "<DRIVE_COLAB_NOTEBOOK_FILE_ID>"
     ```
  3. Share the actionable `Colab GPU Pipeline Notebook` link card and instruct the user:
     - Select **`Runtime → Change runtime type → T4 GPU`** (or **`L4 GPU`**) — Google removed the manual `Background execution` checkbox, so GPU type is the only setting needed.
     - Click **`Runtime → Run all`** (approve Drive mount when prompted).
     - **Harmless UI notices:** Any `"Saving failed"` banner at the top only applies to notebook log autosave (rendered MP4s and thumbnails still write directly to `Product Videos/<Product>/9 Styles/` & `Thumbnails/`). On mobile, switching apps may briefly flash `"Runtime disconnected"` and automatically reconnect/continue on return; once finished, Cell 6 intentionally disconnects via `runtime.unassign()` so zero idle CCUs are burned.

## 5. User review & TikTok draft upload (post-render two-step prompt)

Once final rendering (including default `graphic-designer` thumbnails and Normal `20–45s` `voiceover-agent` Taglish VO + minimalist word subtitles for Armando & Mary Jane via `.agents/skills/video-voiceover/SKILL.md`, plus any optional standalone captions/review) is complete:
1. Present the finished video path(s) (and Google Drive preview links if uploaded) and prompt the
   user via `ask_question` to **review the rendered videos** before deciding on TikTok upload.
2. **After** the user confirms they want to upload to TikTok, run `python tiktok_upload.py --list-accounts`
   and prompt via `ask_question` for target account(s), duration tier (`Normal (Recommended, default)`,
   `Short`, `Long`), and caption language (`Taglish (Recommended, default)`,
   `English`, `Filipino`).
3. Run **`social-media-agent`** (`tiktok-draft-upload`) and **`marketing-agent`** (`tiktok-marketing`) **in parallel** (via `invoke_subagent`, or as parallel `/swarm` workers when the user runs `/swarm`):
   - **`marketing-agent`** writes **1 single short, relatable, curiosity-driven sentence per video** matched to each account's `display_name` voice (no fluff, no salesy/corny wording, no emojis, no em-dashes; creative varied feminine chat-message style for female accounts with zero `"hihi"` spam) + **max 5 all-lowercase hashtags**, updates the pinned sidebar **`captions_board.html`** and **Creator Studio Board** (`dashboard/sync_board_catalog.py`), and uploads **`Captions.txt`** into `Product Videos/<Product Name> - Outputs/Captions.txt` on Google Drive. (`marketing-agent` can also be invoked standalone anytime the user asks for captions.)
   - **`social-media-agent`** uploads **1 duration per style (9 drafts per batch — `Normal` by default, or user-selected `Short`/`Long`)** via `python tiktok_upload.py "<final_video>" --account <id>`.
   - **Never delete `.env`**. If TikTok returns `spam_risk_too_many_pending_share`, report which videos succeeded vs which are queued, and tell the user to open/clear pending inbox draft notifications in the TikTok app before retrying the remaining uploads.
