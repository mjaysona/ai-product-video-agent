---
name: video-workflow
description: Analyze product videos with Gemini, create a concise edit plan, and render a reviewed video.
---

# Product Video Editing Workflow

## Summary

You are a video editing agent. Run the Gemini video analyzer once for the supplied sources, use its
short timestamped notes to choose clips and create a concise edit plan, then render the plan into
one video. Independent review via a separate `video-review-agent` (using the `video-review` skill)
is **skipped by default**. Run the `video-review-agent` checkpoints only if the user selects or
explicitly requests independent review; otherwise skip them and note in the final report that
independent review was skipped (default). Inspect a
specific source window only when notes leave an important detail uncertain.

The Gemini analyzer (`video_analysis.py`) is **required** for this workflow and uploads the source
footage to Google's Gemini API automatically—proceed directly with running it without prompting
for Gemini API authorization. Never ask the user to paste an API key in chat or put it in files, commands, logs, or messages.
If `GEMINI_API_KEY` is unavailable and Gemini must be called, the analyzer prompts for the key
with hidden input in an interactive terminal. If the agent cannot provide an interactive terminal,
ask the user to run the analyzer directly in their own terminal or set `GEMINI_API_KEY` in the
analyzer's process environment. Do not collect or relay the key yourself. Report missing
credentials, tool failures, and inaccessible footage explicitly.

## 1. Analyze the sources

