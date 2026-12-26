---
name: video-scene-trimming
description: Post-process Gemini scene-analysis.json by rechecking scenes, preserving all distinct angles with no clip cap, enforcing speed >= 1.0x and per-account duration rules (Account 1 slow <3.0s active / 3.0s still holds; Account 2 fast/velocity; Account 3 normal), trimming middle dead weight, and deduplicating true same-angle retakes.
---

# Video Scene Recheck & Multi-Account Trimming

Use this skill immediately after `video_analysis.py` returns `scene-analysis.json` and before creating edit plans (or sending to `video-review-agent`).

## 1. Recheck Gemini analysis & strip setup

1. Inspect `segments` and `kept_segments` in `scene-analysis.json`.
2. Verify that blocked views, fails/bloopers (including incomplete/halfway takes, fumbles, or demos that don't clearly show the intended action), genuine wasted dead air (empty frame, waiting before starting an action, or 1–2s mid-action pauses where a hand awkwardly freezes holding a lid/part open still before closing), and accidental/clumsy setup segments are marked `keep: false` with the appropriate `discard_reason`.
3. **Protect intentional showcase/B-roll angles & fast `1.5x` mid-entry product actions:**
   - Do **not** discard clean static product angle holds, smooth deliberate camera pans/tilts, or steady detail reveals as `setup` or `dead_air`. Keep them `keep: true` and trim them cleanly.
   - **Product entry counts as a valid quick action (start mid-entry at `1.5x` — ZERO empty frames):** Crisp product placement/entry into frame is a **valid quick action (`keep: true`)**, **BUT NEVER start on empty product-less frames** (and NEVER keep an empty-frame jump cut before the product appears). Always start `start_sec` **halfway into the action right AFTER the product has already entered the frame** and is smoothly moving/landing into place, and play entry shots fast at **`1.5x`** (`"is_entry": true` or `"speed": 1.5` — size `~1.2–1.8s` raw so `1.5x` outputs cleanly inside `0.8–1.2s` for Account 1 V1 and Account 3 V1)!
4. **Eliminate empty lead-ins and clumsy positioning — keep static showcase shots consistent:**
   - Strip all empty product-less lead-in frames and clumsy, slow, or meandering positioning motion (fumbling, blocking the lens, lingering empty frames).
   - For **static / no-action showcase clips** (just displaying the product without an explicit action), keep **ONLY the consistent, rock-steady middle portion** — **no camera shaking, no product entering, and no product exiting** inside the clip.
5. **No stray boundary flash frames (edge scene-cut guard):** Raw footage often contains internal hard cuts between separate takes. **NEVER** let the first few frames or last few frames of a clip belong to a different scene/take than the clip's main action (a lightning-fast 1–5 frame blink before snapping to the intended shot). Always pad clip bounds slightly inside raw internal cuts (and rely on `render_video.py`'s automatic edge scene-cut trimmer) so every clip opens and closes cleanly on the exact intended scene.

## 2. Deduplicate same-angle retakes (NO clip cap — keep all distinct angles)

1. Compare kept segments across **all** windows (not just adjacent segments).
2. **NO clip cap:** Never artificially cap the number of clips on any account (especially Account 1). Cover **every** distinct usable camera angle, demonstration, and shot scale (`wide`, `medium`, `close-up detail`, `front`, `45°`, `side`, `back`, `top`, `bottom`) as separate usable shots (`keep: true`) as long as the camera perspective, shot scale, action, or background meaningfully changes.
3. **Only deduplicate true same-angle retakes (~90%+ same background/framing AND same item):** Mark a shot `keep: false` (`discard_reason: "repetitive"`) **only** when the camera angle, framing, background, **and demonstrated item** are **~90% or more the same**.
   - **EXCEPTION — Same-angle multi-item action sequences (`action_sequence_group`):** If **2 or more** takes perform the **exact same action** from the **exact same camera angle/position** and **ONLY the item changes** (e.g., dropping different items into a bag or placing different items into a pocket), **DO NOT discard them as `repetitive`**! Keep all of them (`keep: true`), tag them with the same `"action_sequence_group"` label (ONLY if camera angle/position truly stays unchanged), extract a `$0` **`0.1s` contact sheet** (`python render_video.py --sequence-sheet ...`), and trim each beat tightly from **mid-drop start** to the **exact moment the item lands/drops** (instant hard cuts between items; hold `~0.2–0.3s` extra on the final item so the montage lands cleanly).
