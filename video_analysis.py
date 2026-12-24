"""Generate compact, timestamped video notes with the Gemini API."""

from __future__ import annotations

import argparse
import getpass
import hashlib
import json
import math
import mimetypes
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
from typing import Literal
import warnings

from google import genai
from google.genai import errors, types
from pydantic import BaseModel, ConfigDict, Field, ValidationError


MODEL = "gemini-3.5-flash"
WINDOW_SECONDS = 60.0
VIDEO_FPS = 2.0
CONTENT_LAYERS = ("frames",)
MAX_OUTPUT_TOKENS = 4096
THINKING_LEVEL = "low"
POLL_TIMEOUT_SECONDS = 300
BATCH_POLL_TIMEOUT_SECONDS = 3600
PROMPT = (
    "Imagine yourself as a viewer scrolling through short-form TikTok/Reels product videos. "
    "Analyze the video section as concise editing evidence. Describe visible actions, "
    "distinct product parts, camera angles, shot scales, framing, repetitions, accidental movements, "
    "blocked product views, and failed takes. Mark uncertain footage uncertain, never invent detail. "
    "Return short segments in chronological order. start_sec and end_sec must be seconds "
    "relative to the beginning of the supplied section, not the original video. "
    "Decide how long each kept scene should be so it clearly shows what is happening—generally "
    "around 1.0 to 2.5 seconds (up to 3.0 seconds by default), and allow snappy 0.8 to 1.2 second "
    "clips for crisp quick actions such as an immediate entry of the product into frame. Do not "
    "force a scene to 1 second if 1 second is too short; give it enough time (even over 3 seconds "
    "if necessary) when you judge that extra length is genuinely good for the viewer. "
    "Think like a viewer and question yourself on every scene: is this scene too fast to clearly "
    "see what is happening, or too slow to keep the viewer's interest? End each scene only once "
    "the action or product view has been clearly shown and makes sense. "
    "Cover as many distinct product angles and shot scales as possible: keep distinct camera angles "
    "and shot scales (wide, medium, close-up detail, front, 45-degree, side, back, top, bottom) as "
    "separate usable shots (keep=true), even when showcasing the same product or feature from a "
    "different perspective—each will be tightly trimmed to snappy pacing for rich visual variety. "
    "Do NOT discard an angle change when the background or camera perspective noticeably changes; "
    "only treat a view as a minor angle shift or duplicate (discard_reason='repetitive', keep=false) "
    "when the camera angle, framing, and background are ~90% or more the same (nearly identical "
    "same-angle retake) AND the exact same item/action is repeated. "
    "IMPORTANT — Same-angle multi-item action sequences: check for 2 or more clips performing the "
    "EXACT SAME action from the EXACT SAME camera angle and camera position where ONLY the item "
    "changes (for example, dropping different items one by one into a bag, or placing different "
    "items into a pocket). Verify the camera angle/position truly stays the same; if so, DO NOT "
    "discard those takes as repetitive—mark ALL of them keep=true (usability='usable', "
    "discard_reason='none') and tag every clip in that sequence with the same short "
    "action_sequence_group label (e.g., 'bag_drop_1', 'pocket_insert_1'). Leave "
    "action_sequence_group='' for normal clips or whenever the camera angle/position changes. "
    "Recognize product entry into frame as a valid quick action, BUT NEVER start the clip while the "
    "frame is still empty (no product visible) and NEVER include an empty-frame jump cut before the "
    "product appears: trim start_sec into mid-entry right AFTER the product has already entered the "
    "frame and is moving smoothly into place, tagging that crisp mid-entry action as keep=true "
    "(usability='usable', discard_reason='none', e.g., 'product mid-entry landing onto desk'). By "
    "contrast, mark empty lead-in frames or clumsy, slow, or meandering transitional hand motion—such "
    "as fumbling, blocking the lens, or awkwardly readjusting between views—as keep=false "
    "(discard_reason='setup' or 'dead_air'). Do NOT mark clean, intentional showcase angles—such as "
    "steady static product views, clean angle holds, detail reveals, or smooth deliberate camera "
    "pans/tilts—as setup or dead_air; mark them keep=true, usability='usable'. "
    "For static/no-action showcase shots (just showing the product without an entry/demo action), "
    "keep ONLY the consistent, rock-steady middle portion with no camera shaking and no product "
    "entering or exiting the frame. "
    "Use the full section and set keep=false with discard_reason for any segment where the product is "
    "blocked, a demo fails, wobbles awkwardly, fumbles, or stops halfway without completing cleanly "
    "(such as a lid/latch/spout not snapping open or shut, or a handle/base demo not clearly showing "
    "the intended action—set discard_reason='fail'), there is genuine wasted dead air (lingering "
    "empty frame with no quick entry, waiting before starting an action, or an awkward 1-2s "
    "mid-action pause holding a part still between opening and closing—set discard_reason='dead_air', "
    "NOT for clean static product angle or beauty shots), or it is accidental setup or a same-angle "
    "retake (~90%+ same background and framing—mark usability skippable or repetitive accordingly). "
    "Set keep=true and discard_reason='none' for clean quick product-entry actions, same-angle "
    "multi-item action sequences, complete product demonstrations, intentional showcase angles, "
    "smooth camera pans/tilts, distinct shot scales, and clean full views of the product suitable "
    "for closing shots. "
    "Identify 1-3 strong, visually appealing hook candidate moments (clean, well-lit, well-centered "
    "scroll-stopping reveal or standout product action showing the recognizable unwrapped product) "
    "by setting is_hook=true on those kept segments. NEVER set is_hook=true on ugly or poorly "
    "composed shots (such as extreme zoomed-in clips showing only ~1/4 of the product like a tight "
    "rim water pour, poor/dim lighting, or an uncentered/awkwardly cropped product) and NEVER set "
    "is_hook=true on unboxing, box flaps, or removing an item from plastic/packaging; if no clean "
    "strong hook exists, leave is_hook=false on all segments. "
    "A segment boundary at the section edge does not imply the action is complete."
)