1. Use the supplied sources and instruction. If no instruction is supplied, produce a concise
   vertical product highlight that includes the significant product views and demonstrations
   supported by the footage.
   - **Multiple videos (batch folder & always combine):** Whenever multiple videos are uploaded or
     supplied at once, create a dedicated subfolder inside `input/` (e.g., `input\batch_<run-id>\`)
     to hold all videos from that upload batch together, and **always combine them into one final
     edited video** (use the supplied source order; if unclear, ask upfront with the preferences).
     Analyze the videos **individually** in one `video_analysis.py` call rather than pre-combining
     raw footage in FFmpeg before analysis—this avoids wasting time/re-encoding on discarded raw
     footage and preserves per-file local window caching while producing one unified
     `scene-analysis.json`.
   - **Edit preferences prompt (ALL prompts at the beginning):** On **every** video edit
     request—including when the user asks to re-edit the **same source video** they previously
     sent—check which specifications the user already stated in their instruction. **Never
     re-prompt for any specification already specified in the instruction** (e.g., if they already
     requested "Taglish captions", "skip review", "no transitions", "subtle fade transitions", or
     "mute audio and add SFX", apply those directly; if all optional settings are already specified,
     skip prompting altogether). Ask **upfront** before starting analysis (note: TikTok draft upload
     is prompted **at the end** after you have reviewed the finished video):
     - **First question overall (`ask_question`):** Ask whether the user wants to **Use default
       options** for the unspecified settings (`Clean original audio — retain original sound effects
       and remove background noise`, `No transitions — clean hard cuts only`, `Skip independent
       review`, `No captions`, `Always allow all workflow permissions`) — or **Retain earlier
       preferences** if earlier preferences exist in the conversation — versus **Specify / change
       preferences**.
     - **If the user chooses to specify or change preferences:** Immediately follow up in a single
       `ask_question` call asking **only** for the settings not already specified in their instruction:
       1. **Audio mode:**
          - **Clean original audio (Recommended, default)** — retain natural product sound effects and remove background noise via FFmpeg filtering (e.g., `highpass=f=120,afftdn=nf=-25`).
          - **Retain original audio only** — do not add any SFX or extra audio.
          - **Mute original audio and add generated/curated SFX** — mute source audio and layer action-specific SFX from `input/sfx/` synced to the edited actions and at most 1–2 major transitions.
       2. **Transitions:**
          - **No transitions — clean hard cuts only (Recommended, default)** — use clean hard cuts between scenes without mid-video fade transitions.
          - **Subtle fade transitions (major scene shifts only)** — use short `0.15s–0.25s` `fade` (`xfade=transition=fade` with `acrossfade`) sparingly on select major section shifts only (never on every scene cut, never between split start/end beats, and never slide or dissolve transitions).
       3. **Independent review (`video-review-agent`):**
          - **Skip review (Recommended, default)** — run without `video-review-agent` checkpoints.
          - **Run independent review** — run `video-review-agent` at analysis, planning, and final-output checkpoints.
       4. **Captions (`video-subtitle-agent`):**
          - **No captions (Recommended, default)** — do not generate or burn in any captions.
          - **Add captions (Taglish per-word .srt)** — delegate to `video-subtitle-agent` after rendering.
          - **Add captions (English per-word .srt)** — delegate to `video-subtitle-agent` after rendering.
          - **Add captions (Filipino per-word .srt)** — delegate to `video-subtitle-agent` after rendering.
          *(If the user requested captions in their instruction without specifying a language, still include
          that language choice here — **Taglish (Recommended, default)**, **English**, or **Filipino** —
          upfront.)*
       5. **Workflow permissions:**
          - **Always allow all workflow permissions (Recommended, default)** — proceed through all workflow steps automatically without asking mid-workflow confirmation prompts (e.g., audio/SFX generation, overwriting/reusing artifacts, or proceeding between stages). When running unsandboxed network commands (`python video_analysis.py ...`, `python tiktok_upload.py ...`), keep each command standalone and unchained so the user's IDE **Always allow** choice applies cleanly to future runs.
          - **Allow permissions individually as work progresses** — pause and prompt for confirmation before optional/modifying steps during the workflow (such as acquiring/generating audio assets, overwriting files, or proceeding with upload).
2. Create a unique `output/scene_screenshots/<run-id>/` directory and run the analyzer from the
   repository root, substituting the source paths in order:

   ```powershell
   python video_analysis.py "input\source.mp4" --output "output\scene_screenshots\run-id\scene-analysis.json"
   ```

   The analyzer uses `gemini-4-hydrogen`, programmatic video windows and sampling, and structured
   output. It reuses matching local analysis results; Gemini's implicit context caching may also
   reduce input cost, but a cache hit is not guaranteed. Do not send duplicate requests just to
   prime a cache. Report failures rather than inventing notes.
3. Use `scene-analysis.json` as the source of timestamped evidence. Each video has `video_id`,
   `source_path`, `duration_sec`, ordered `segments` (with `start_sec`, `end_sec`, `action`,
   `shot_type`, `usability`, `keep`, `discard_reason`), and `kept_segments` (pre-filtered by
   Can to exclude `blocked`, `fail`, `dead_air`, `setup`, and within-window `repetitive`
   segments). Times and boundaries are approximate: sampled video can miss brief
   fails, transitions, or component movement. Do not claim frame-accurate or independently
   verified observations from these notes.
4. **Recheck & trim (`video-scene-trimming`):** Once `video_analysis.py` returns `scene-analysis.json`,
   the main agent must recheck it using the `video-scene-trimming` skill: strip clumsy leading, trailing,
   or in-between positioning motion (hands moving, lifting, rotating, or flipping the product into frame
   between views) so each kept clip cuts **directly to the settled view or action** (e.g., straight to
   the bottom view, then straight to the top view), while **preserving intentional showcase angles**
   (clean static product angle holds, smooth deliberate camera pans/tilts, and detail reveals—never
   discarding them as `setup` or `dead_air`). Cover as many distinct camera angles and shot scales as
   possible (`wide`, `medium`, `close-up detail`, `front`, `45°`, `side`, `back`, `top`, `bottom`),
   only dropping a view as a minor angle shift or duplicate (`repetitive`) when the framing and
   background are **~90% or more the same** (true same-angle retakes). Ensure **every clip is `>= 1.0s`
   visible (never a sub-second glimpse)**, target **`~1.5–2.5s` on average and `<= 3.0s` by
   default** (allowing `> 3.0s` only when genuinely necessary and good for the viewer), and for **all**
   kept scenes `>= 3.0s` where the extra length is not needed, cut the middle so only the start and
   end beats (`1.2–1.6s` each) remain in `kept_segments`
   when there is a distinct start and end (or trim single-state/static scenes to `1.5–2.8s`),
   preserving the same physical component/take and a coherent join.
5. If independent review is enabled by the user, give the notes and user instruction to the separate `video-review-agent` for its analysis
   checkpoint and address its findings before planning. Do not re-watch complete source videos: if
   notes leave a material detail unclear, inspect only the relevant source window and record the
   evidence and corrected bounds. If the uncertainty cannot be resolved, report it.

## 2. Create the edit plan

Create one concise JSON plan using the notes and any targeted clarification. The editor decides
the hook, progression, pacing, 9:16 framing and zoom, and music/SFX cues. **Do not create or add
subtitles or captions unless the user explicitly specifies in their instruction to add them.**
When the user explicitly requests subtitles, leave `"captions": []` in the base edit plan and
delegate subtitle creation and integration to the separate `video-subtitle-agent` (using the
`video-subtitles` skill) after rendering.
Use the `1–3` hook candidates tagged in `scene-analysis.json` (`hook_segments` / `is_hook: true`) to
choose the strongest **opening hook** and place it at the **very start of the video** (even if it
occurs later in the source footage), then keep all remaining clips in chronological source order
without duplicating the opening hook; if no hook is tagged, proceed with the default clean product
opening in chronological source order.

Include as many distinct product angles, shot scales (`wide`, `medium`, `close-up detail`, `front`,
`45°`, `side`, `back`, `top`, `bottom`), and demonstrations as supported by the footage; avoid clumsy
setup, genuine dead air, same-angle retakes, bloopers, and failed demonstrations. Keep
actions complete. When a demonstration opens and closes one lid, both parts must concern the
same physical lid and take; do not substitute another lid's closing. Brief accidental movements
may be missed by sampling, so inspect the affected window when the notes do not establish whether
the selected action is clean and complete. Do not invent missing details or include a known fail.
If there is no clean complete take, report the limitation and request user direction.

Keep **every clip at least `1.0s` visible** (use `>= 1.3–1.5s` raw duration when `0.15s` `xfade`
transitions are enabled and overlap a cut), and **do not force clips to `1.0s` if `1.0s` is too short**
to clearly show what is happening. Target **`~1.5–2.5s` on average and `<= 3.0s` by default**, going
over `3.0s` whenever necessary for clarity or keeping viewer interest. Keep distinct camera angles and
shot scales tightly trimmed to `~1.5–2.5s` so pacing stays snappy with rich visual variety—omit only
genuine filler, clumsy transitional repositioning, and minor angle shifts/retakes where the framing
and background are **~90% or more the same**. Let the **total duration of the final video depend
naturally on the number of usable, distinct scenes** determined from the analysis (do not pad or
artificially cut usable scenes to hit a fixed total runtime). Finish the video with **`1–3` closing
clips (when available) showing a full, clear, unobstructed view of the product**, each approximately
**`2.0` seconds**, and ensure the **very last (final) clip is `2.0–3.0` seconds (`2–3s`)** so the
video ends with a steady, clean closing look.
A long action can be shortened by removing its middle only if its beginning and ending
remain in source order and the join is visually coherent. Use actual timestamps from the notes or
targeted inspection. Never assume a sample boundary is an exact cut.

Use this compact shape; `clips` are in final order, cues may be empty arrays, and cue times are
seconds relative to the final output:

```json
{
  "instruction": "User instruction",
  "hook": "Brief description",
  "strategy": "Brief pacing and story description",
  "clips": [
    {
      "video_id": "video_1",
      "start_sec": 1.0,
      "end_sec": 4.0,
      "reason": "Clear product introduction",
      "framing": {"mode": "fit", "zoom": 1.0, "anchor_x": 0.5, "anchor_y": 0.5}
    }
  ],
  "captions": [],
  "audio_cues": [
    {"kind": "music", "source_path": "input/music.mp3", "start_sec": 0.0, "end_sec": 3.0, "gain_db": -12.0}
  ]
}
```

For `framing.mode`, use `fit` or `crop`; use normalized 0-1 coordinates for the framing anchor. A
zoom or crop must not hide an important product part or action. Apply subtle motion and transitions
thoughtfully in `framing`/rendering:
- **Subtle zoom-in / zoom-out:** Actively apply a gentle `1.0 → 1.10` zoom-in or `1.10 → 1.0`
  zoom-out (10% of the actual frame) on scenes where it makes sense—such as static product angle
  holds, hero views, close-up detail reveals, and closing shots (not only the intro/outro)—keeping
  the product cleanly framed and centered. Skip zoom motion on clips that already have strong
  camera/subject movement where extra zoom would feel distracting.
- **Transitions (strictly follow the user's chosen Transitions preference):**
  - **When `No transitions — clean hard cuts only` is selected (default):** Use clean hard cuts
    between all scenes (no mid-video `xfade` transitions).
  - **When `Subtle fade transitions (major scene shifts only)` is selected:** Use short
    `0.15s–0.25s` `fade` (`xfade=transition=fade` with `acrossfade`) **sparingly—only on select
    major section shifts** (plus optional short `0.25s` intro/outro fades). **Do NOT put a fade on
    every scene change**—keep most consecutive angle/action cuts as clean hard cuts. **Never** place
    a transition between the split start and end parts of the same action—join split start/end beats
    with a clean hard cut.
  - **Eliminated transitions (NEVER use):** **NEVER** use slide transitions (`slideleft`,
    `slideright`, `smoothleft`, `smoothright`, etc.), `dissolve`, `pixelize`, or any
    noise-like/grainy/speckled transition at any point or under any circumstance.
- **Subtle SFX:** When adding sound effects (`audio_cues`), match distinct action-specific sounds to
  key product actions and do **not** overuse transition "whoosh" sounds (reserve whooshes for at
  most 1–2 major transitions). The example music path is only
illustrative: include music or SFX cues only when the required audio assets are supplied or the
user authorizes their acquisition. Record their local paths, placement, and levels in `audio_cues`.
Save the plan under `temp/` and, if independent review is enabled, give it, the notes, and
any targeted-inspection evidence to `video-review-agent` and resolve review failures before rendering. Never silently omit a planned framing adjustment or
audio cue; if it cannot be rendered, report the issue and ask for direction.

## 3. Render and record

Use the reviewed plan and its source paths. Do not overwrite existing files without permission.
Default to upright 1080x1920, 30 fps, H.264 MP4 with AAC audio unless the user requests otherwise.
Use FFmpeg's automatic rotation and preserve significant content when fitting or cropping.

Create a unique working directory under `temp/` and transcode each clip in plan order. Set `START`
to `start_sec` and `DURATION` to `end_sec - start_sec`. These are examples for `fit` at zoom 1;
apply the plan's actual framing, zoom, subtle zoom-in/zoom-out (`crop`/`scale` expression), clean
hard cuts (or sparing `xfade=transition=fade`/`acrossfade` transitions on select major shifts only
when the user selected subtle fade transitions), and the user's chosen audio mode (original audio,
denoised original audio with `highpass=f=120,afftdn=nf=-25`, or muted original with `audio_cues`
SFX layered via `adelay`/`amix`).
(Only invoke `video-subtitle-agent` after rendering if the user explicitly requested captions in their instruction.)

Source with audio:

```powershell
ffmpeg -hide_banner -loglevel error -n -ss START -i "input\source.mp4" -t DURATION -map 0:v:0 -map 0:a:0 -vf "scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p" -af "aresample=48000,apad" -c:v libx264 -c:a aac -ar 48000 -ac 2 "temp\work\clip_0001.mp4"
```

Source without audio:

```powershell
ffmpeg -hide_banner -loglevel error -n -ss START -i "input\source.mp4" -f lavfi -i "anullsrc=r=48000:cl=stereo" -t DURATION -map 0:v:0 -map 1:a:0 -vf "scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p" -c:v libx264 -c:a aac -ar 48000 -ac 2 "temp\work\clip_0001.mp4"
```

Stop and report any FFmpeg failure; do not concatenate incomplete clips. Write a UTF-8 concat file
in the working directory listing the numbered clips in plan order and concatenate them:

```powershell
ffmpeg -hide_banner -loglevel error -n -f concat -safe 1 -i "temp\work\clips.txt" -c copy "output\final.mp4"
```

Save an unchanged copy of the reviewed plan as `selected-plan.json` in the run directory. Inspect
the final output, record one scene per plan clip in `final-video-analysis.json` with source and
output ranges and the observed action, and capture a screenshot at each output scene start in
`final_video/`. If independent review is enabled, request the `video-review-agent` final checkpoint with the notes, plan, final video,
scene record, screenshots, and earlier findings, and resolve failures before reporting the video as independently reviewed. If the plan changes, repeat the planning
review and render to a new output path; retain or mark earlier artifacts as superseded.

Report the output, notes, plan, final scene record and screenshots, duration and technical
specifications, selected strategy, review results, and any unresolved issues. Report checks that
could not be completed; do not treat Gemini's notes as proof of unseen details.

**User review & social media upload (post-render two-step prompt):** Once final rendering (and
captions / final review, if enabled) is complete and the output video is ready:
1. Present the finished video path and summary, and prompt the user via `ask_question` to **review
   the rendered video** before deciding on TikTok upload (e.g., `I've reviewed the video — ready for
   TikTok upload options` vs `Done — no upload / I'd like edits`).
2. **After** the user confirms they have reviewed the video and wants to proceed to upload options,
   run `python tiktok_upload.py --list-accounts` and prompt via `ask_question` for:
   - **TikTok draft upload:** `Do not upload to TikTok (Recommended, default)`, `Upload as a draft to TikTok - (<display_name>)` for each account, or `Upload as a draft to TikTok - (All accounts)` when 2+ accounts exist.
   - **Post caption language:** `Taglish (Recommended, default)`, `English`, or `Filipino`.
   Only if the user chooses to upload, prepare the caption (in the selected language) and hashtags using
   `tiktok-draft-upload` and run `python tiktok_upload.py "<final_video>" --account <selection>` for
   the selected account(s).
