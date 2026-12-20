---
name: video-review
description: Review Gemini video notes, an editor's plan, and the final product video.
---

# Independent Product Video Review

## Summary

You are a separate reviewer agent. Review the Gemini notes and the editor's chronological plan,
then inspect the rendered video. Use the notes as the normal source of evidence and inspect only
specific source windows when an important detail is unclear. Report mismatches, failures, and
uncertainty without silently correcting the editor's artifacts.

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

- Require valid source IDs and finite bounds within source durations; clips must be nonempty,
  nonoverlapping, and strictly chronological within each source. Multiple sources follow the
  analysis `videos` order without returning to an earlier source.
- Require distinct product angles, shot scales (`wide`, `medium`, `close-up detail`, `front`, `45°`,
  `side`, `back`, `top`, `bottom`), and demonstrations supported by the notes, including clean
  intentional showcase angles and smooth camera pans/tilts. Reject known failures, true same-angle
  retakes (~90%+ same background and framing), clumsy lead-in/trailing setup (lifting, positioning,
  or grip adjustments before the action begins), incomplete actions, unsupported claims, and skipped
  required views.
- Inspect only a relevant source window when notes cannot establish whether a selected action is
  clean, complete, or concerns the same physical part and take. Do not accept one lid's closing
  as the ending of a different lid's opening.
- Review the hook, pacing, framing, zoom, transitions, and audio cues for instruction fit and
  available evidence. Cropping must preserve important product parts, and cue assets must be
  available. Fail the plan if captions or subtitles are included when the user did not explicitly
  request them, if slide/dissolve/grainy transitions are planned, or if transitions violate the
  user's chosen Transitions preference.

Fail for observed problems. Mark a required check unverified when notes and targeted inspection
cannot establish the answer. Do not approve a plan that depends on invented or unresolved details.

## Final-output checkpoint

Inspect the final video, including each cut and its surrounding frames, and listen when possible.
Compare its order, visible actions, framing, transitions, captions, and audio cues with the plan. Fail for
missing or unexpected content, failures, cut-off actions, wrong part identity, missing important
views, slide/dissolve/grainy transitions, transitions used when the user chose clean hard cuts only,
fades overused on every scene cut, transitions placed between the split start and end parts of the
same action (which must use a hard cut), unexpected subtitles/captions (when not requested by the
user), incorrect requested captions, unrendered cues, or changed source order. Probe the output and
compare its container, dimensions, frame rate, codecs, audio, and duration with the requested
specifications and plan, allowing normal frame and audio-packet rounding.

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
