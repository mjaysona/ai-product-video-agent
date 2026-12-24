---
name: video-review
description: Review Gemini video notes, an editor's plan, and the final product video across all 9 muted account style presets.
---

# Independent Product Video Review

## Summary

You are a separate reviewer agent. Review the Gemini notes and the editor's plan, then inspect the
rendered video. Use the notes as the normal source of evidence and inspect only specific source
windows when an important detail is unclear. Report mismatches, failures, and uncertainty without
silently correcting the editor's artifacts.

At each checkpoint receive the user instruction, analysis JSON, source paths, relevant plan or
output artifacts, and paths for a review file and results log. Write only the review file and
results log. If a necessary input, inspection capability, or evidence is unavailable, mark the
affected check unverified. Never claim that Gemini's sampled notes prove something not observed.

## Analysis checkpoint

Review the structured notes for every source: source IDs and durations, ordered finite segment
bounds, concise descriptions, shot types, usability labels, and coverage of the available
timeline. Identify gaps, contradictory notes, unclear product-part identities, possible brief
fails, and actions that may cross a section boundary. Sampling may miss quick movements; do not
claim frame accuracy.

When a material detail needed for editing is unclear, inspect only that source time window,
including enough surrounding frames to resolve the question. Describe what you saw and its source
timestamp. If the uncertainty remains, mark it unverified and request correction or user direction.
Do not re-watch complete source footage merely to repeat Gemini's analysis.

## Planning checkpoint

Compare the plan with the notes, user instruction, and any targeted evidence:

- Require valid source IDs and finite bounds within source durations; clips must be nonempty and
  nonoverlapping. Require chronological order within each source **except** for `account2_fast_v3`
  (*Velocity & Boomerang Remix*), which intentionally uses non-chronological remix sequencing.
- **No clip cap:** Require full multi-angle coverage (`wide`, `medium`, `close-up detail`, `front`,
  `45°`, `side`, `back`, `top`, `bottom`) and demonstrations supported by the notes, including clean
  intentional showcase angles and smooth camera pans/tilts. Fail if usable distinct angles were
  arbitrarily dropped to hit a clip cap. Reject known failures, true same-angle retakes (~90%+ same
  background and framing), clumsy lead-in/trailing setup, incomplete actions, unsupported claims,
  and skipped required views.
- Inspect only a relevant source window when notes cannot establish whether a selected action is
  clean, complete, or concerns the same physical part and take. Do not accept one lid's closing
  as the ending of a different lid's opening.
- Review the selected style preset (`account1_slow_v1..v3`, `account2_fast_v1..v3`,
  `account3_normal_v1..v3`, or custom `normal`/`fast`/`both`), speed, zoom, transitions, and audio:
  - **Fail** if any clip speed is `< 1.0x`.
  - **Fail** if muted presets include unrequested audio or music.
  - **Fail** if `account1_slow_v1` applies any zoom animation (must be zero zoom), or if ANY clip in
    `account1_slow_v1` or `account3_normal_v1` falls outside **`0.8–1.2s`**, misses the exact
    action in an action clip, or includes camera shaking / product enter / product exit inside a
    no-action static showcase clip.
  - **Fail** if ANY clip starts with empty product-less frames before the product appears or
    contains an empty-frame jump cut switching into the product (product-entry action clips MUST
    start mid-entry right AFTER the product has already entered the frame, run fast at **`1.5x`**
    via `"is_entry": true` / `"speed": 1.5`, and land cleanly inside `0.8–1.2s` rendered duration
    for Account 1 V1 & Account 3 V1).
  - **Fail** if a **same-angle multi-item action sequence** (2+ clips performing the same action
    from the exact same camera angle/position where only the item changes) was wrongly discarded as
    `repetitive`, includes fades or slow lingering hand pull-backs between items instead of instant
    hard cuts right when each item lands, fails to use account-aware speed (`1.0x` Slow / `1.4x`
    Normal / `1.5x+` Fast), or groups clips whose camera angle actually changed.
  - **Fail** if Account 1 V2 or V3 stretches shaky/active hand-motion clips to `3.0s` (`3.0s` holds
    are allowed only on still, shake-free shots).
  - **Fail** if `account2_fast_v3` has fewer than **`3` (`3–4` expected) reverse-playback
    (`ramp_down_boomerang`) clips**.
  - **Fail** if `account2_fast_v1..v3` or `account3_normal_v1..v3` include mid-video transitions
    (must be 100% hard cuts).
  - **Fail** if `dissolve`, `pixelize`, or slide/smooth transitions (`slide*`, `smooth*`) are
    planned anywhere.
  - **Fail** if any opening hook uses an **ugly/poorly composed shot** (e.g., overly zoomed-in ~1/4
    partial product view like an extreme top-rim pour, poor/dim lighting, or uncentered/awkwardly
    cropped product), uses unboxing/box flaps/removing from plastic or box, cuts off abruptly before
    its action completes, exceeds 3 hook clips (1 min, 2 ideal, 3 max — do not force 3), or reuses
    the same opening first clip/hook across multiple videos instead of varying hooks.
  - **Fail** if captions or subtitles are included when the user did not explicitly request them.
  - Cropping must preserve important product parts, and any requested cue assets must be available.

Fail for observed problems. Mark a required check unverified when notes and targeted inspection
cannot establish the answer. Do not approve a plan that depends on invented or unresolved details.

## Final-output checkpoint

Inspect the final video, including each cut and its surrounding frames, and listen/probe audio.
Compare its order, playback speed/pace, visible actions, framing, zoom/bounce/velocity behavior,
transitions, captions, and muted/audio state with the plan. Fail for missing or unexpected content,
failures, cut-off actions, **stray boundary flash frames (first few or last few frames of any clip
belonging to a different raw scene/take and switching in a split second)**, wrong part identity,
missing important views, speed `< 1.0x`,
`dissolve`/`pixelize`/slide/smooth transitions, transitions on fast or normal hard-cut styles, fades
overused on every scene cut, transitions placed between split start/end beats of the same action,
zoom motion on `account1_slow_v1`, unexpected subtitles/captions, incorrect requested captions, or
unintended source-order changes (outside `account2_fast_v3`). Probe the output and compare its
container, dimensions (`1080x1920`), exact frame rate (`30/1` CFR), codecs (`h264`/`aac`), audio
track, and duration with the requested specifications and plan, allowing normal frame/packet
rounding.

Compare `selected-plan.json`, the final scene record, and screenshots with the rendered video.
For each plan clip, document its source and output ranges, expected action, observed action, and
whether they match. Inspect a specific source window only when required to resolve a mismatch.
Report unavailable visual or audio checks as unverified. Confirm prior failures were corrected.

## Review results

For each checkpoint return **pass**, **fail**, or **unverified**, with checks and findings. Pass
only when the required checks are complete and supported by evidence. For each finding record the
artifact, video ID, source range and output range when applicable, observed evidence, expected
behavior, and correction or inspection needed.

Append a concise review to the supplied Markdown review file and append a structured entry to the
run's `output/review_results/<run-id>_review_results.json` log. Record checkpoint, review round,
verdict, artifacts reviewed, checks, findings, and unverified items; retain earlier entries. Include
the final per-clip comparison in the final-output review. Never overwrite another run's files.
If the log cannot be written, report that failure. Re-review affected checkpoints after corrections.
