"""Render an edit plan JSON into normal, fast, or account-style muted MP4 video(s).

Supports 9 signature muted account style presets (3 per account, no clip cap):
- Account 1 (Slow pacing, 1.0x, for slow/chill TikTok songs; active clips <3.0s, 3.0s holds only on still/shake-free shots):
    account1_slow_v1  Slow Unboxing Ritual (1.0x, zero zoom animation, sparing 0.30s section fades)
    account1_slow_v2  Aesthetic Lifestyle Mood (1.0x, no box, alternating 1.00<->1.08 breathing, soft 0.30s fades)
    account1_slow_v3  Close-Up Detail Study (1.0x, slow 1.10->1.00 pull-out reveals, clean hard cuts)
- Account 2 (Fast pacing, 1.5x-2.4x, for upbeat/high-BPM TikTok songs; 100% hard cuts):
    account2_fast_v1  Fast-In/Out Multi-Angle (1.5x, alternating 1.00<->1.14 quintic fast-in/out + settle closing, hard cuts)
    account2_fast_v2  Zero-Box Beat-Bounce Blitz (1.5x, no box, peak-synced 1.00->1.22x drum-beat bounce into every cut, hard cuts)
    account2_fast_v3  Velocity & Boomerang Remix (1.5x-2.4x, non-chronological wild cut, lighter 1.16x bounce, speed ramps, 4-part boomerang, 0.7-1.0s flash cuts)
- Account 3 (Normal pacing, 1.0x, all-rounder for any TikTok song; 100% hard cuts):
    account3_normal_v1  Classic Unboxing-to-Demo (1.0x, selective 10% linear zooms on static/hero shots only, hard cuts)
    account3_normal_v2  Product-First Demo (1.0x, no box, selective 1.00<->1.08 cosine zooms on static/hero shots only, hard cuts)
    account3_normal_v3  Curated Top-Angles Cut (1.0x, tighter cuts, selective 1.10->1.00 ease-out settle on static/hero shots only, hard cuts)

Speed is strictly enforced to >= 1.0x across all modes to prevent 30 fps frame-duplication stutter.
All 9 account style presets output 100% muted stereo AAC audio (for adding TikTok songs in-app).
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import re
import shutil
import subprocess


FORBIDDEN_TRANSITIONS = {
    "dissolve",
    "pixelize",
    "slideleft",
    "slideright",
    "slideup",
    "slidedown",
    "smoothleft",
    "smoothright",
    "smoothup",
    "smoothdown",
}
DEFAULT_FAST_SPEED = 1.5
DEFAULT_ENTRY_SPEED = 1.5
DEFAULT_SEQUENCE_SPEED_BY_PACE: dict[str, float] = {
    "slow": 1.0,
    "normal": 1.4,
    "fast": 1.5,
}
DEFAULT_SEQUENCE_MIN_OUT_SEC = 0.30
DEFAULT_FAST_ZOOM_MAX = 1.14
DEFAULT_XFADE_DURATION = 0.18
DEFAULT_EDGE_GUARD_THRESHOLD = 4.2
DEFAULT_MID_CUT_THRESHOLD = 7.5
DEFAULT_EDGE_WINDOW_SEC = 0.55
DEFAULT_EDGE_SAFETY_PAD_SEC = 0.06
DEFAULT_EDGE_MIN_DUR_SEC = 0.80
DEFAULT_SHAKE_P90_ACC_PX = 1.5
DEFAULT_SHAKE_P90_ROT_DEG = 0.18
DEFAULT_SHAKE_MAX_STEP_PX = 18.0
DEFAULT_SHAKE_MAX_ROT_DEG = 4.0

STYLE_PRESETS: dict[str, dict] = {
    "account1_slow_v1": {
        "account": "1",
        "label": "Snappy Action & Clean Showcase (0.8-1.2s)",
        "pace": "slow",
        "speed": 1.0,
        "audio_mode": "mute",
        "transitions": "fade",
        "xfade_dur": 0.30,
        "intro_outro_fade": 0.30,
        "zoom_mode": "none",
        "clip_min_sec": 0.8,
        "clip_max_sec": 1.2,
    },
    "account1_slow_v2": {
        "account": "1",
        "label": "Aesthetic Lifestyle Mood",
        "pace": "slow",
        "speed": 1.0,
        "audio_mode": "mute",
        "transitions": "fade",
        "xfade_dur": 0.30,
        "intro_outro_fade": 0.30,
        "zoom_mode": "breathing",
    },
    "account1_slow_v3": {
        "account": "1",
        "label": "Close-Up Detail Study",
        "pace": "slow",
        "speed": 1.0,
        "audio_mode": "mute",
        "transitions": "none",
        "xfade_dur": 0.0,
        "intro_outro_fade": 0.0,
        "zoom_mode": "pull_out_reveal",
    },
    "account2_fast_v1": {
        "account": "2",
        "label": "Fast-In/Out Multi-Angle",
        "pace": "fast",
        "speed": 1.5,
        "audio_mode": "mute",
        "transitions": "none",
        "xfade_dur": 0.0,
        "intro_outro_fade": 0.0,
        "zoom_mode": "fast_in_out_alt",
    },
    "account2_fast_v2": {
        "account": "2",
        "label": "Zero-Box Beat-Bounce Blitz",
        "pace": "fast",
        "speed": 1.5,
        "audio_mode": "mute",
        "transitions": "none",
        "xfade_dur": 0.0,
        "intro_outro_fade": 0.0,
        "zoom_mode": "beat_bounce",
    },
    "account2_fast_v3": {
        "account": "2",
        "label": "Velocity & Boomerang Remix (3-4+ Reverses)",
        "pace": "fast",
        "speed": 1.5,
        "audio_mode": "mute",
        "transitions": "none",
        "xfade_dur": 0.0,
        "intro_outro_fade": 0.0,
        "zoom_mode": "velocity_remix",
        "min_reverse_clips": 3,
    },
    "account3_normal_v1": {
        "account": "3",
        "label": "Snappy Action & Clean Showcase (0.8-1.2s)",
        "pace": "normal",
        "speed": 1.0,
        "audio_mode": "mute",
        "transitions": "none",
        "xfade_dur": 0.0,
        "intro_outro_fade": 0.0,
        "zoom_mode": "selective_linear",
        "clip_min_sec": 0.8,
        "clip_max_sec": 1.2,
    },
    "account3_normal_v2": {
        "account": "3",
        "label": "Product-First Demo",
        "pace": "normal",
        "speed": 1.0,
        "audio_mode": "mute",
        "transitions": "none",
        "xfade_dur": 0.0,
        "intro_outro_fade": 0.0,
        "zoom_mode": "selective_smooth",
    },
    "account3_normal_v3": {
        "account": "3",
        "label": "Curated Top-Angles Cut",
        "pace": "normal",
        "speed": 1.0,
        "audio_mode": "mute",
        "transitions": "none",
        "xfade_dur": 0.0,
        "intro_outro_fade": 0.0,
        "zoom_mode": "selective_settle",
    },
}


def validate_style_plan(clips: list[dict], style: str | None, *, tol: float = 0.02) -> list[str]:
    """Return a list of style-rule violations for a plan's clips under the given preset."""
    if not style or style not in STYLE_PRESETS:
        return []
    preset = STYLE_PRESETS[style]
    errors: list[str] = []

    # Count clips per non-empty action_sequence_group (only >= 2 clips qualify as a rapid multi-item sequence)
    seq_counts: dict[str, int] = {}
    for c in clips:
        grp = str(c.get("action_sequence_group") or "").strip()
        if grp:
            seq_counts[grp] = seq_counts.get(grp, 0) + 1
    qualified_groups = {g for g, cnt in seq_counts.items() if cnt >= 2}

    # Ensure each qualified action_sequence_group stays in ONE contiguous block (never split across the timeline)
    seen_groups: set[str] = set()
    prev_grp = ""
    for idx, c in enumerate(clips):
        grp = str(c.get("action_sequence_group") or "").strip()
        if grp in qualified_groups:
            if grp != prev_grp and grp in seen_groups:
                errors.append(
                    f"Clip #{idx + 1} splits action_sequence_group '{grp}' into multiple parts of the timeline; "
                    "keep all clips of the same action sequence together in one continuous block."
                )
            seen_groups.add(grp)
        prev_grp = grp

    # Forbid mid-sequence fade transitions between consecutive beats in the same action_sequence_group
    for idx, c in enumerate(clips):
        grp = str(c.get("action_sequence_group") or "").strip()
        if grp not in qualified_groups:
            continue
        next_grp = str(clips[idx + 1].get("action_sequence_group") or "").strip() if idx + 1 < len(clips) else ""
        trans = str(c.get("transition_out") or "none").strip().lower()
        if next_grp == grp and trans not in ("", "none", "cut", "hard_cut"):
            errors.append(
                f"Clip #{idx + 1} inside action_sequence_group '{grp}' must use an instant hard cut (transition_out='none'), not '{trans}'."
            )

    min_dur = preset.get("clip_min_sec")
    max_dur = preset.get("clip_max_sec")
    if min_dur is not None or max_dur is not None:
        base_speed = float(preset.get("speed", 1.0))
        pace = str(preset.get("pace", "normal"))
        seq_speed = DEFAULT_SEQUENCE_SPEED_BY_PACE.get(pace, base_speed)
        for idx, c in enumerate(clips, start=1):
            raw_dur = float(c["end_sec"]) - float(c["start_sec"])
            grp = str(c.get("action_sequence_group") or "").strip()
            in_seq = grp in qualified_groups
            default_clip_speed = (
                max(base_speed, seq_speed)
                if in_seq
                else (max(base_speed, DEFAULT_ENTRY_SPEED) if c.get("is_entry") else base_speed)
            )
            eff_speed = float(c.get("speed") or default_clip_speed)
            dur = round(raw_dur / max(eff_speed, 1.0), 3)
            eff_min_dur = DEFAULT_SEQUENCE_MIN_OUT_SEC if in_seq else min_dur
            if eff_min_dur is not None and dur < (eff_min_dur - tol):
                errors.append(
                    f"Clip #{idx} output duration {dur:.2f}s is shorter than {style} minimum {eff_min_dur:.2f}s."
                )
            if max_dur is not None and dur > (max_dur + tol):
                errors.append(
                    f"Clip #{idx} output duration {dur:.2f}s exceeds {style} maximum {max_dur:.1f}s."
                )

    min_reverses = preset.get("min_reverse_clips")
    if min_reverses is not None:
        rev_count = sum(1 for c in clips if c.get("velocity_mode") == "ramp_down_boomerang")
        if rev_count < min_reverses:
            errors.append(
                f"{style} requires at least {min_reverses} reverse-playback ('ramp_down_boomerang') clips, found {rev_count}."
            )

    return errors