4. **Preserve a diverse, visually clean hook pool (`1` min, `2` ideal, `3` max per video — NEVER ugly shots, NEVER unboxing):**
   - Retain distinct, well-lit, well-centered, visually appealing shots of the **unwrapped product itself** (clean wide/medium demos, crisp product entries, lid/straw mechanisms, handle carries, clean hero angles, settled desk placements) so multi-video batches vary opening hooks across videos (`2` clips ideal, `1` min, `3` max — never forcing 3).
   - **NEVER use ugly or poorly composed shots as hooks:** Reject overly zoomed-in partial shots showing only ~1/4 of the product (e.g., an ultra-tight top-rim water pour where the product isn't recognizable), poor/dim lighting, or uncentered/awkwardly cropped product framing from the hook pool.
   - **NEVER** select unboxing, box flaps, or removing/unwrapping an item from plastic/box as a hook, and always ensure every hook clip finishes its physical action cleanly without abrupt cutoffs.

## 3. Clip duration & pacing rules (Speed strictly >= 1.0x)

1. **Speed floor (`>= 1.0x`):** Never slow down any clip below `1.0x`.
2. **Minimum visible duration:** Keep every clip **`>= 1.0s` visible** by default (and `>= 1.4s` raw when `0.30s` section fades overlap a cut). *Exceptions:*
   - **Account 1 V1 (`account1_slow_v1`)** and **Account 3 V1 (`account3_normal_v1`)**: strictly **`0.8–1.2s` output clips ONLY** (see rules 4 and 6 below).
   - **Account 2 V3 (`account2_fast_v3`)**: designated `"flash_clean"` clips run ultra-fast (`0.7–1.0s` output at `2.2x–2.4x`).
   - **Same-angle multi-item action sequences (`action_sequence_group` with `>= 2` clips):** ONLY for the grouped clips combined, allow tight action-completion beats down to **`~0.35–0.9s` output** with **100% instant hard cuts** between items and account-aware speeds (**Account 1 Slow: `1.0x`**, **Account 2 Fast: `1.5x`**, **Account 3 Normal: `1.4x`**), then resume normal preset timing right after the final item lands.
3. **Default duration target (`~1.5–2.5s` avg, `<= 3.0s`):** End each scene cleanly once the action or product angle reads clearly (outside V1's `0.8–1.2s` rule).
4. **Account 1 (Slow Pacing — `1.0x`) per-video rules:**
   - **V1 (`account1_slow_v1`) — Strict `0.8–1.2s` Clips Only:** Every clip MUST be **`0.8–1.2s`** long (zero zoom animation, sparing `0.30s` section fades). Capture the exact action cleanly inside each `0.8–1.2s` action clip (for product entries, start **mid-entry right AFTER the product is already in frame** — zero empty lead-in frames); for scenes without an action (just showing the product), use ONLY the consistent, rock-steady part (**no shaking, no product enter, no product exit**).
   - **V2 (`account1_slow_v2`) & V3 (`account1_slow_v3`) stillness rule:** Keep **active hand-motion clips strictly `< 3.0s`** (`~1.5–2.8s`), and allow **`3.0s` holds ONLY on still, shake-free, smooth natural shots** with minimal unnecessary movement. Never stretch a shaky or busy clip to `3.0s`.
   - Do **not** drop usable angles or cap clip count; include all distinct clean angles.
5. **Account 2 (Fast Pacing — `1.5x–2.4x`) sizing:**
   - For **V1 (`account2_fast_v1`)** and **V2 (`account2_fast_v2` Beat-Bounce Blitz)**: size raw source clips slightly wider where clean footage allows (`~2.1–2.9s` raw per clip, `~3.0–3.5s` raw for the closing shot) so every `1.5x` sped-up clip stays `>= 1.0s` visible (`~1.4–2.0s` avg). For rapid-cut `< 1.0s` / `action_sequence_group` clips on `beat_bounce`, **never** apply multiple bounce pulses per clip (`render_video.py` automatically switches them to **1 single alternating zoom-in / zoom-out per clip**, `1.00 ↔ 1.12`).
   - For **V3 (`account2_fast_v3` Velocity & Boomerang Remix)**: sequence clips **non-chronologically** (while keeping **all related same-action sequences together as ONE single continuous montage block** — never split putting items in a bag across two disconnected places in the timeline!) and include **at least `3–4` distinct reverse-playback (`"ramp_down_boomerang"`) scenarios** across the edit (never just 1 reverse clip!), mixed with `~1.7–2.2s` raw `"flash_clean"` (`2.2x–2.4x` → `0.7–1.0s` output), `~2.4–3.2s` raw `"ramp_up"` and `"ramp_down_boomerang"`, `"flash_bounce"`, and `~2.6–3.2s` raw closing `"ramp_down"`.
6. **Account 3 (Normal Pacing — `1.0x`) per-video rules:**
   - **V1 (`account3_normal_v1`) — Strict `0.8–1.2s` Clips Only (same clip rule as Account 1 V1):** Every clip MUST be **`0.8–1.2s`** long (`100%` hard cuts, selective `10%` linear zooms on static/hero shots only). Capture the exact action cleanly inside `0.8–1.2s` action clips (for product entries, start **mid-entry right AFTER the product is already in frame** — zero empty lead-in frames); for no-action showcase clips, use ONLY the consistent steady part (**no shaking, no product enter, no product exit**).
   - **V2 (`account3_normal_v2`) & V3 (`account3_normal_v3`)**: Standard `~1.5–2.5s` avg (`<= 3.0s`), marking static/hero shots with `"is_static": true` and active hand/demo shots with `"is_static": false`.
7. **Trimming the middle of long scenes (`>= 3.0s`):**
   - For any kept action scene `>= 3.0s` where the extra length is not genuinely needed and the action has a distinct **start** and **end** (e.g., opening and closing a lid, unscrewing and lifting off), split into:
     - **Start beat** (`keep: true`, `1.2–1.6s`, or `0.8–1.2s` for Account 1 V1 / Account 3 V1)
     - **Middle beat** (`keep: false`, `discard_reason: "trimmed_middle"`)
     - **End beat** (`keep: true`, `1.2–1.6s`, or `0.8–1.2s` for Account 1 V1 / Account 3 V1; same physical component/take, chronological order, hard cut join)
   - If a `>= 3.0s` static/display scene has no distinct start/end transition, trim it cleanly to `1.5–2.8s` (or up to `3.0s` for still, shake-free Account 1 V2–V3 shots; or `0.8–1.2s` steady middle for Account 1 V1 / Account 3 V1). For the **ending**, keep `1–3` full, clear closing product views (`~2.0s` each / final clip `2.0–3.0s`, except `0.8–1.2s` on V1).
8. Refresh `kept_segments` to contain only the final `keep: true` segments in chronological order; total video duration scales naturally with the number of usable distinct scenes.
