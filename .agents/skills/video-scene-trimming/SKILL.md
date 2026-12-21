---
name: video-scene-trimming
description: Post-process Gemini scene-analysis.json by rechecking scenes, preserving all distinct angles with no clip cap, enforcing speed >= 1.0x and per-account duration rules (Account 1 slow <3.0s active / 3.0s still holds; Account 2 fast/velocity; Account 3 normal), trimming middle dead weight, and deduplicating true same-angle retakes.
---

# Video Scene Recheck & Multi-Account Trimming

Use this skill immediately after `video_analysis.py` returns `scene-analysis.json` and before creating edit plans (or sending to `video-review-agent`).

## 1. Recheck Gemini analysis & strip setup

1. Inspect `segments` and `kept_segments` in `scene-analysis.json`.
2. Verify that blocked views, fails/bloopers (including incomplete/halfway takes, fumbles, or demos that don't clearly show the intended action), genuine wasted dead air (empty frame, waiting before starting an action, or 1–2s mid-action pauses where a hand awkwardly freezes holding a lid/part open still before closing), and accidental/clumsy setup segments are marked `keep: false` with the appropriate `discard_reason`.
3. **Protect intentional showcase/B-roll angles:** Do **not** discard clean static product angle holds, smooth deliberate camera pans/tilts, or steady detail reveals as `setup` or `dead_air`. Keep them `keep: true` and trim them cleanly.
4. **Eliminate lead-in, trailing, and transitional positioning inside kept clips:** For every kept scene, trim off any clumsy leading, trailing, or in-between hand movement that brings, lifts, rotates, or flips the product into frame—and never keep frames where the product is absent (e.g., an empty surface/coaster) or still being lowered into position. Adjust `start_sec` forward so each clip opens **directly on the settled, properly framed product, angle, or action**, and end cleanly once the view or action completes.
5. **No stray boundary flash frames (edge scene-cut guard):** Raw footage often contains internal hard cuts between separate takes. **NEVER** let the first few frames or last few frames of a clip belong to a different scene/take than the clip's main action (a lightning-fast 1–5 frame blink before snapping to the intended shot). Always pad clip bounds slightly inside raw internal cuts (and rely on `render_video.py`'s automatic edge scene-cut trimmer) so every clip opens and closes cleanly on the exact intended scene.

## 2. Deduplicate same-angle retakes (NO clip cap — keep all distinct angles)

1. Compare kept segments across **all** windows (not just adjacent segments).
2. **NO clip cap:** Never artificially cap the number of clips on any account (especially Account 1). Cover **every** distinct usable camera angle, demonstration, and shot scale (`wide`, `medium`, `close-up detail`, `front`, `45°`, `side`, `back`, `top`, `bottom`) as separate usable shots (`keep: true`) as long as the camera perspective, shot scale, action, or background meaningfully changes.
3. **Only deduplicate true same-angle retakes (~90%+ same background/framing):** Mark a shot `keep: false` (`discard_reason: "repetitive"`) **only** when the camera angle, framing, and background are **~90% or more the same** showing the same view or action. Keep only the cleanest, best-framed take.
4. **Preserve a diverse non-unboxing hook pool (`1` min, `2` ideal, `3` max per video):** Retain distinct high-interest shots of the **unwrapped product itself** (pours, lid/straw mechanisms, handle carries, macro hardware details, settled desk placements, interior glints) so multi-video batches can vary opening hooks across videos (`2` clips ideal, `1` min, `3` max — never forcing 3). **NEVER** select unboxing, box flaps, or removing/unwrapping an item from plastic/box as a hook, and always ensure every hook clip finishes its physical action cleanly without abrupt cutoffs.

## 3. Clip duration & pacing rules (Speed strictly >= 1.0x)

1. **Speed floor (`>= 1.0x`):** Never slow down any clip below `1.0x`.
2. **Minimum visible duration (`>= 1.0s`):** Keep every clip **`>= 1.0s` visible** (and `>= 1.4s` raw when `0.30s` section fades overlap a cut). *Exception:* in **Account 2 V3 (`account2_fast_v3` — Velocity & Boomerang Remix)**, designated `"flash_clean"` clips intentionally run ultra-fast (`0.7–1.0s` output at `2.2x–2.4x`) for rapid switching variety.
3. **Default duration target (`~1.5–2.5s` avg, `<= 3.0s`):** End each scene cleanly once the action or product angle reads clearly.
4. **Account 1 (Slow Pacing — `1.0x`) stillness rule:**
   - Keep **active hand-motion clips strictly `< 3.0s`** (`~1.5–2.8s`).
   - Allow **`3.0s` holds ONLY on still, shake-free, smooth natural shots** with minimal unnecessary movement (e.g., steady hero angles, calm lifestyle views, clean slow reveals). Never stretch a shaky or busy clip to `3.0s`.
   - Do **not** drop usable angles or cap clip count; include all distinct clean angles so the slow-paced cut breathes naturally across the whole product story.
5. **Account 2 (Fast Pacing — `1.5x–2.4x`) sizing:**
   - For **V1 (`account2_fast_v1`)** and **V2 (`account2_fast_v2` Beat-Bounce Blitz)**: size raw source clips slightly wider where clean footage allows (`~2.1–2.9s` raw per clip, `~3.0–3.5s` raw for the closing shot) so every `1.5x` sped-up clip stays `>= 1.0s` visible (`~1.4–2.0s` avg).
   - For **V3 (`account2_fast_v3` Velocity & Boomerang Remix)**: sequence clips **non-chronologically** with varied durations — `~1.7–2.2s` raw for `"flash_clean"` (`2.2x–2.4x` → `0.7–1.0s` output), `~2.4–3.2s` raw for `"ramp_up"` and `"ramp_down_boomerang"`, and `~2.6–3.2s` raw for the closing `"ramp_down"`.
6. **Account 3 (Normal Pacing — `1.0x`) sizing:**
   - Standard `~1.5–2.5s` avg (`<= 3.0s`), marking static/hero shots with `"is_static": true` and active hand/demo shots with `"is_static": false`.
7. **Trimming the middle of long scenes (`>= 3.0s`):**
   - For any kept action scene `>= 3.0s` where the extra length is not genuinely needed and the action has a distinct **start** and **end** (e.g., opening and closing a lid, unscrewing and lifting off), split into:
     - **Start beat** (`keep: true`, `1.2–1.6s`)
     - **Middle beat** (`keep: false`, `discard_reason: "trimmed_middle"`)
     - **End beat** (`keep: true`, `1.2–1.6s`, same physical component/take, chronological order, hard cut join)
   - If a `>= 3.0s` static/display scene has no distinct start/end transition, trim it cleanly to `1.5–2.8s` (or up to `3.0s` for still, shake-free Account 1 shots). For the **ending**, keep `1–3` full, clear closing product views (`~2.0s` each; final clip `2.0–3.0s`).
8. Refresh `kept_segments` to contain only the final `keep: true` segments in chronological order; total video duration scales naturally with the number of usable distinct scenes.