def _find_binary(name: str) -> str:
    found = shutil.which(name)
    if found:
        return found
    if name == "ffmpeg":
        try:
            import imageio_ffmpeg

            return imageio_ffmpeg.get_ffmpeg_exe()
        except Exception:
            pass
    raise FileNotFoundError(f"Required executable '{name}' was not found on PATH.")


def probe_stream_info(path: Path) -> dict:
    ffprobe = _find_binary("ffprobe")
    raw = subprocess.check_output(
        [
            ffprobe,
            "-v",
            "error",
            "-show_entries",
            "format=duration,size",
            "-show_entries",
            "stream=codec_type,codec_name,width,height,r_frame_rate,avg_frame_rate,duration",
            "-of",
            "json",
            str(path),
        ],
        text=True,
    )
    data = json.loads(raw)
    streams = data.get("streams", [])
    v_stream = next((s for s in streams if s.get("codec_type") == "video"), {})
    a_stream = next((s for s in streams if s.get("codec_type") == "audio"), None)
    dur = float(v_stream.get("duration") or data.get("format", {}).get("duration") or 0.0)
    return {
        "duration_sec": dur,
        "has_audio": a_stream is not None,
        "width": int(v_stream.get("width") or 0),
        "height": int(v_stream.get("height") or 0),
        "r_frame_rate": v_stream.get("r_frame_rate"),
        "avg_frame_rate": v_stream.get("avg_frame_rate"),
    }


def _detect_opencv_relative_cuts(
    src_path: Path,
    start_sec: float,
    end_sec: float,
) -> list[tuple[float, float]]:
    """Detect internal hard/jump cuts using relative MAD + p95 frame-diff spikes.

    Catches static-tripod jump cuts where 70%+ of the background stays identical
    (causing fixed-threshold FFmpeg scdet to score just below threshold).
    """
    try:
        import cv2
        import numpy as np
    except ImportError:
        return []

    raw_dur = end_sec - start_sec
    if raw_dur <= 0.15:
        return []

    cap = cv2.VideoCapture(str(src_path))
    if not cap.isOpened():
        return []
    fps = float(cap.get(cv2.CAP_PROP_FPS) or 30.0)
    if fps <= 1.0:
        fps = 30.0

    # Seek slightly before start_sec and step cleanly through [start_sec, end_sec]
    cap.set(cv2.CAP_PROP_POS_MSEC, max(0.0, start_sec * 1000.0))
    prev = None
    rows: list[tuple[float, float, float]] = []
    max_frames = int(raw_dur * fps) + 12
    for _ in range(max_frames):
        ok, frame = cap.read()
        if not ok:
            break
        t_abs = float(cap.get(cv2.CAP_PROP_POS_MSEC)) / 1000.0
        t_rel = t_abs - start_sec
        if t_rel > raw_dur + 0.04:
            break
        g = cv2.resize(cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY), (160, 284)).astype(np.float32)
        if prev is not None and 0.0 < t_rel < raw_dur:
            ad = np.abs(g - prev)
            rows.append((t_rel, float(np.mean(ad)), float(np.percentile(ad, 95))))
        prev = g
    cap.release()

    if len(rows) < 4:
        return []

    m = np.array([r[1] for r in rows], dtype=np.float32)
    q = np.array([r[2] for r in rows], dtype=np.float32)
    cuts: list[tuple[float, float]] = []
    for i, (t_rel, d, p95) in enumerate(rows):
        neigh = [j for j in range(max(0, i - 5), min(len(rows), i + 6)) if j != i]
        med_d = float(np.median(m[neigh])) if neigh else 0.5
        med_q = float(np.median(q[neigh])) if neigh else 5.0
        rd = d / max(med_d, 0.35)
        rq = p95 / max(med_q, 2.0)
        is_cut = (
            (d >= 10.5 and rd >= 3.2)
            or (d >= 5.5 and rd >= 4.2 and p95 >= 42.0)
            or (p95 >= 65.0 and rq >= 4.0 and d >= 4.0)
        )
        if is_cut:
            # Assign a strong score (>= 15.0) so both edge-guard and mid-cut splitting honor it
            cuts.append((round(t_rel, 4), round(max(15.0, d), 3)))
    return cuts


def detect_internal_scene_cuts(
    src_path: Path,
    start_sec: float,
    end_sec: float,
    *,
    threshold: float = DEFAULT_EDGE_GUARD_THRESHOLD,
) -> list[tuple[float, float]]:
    """Detect internal hard scene cuts inside [start_sec, end_sec] using FFmpeg scdet + OpenCV relative spikes.

    Returns a sorted list of (relative_time_sec, scd_score) pairs strictly inside the clip.
    """
    raw_dur = round(end_sec - start_sec, 3)
    if raw_dur <= 0.1:
        return []
    ffmpeg = _find_binary("ffmpeg")
    proc = subprocess.run(
        [
            ffmpeg,
            "-hide_banner",
            "-ss",
            f"{start_sec:.3f}",
            "-t",
            f"{raw_dur:.3f}",
            "-i",
            str(src_path),
            "-vf",
            f"scdet=t={threshold}",
            "-f",
            "null",
            "-",
        ],
        capture_output=True,
        text=True,
    )
    cuts: list[tuple[float, float]] = []
    for line in proc.stderr.splitlines():
        m = re.search(r"lavfi\.scd\.score:\s*([0-9.]+),\s*lavfi\.scd\.time:\s*([0-9.]+)", line)
        if m:
            score = float(m.group(1))
            t_rel = float(m.group(2))
            if 0.0 < t_rel < raw_dur:
                cuts.append((round(t_rel, 4), round(score, 3)))

    # Merge OpenCV relative-spike cuts (catches static-background tripod jump cuts)
    for t_cv, s_cv in _detect_opencv_relative_cuts(src_path, start_sec, end_sec):
        merged = False
        for idx, (t_ex, s_ex) in enumerate(cuts):
            if abs(t_ex - t_cv) <= 0.07:
                cuts[idx] = (t_ex, max(s_ex, s_cv))
                merged = True
                break
        if not merged:
            cuts.append((t_cv, s_cv))

    cuts.sort(key=lambda item: item[0])
    return cuts


def compute_sanitized_bounds(
    start_sec: float,
    end_sec: float,
    cuts: list[tuple[float, float]],
    *,
    edge_window_sec: float = DEFAULT_EDGE_WINDOW_SEC,
    safety_pad_sec: float = DEFAULT_EDGE_SAFETY_PAD_SEC,
    min_dur_sec: float = DEFAULT_EDGE_MIN_DUR_SEC,
    mid_cut_threshold: float = DEFAULT_MID_CUT_THRESHOLD,
    max_source_sec: float | None = None,
) -> tuple[float, float, dict]:
    """Trim stray boundary flash frames (and isolate the longest clean scene) using detected cuts.

    Prevents clips from opening or closing with 1-5 frames of a different raw scene/take, and
    slides short clips cleanly past an early internal jump cut when `max_source_sec` allows.
    """
    raw_dur = end_sec - start_sec
    meta = {
        "trimmed": False,
        "original_start_sec": round(start_sec, 3),
        "original_end_sec": round(end_sec, 3),
        "detected_cuts": cuts,
    }
    if not cuts or raw_dur <= min_dur_sec:
        return round(start_sec, 3), round(end_sec, 3), meta

    new_start = start_sec
    new_end = end_sec

    lead_limit = min(edge_window_sec, raw_dur * 0.35)
    trail_limit = max(raw_dur - edge_window_sec, raw_dur * 0.65)

    lead_cuts = [t for t, _ in cuts if 0.0 < t <= lead_limit]
    trail_cuts = [t for t, _ in cuts if trail_limit <= t < raw_dur]
    mid_cuts = [t for t, score in cuts if lead_limit < t < trail_limit and score >= mid_cut_threshold]

    if lead_cuts:
        cand_start = start_sec + max(lead_cuts) + safety_pad_sec
        if new_end - cand_start >= min_dur_sec:
            new_start = cand_start
        elif max_source_sec is not None:
            slid_end = min(float(max_source_sec), cand_start + raw_dur)
            if slid_end - cand_start >= min_dur_sec:
                new_start = cand_start
                new_end = slid_end

    if trail_cuts:
        cand_end = start_sec + min(trail_cuts) - safety_pad_sec
        if cand_end - new_start >= min_dur_sec:
            new_end = cand_end

    # If an internal scene cut still falls inside the trimmed window, pick the longest clean span
    # (or slide forward past an early cut in short clips when max_source_sec allows).
    interior_abs = sorted(
        start_sec + t for t in mid_cuts if (new_start + 0.05) < (start_sec + t) < (new_end - 0.05)
    )
    if interior_abs:
        boundaries = [new_start] + interior_abs + [new_end]
        best_span: tuple[float, float] | None = None
        for i in range(len(boundaries) - 1):
            seg_s = boundaries[i] + (safety_pad_sec if i > 0 else 0.0)
            seg_e = boundaries[i + 1] - (safety_pad_sec if i < len(boundaries) - 2 else 0.0)
            if seg_e - seg_s >= min_dur_sec:
                if best_span is None or (seg_e - seg_s) > (best_span[1] - best_span[0]):
                    best_span = (seg_s, seg_e)
        if best_span is not None:
            new_start, new_end = best_span
        elif max_source_sec is not None:
            cand_start = interior_abs[-1] + safety_pad_sec
            slid_end = min(float(max_source_sec), cand_start + raw_dur)
            if slid_end - cand_start >= min_dur_sec:
                new_start, new_end = cand_start, slid_end

    new_start = round(new_start, 3)
    new_end = round(new_end, 3)
    meta["trimmed"] = (new_start != round(start_sec, 3)) or (new_end != round(end_sec, 3))
    return new_start, new_end, meta