class Segment(BaseModel):
    model_config = ConfigDict(extra="forbid")

    start_sec: float = Field(ge=0)
    end_sec: float = Field(gt=0)
    action: str = Field(min_length=1, max_length=180)
    shot_type: Literal["wide", "close-up", "demo", "unboxing", "other"]
    usability: Literal["usable", "skippable", "repetitive", "uncertain"]
    keep: bool
    is_hook: bool = Field(default=False)
    action_sequence_group: str = Field(default="", max_length=64)
    discard_reason: Literal["none", "blocked", "fail", "dead_air", "setup", "repetitive", "uncertain"]


class SectionNotes(BaseModel):
    model_config = ConfigDict(extra="forbid")

    segments: list[Segment] = Field(min_length=1)


def validate_section(notes: SectionNotes, duration: float) -> None:
    cleaned: list[Segment] = []
    previous_end = 0.0
    for segment in notes.segments:
        if not math.isfinite(segment.start_sec) or not math.isfinite(segment.end_sec) or not segment.action.strip():
            raise ValueError("Gemini returned invalid or out-of-order section timestamps.")
        if segment.start_sec < previous_end - 1.0 or segment.end_sec > duration + 2.0:
            raise ValueError("Gemini returned invalid or out-of-order section timestamps.")
        start_sec = round(max(segment.start_sec, previous_end), 6)
        end_sec = round(min(segment.end_sec, duration), 6)
        if end_sec <= start_sec:
            continue
        segment.start_sec = start_sec
        segment.end_sec = end_sec
        cleaned.append(segment)
        previous_end = end_sec
    if not cleaned:
        raise ValueError("Gemini returned invalid or out-of-order section timestamps.")
    notes.segments = cleaned


def _probe_with_ffmpeg(path: Path) -> dict:
    import imageio_ffmpeg

    ffmpeg_exe = imageio_ffmpeg.get_ffmpeg_exe()
    result = subprocess.run(
        [ffmpeg_exe, "-hide_banner", "-i", str(path)],
        capture_output=True,
        text=True,
    )
    stderr = result.stderr or ""
    dur_match = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", stderr)
    if not dur_match:
        raise ValueError(f"Could not determine duration for: {path}")
    hours, mins, secs = int(dur_match.group(1)), int(dur_match.group(2)), float(dur_match.group(3))
    duration = hours * 3600 + mins * 60 + secs
    if not math.isfinite(duration) or duration <= 0:
        raise ValueError(f"Invalid source duration: {path}")

    vid_match = re.search(r"Stream #\d+:\d+.*?:\s*Video:.*?,\s*(\d+)x(\d+).*?,\s*([\d.]+)\s*fps", stderr)
    if not vid_match:
        raise ValueError(f"No video stream: {path}")
    width, height = int(vid_match.group(1)), int(vid_match.group(2))
    fps_val = vid_match.group(3)
    return {
        "duration_sec": duration,
        "width": width,
        "height": height,
        "frame_rate": fps_val,
        "has_audio": bool(re.search(r"Stream #\d+:\d+.*?:\s*Audio:", stderr)),
    }


