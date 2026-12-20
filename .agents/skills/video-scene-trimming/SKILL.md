---
name: video-scene-trimming
description: Post-process Gemini scene-analysis.json by rechecking scenes, ensuring every clip is >= 1.0s visible (targeting ~1.5s on average and <= 3.0s by default, allowing >3s only when genuinely necessary), trimming the middle of long scenes to keep only their start and end when applicable, and deduplicating repeated actions across the video.
---

# Video Scene Recheck & >=1s / <=3s Trimming

Use this skill immediately after `video_analysis.py` returns `scene-analysis.json` and before sending the analysis/plan to `video-review-agent`.

## 1. Recheck Gemini analysis & strip setup

1. Inspect `segments` and `kept_segments` in `scene-analysis.json`.
2. Verify that blocked views, fails/bloopers (including incomplete/halfway takes, fumbles, or demos that don't clearly show the intended action), genuine wasted dead air (empty frame, waiting before starting an action, or 1–2s mid-action pauses where a hand awkwardly freezes holding a lid/part open still before closing), and accidental/clumsy setup segments are marked `keep: false` with the appropriate `discard_reason`.
3. **Protect intentional showcase/B-roll angles:** Do **not** discard clean static product angle holds, smooth deliberate camera pans/tilts, or steady detail reveals as `setup` or `dead_air`. Keep them `keep: true` and trim them cleanly to snappy durations.
4. **Eliminate lead-in, trailing, and transitional positioning inside kept clips:** For every kept scene, trim off any clumsy leading, trailing, or in-between hand movement that brings, lifts, rotates, or flips the product into frame—and never keep frames where the product is absent (e.g., an empty surface/coaster) or still being lowered into position. Adjust `start_sec` forward (cutting into the middle/settled portion when needed) so each clip opens **directly on the settled, properly framed product, angle, or action** (e.g., cut straight to the bottom view, then cut straight to the top view without showing the hand turning it in between; for closing/placement hero shots, start only after the product is already settled in place), and end cleanly once the view or action completes.

## 2. Deduplicate same-angle retakes (keep distinct angles & shot scales)

1. Compare kept segments across **all** windows (not just adjacent segments).
2. **Preserve multi-angle coverage:** Aim to cover as many distinct angles and shot scales as possible. Keep **distinct camera angles and shot scales** (`wide`, `medium`, `close-up detail`, `front`, `45°`, `side`, `back`, `top`, `bottom`) as separate usable shots (`keep: true`)—even when they showcase the same product or action—as long as the camera perspective, shot scale, or background meaningfully changes.
3. **Only deduplicate same-angle retakes (~90%+ same background/framing):** Treat a shot as a minor angle shift or duplicate (`keep: false`, `discard_reason: "repetitive"`) **only** when the camera angle, framing, and background are **~90% or more the same** showing the same view or action. When true same-angle retakes appear, keep only the clearest, best-framed take (`keep: true`) and mark the redundant takes `keep: false` (`discard_reason: "repetitive"`).

## 3. Keep EVERY clip `>= 1.0s` (target `~1.5–2.5s` average, `<= 3.0s` by default)

1. **Minimum duration (`>= 1.0s`):** **Never** cut a kept clip shorter than `1.0` second (and when `0.15s` `xfade` transitions are enabled and used on a cut, keep the raw clip at least `1.3–1.5s` so the visible scene is never a sub-second glimpse). **Do not force a clip to `1.0s` if `1.0s` is too short**—every scene must have enough time to clearly show what is happening.
2. **Default duration target:** Keep clips **tightly trimmed around `~1.5–2.5s` on average** and **`<= 3.0s` by default**, ending each scene cleanly once the action or product angle is clearly shown and makes sense.
3. **When `> 3.0s` is allowed:** If `3.0s` is still too fast for an action to read clearly, allow `> 3.0s` whenever you judge that extra duration is genuinely good for clarity, completeness, or keeping viewer interest.
4. **Keep rich multi-angle variety, drop only true filler & ~90%-same shifts:** Keep all clean distinct camera angles and shot scales (wide, medium, close-up detail, front, 45°, side, back, top, bottom) tightly trimmed to `~1.5–2.5s` so pacing stays snappy with rich visual variety; drop only genuine filler or minor angle shifts where the framing and background are **~90% or more the same**.
5. For **all** kept scenes `>= 3.0s` (`end_sec - start_sec >= 3.0`) where the extra length is not genuinely necessary:
   - If the action has a distinct **start** and **end** (e.g., opening and closing a lid, unscrewing and lifting off a lid, lifting and setting down), split the segment into:
     - **Start beat** (`keep: true`, typically **`1.2–1.6s`** capturing the beginning of the action)
     - **Middle beat** (`keep: false`, `discard_reason: "skippable"` / `"trimmed_middle"` — omitted from `kept_segments`)
     - **End beat** (`keep: true`, typically **`1.2–1.6s`** capturing the completion of the action)
   - Verify that the start and end beats belong to the **same physical component and take**, remain in strict chronological source order, and form a visually coherent join.
   - If a `>= 3.0s` static/display scene has no distinct start/end transition (e.g., single-angle base view), trim it cleanly to **`1.5–2.8s`** (`<= 3.0s`) rather than splitting it. For the **ending**, keep **`1–3` clips (when available) showing a full, clear view of the product** at approximately **`2.0s` each**, and ensure the **very last (final) clip is `2.0–3.0` seconds (`2–3s`)** so the video ends cleanly.
6. Refresh `kept_segments` to contain only the final `keep: true` segments in chronological order, preserving distinct camera angles/shot scales while removing true same-angle duplicates; total video duration should scale naturally with the number of usable scenes.