def sanitize_clip_bounds(
    src_path: Path,
    start_sec: float,
    end_sec: float,
    *,
    threshold: float = DEFAULT_EDGE_GUARD_THRESHOLD,
    edge_window_sec: float = DEFAULT_EDGE_WINDOW_SEC,
    safety_pad_sec: float = DEFAULT_EDGE_SAFETY_PAD_SEC,
    min_dur_sec: float = DEFAULT_EDGE_MIN_DUR_SEC,
    max_source_sec: float | None = None,
) -> tuple[float, float, dict]:
    """Detect internal scene cuts in [start_sec, end_sec] and return flash-frame-free bounds."""
    cuts = detect_internal_scene_cuts(src_path, start_sec, end_sec, threshold=threshold)
    return compute_sanitized_bounds(
        start_sec,
        end_sec,
        cuts,
        edge_window_sec=edge_window_sec,
        safety_pad_sec=safety_pad_sec,
        min_dur_sec=min_dur_sec,
        max_source_sec=max_source_sec,
    )


def measure_clip_camera_stability(
    src_path: Path,
    start_sec: float,
    end_sec: float,
    *,
    max_p90_acc_px: float = DEFAULT_SHAKE_P90_ACC_PX,
    max_p90_rot_deg: float = DEFAULT_SHAKE_P90_ROT_DEG,
    max_step_px: float = DEFAULT_SHAKE_MAX_STEP_PX,
    max_rot_deg: float = DEFAULT_SHAKE_MAX_ROT_DEG,
    max_bg_p90_acc_px: float = 0.22,
    max_bg_step_px: float = 1.10,
    max_bg_reversals: int = 3,
) -> dict:
    """Measure handheld camera shake, mid-clip jolts, and native-1080p tripod-bump vibrations.

    Uses both full-frame affine optical flow (for large jolts/twists) and a native-resolution
    top-25% background-strip phase correlation (for 1-3px tripod-bump vibrations without false
    positives from hands/product motion in the middle/bottom of the frame).
    """
    try:
        import cv2
        import numpy as np
    except ImportError:
        return {"is_steady": True, "reason": "opencv_unavailable"}

    cap = cv2.VideoCapture(str(src_path))
    if not cap.isOpened():
        return {"is_steady": True, "reason": "video_unreadable"}

    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    cap.set(cv2.CAP_PROP_POS_FRAMES, int(max(0.0, start_sec) * fps))
    n_frames = max(2, int(round((end_sec - start_sec) * fps)))

    prev_g = None
    prev_bg = None
    dxs: list[float] = []
    dys: list[float] = []
    das: list[float] = []
    bg_dxs: list[float] = []
    bg_dys: list[float] = []
    for _ in range(n_frames):
        ok, frame = cap.read()
        if not ok:
            break
        h = frame.shape[0]
        bg = cv2.cvtColor(frame[: max(32, h // 4), :], cv2.COLOR_BGR2GRAY).astype(np.float32)
        if prev_bg is not None:
            (bdx, bdy), _ = cv2.phaseCorrelate(prev_bg, bg)
            bg_dxs.append(float(bdx))
            bg_dys.append(float(bdy))
        prev_bg = bg

        gray = cv2.resize(cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY), (320, 568))
        if prev_g is not None:
            pts = cv2.goodFeaturesToTrack(prev_g, maxCorners=100, qualityLevel=0.01, minDistance=15)
            if pts is not None and len(pts) >= 6:
                nxt, st, _ = cv2.calcOpticalFlowPyrLK(prev_g, gray, pts, None)
                if nxt is not None and st is not None:
                    m_prev = pts[st[:, 0] == 1]
                    m_nxt = nxt[st[:, 0] == 1]
                    if len(m_prev) >= 6:
                        mat, _ = cv2.estimateAffinePartial2D(
                            m_prev, m_nxt, method=cv2.RANSAC, ransacReprojThreshold=3.0
                        )
                        if mat is not None:
                            dxs.append(float(mat[0, 2]))
                            dys.append(float(mat[1, 2]))
                            das.append(float(np.degrees(np.arctan2(mat[1, 0], mat[0, 0]))))
        prev_g = gray
    cap.release()

    if len(dxs) < 4 or len(bg_dxs) < 4:
        return {"is_steady": True, "reason": "insufficient_frames"}

    ax, ay, aa = np.array(dxs), np.array(dys), np.array(das)
    steps = np.sqrt(ax**2 + ay**2)
    acc_xy = np.sqrt(np.diff(ax) ** 2 + np.diff(ay) ** 2)
    acc_rot = np.abs(np.diff(aa))

    p90_acc = round(float(np.percentile(acc_xy, 90)), 3)
    p90_rot = round(float(np.percentile(acc_rot, 90)), 3)
    peak_step = round(float(np.max(steps)), 2)
    peak_rot = round(float(np.max(np.abs(aa))), 3)

    bx, by = np.array(bg_dxs), np.array(bg_dys)
    bg_steps = np.sqrt(bx**2 + by**2)
    bg_acc = np.sqrt(np.diff(bx) ** 2 + np.diff(by) ** 2)
    bg_p90_acc = round(float(np.percentile(bg_acc, 90)), 3)
    bg_peak_step = round(float(np.max(bg_steps)), 2)
    bg_rev = int(
        np.sum((np.diff(np.sign(bx)) != 0) & (np.abs(bx[:-1]) > 0.25))
        + np.sum((np.diff(np.sign(by)) != 0) & (np.abs(by[:-1]) > 0.25))
    )

    reasons: list[str] = []
    if p90_acc >= max_p90_acc_px:
        reasons.append(f"shaky_xy(p90_acc={p90_acc}px)")
    if p90_rot >= max_p90_rot_deg:
        reasons.append(f"shaky_rot(p90_rot={p90_rot}deg)")
    if peak_step >= max_step_px:
        reasons.append(f"camera_jolt(max_step={peak_step}px)")
    if peak_rot >= max_rot_deg:
        reasons.append(f"camera_twist(max_rot={peak_rot}deg)")
    if bg_p90_acc >= max_bg_p90_acc_px and (bg_peak_step >= max_bg_step_px or bg_rev >= max_bg_reversals):
        reasons.append(f"tripod_vibration(bg_step={bg_peak_step}px,bg_acc={bg_p90_acc}px,rev={bg_rev})")

    return {
        "is_steady": len(reasons) == 0,
        "reason": ",".join(reasons) if reasons else "steady",
        "p90_acc_px": p90_acc,
        "p90_rot_deg": p90_rot,
        "max_step_px": peak_step,
        "max_rot_deg": peak_rot,
        "bg_p90_acc_px": bg_p90_acc,
        "bg_max_step_px": bg_peak_step,
        "bg_reversals": bg_rev,
    }


def build_zoom_expression(
    zoom_start: float,
    zoom_end: float,
    frames: int,
    curve: str = "linear",
) -> str:
    """Build a safe FFmpeg zoompan expression (no negative pow() bases)."""
    n_frames = max(1, int(frames))
    p = f"min(1,on/{n_frames})"
    amp = max(0.08, abs(zoom_end - zoom_start))

    if curve == "bounce_open":
        # Clip 1: immediate punch-in (0..0.20) -> rebound (0.20..0.78) -> final bounce surge to peak at cut (0.78..1.0)
        q1 = f"(1-{p}/0.20)"
        q2 = f"(1-({p}-0.20)/0.58)"
        t3 = f"(({p}-0.78)/0.22)"
        return (
            f"max(1.0,if(lt({p},0.20),1+{amp:.4f}*(1-{q1}*{q1}),"
            f"if(lt({p},0.78),1+{amp:.4f}*{q2}*{q2},"
            f"1+{amp:.4f}*{t3}*{t3})))"
        )
    if curve == "bounce_close":
        # Final clip: catches previous clip's peak bounce at p=0 and settles smoothly to 1.0x
        q = f"(1-{p})"
        return f"max(1.0,1+{amp:.4f}*{q}*{q}*{q})"
    if curve == "bounce_in_out":
        # Catches peak at cut (0..0.32 rebound) -> crisp hold (0.32..0.76) -> final bounce surge to peak at cut (0.76..1.0)
        q1 = f"(1-{p}/0.32)"
        t3 = f"(({p}-0.76)/0.24)"
        return (
            f"max(1.0,if(lt({p},0.32),1+{amp:.4f}*{q1}*{q1},"
            f"if(lt({p},0.76),1.0,"
            f"1+{amp:.4f}*{t3}*{t3})))"
        )
    if curve == "double_pump":
        # Catches peak (0..0.24) -> boom 1 (0.24..0.50) -> boom 2 (0.50..0.76) -> final bounce surge to peak at cut (0.76..1.0)
        q1 = f"(1-{p}/0.24)"
        t4 = f"(({p}-0.76)/0.24)"
        return (
            f"max(1.0,if(lt({p},0.24),1+{amp:.4f}*{q1}*{q1},"
            f"if(lt({p},0.50),1+{amp:.4f}*sin(PI*({p}-0.24)/0.26),"
            f"if(lt({p},0.76),1+{0.90*amp:.4f}*sin(PI*({p}-0.50)/0.26),"
            f"1+{amp:.4f}*{t4}*{t4}))))"
        )
    if curve == "drum_fast_slow":
        # "CATCH-boom - boom - boom - boooooom -> FINAL BOOM on cut!"
        q1 = f"(1-{p}/0.14)"
        q4 = f"(1-({p}-0.40)/0.44)"
        t5 = f"(({p}-0.84)/0.16)"
        return (
            f"max(1.0,if(lt({p},0.14),1+{amp:.4f}*{q1}*{q1},"
            f"if(lt({p},0.28),1+{0.85*amp:.4f}*sin(PI*({p}-0.14)/0.14),"
            f"if(lt({p},0.40),1+{amp:.4f}*(({p}-0.28)/0.12),"
            f"if(lt({p},0.84),1+{amp:.4f}*{q4}*{q4},"
            f"1+{amp:.4f}*{t5}*{t5})))))"
        )
    if curve == "drum_slow_fast":
        # "CATCH-boooooom - boom - boom -> FINAL BOOM right on the cut!"
        q1 = f"(1-{p}/0.50)"
        t4 = f"(({p}-0.82)/0.18)"
        return (
            f"max(1.0,if(lt({p},0.50),1+{amp:.4f}*{q1}*{q1},"
            f"if(lt({p},0.66),1+{0.85*amp:.4f}*sin(PI*({p}-0.50)/0.16),"
            f"if(lt({p},0.82),1+{0.92*amp:.4f}*sin(PI*({p}-0.66)/0.16),"
            f"1+{amp:.4f}*{t4}*{t4}))))"
        )

    if curve == "velocity_boomerang":
        # Lighter bounce synced to 4-part boomerang: catch peak (ease-down) -> fwd surge -> reverse rebound -> fwd surge to cut
        q1 = f"(1-{p}/0.44)"
        t2 = f"(({p}-0.44)/0.19)"
        q3 = f"(1-({p}-0.63)/0.19)"
        t4 = f"(({p}-0.82)/0.18)"
        return (
            f"max(1.0,if(lt({p},0.44),1+{amp:.4f}*{q1}*{q1},"
            f"if(lt({p},0.63),1+{0.88*amp:.4f}*{t2}*{t2},"
            f"if(lt({p},0.82),1+{0.88*amp:.4f}*{q3}*{q3},"
            f"1+{amp:.4f}*{t4}*{t4}))))"
        )
    if curve == "velocity_ramp_up":
        # Lighter mild breath -> ease-in final bounce surge right into cut (synced to 1.0x -> 2.78x speed ramp)
        t2 = f"(({p}-0.66)/0.34)"
        return (
            f"max(1.0,if(lt({p},0.66),1+{0.40*amp:.4f}*sin(PI*{p}/0.66),"
            f"1+{amp:.4f}*{t2}*{t2}))"
        )
    if curve == "velocity_flash_catch":
        # Ultra-fast flash clip: catches peak and snaps cleanly out with minimal bounce
        q1 = f"(1-{p})"
        return f"max(1.0,1+{amp:.4f}*{q1}*{q1})"
    if curve == "velocity_flash_bounce":
        # Ultra-fast 1-bounce flash: catches peak -> quick rebound -> snaps right back into cut
        q1 = f"(1-{p}/0.50)"
        t2 = f"(({p}-0.50)/0.50)"
        return (
            f"max(1.0,if(lt({p},0.50),1+{amp:.4f}*{q1}*{q1},"
            f"1+{amp:.4f}*{t2}*{t2}))"
        )

    if curve == "fast_in_out":
        # Quintic ease-out-in: fast zoom punch on entry, steady readable middle, fast punch out into the hard cut
        u = f"(2*{p}-1)"
        ease = f"(0.5+0.5*{u}*{u}*{u}*{u}*{u})"
    elif curve == "fast_in_settle":
        # Cubic ease-out: fast punch on entry, smooth steady settle
        q = f"(1-{p})"
        ease = f"(1-{q}*{q}*{q})"
    elif curve == "ease_in_out":
        # Smooth cosine S-curve for calm cinematic drift
        ease = f"(0.5-0.5*cos(PI*{p}))"
    else:
        ease = p
    return f"max(1.0,{zoom_start:.4f}+({zoom_end:.4f}-{zoom_start:.4f})*{ease})"


def _zoom_scale_suffix(
    *,
    frames: int,
    zoom_start: float,
    zoom_end: float,
    curve: str,
    width: int = 1080,
    height: int = 1920,
    fps: int = 30,
) -> str:
    has_zoom = abs(zoom_start - 1.0) > 1e-4 or abs(zoom_end - 1.0) > 1e-4
    if has_zoom:
        up_w = int(round(width * 4.0))
        up_h = int(round(height * 4.0))
        z_expr = build_zoom_expression(zoom_start, zoom_end, frames, curve=curve)
        return (
            f"fps={fps},"
            f"scale={up_w}:{up_h}:force_original_aspect_ratio=decrease:flags=bilinear,"
            f"pad={up_w}:{up_h}:(ow-iw)/2:(oh-ih)/2,"
            f"zoompan=z='{z_expr}':d=1:"
            f"x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s={width}x{height}:fps={fps},"
            f"setsar=1,format=yuv420p"
        )
    return (
        f"scale={width}:{height}:force_original_aspect_ratio=decrease,"
        f"pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps={fps},format=yuv420p"
    )


def build_video_filter(
    *,
    speed: float,
    frames: int,
    zoom_start: float,
    zoom_end: float,
    curve: str,
    velocity_mode: str = "constant",
    raw_dur: float = 2.0,
    width: int = 1080,
    height: int = 1920,
    fps: int = 30,
) -> str:
    if speed < 1.0 - 1e-6:
        raise ValueError(f"Playback speed must be >= 1.0 (got {speed}). Never slow below 1.0x on 30 fps footage.")

    safe_raw = max(0.2, float(raw_dur))
    if velocity_mode == "ramp_up":
        # Smooth quadratic speed ramp from 1.0x -> 2.78x into the cut (total out_dur ~ 0.68 * raw_dur)
        speed_prefix = f"setpts='(PTS-STARTPTS)*(1-(0.32/{safe_raw:.4f})*(PTS-STARTPTS)*TB)',"
    elif velocity_mode == "ramp_down":
        # Smooth quadratic speed ramp from 2.78x -> 1.0x normal speed (total out_dur ~ 0.68 * raw_dur)
        speed_prefix = f"setpts='(PTS-STARTPTS)*(0.36+(0.32/{safe_raw:.4f})*(PTS-STARTPTS)*TB)',"
    else:
        speed_prefix = f"setpts=PTS/{speed:.4f}," if abs(speed - 1.0) > 1e-4 else ""

    suffix = _zoom_scale_suffix(
        frames=frames,
        zoom_start=zoom_start,
        zoom_end=zoom_end,
        curve=curve,
        width=width,
        height=height,
        fps=fps,
    )
    return f"{speed_prefix}{suffix}"


def build_boomerang_filter_complex(
    *,
    raw_dur: float,
    zoom_start: float,
    zoom_end: float,
    curve: str = "velocity_boomerang",
    width: int = 1080,
    height: int = 1920,
    fps: int = 30,
) -> tuple[str, float]:
    """Build 4-part velocity boomerang: ease-down (2.6x->1.0x) -> fast fwd -> fast reverse -> fast fwd."""
    safe_raw = max(1.2, float(raw_dur))
    m = round(safe_raw * 0.44, 3)
    span = round(min(0.85, max(0.35, safe_raw - m)), 3)
    end_rev = round(min(safe_raw, m + span), 3)

    d1 = 0.69 * m
    d2 = span / 2.2
    d3 = span / 2.2
    d4 = (safe_raw - m) / 2.4
    est_dur = d1 + d2 + d3 + d4
    frames = max(12, int(round(est_dur * fps)))

    suffix = _zoom_scale_suffix(
        frames=frames,
        zoom_start=zoom_start,
        zoom_end=zoom_end,
        curve=curve,
        width=width,
        height=height,
        fps=fps,
    )
    fc = (
        f"[0:v]fps={fps},setpts=PTS-STARTPTS,split=4[s1][s2][s3][s4];"
        f"[s1]trim=0:{m:.3f},setpts='(PTS-STARTPTS)*(0.38+(0.31/{m:.3f})*(PTS-STARTPTS)*TB)',fps={fps}[p1];"
        f"[s2]trim={m:.3f}:{end_rev:.3f},setpts=(PTS-STARTPTS)/2.2,fps={fps}[p2];"
        f"[s3]trim={m:.3f}:{end_rev:.3f},setpts=PTS-STARTPTS,reverse,setpts=(PTS-STARTPTS)/2.2,fps={fps}[p3];"
        f"[s4]trim={m:.3f}:{safe_raw:.3f},setpts=(PTS-STARTPTS)/2.4,fps={fps}[p4];"
        f"[p1][p2][p3][p4]concat=n=4:v=1:a=0,fps={fps},setpts=PTS-STARTPTS,{suffix}[vout]"
    )
    return fc, est_dur


def build_audio_filter(
    *,
    speed: float,
    audio_mode: str,
    out_duration: float,
    edge_ramp: bool = True,
) -> str:
    if speed < 1.0 - 1e-6:
        raise ValueError(f"Playback speed must be >= 1.0 (got {speed}).")
    parts: list[str] = []
    if abs(speed - 1.0) > 1e-4:
        rem = speed
        while rem > 2.0:
            parts.append("atempo=2.0")
            rem /= 2.0
        parts.append(f"atempo={rem:.4f}")
    if audio_mode == "clean":
        parts.append("highpass=f=120,afftdn=nf=-25")
    parts.append("aresample=48000")
    if edge_ramp and out_duration > 0.05:
        fade_out_st = max(0.0, out_duration - 0.015)
        parts.append(f"afade=t=in:st=0:d=0.015,afade=t=out:st={fade_out_st:.3f}:d=0.015")
    return ",".join(parts)


def _validate_transition(raw_trans: str | None, clip_num: int) -> str | None:
    if not raw_trans:
        return None
    t_norm = str(raw_trans).strip().lower()
    if t_norm in FORBIDDEN_TRANSITIONS:
        raise ValueError(
            f"Forbidden transition '{raw_trans}' on clip {clip_num}. "
            "Only clean hard cuts or sparing 'fade' transitions are allowed."
        )
    return "fade" if t_norm == "fade" else None


def resolve_clip_settings(
    clip: dict,
    *,
    index: int,
    total: int,
    pace: str = "normal",
    style: str | None = None,
    fast_speed: float = DEFAULT_FAST_SPEED,
    fast_zoom_max: float = DEFAULT_FAST_ZOOM_MAX,
) -> dict:
    start_sec = float(clip["start_sec"])
    end_sec = float(clip["end_sec"])
    if end_sec <= start_sec:
        raise ValueError(f"Clip {index + 1} has invalid bounds: start_sec={start_sec}, end_sec={end_sec}")

    framing = clip.get("framing") or {}
    is_last = index == total - 1
    is_static = bool(clip.get("is_static", False))
    is_entry = bool(clip.get("is_entry", False))
    action_seq_group = str(clip.get("action_sequence_group") or "").strip()
    in_action_seq = bool(action_seq_group)
    is_seq_last = bool(clip.get("is_sequence_last", False))
    shot_scale = str(clip.get("shot_scale") or "").strip().lower()
    raw_trans = _validate_transition(clip.get("transition_out"), index + 1)
    vmode = "constant"

    if style is not None:
        if style not in STYLE_PRESETS:
            raise ValueError(f"Unknown style preset '{style}'. Valid presets: {', '.join(sorted(STYLE_PRESETS))}")
        preset = STYLE_PRESETS[style]
        preset_speed = float(preset["speed"])
        if in_action_seq:
            seq_spd = DEFAULT_SEQUENCE_SPEED_BY_PACE.get(str(preset.get("pace", "normal")), preset_speed)
            base_speed = max(preset_speed, seq_spd)
        elif is_entry:
            base_speed = max(preset_speed, DEFAULT_ENTRY_SPEED)
        else:
            base_speed = preset_speed
        speed = float(clip.get("speed") or base_speed)
        zmode = preset["zoom_mode"]
        # Force instant hard cuts between consecutive items inside an action_sequence_group
        if in_action_seq and not is_seq_last:
            transition_out = None
        else:
            transition_out = raw_trans if preset["transitions"] == "fade" else None

        if zmode == "gentle_drift":
            z0, z1 = (1.07, 1.00) if is_last else ((1.00, 1.07) if index % 2 == 0 else (1.07, 1.00))
            curve = "ease_in_out"
        elif zmode == "breathing":
            z0, z1 = (1.00, 1.08) if index % 2 == 0 else (1.08, 1.00)
            curve = "ease_in_out"
        elif zmode == "pull_out_reveal":
            z0, z1 = (1.00, 1.08) if is_last else (1.10, 1.00)
            curve = "ease_in_out"
        elif zmode == "fast_in_out_alt":
            if is_last:
                z0, z1, curve = fast_zoom_max, 1.0, "fast_in_settle"
            elif index % 2 == 0:
                z0, z1, curve = 1.0, fast_zoom_max, "fast_in_out"
            else:
                z0, z1, curve = fast_zoom_max, 1.0, "fast_in_out"
        elif zmode == "beat_bounce":
            beat_cycle = ("drum_fast_slow", "double_pump", "drum_slow_fast", "bounce_in_out")
            all_valid = beat_cycle + ("bounce_open", "bounce_close", "ease_in_out", "fast_in_out")
            override = str(clip.get("zoom_curve") or "").strip().lower()
            est_out_dur = (end_sec - start_sec) / max(speed, 1e-6)
            if override in all_valid:
                z0, z1 = (1.0, 1.12) if override in ("ease_in_out", "fast_in_out") else (1.0, 1.22)
                curve = override
            elif in_action_seq or est_out_dur < 1.0:
                # Rapid-cut clips (< 1.0s or inside action_sequence_group): avoid dizzying multi-pulse
                # bounces — use 1 single clean zoom-in on one clip, then 1 zoom-out on the next clip.
                z0, z1 = (1.00, 1.12) if index % 2 == 0 else (1.12, 1.00)
                curve = "ease_in_out"
            elif index == 0:
                z0, z1, curve = 1.0, 1.22, "bounce_open"
            elif is_last:
                z0, z1, curve = 1.0, 1.22, "bounce_close"
            else:
                z0, z1, curve = 1.0, 1.22, beat_cycle[(index - 1) % len(beat_cycle)]
        elif zmode == "fast_punch_in":
            if is_last:
                z0, z1, curve = fast_zoom_max, 1.0, "fast_in_settle"
            else:
                z0, z1, curve = 1.0, 1.12, "fast_in_out"
        elif zmode == "velocity_remix":
            # Wild fast-paced remix: lighter bounce (1.14-1.16x), no-bounce flashes, speed-ramps, & boomerang reverses
            v_cycle = ("ramp_up", "ramp_down_boomerang", "flash_clean", "flash_bounce")
            req_vmode = str(clip.get("velocity_mode") or "").strip().lower()
            if req_vmode in ("ramp_up", "ramp_down", "ramp_down_boomerang", "flash_clean", "flash_catch", "flash_bounce"):
                vmode = req_vmode
            elif is_last:
                vmode = "ramp_down"
            elif index == 0:
                vmode = "ramp_up"
            else:
                vmode = v_cycle[index % len(v_cycle)]

            if vmode == "ramp_up":
                speed, z0, z1, curve = 1.5, 1.0, 1.16, "velocity_ramp_up"
            elif vmode == "ramp_down_boomerang":
                speed, z0, z1, curve = 1.5, 1.0, 1.16, "velocity_boomerang"
            elif vmode == "ramp_down":
                speed, z0, z1, curve = 1.5, 1.0, 1.16, "bounce_close"
            elif vmode == "flash_bounce":
                speed, z0, z1, curve = float(clip.get("speed") or 2.2), 1.0, 1.16, "velocity_flash_bounce"
            elif vmode == "flash_catch":
                speed, z0, z1, curve = float(clip.get("speed") or 2.2), 1.0, 1.16, "velocity_flash_catch"
            else:  # flash_clean (zero bounce, razor-fast cut!)
                speed, z0, z1, curve = float(clip.get("speed") or 2.2), 1.0, 1.0, "linear"
        elif zmode == "scale_bounce":
            if is_last:
                z0, z1, curve = fast_zoom_max, 1.0, "fast_in_settle"
            elif shot_scale in ("close-up", "macro", "detail"):
                z0, z1, curve = 1.12, 1.0, "fast_in_out"
            elif shot_scale in ("wide", "medium"):
                z0, z1, curve = 1.0, fast_zoom_max, "fast_in_out"
            else:
                z0, z1, curve = ((1.0, fast_zoom_max) if index % 2 == 0 else (1.12, 1.0)) + ("fast_in_out",)
            vmode = "constant"
        elif zmode == "selective_linear":
            if is_static or is_last:
                z0, z1 = (1.0, 1.10) if index % 2 == 0 else (1.10, 1.0)
            else:
                z0, z1 = 1.0, 1.0
            curve = "linear"
            vmode = "constant"
        elif zmode == "selective_smooth":
            if is_static or is_last:
                z0, z1 = (1.0, 1.08) if index % 2 == 0 else (1.08, 1.0)
            else:
                z0, z1 = 1.0, 1.0
            curve = "ease_in_out"
            vmode = "constant"
        elif zmode == "selective_settle":
            if is_static or is_last:
                z0, z1, curve = 1.10, 1.0, "fast_in_settle"
            else:
                z0, z1, curve = 1.0, 1.0, "linear"
            vmode = "constant"
        else:
            z0, z1, curve = 1.0, 1.0, "linear"
            vmode = "constant"
    elif pace == "fast":
        base_speed = max(float(fast_speed), DEFAULT_ENTRY_SPEED) if (is_entry or in_action_seq) else float(fast_speed)
        speed = float(clip.get("speed") or base_speed)
        if is_last:
            z0, z1, curve = fast_zoom_max, 1.0, "fast_in_settle"
        elif index % 2 == 0:
            z0, z1, curve = 1.0, fast_zoom_max, "fast_in_out"
        else:
            z0, z1, curve = fast_zoom_max, 1.0, "fast_in_out"
        transition_out = None
        vmode = "constant"
    else:
        if in_action_seq:
            base_speed = DEFAULT_SEQUENCE_SPEED_BY_PACE["normal"]
        elif is_entry:
            base_speed = DEFAULT_ENTRY_SPEED
        else:
            base_speed = 1.0
        speed = float(clip.get("speed") or base_speed)
        z0 = float(framing.get("zoom", 1.0))
        z1 = float(framing.get("zoom_end", z0))
        curve = str(framing.get("zoom_curve") or "linear")
        transition_out = None if (in_action_seq and not is_seq_last) else raw_trans
        vmode = str(clip.get("velocity_mode") or "constant")

    if speed < 1.0 - 1e-6:
        raise ValueError(f"Clip {index + 1} speed {speed} is below 1.0x. Speed must always be >= 1.0.")

    return {
        "video_id": clip.get("video_id", "video_1"),
        "source_path": clip.get("source_path"),
        "start_sec": start_sec,
        "end_sec": end_sec,
        "reason": clip.get("reason") or "",
        "speed": speed,
        "velocity_mode": vmode,
        "zoom_start": z0,
        "zoom_end": z1,
        "zoom_curve": curve,
        "transition_out": transition_out,
    }


def _load_source_map(plan: dict, analysis_path: Path | None) -> dict[str, Path]:
    mapping: dict[str, Path] = {}
    if analysis_path and analysis_path.is_file():
        analysis = json.loads(analysis_path.read_text(encoding="utf-8"))
        for v in analysis.get("videos", []):
            vid = v.get("video_id")
            sp = v.get("source_path")
            if vid and sp:
                mapping[vid] = Path(sp)
    for k, v in (plan.get("sources") or {}).items():
        mapping[k] = Path(v)
    return mapping


def detect_nvenc_available(ffmpeg: str | None = None) -> bool:
    """Return True if FFmpeg can actively encode a frame with NVIDIA h264_nvenc on this host."""
    ffmpeg_bin = ffmpeg or _find_binary("ffmpeg")
    try:
        proc = subprocess.run(
            [
                ffmpeg_bin, "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", "color=c=black:s=64x64:d=0.05",
                "-frames:v", "1",
                "-c:v", "h264_nvenc", "-pix_fmt", "yuv420p",
                "-f", "null", "-",
            ],
            capture_output=True,
            text=True,
            timeout=10,
        )
        return proc.returncode == 0
    except Exception:
        return False


def resolve_video_encoder(
    hwaccel: str = "cpu",
    ffmpeg: str | None = None,
    *,
    fast_stitch: bool = False,
) -> tuple[str, list[str]]:
    """Resolve H.264 FFmpeg encoder name and flags for cpu, nvenc, or auto hardware acceleration."""
    mode = (hwaccel or "cpu").strip().lower()
    if mode not in ("cpu", "nvenc", "auto"):
        raise ValueError(f"Unsupported hwaccel '{hwaccel}'; expected 'cpu', 'nvenc', or 'auto'.")

    use_nvenc = mode == "nvenc" or (mode == "auto" and detect_nvenc_available(ffmpeg))
    if use_nvenc:
        preset = "p4" if fast_stitch else "p5"
        return (
            "h264_nvenc",
            ["-c:v", "h264_nvenc", "-preset", preset, "-rc", "vbr", "-cq", "19", "-b:v", "0", "-pix_fmt", "yuv420p"],
        )

    preset = "fast" if fast_stitch else "medium"
    return (
        "libx264",
        ["-c:v", "libx264", "-preset", preset, "-crf", "19", "-pix_fmt", "yuv420p"],
    )


def render_plan(
    *,
    plan_path: Path,
    output_path: Path,
    pace: str = "normal",
    style: str | None = None,
    analysis_path: Path | None = None,
    audio_mode: str = "mute",
    transitions: str | None = None,
    work_dir: Path | None = None,
    screenshots_dir: Path | None = None,
    final_analysis_path: Path | None = None,
    fast_speed: float = DEFAULT_FAST_SPEED,
    fast_zoom_max: float = DEFAULT_FAST_ZOOM_MAX,
    fps: int = 30,
    overwrite: bool = False,
    edge_guard: bool = True,
    hwaccel: str = "cpu",
) -> dict:
    plan = json.loads(plan_path.read_text(encoding="utf-8"))
    clips_raw = plan.get("clips") or []
    if not clips_raw:
        raise ValueError(f"Plan {plan_path} has no clips.")

    if not style and plan.get("style") in STYLE_PRESETS:
        style = str(plan["style"])

    preset = STYLE_PRESETS[style] if style else None
    if style:
        style_errors = validate_style_plan(clips_raw, style)
        if style_errors:
            raise ValueError(
                f"Plan {plan_path} violates {style} rules:\n- " + "\n- ".join(style_errors)
            )
    eff_pace = preset["pace"] if preset else pace
    eff_audio = audio_mode if audio_mode else (preset["audio_mode"] if preset else "mute")
    eff_transitions = transitions if transitions is not None else (preset["transitions"] if preset else "none")
    xfade_dur = preset["xfade_dur"] if preset else DEFAULT_XFADE_DURATION
    intro_outro_fade = preset["intro_outro_fade"] if preset else 0.0

    if eff_audio not in ("mute", "clean", "original"):
        raise ValueError(f"Unsupported audio_mode '{eff_audio}'; expected 'mute', 'clean', or 'original'.")
    if eff_transitions not in ("none", "fade"):
        raise ValueError(f"Unsupported transitions '{eff_transitions}'; expected 'none' or 'fade'.")
    if output_path.exists() and not overwrite:
        raise FileExistsError(f"Output file already exists: {output_path}. Pass --overwrite to replace it.")

    ffmpeg = _find_binary("ffmpeg")
    video_encoder, clip_vcodec_args = resolve_video_encoder(hwaccel, ffmpeg, fast_stitch=False)
    _, stitch_vcodec_args = resolve_video_encoder(
        "nvenc" if video_encoder == "h264_nvenc" else "cpu", ffmpeg, fast_stitch=True
    )

    source_map = _load_source_map(plan, analysis_path)
    wdir = work_dir or (Path("temp") / f"render_{output_path.stem}")
    wdir.mkdir(parents=True, exist_ok=True)
    for stale in wdir.glob("clip_*.mp4"):
        stale.unlink(missing_ok=True)
    output_path.parent.mkdir(parents=True, exist_ok=True)

    src_info_cache: dict[Path, dict] = {}
    edge_guard_cache: dict[tuple[Path, float, float], tuple[float, float, dict]] = {}
    resolved_clips: list[dict] = []
    clip_paths: list[Path] = []
    clip_durs: list[float] = []

    use_fades = eff_pace != "fast" and eff_transitions == "fade"

    # Identify qualified (>= 2 clips) same-angle multi-item action_sequence_groups
    seq_group_counts: dict[str, int] = {}
    for rc in clips_raw:
        grp = str(rc.get("action_sequence_group") or "").strip()
        if grp:
            seq_group_counts[grp] = seq_group_counts.get(grp, 0) + 1
    qualified_seq_groups = {g for g, cnt in seq_group_counts.items() if cnt >= 2}

    for idx, raw_clip in enumerate(clips_raw):
        clip_in = dict(raw_clip)
        grp = str(clip_in.get("action_sequence_group") or "").strip()
        if grp and grp not in qualified_seq_groups:
            # Single isolated clip does not qualify as a multi-item sequence
            clip_in["action_sequence_group"] = ""
        elif grp in qualified_seq_groups:
            next_grp = (
                str(clips_raw[idx + 1].get("action_sequence_group") or "").strip()
                if idx + 1 < len(clips_raw)
                else ""
            )
            clip_in["is_sequence_last"] = next_grp != grp
        cfg = resolve_clip_settings(
            clip_in,
            index=idx,
            total=len(clips_raw),
            pace=eff_pace,
            style=style,
            fast_speed=fast_speed,
            fast_zoom_max=fast_zoom_max,
        )
        src_path = Path(cfg["source_path"]) if cfg["source_path"] else source_map.get(cfg["video_id"])
        if not src_path or not src_path.is_file():
            raise FileNotFoundError(
                f"Source video for clip {idx + 1} (video_id={cfg['video_id']}) not found: {src_path}"
            )
        if src_path not in src_info_cache:
            src_info_cache[src_path] = probe_stream_info(src_path)

        if edge_guard:
            cache_key = (src_path, cfg["start_sec"], cfg["end_sec"])
            if cache_key not in edge_guard_cache:
                edge_guard_cache[cache_key] = sanitize_clip_bounds(
                    src_path,
                    cfg["start_sec"],
                    cfg["end_sec"],
                    max_source_sec=src_info_cache[src_path].get("duration_sec") or None,
                )
            clean_s, clean_e, guard_meta = edge_guard_cache[cache_key]
            cfg["start_sec"] = clean_s
            cfg["end_sec"] = clean_e
            cfg["edge_guard"] = guard_meta

        raw_dur = round(cfg["end_sec"] - cfg["start_sec"], 3)
        vmode = cfg.get("velocity_mode", "constant")
        clip_out = wdir / f"clip_{idx + 1:04d}.mp4"
        has_src_audio = src_info_cache[src_path]["has_audio"] and eff_audio != "mute" and vmode == "constant"

        if vmode == "ramp_down_boomerang":
            fc, out_dur = build_boomerang_filter_complex(
                raw_dur=raw_dur,
                zoom_start=cfg["zoom_start"],
                zoom_end=cfg["zoom_end"],
                curve=cfg["zoom_curve"],
                fps=fps,
            )
            cmd = [
                ffmpeg, "-hide_banner", "-loglevel", "error", "-y",
                "-ss", f"{cfg['start_sec']:.3f}", "-t", f"{raw_dur:.3f}", "-i", str(src_path),
                "-f", "lavfi", "-t", f"{out_dur + 0.8:.3f}", "-i", "anullsrc=r=48000:cl=stereo",
                "-filter_complex", fc,
                "-map", "[vout]", "-map", "1:a:0",
                *clip_vcodec_args,
                "-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2",
                "-shortest",
                str(clip_out),
            ]
        else:
            if vmode in ("ramp_up", "ramp_down"):
                out_dur = 0.68 * raw_dur
            else:
                out_dur = raw_dur / cfg["speed"]
            frames = max(1, int(round(out_dur * fps)))
            vf = build_video_filter(
                speed=cfg["speed"],
                frames=frames,
                zoom_start=cfg["zoom_start"],
                zoom_end=cfg["zoom_end"],
                curve=cfg["zoom_curve"],
                velocity_mode=vmode,
                raw_dur=raw_dur,
                fps=fps,
            )

            if has_src_audio:
                af = build_audio_filter(
                    speed=cfg["speed"],
                    audio_mode=eff_audio,
                    out_duration=out_dur,
                    edge_ramp=not use_fades,
                )
                cmd = [
                    ffmpeg, "-hide_banner", "-loglevel", "error", "-y",
                    "-ss", f"{cfg['start_sec']:.3f}", "-t", f"{raw_dur:.3f}", "-i", str(src_path),
                    "-map", "0:v:0", "-map", "0:a:0",
                    "-vf", vf, "-af", af,
                    *clip_vcodec_args,
                    "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
                    "-shortest",
                    str(clip_out),
                ]
            else:
                # 100% muted silent stereo AAC track so TikTok accepts the MP4 with zero mic audio
                cmd = [
                    ffmpeg, "-hide_banner", "-loglevel", "error", "-y",
                    "-ss", f"{cfg['start_sec']:.3f}", "-t", f"{raw_dur:.3f}", "-i", str(src_path),
                    "-f", "lavfi", "-t", f"{out_dur + 0.8:.3f}", "-i", "anullsrc=r=48000:cl=stereo",
                    "-map", "0:v:0", "-map", "1:a:0",
                    "-vf", vf,
                    *clip_vcodec_args,
                    "-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2",
                    "-shortest",
                    str(clip_out),
                ]

        subprocess.run(cmd, check=True)
        actual_dur = probe_stream_info(clip_out)["duration_sec"]
        cfg["source_path"] = str(src_path)
        cfg["rendered_dur"] = actual_dur
        resolved_clips.append(cfg)
        clip_paths.append(clip_out)
        clip_durs.append(actual_dur)

    has_any_fade = use_fades and (
        any(c["transition_out"] == "fade" for c in resolved_clips[:-1]) or intro_outro_fade > 0.0
    )
    scene_records: list[dict] = []

    if not has_any_fade:
        concat_txt = wdir / "clips.txt"
        concat_txt.write_text(
            "\n".join(f"file '{p.resolve()}'" for p in clip_paths) + "\n",
            encoding="utf-8",
        )
        subprocess.run(
            [
                ffmpeg, "-hide_banner", "-loglevel", "error", "-y",
                "-f", "concat", "-safe", "0", "-i", str(concat_txt),
                "-vf", f"fps={fps},format=yuv420p",
                *stitch_vcodec_args,
                "-c:a", "copy",
                "-movflags", "+faststart",
                str(output_path),
            ],
            check=True,
        )
        t_out = 0.0
        for idx, cfg in enumerate(resolved_clips):
            d = clip_durs[idx]
            scene_records.append(
                {
                    "scene_index": idx + 1,
                    "video_id": cfg["video_id"],
                    "source_path": cfg["source_path"],
                    "source_start_sec": cfg["start_sec"],
                    "source_end_sec": cfg["end_sec"],
                    "speed": cfg["speed"],
                    "output_start_sec": round(t_out, 3),
                    "output_end_sec": round(t_out + d, 3),
                    "observed_action": cfg["reason"],
                    "zoom": [cfg["zoom_start"], cfg["zoom_end"]],
                    "zoom_curve": cfg["zoom_curve"],
                    "transition_out": "hard_cut",
                }
            )
            t_out += d
    else:
        inputs: list[str] = []
        for cp in clip_paths:
            inputs.extend(["-i", str(cp)])
        fparts: list[str] = []
        for i in range(len(clip_paths)):
            fparts.append(f"[{i}:v]fps={fps},settb=1/15360,setpts=PTS-STARTPTS[v{i}];")
            fparts.append(f"[{i}:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,asetpts=PTS-STARTPTS[a{i}];")

        cur_v = "v0"
        cur_a = "a0"
        running_dur = clip_durs[0]
        scene_records.append(
            {
                "scene_index": 1,
                "video_id": resolved_clips[0]["video_id"],
                "source_path": resolved_clips[0]["source_path"],
                "source_start_sec": resolved_clips[0]["start_sec"],
                "source_end_sec": resolved_clips[0]["end_sec"],
                "speed": resolved_clips[0]["speed"],
                "output_start_sec": 0.0,
                "output_end_sec": round(clip_durs[0], 3),
                "observed_action": resolved_clips[0]["reason"],
                "zoom": [resolved_clips[0]["zoom_start"], resolved_clips[0]["zoom_end"]],
                "zoom_curve": resolved_clips[0]["zoom_curve"],
                "transition_out": resolved_clips[0]["transition_out"] or "hard_cut",
            }
        )
        for i in range(1, len(clip_paths)):
            prev_trans = resolved_clips[i - 1]["transition_out"]
            nv = f"vx{i}"
            na = f"ax{i}"
            if prev_trans == "fade" and xfade_dur > 0.0:
                offset = max(0.0, running_dur - xfade_dur)
                fparts.append(
                    f"[{cur_v}][v{i}]xfade=transition=fade:duration={xfade_dur}:offset={offset:.4f}[{nv}];"
                )
                fparts.append(
                    f"[{cur_a}][a{i}]acrossfade=d={xfade_dur}:c1=tri:c2=tri[{na}];"
                )
                out_start = offset
                running_dur = offset + clip_durs[i]
            else:
                fparts.append(f"[{cur_v}][v{i}]concat=n=2:v=1:a=0,fps={fps},settb=1/15360,setpts=PTS-STARTPTS[{nv}];")
                fparts.append(f"[{cur_a}][a{i}]concat=n=2:v=0:a=1,asetpts=PTS-STARTPTS[{na}];")
                out_start = running_dur
                running_dur += clip_durs[i]
            cur_v, cur_a = nv, na
            scene_records.append(
                {
                    "scene_index": i + 1,
                    "video_id": resolved_clips[i]["video_id"],
                    "source_path": resolved_clips[i]["source_path"],
                    "source_start_sec": resolved_clips[i]["start_sec"],
                    "source_end_sec": resolved_clips[i]["end_sec"],
                    "speed": resolved_clips[i]["speed"],
                    "output_start_sec": round(out_start, 3),
                    "output_end_sec": round(out_start + clip_durs[i], 3),
                    "observed_action": resolved_clips[i]["reason"],
                    "zoom": [resolved_clips[i]["zoom_start"], resolved_clips[i]["zoom_end"]],
                    "zoom_curve": resolved_clips[i]["zoom_curve"],
                    "transition_out": resolved_clips[i]["transition_out"] or "hard_cut",
                }
            )
        if intro_outro_fade > 0.0:
            fade_out_st = max(0.0, running_dur - intro_outro_fade)
            fparts.append(
                f"[{cur_v}]fade=t=in:st=0:d={intro_outro_fade},fade=t=out:st={fade_out_st:.4f}:d={intro_outro_fade},fps={fps},format=yuv420p[vout];"
            )
        else:
            fparts.append(f"[{cur_v}]fps={fps},format=yuv420p[vout];")
        fparts.append(f"[{cur_a}]anull[aout]")
        subprocess.run(
            [
                ffmpeg, "-hide_banner", "-loglevel", "error", "-y",
                *inputs,
                "-filter_complex", "".join(fparts),
                "-map", "[vout]", "-map", "[aout]",
                *clip_vcodec_args,
                "-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2",
                "-movflags", "+faststart",
                str(output_path),
            ],
            check=True,
        )

    final_info = probe_stream_info(output_path)
    final_dur = final_info["duration_sec"]
    size_mb = round(output_path.stat().st_size / (1024 * 1024), 2)

    if screenshots_dir is not None:
        screenshots_dir.mkdir(parents=True, exist_ok=True)
        for rec in scene_records:
            t_cap = min(max(0.0, final_dur - 0.1), rec["output_start_sec"] + 0.35)
            img_path = screenshots_dir / f"scene_{rec['scene_index']:02d}.jpg"
            subprocess.run(
                [
                    ffmpeg, "-hide_banner", "-loglevel", "error", "-y",
                    "-ss", f"{t_cap:.3f}", "-i", str(output_path), "-vframes", "1",
                    "-q:v", "2", str(img_path),
                ],
                check=True,
            )
            rec["screenshot"] = str(img_path)

    result = {
        "style": style,
        "style_label": preset["label"] if preset else None,
        "pace": eff_pace,
        "video_encoder": video_encoder,
        "output_video": str(output_path),
        "duration_sec": round(final_dur, 3),
        "size_mb": size_mb,
        "resolution": f"{final_info['width']}x{final_info['height']}",
        "r_frame_rate": final_info["r_frame_rate"],
        "avg_frame_rate": final_info["avg_frame_rate"],
        "audio_mode": eff_audio,
        "transitions": "none (clean hard cuts only)" if not has_any_fade else f"sparing {xfade_dur}s fade on major shifts",
        "scenes": scene_records,
    }
    if final_analysis_path is not None:
        final_analysis_path.parent.mkdir(parents=True, exist_ok=True)
        final_analysis_path.write_text(json.dumps(result, indent=2), encoding="utf-8")
    return result


def extract_sequence_contact_sheet(
    video_path: Path,
    *,
    start_sec: float,
    end_sec: float,
    output_path: Path,
    step_sec: float = 0.1,
    cols: int = 8,
    tile_width: int = 180,
) -> dict:
    """Extract a labeled 0.1s contact sheet for frame-accurate action-sequence cut selection ($0)."""
    from PIL import Image, ImageDraw

    if end_sec <= start_sec:
        raise ValueError(f"end_sec ({end_sec}) must be greater than start_sec ({start_sec}).")
    if step_sec <= 0:
        raise ValueError("step_sec must be > 0.")

    ffmpeg = _find_binary("ffmpeg")
    work_dir = output_path.parent / f"_seq_frames_{output_path.stem}"
    work_dir.mkdir(parents=True, exist_ok=True)
    timestamps: list[float] = []
    t = float(start_sec)
    while t <= end_sec + 1e-6:
        timestamps.append(round(t, 3))
        t += step_sec

    tiles: list[Image.Image] = []
    tile_h = int(round(tile_width * 16 / 9))
    for i, ts in enumerate(timestamps):
        fp = work_dir / f"f_{i:04d}.jpg"
        subprocess.run(
            [
                ffmpeg, "-hide_banner", "-loglevel", "error", "-y",
                "-ss", f"{ts:.3f}", "-i", str(video_path),
                "-frames:v", "1", "-q:v", "3", str(fp),
            ],
            check=True,
        )
        with Image.open(fp) as raw_im:
            im = raw_im.convert("RGB").resize((tile_width, tile_h), Image.Resampling.LANCZOS)
        draw = ImageDraw.Draw(im)
        draw.rectangle([0, 0, tile_width, 24], fill=(0, 0, 0))
        draw.text((6, 5), f"t={ts:.2f}s", fill=(0, 255, 255))
        tiles.append(im)
        fp.unlink(missing_ok=True)

    try:
        work_dir.rmdir()
    except OSError:
        pass

    eff_cols = max(1, min(int(cols), len(tiles)))
    rows = (len(tiles) + eff_cols - 1) // eff_cols
    sheet = Image.new("RGB", (eff_cols * tile_width, rows * tile_h), (18, 18, 18))
    for idx, im in enumerate(tiles):
        sheet.paste(im, ((idx % eff_cols) * tile_width, (idx // eff_cols) * tile_h))

    output_path.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(output_path, quality=92)
    return {
        "video_path": str(video_path),
        "output_path": str(output_path),
        "start_sec": round(start_sec, 3),
        "end_sec": round(end_sec, 3),
        "step_sec": step_sec,
        "frames_extracted": len(tiles),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Render a product video edit plan using a signature account style preset or pace mode (speed >= 1.0x)."
    )
    parser.add_argument("plan", nargs="?", type=Path, default=None, help="Path to edit plan JSON (omitted when using --sequence-sheet)")
    parser.add_argument("--output", required=True, type=Path, help="Output MP4 path (or contact sheet JPG path with --sequence-sheet)")
    parser.add_argument("--sequence-sheet", type=Path, default=None, help="Source MP4 path to extract a 0.1s labeled contact sheet for action sequence timing")
    parser.add_argument("--seq-start", type=float, default=None, help="Start timestamp (sec) for --sequence-sheet")
    parser.add_argument("--seq-end", type=float, default=None, help="End timestamp (sec) for --sequence-sheet")
    parser.add_argument("--seq-step", type=float, default=0.1, help="Frame interval in seconds for --sequence-sheet (default: 0.1)")
    parser.add_argument("--analysis", type=Path, default=None, help="Optional scene-analysis.json to resolve video_id -> source_path")
    parser.add_argument("--style", choices=sorted(STYLE_PRESETS.keys()), default=None, help="Account style preset")
    parser.add_argument("--pace", choices=("normal", "fast", "both"), default="normal", help="Pace mode when --style is not set")
    parser.add_argument("--audio", choices=("mute", "clean", "original"), default="mute", help="Audio mode (default: mute)")
    parser.add_argument("--transitions", choices=("none", "fade"), default=None, help="Override transitions (ignored for fast styles)")
    parser.add_argument("--fast-speed", type=float, default=DEFAULT_FAST_SPEED, help="Speed multiplier for fast mode (must be >= 1.0)")
    parser.add_argument("--fast-zoom", type=float, default=DEFAULT_FAST_ZOOM_MAX, help="Peak zoom factor for fast-in/out easing")
    parser.add_argument("--screenshots-dir", type=Path, default=None, help="Directory for per-scene screenshots")
    parser.add_argument("--final-analysis", type=Path, default=None, help="Output path for final-video-analysis.json")
    parser.add_argument(
        "--hwaccel",
        choices=("cpu", "nvenc", "auto"),
        default="cpu",
        help="Video encoder backend: cpu (libx264), nvenc (NVIDIA GPU h264_nvenc), or auto (detect GPU, fallback to cpu)",
    )
    parser.add_argument("--no-edge-guard", action="store_true", help="Disable automatic leading/trailing flash-frame scene-cut trimming")
    parser.add_argument("--overwrite", action="store_true", help="Overwrite existing output files")
    args = parser.parse_args(argv)

    if args.sequence_sheet is not None:
        if args.seq_start is None or args.seq_end is None:
            parser.error("--sequence-sheet requires --seq-start and --seq-end.")
        info = extract_sequence_contact_sheet(
            args.sequence_sheet,
            start_sec=args.seq_start,
            end_sec=args.seq_end,
            output_path=args.output,
            step_sec=args.seq_step,
        )
        print(json.dumps(info, indent=2))
        return 0

    if args.plan is None:
        parser.error("plan is required unless --sequence-sheet is specified.")

    if args.style:
        res = render_plan(
            plan_path=args.plan,
            output_path=args.output,
            style=args.style,
            analysis_path=args.analysis,
            audio_mode=args.audio,
            transitions=args.transitions,
            screenshots_dir=args.screenshots_dir,
            final_analysis_path=args.final_analysis,
            fast_speed=args.fast_speed,
            fast_zoom_max=args.fast_zoom,
            overwrite=args.overwrite,
            edge_guard=not args.no_edge_guard,
            hwaccel=args.hwaccel,
        )
        print(json.dumps(res, indent=2))
        return 0

    modes = ["normal", "fast"] if args.pace == "both" else [args.pace]
    results = []
    for mode in modes:
        if args.pace == "both" and mode == "fast":
            out_mp4 = args.output.with_name(f"{args.output.stem}_fast{args.output.suffix}")
            sdir = args.screenshots_dir.with_name(f"{args.screenshots_dir.name}_fast") if args.screenshots_dir else None
            fa = args.final_analysis.with_name(f"{args.final_analysis.stem}_fast{args.final_analysis.suffix}") if args.final_analysis else None
        else:
            out_mp4 = args.output
            sdir = args.screenshots_dir
            fa = args.final_analysis
        res = render_plan(
            plan_path=args.plan,
            output_path=out_mp4,
            pace=mode,
            analysis_path=args.analysis,
            audio_mode=args.audio,
            transitions="none" if mode == "fast" else (args.transitions or "none"),
            screenshots_dir=sdir,
            final_analysis_path=fa,
            fast_speed=args.fast_speed,
            fast_zoom_max=args.fast_zoom,
            overwrite=args.overwrite,
            edge_guard=not args.no_edge_guard,
            hwaccel=args.hwaccel,
        )
        results.append(res)

    print(json.dumps(results[0] if len(results) == 1 else {"outputs": results}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