def probe(path: Path) -> dict:
    try:
        result = subprocess.run(
            ["ffprobe", "-v", "error", "-show_format", "-show_streams", "-of", "json", str(path)],
            check=True,
            capture_output=True,
            text=True,
        )
    except FileNotFoundError:
        return _probe_with_ffmpeg(path)
    info = json.loads(result.stdout)
    video = next((stream for stream in info["streams"] if stream["codec_type"] == "video"), None)
    if video is None:
        raise ValueError(f"No video stream: {path}")
    duration = float(info["format"]["duration"])
    if not math.isfinite(duration) or duration <= 0:
        raise ValueError(f"Invalid source duration: {path}")
    return {
        "duration_sec": duration,
        "width": video["width"],
        "height": video["height"],
        "frame_rate": video["avg_frame_rate"],
        "has_audio": any(stream["codec_type"] == "audio" for stream in info["streams"]),
    }


def file_hash(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def cache_key(source_hash: str, start: float, end: float, fps: float = VIDEO_FPS) -> str:
    data = {
        "source_sha256": source_hash,
        "model": MODEL,
        "start": start,
        "end": end,
        "fps": fps,
        "content_layers": CONTENT_LAYERS,
        "prompt": PROMPT,
        "schema": SectionNotes.model_json_schema(),
        "max_output_tokens": MAX_OUTPUT_TOKENS,
        "thinking_level": THINKING_LEVEL,
    }
    return hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()


def _find_ffmpeg() -> str | None:
    found = shutil.which("ffmpeg")
    if found:
        return found
    try:
        import imageio_ffmpeg

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return None


def detect_scene_cuts(path: Path, threshold: float = 0.28) -> list[float]:
    ffmpeg_exe = _find_ffmpeg()
    if not ffmpeg_exe:
        return []
    result = subprocess.run(
        [
            ffmpeg_exe,
            "-hide_banner",
            "-i",
            str(path),
            "-vf",
            f"select='gt(scene,{threshold})',showinfo",
            "-f",
            "null",
            "-",
        ],
        capture_output=True,
        text=True,
    )
    cuts = []
    for match in re.finditer(r"pts_time:([\d.]+)", result.stderr or ""):
        t = float(match.group(1))
        if math.isfinite(t) and t > 0:
            cuts.append(round(t, 3))
    return sorted(set(cuts))


def build_windows(duration: float, target_window: float, scene_cuts: list[float]) -> list[tuple[float, float]]:
    windows: list[tuple[float, float]] = []
    start = 0.0
    tolerance = target_window * 0.25
    while start < duration - 1e-6:
        ideal_end = start + target_window
        if ideal_end >= duration - 1e-3:
            end = duration
        else:
            candidates = [c for c in scene_cuts if start + 10.0 <= c <= duration - 5.0 and abs(c - ideal_end) <= tolerance]
            end = min(candidates, key=lambda c: abs(c - ideal_end)) if candidates else ideal_end
        windows.append((round(start, 6), round(end, 6)))
        start = end
    return windows


def _read_env_file_key(name: str) -> str:
    for env_path in (Path.cwd() / ".env", Path(__file__).resolve().parent / ".env"):
        if not env_path.is_file():
            continue
        for raw_line in env_path.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, _, v = line.partition("=")
            if k.strip() == name:
                val = v.strip()
                if len(val) >= 2 and val[0] == val[-1] and val[0] in ("'", '"'):
                    val = val[1:-1]
                if val:
                    return val
    return ""


def get_api_key() -> str:
    key = os.environ.get("GEMINI_API_KEY", "").strip()
    if key:
        return key
    key = _read_env_file_key("GEMINI_API_KEY")
    if key:
        return key
    if not sys.stdin.isatty():
        raise ValueError(
            "A Gemini API key is required. Run the analyzer in an interactive terminal "
            "to enter it securely, or set GEMINI_API_KEY in the process environment."
        )
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", getpass.GetPassWarning)
            key = getpass.getpass("Gemini API key (input hidden): ").strip()
    except getpass.GetPassWarning as exc:
        raise ValueError(
            "A hidden prompt is unavailable. Set GEMINI_API_KEY in the process environment."
        ) from exc
    except (EOFError, KeyboardInterrupt) as exc:
        raise ValueError("Gemini API key entry cancelled.") from exc
    if not key:
        raise ValueError("Gemini API key cannot be empty.")
    return key


def upload_video(client: genai.Client, path: Path, cache_dir: Path | None = None, source_hash: str | None = None):
    if cache_dir is not None and source_hash is not None:
        upload_meta = cache_dir / f"{source_hash}.upload.json"
        if upload_meta.is_file():
            try:
                saved_name = json.loads(upload_meta.read_text(encoding="utf-8")).get("name")
                if saved_name:
                    existing = client.files.get(name=saved_name)
                    if existing.state and existing.state.name == "ACTIVE" and existing.uri and existing.mime_type:
                        return existing
            except Exception:
                pass
    mime_type, _ = mimetypes.guess_type(path.name)
    if not mime_type or not mime_type.startswith("video/"):
        raise ValueError(f"Cannot determine video MIME type: {path}")
    uploaded = client.files.upload(file=path, config={"mime_type": mime_type})
    deadline = time.monotonic() + POLL_TIMEOUT_SECONDS
    while uploaded.state is None or uploaded.state.name == "PROCESSING":
        if time.monotonic() >= deadline:
            raise TimeoutError(f"Gemini video processing timed out: {path}")
        if not uploaded.name:
            raise ValueError("Gemini did not return an uploaded file name.")
        time.sleep(2)
        uploaded = client.files.get(name=uploaded.name)
    if uploaded.state.name != "ACTIVE" or not uploaded.uri or not uploaded.mime_type:
        raise ValueError(f"Gemini could not process video: {path}")
    if cache_dir is not None and source_hash is not None and uploaded.name:
        (cache_dir / f"{source_hash}.upload.json").write_text(
            json.dumps({"name": uploaded.name}), encoding="utf-8"
        )
    return uploaded


def _section_request_parts(uploaded, start: float, end: float, fps: float, cached_name: str | None = None):
    if cached_name:
        return [
            types.Content(
                parts=[
                    types.Part.from_text(
                        text=(
                            f"Analyze the section from {start:.3f}s to {end:.3f}s "
                            f"(duration {end - start:.3f}s) of the cached video as JSON. "
                            "start_sec and end_sec must be seconds relative to the beginning of this section."
                        )
                    )
                ]
            )
        ]
    return [
        types.Content(
            parts=[
                types.Part(
                    file_data=types.FileData(file_uri=uploaded.uri, mime_type=uploaded.mime_type),
                    video_metadata=types.VideoMetadata(
                        start_offset=f"{start}s",
                        end_offset=f"{end}s",
                        fps=fps,
                    ),
                ),
                types.Part.from_text(text=f"Describe this {end - start:.3f}-second section as JSON."),
            ]
        )
    ]


def _section_config(cached_name: str | None = None) -> types.GenerateContentConfig:
    return types.GenerateContentConfig(
        system_instruction=None if cached_name else PROMPT,
        cached_content=cached_name,
        response_mime_type="application/json",
        response_json_schema=SectionNotes.model_json_schema(),
        max_output_tokens=MAX_OUTPUT_TOKENS,
        thinking_config=types.ThinkingConfig(thinking_level=THINKING_LEVEL),
    )


def create_video_cache(client: genai.Client, uploaded, ttl: str = "600s") -> str | None:
    try:
        cached = client.caches.create(
            model=MODEL,
            config=types.CreateCachedContentConfig(
                contents=[
                    types.Content(
                        role="user",
                        parts=[types.Part(file_data=types.FileData(file_uri=uploaded.uri, mime_type=uploaded.mime_type))],
                    )
                ],
                system_instruction=PROMPT,
                ttl=ttl,
            ),
        )
        print(f"Created explicit Gemini context cache: {cached.name}", file=sys.stderr, flush=True)
        return cached.name
    except Exception as exc:
        print(f"Explicit context caching unavailable ({exc}); continuing without explicit cache.", file=sys.stderr, flush=True)
        return None


def generate_section(
    client: genai.Client,
    uploaded,
    start: float,
    end: float,
    fps: float = VIDEO_FPS,
    cached_name: str | None = None,
) -> SectionNotes:
    response = client.models.generate_content(
        model=MODEL,
        contents=_section_request_parts(uploaded, start, end, fps, cached_name=cached_name),
        config=_section_config(cached_name=cached_name),
    )
    if not response.text:
        raise ValueError("Gemini returned no structured analysis.")
    notes = SectionNotes.model_validate_json(response.text)
    validate_section(notes, end - start)
    if response.usage_metadata:
        print(
            f"Gemini input tokens: {response.usage_metadata.prompt_token_count}; "
            f"cached tokens: {response.usage_metadata.cached_content_token_count}",
            file=sys.stderr,
            flush=True,
        )
    return notes


def run_batch_sections(
    client: genai.Client,
    uploaded,
    pending_windows: list[tuple[float, float, Path]],
    fps: float,
    cached_name: str | None = None,
) -> dict[tuple[float, float], SectionNotes]:
    requests = [
        types.InlinedRequest(
            model=MODEL,
            contents=_section_request_parts(uploaded, start, end, fps, cached_name=cached_name),
            config=_section_config(cached_name=cached_name),
        )
        for start, end, _ in pending_windows
    ]
    job = client.batches.create(model=MODEL, src=requests)
    print(f"Submitted Gemini Batch job {job.name} ({len(requests)} windows)...", file=sys.stderr, flush=True)
    deadline = time.monotonic() + BATCH_POLL_TIMEOUT_SECONDS
    terminal_states = {"JOB_STATE_SUCCEEDED", "JOB_STATE_FAILED", "JOB_STATE_CANCELLED", "JOB_STATE_EXPIRED"}
    while job.state is None or job.state.name not in terminal_states:
        if time.monotonic() >= deadline:
            raise TimeoutError(f"Gemini Batch job timed out: {job.name}")
        time.sleep(5)
        job = client.batches.get(name=job.name)
    if job.state.name != "JOB_STATE_SUCCEEDED" or not job.dest or not job.dest.inlined_responses:
        raise ValueError(f"Gemini Batch job did not succeed (state: {job.state}).")
    results: dict[tuple[float, float], SectionNotes] = {}
    for (start, end, cache_path), inlined_resp in zip(pending_windows, job.dest.inlined_responses):
        if inlined_resp.error:
            raise ValueError(f"Batch window {start:.2f}-{end:.2f}s failed: {inlined_resp.error}")
        resp = inlined_resp.response
        if not resp or not resp.text:
            raise ValueError(f"Batch window {start:.2f}-{end:.2f}s returned empty response.")
        notes = SectionNotes.model_validate_json(resp.text)
        validate_section(notes, end - start)
        with cache_path.open("x", encoding="utf-8") as cache_file:
            cache_file.write(notes.model_dump_json())
        results[(start, end)] = notes
    return results


def summarize_action_sequences(kept_segments: list[dict]) -> list[dict]:
    """Group kept segments sharing a non-empty action_sequence_group (only groups with >= 2 items)."""
    grouped: dict[str, list[dict]] = {}
    for seg in kept_segments:
        grp = str(seg.get("action_sequence_group") or "").strip()
        if not grp:
            continue
        grouped.setdefault(grp, []).append(seg)
    summary: list[dict] = []
    for grp, items in grouped.items():
        if len(items) < 2:
            continue
        summary.append(
            {
                "group": grp,
                "count": len(items),
                "window_start_sec": round(min(float(s["start_sec"]) for s in items), 3),
                "window_end_sec": round(max(float(s["end_sec"]) for s in items), 3),
                "segments": items,
            }
        )
    return summary


def analyze_sources(
    paths: list[Path],
    cache_dir: Path,
    fps: float = VIDEO_FPS,
    window_seconds: float = WINDOW_SECONDS,
    scene_chunking: bool = True,
    explicit_cache: bool = False,
    use_batch: bool = False,
) -> dict:
    cache_dir.mkdir(parents=True, exist_ok=True)
    client = None
    videos = []
    for index, path in enumerate(paths, 1):
        info = probe(path)
        duration = info["duration_sec"]
        digest = file_hash(path)
        scene_cuts = detect_scene_cuts(path) if scene_chunking else []
        raw_windows = build_windows(duration, window_seconds, scene_cuts)
        windows = [(s, e, cache_dir / f"{cache_key(digest, s, e, fps=fps)}.json") for s, e in raw_windows]

        pending = [(s, e, cp) for s, e, cp in windows if not cp.exists()]
        uploaded = None
        cached_name = None
        batch_results: dict[tuple[float, float], SectionNotes] = {}
        if pending:
            client = genai.Client(
                api_key=get_api_key(),
                http_options=types.HttpOptions(timeout=180_000),
            )
            print(f"Uploading/checking video {index} ({path.name}) on Gemini...", file=sys.stderr, flush=True)
            uploaded = upload_video(client, path, cache_dir=cache_dir, source_hash=digest)
            print(f"Video {index} is ACTIVE on Gemini.", file=sys.stderr, flush=True)
            if explicit_cache and len(pending) >= 2:
                cached_name = create_video_cache(client, uploaded)
            if use_batch:
                batch_results = run_batch_sections(client, uploaded, pending, fps=fps, cached_name=cached_name)

        segments = []
        for start, end, cache_path in windows:
            if (start, end) in batch_results:
                notes = batch_results[(start, end)]
            elif cache_path.exists():
                notes = SectionNotes.model_validate_json(cache_path.read_text(encoding="utf-8"))
                validate_section(notes, end - start)
                print(f"Reused local notes for video {index}, {start:.2f}-{end:.2f}s.", file=sys.stderr)
            else:
                print(f"Analyzing video {index}, {start:.2f}-{end:.2f}s (fps={fps})...", file=sys.stderr, flush=True)
                for attempt in range(1, 4):
                    try:
                        notes = generate_section(client, uploaded, start, end, fps=fps, cached_name=cached_name)
                        break
                    except Exception as exc:
                        if attempt == 3:
                            raise
                        print(
                            f"Attempt {attempt} failed for {start:.2f}-{end:.2f}s ({type(exc).__name__}: {exc}); retrying...",
                            file=sys.stderr,
                            flush=True,
                        )
                        time.sleep(3 * attempt)
                with cache_path.open("x", encoding="utf-8") as cache_file:
                    cache_file.write(notes.model_dump_json())
            for segment in notes.segments:
                item = segment.model_dump()
                item["start_sec"] = round(start + segment.start_sec, 6)
                item["end_sec"] = round(start + segment.end_sec, 6)
                segments.append(item)
        kept_segments = [s for s in segments if s["keep"] and s["usability"] == "usable"]
        videos.append(
            {
                "video_id": f"video_{index}",
                "source_path": str(path),
                **info,
                "segments": segments,
                "kept_segments": kept_segments,
                "hook_segments": [s for s in kept_segments if s.get("is_hook")],
                "action_sequence_groups": summarize_action_sequences(kept_segments),
            }
        )
    return {
        "model": MODEL,
        "sampling_fps": fps,
        "timestamp_precision": "approximate",
        "videos": videos,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sources", nargs="+", type=Path, help="Local videos, in source order")
    parser.add_argument("--output", required=True, type=Path, help="New JSON output path")
    parser.add_argument("--cache-dir", type=Path, default=Path("temp") / "gemini-analysis-cache")
    parser.add_argument("--fps", type=float, default=VIDEO_FPS, help="Video sampling FPS (default: 2.0)")
    parser.add_argument("--window-seconds", type=float, default=WINDOW_SECONDS, help="Target window size in seconds (default: 120.0)")
    parser.add_argument("--no-scene-chunking", action="store_true", help="Disable FFmpeg scene-cut window alignment")
    parser.add_argument("--explicit-cache", action="store_true", help="Create an explicit Gemini context cache for the uploaded video")
    parser.add_argument("--batch", action="store_true", help="Use the Gemini Batch API for 50%% token discount")
    args = parser.parse_args()
    try:
        if args.output.exists():
            raise FileExistsError(f"Output already exists: {args.output}")
        result = analyze_sources(
            args.sources,
            args.cache_dir,
            fps=args.fps,
            window_seconds=args.window_seconds,
            scene_chunking=not args.no_scene_chunking,
            explicit_cache=args.explicit_cache,
            use_batch=args.batch,
        )
        args.output.parent.mkdir(parents=True, exist_ok=True)
        with args.output.open("x", encoding="utf-8") as output:
            json.dump(result, output, indent=2, allow_nan=False)
            output.write("\n")
        print(f"Analysis saved to {args.output}")
        return 0
    except errors.APIError as exc:
        print(f"Gemini API request failed (HTTP {exc.code}, status: {exc.status}).", file=sys.stderr)
    except (OSError, ValueError, KeyError, subprocess.SubprocessError, ValidationError) as exc:
        print(f"Analysis failed: {exc}", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
