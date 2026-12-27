"""Generate natural Taglish/Filipino/English voiceovers via Cartesia Sonic-3.6 and mux into product videos.

Supports:
- Listing available Cartesia voices (`--list-voices --language tl`) to pick per-account voices.
- Continuous single-script narration (`--text` / `--script-file`) or scene-timed segments (`--segments-json`)
  grounded in `final-video-analysis.json`.
- `--dry-run` mode to validate word-count pacing and estimate Cartesia character credits before calling the API.
- Lossless video muxing (`-c:v copy`) with TikTok-ready `-14 LUFS` loudness normalization, preserving the
  original muted video by writing `<stem>_VO.mp4` by default.
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import urllib.error
import urllib.parse
import urllib.request
import wave


CARTESIA_API_BASE = "https://api.cartesia.ai"
DEFAULT_MODEL_ID = "sonic-3.6"
DEFAULT_API_VERSION = "2026-08-14"
DEFAULT_LANGUAGE = "tl"
DEFAULT_SAMPLE_RATE = 44100
DEFAULT_SPEED = 1.0
DEFAULT_VOLUME = 1.0
DEFAULT_LEAD_IN_SEC = 0.25
DEFAULT_TAIL_MARGIN_SEC = 0.30
MAX_ATEMPO_FIT = 1.15


def load_env_file(env_path: Path) -> None:
    """Load simple KEY=VALUE lines from .env into os.environ if not already set."""
    if not env_path.exists():
        return
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        key = key.strip()
        val = val.strip()
        if len(val) >= 2 and ((val[0] == '"' and val[-1] == '"') or (val[0] == "'" and val[-1] == "'")):
            val = val[1:-1]
        if key and key not in os.environ:
            os.environ[key] = val


def _find_binary(name: str) -> str:
    found = shutil.which(name)
    if found:
        return found
    if name == "ffmpeg":
        try:
            import imageio_ffmpeg  # type: ignore

            return imageio_ffmpeg.get_ffmpeg_exe()
        except Exception:
            pass
    raise FileNotFoundError(f"Required binary not found on PATH: {name}")


def resolve_voice_id(account: str | None, explicit_voice_id: str | None = None) -> str:
    """Resolve Cartesia voice ID from CLI flag or per-account .env variable."""
    if explicit_voice_id and explicit_voice_id.strip():
        return explicit_voice_id.strip()
    if account:
        acct_key = f"CARTESIA_VOICE_ID_{account.strip().upper()}"
        if os.environ.get(acct_key, "").strip():
            return os.environ[acct_key].strip()
    return os.environ.get("CARTESIA_VOICE_ID", "").strip()


def resolve_api_key(explicit_api_key: str | None = None) -> str:
    """Resolve CARTESIA_API_KEY without ever printing it."""
    if explicit_api_key and explicit_api_key.strip():
        return explicit_api_key.strip()
    return os.environ.get("CARTESIA_API_KEY", "").strip()


def clamp_generation_config(speed: float = DEFAULT_SPEED, volume: float = DEFAULT_VOLUME) -> dict[str, float]:
    """Clamp Cartesia generation_config values to documented API bounds."""
    return {
        "speed": round(max(0.6, min(1.5, float(speed))), 3),
        "volume": round(max(0.5, min(2.0, float(volume))), 3),
    }


def build_tts_payload(
    transcript: str,
    voice_id: str,
    *,
    model_id: str = DEFAULT_MODEL_ID,
    language: str = DEFAULT_LANGUAGE,
    sample_rate: int = DEFAULT_SAMPLE_RATE,
    speed: float = DEFAULT_SPEED,
    volume: float = DEFAULT_VOLUME,
    emotion: str | None = None,
) -> dict:
    """Build a valid Cartesia POST /tts/bytes JSON payload."""
    cleaned = transcript.strip()
    if not cleaned:
        raise ValueError("Transcript cannot be empty.")
    if not voice_id or not voice_id.strip():
        raise ValueError(
            "Missing Cartesia voice ID. Pass --voice-id or set CARTESIA_VOICE_ID_<account> in .env."
        )
    gen_cfg: dict[str, object] = clamp_generation_config(speed=speed, volume=volume)
    if emotion and emotion.strip():
        gen_cfg["emotion"] = emotion.strip()

    payload: dict[str, object] = {
        "model_id": (model_id or DEFAULT_MODEL_ID).strip(),
        "transcript": cleaned,
        "voice": {"id": voice_id.strip()},
        "output_format": {
            "container": "wav",
            "encoding": "pcm_s16le",
            "sample_rate": int(sample_rate),
        },
        "generation_config": gen_cfg,
    }
    if language and language.strip():
        payload["language"] = language.strip()
    return payload


def _cartesia_headers(api_key: str, api_version: str = DEFAULT_API_VERSION) -> dict[str, str]:
    if not api_key:
        raise RuntimeError(
            "CARTESIA_API_KEY is not set. Save CARTESIA_API_KEY in your environment or .env first."
        )
    return {
        "X-API-Key": api_key,
        "Cartesia-Version": api_version,
        "Content-Type": "application/json",
    }


def list_cartesia_voices(
    api_key: str,
    *,
    language: str | None = None,
    search: str | None = None,
    api_version: str = DEFAULT_API_VERSION,
    timeout: float = 30.0,
) -> list[dict]:
    """Fetch available voices from Cartesia GET /voices with optional client-side filtering."""
    url = f"{CARTESIA_API_BASE}/voices"
    req = urllib.request.Request(url, headers=_cartesia_headers(api_key, api_version), method="GET")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8")
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")[:400]
        raise RuntimeError(f"Cartesia /voices failed (HTTP {exc.code}): {body}") from exc

    parsed = json.loads(raw)
    voices = parsed.get("data", parsed) if isinstance(parsed, dict) else parsed
    if not isinstance(voices, list):
        return []

    lang_q = (language or "").strip().lower()
    search_q = (search or "").strip().lower()
    filtered: list[dict] = []
    for v in voices:
        if not isinstance(v, dict):
            continue
        v_lang = str(v.get("language") or "").lower()
        name = str(v.get("name") or "")
        desc = str(v.get("description") or "")
        if lang_q and v_lang != lang_q and lang_q not in v_lang:
            continue
        if search_q and search_q not in f"{name} {desc} {v_lang}".lower():
            continue
        filtered.append(
            {
                "id": v.get("id", ""),
                "name": name,
                "language": v.get("language", ""),
                "gender": v.get("gender", ""),
                "description": desc,
                "is_public": v.get("is_public", True),
            }
        )
    return filtered


def synthesize_tts_wav(
    transcript: str,
    voice_id: str,
    output_wav: Path,
    *,
    api_key: str,
    model_id: str = DEFAULT_MODEL_ID,
    language: str = DEFAULT_LANGUAGE,
    sample_rate: int = DEFAULT_SAMPLE_RATE,
    speed: float = DEFAULT_SPEED,
    volume: float = DEFAULT_VOLUME,
    emotion: str | None = None,
    api_version: str = DEFAULT_API_VERSION,
    timeout: float = 60.0,
) -> dict:
    """Synthesize speech via Cartesia POST /tts/bytes and write a WAV file."""
    payload = build_tts_payload(
        transcript,
        voice_id,
        model_id=model_id,
        language=language,
        sample_rate=sample_rate,
        speed=speed,
        volume=volume,
        emotion=emotion,
    )
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        f"{CARTESIA_API_BASE}/tts/bytes",
        data=data,
        headers=_cartesia_headers(api_key, api_version),
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            audio_bytes = resp.read()
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")[:400]
        raise RuntimeError(f"Cartesia /tts/bytes failed (HTTP {exc.code}): {body}") from exc

    if not audio_bytes:
        raise RuntimeError("Cartesia returned empty audio bytes.")

    output_wav.parent.mkdir(parents=True, exist_ok=True)
    output_wav.write_bytes(audio_bytes)
    dur_sec = probe_wav_duration(output_wav)
    return {
        "wav_path": str(output_wav),
        "characters": len(transcript.strip()),
        "estimated_credits": len(transcript.strip()),
        "duration_sec": round(dur_sec, 3),
    }


def probe_wav_duration(wav_path: Path) -> float:
    """Read exact duration of a PCM WAV file using Python stdlib wave."""
    with wave.open(str(wav_path), "rb") as wf:
        frames = wf.getnframes()
        rate = wf.getframerate()
        return frames / float(rate) if rate > 0 else 0.0


def probe_video_duration(video_path: Path) -> float:
    """Return video duration in seconds via ffprobe."""
    ffprobe = _find_binary("ffprobe")
    out = subprocess.check_output(
        [
            ffprobe,
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            str(video_path),
        ],
        text=True,
    ).strip()
    return float(out)


def estimate_script_budget(text: str, video_duration_sec: float | None = None) -> dict:
    """Estimate credit cost and spoken duration (~2.5 words/sec for conversational Taglish)."""
    cleaned = " ".join(text.split())
    words = len(cleaned.split()) if cleaned else 0
    chars = len(cleaned)
    est_sec = round(words / 2.5, 2) if words else 0.0
    fits = True
    recommended_max_words = None
    if video_duration_sec is not None and video_duration_sec > 0:
        usable = max(1.0, video_duration_sec - DEFAULT_LEAD_IN_SEC - DEFAULT_TAIL_MARGIN_SEC)
        recommended_max_words = max(5, int(usable * 2.6))
        fits = est_sec <= usable * 1.12
    return {
        "words": words,
        "characters": chars,
        "estimated_credits": chars,
        "estimated_duration_sec": est_sec,
        "video_duration_sec": round(video_duration_sec, 3) if video_duration_sec else None,
        "recommended_max_words": recommended_max_words,
        "fits_comfortably": fits,
    }


def parse_segments_spec(raw: object) -> list[dict]:
    """Validate and normalize scene-timed voiceover segments JSON."""
    items = raw.get("segments", raw) if isinstance(raw, dict) else raw
    if not isinstance(items, list) or not items:
        raise ValueError("Segments JSON must be a non-empty list or contain a 'segments' list.")
    normalized: list[dict] = []
    for idx, item in enumerate(items, start=1):
        if not isinstance(item, dict):
            raise ValueError(f"Segment #{idx} must be an object.")
        text = str(item.get("text") or "").strip()
        if not text:
            raise ValueError(f"Segment #{idx} is missing non-empty 'text'.")
        start_sec = max(0.0, float(item.get("start_sec", 0.0)))
        speed = float(item.get("speed", DEFAULT_SPEED))
        emotion = item.get("emotion")
        normalized.append(
            {
                "index": idx,
                "start_sec": round(start_sec, 3),
                "text": text,
                "speed": clamp_generation_config(speed=speed)["speed"],
                "emotion": str(emotion).strip() if emotion else None,
            }
        )
    normalized.sort(key=lambda s: s["start_sec"])
    return normalized


def build_timeline_audio_mix(
    segment_wavs: list[tuple[float, Path, float]],
    output_wav: Path,
    *,
    total_duration_sec: float | None = None,
    normalize_lufs: bool = True,
) -> tuple[Path, list[dict]]:
    """Arrange timed segment WAVs on a clean 48kHz stereo track without overlapping speech."""
    ffmpeg = _find_binary("ffmpeg")
    if not segment_wavs:
        raise ValueError("No segment WAVs provided.")

    placed: list[dict] = []
    inputs: list[str] = []
    filter_parts: list[str] = []
    labels: list[str] = []
    cursor_sec = 0.0

    for idx, (requested_start, wav_path, dur_sec) in enumerate(segment_wavs):
        actual_start = max(requested_start, cursor_sec)
        delay_ms = max(0, int(round(actual_start * 1000)))
        inputs.extend(["-i", str(wav_path)])
        lbl = f"s{idx}"
        filter_parts.append(
            f"[{idx}:a]aformat=sample_rates=48000:channel_layouts=stereo,"
            f"adelay={delay_ms}|{delay_ms}[{lbl}]"
        )
        labels.append(f"[{lbl}]")
        actual_end = actual_start + dur_sec
        placed.append(
            {
                "index": idx + 1,
                "requested_start_sec": round(requested_start, 3),
                "actual_start_sec": round(actual_start, 3),
                "actual_end_sec": round(actual_end, 3),
                "duration_sec": round(dur_sec, 3),
            }
        )
        cursor_sec = actual_end + 0.12

    mix_tail = f"{''.join(labels)}amix=inputs={len(labels)}:duration=longest:dropout_transition=0:normalize=0"
    post_filters = ["highpass=f=80"]
    if normalize_lufs:
        post_filters.append("loudnorm=I=-14:TP=-1.5:LRA=11")
    if total_duration_sec and total_duration_sec > 0:
        post_filters.append(f"apad=whole_dur={total_duration_sec:.3f}")
        post_filters.append(f"atrim=0:{total_duration_sec:.3f}")
    filter_parts.append(f"{mix_tail},{','.join(post_filters)}[aout]")

    output_wav.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            *inputs,
            "-filter_complex",
            ";".join(filter_parts),
            "-map",
            "[aout]",
            "-c:a",
            "pcm_s16le",
            "-ar",
            "48000",
            "-ac",
            "2",
            str(output_wav),
        ],
        check=True,
    )
    return output_wav, placed


def mux_voiceover_into_video(
    video_path: Path,
    audio_wav: Path,
    output_mp4: Path,
    *,
    lead_in_sec: float = DEFAULT_LEAD_IN_SEC,
    normalize_lufs: bool = True,
    auto_fit: bool = True,
    prealigned: bool = False,
) -> dict:
    """Mux voiceover WAV into an MP4 with lossless `-c:v copy` and `-14 LUFS` TikTok loudness."""
    ffmpeg = _find_binary("ffmpeg")
    video_dur = probe_video_duration(video_path)
    audio_dur = probe_wav_duration(audio_wav)

    atempo_applied = 1.0
    afilters: list[str] = ["aformat=sample_rates=48000:channel_layouts=stereo", "highpass=f=80"]

    if not prealigned:
        usable_dur = max(0.5, video_dur - lead_in_sec - DEFAULT_TAIL_MARGIN_SEC)
        if auto_fit and audio_dur > usable_dur and usable_dur > 0:
            needed = audio_dur / usable_dur
            atempo_applied = min(MAX_ATEMPO_FIT, round(needed, 3))
            if atempo_applied > 1.01:
                afilters.append(f"atempo={atempo_applied:.3f}")
        delay_ms = max(0, int(round(lead_in_sec * 1000)))
        if delay_ms > 0:
            afilters.append(f"adelay={delay_ms}|{delay_ms}")
        if normalize_lufs:
            afilters.append("loudnorm=I=-14:TP=-1.5:LRA=11")
        afilters.append(f"apad=whole_dur={video_dur:.3f}")
        afilters.append(f"atrim=0:{video_dur:.3f}")
    else:
        afilters.append(f"apad=whole_dur={video_dur:.3f}")
        afilters.append(f"atrim=0:{video_dur:.3f}")

    output_mp4.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-i",
            str(video_path),
            "-i",
            str(audio_wav),
            "-map",
            "0:v:0",
            "-map",
            "1:a:0",
            "-c:v",
            "copy",
            "-af",
            ",".join(afilters),
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-ar",
            "48000",
            "-ac",
            "2",
            "-shortest",
            "-movflags",
            "+faststart",
            str(output_mp4),
        ],
        check=True,
    )
    return {
        "output_video": str(output_mp4),
        "video_duration_sec": round(video_dur, 3),
        "raw_voiceover_duration_sec": round(audio_dur, 3),
        "atempo_applied": atempo_applied,
        "truncated_risk": (not prealigned) and (audio_dur / atempo_applied + lead_in_sec > video_dur),
    }


def default_vo_output_path(video_path: Path) -> Path:
    return video_path.with_name(f"{video_path.stem}_VO{video_path.suffix}")


def main() -> int:
    load_env_file(Path(".env"))

    parser = argparse.ArgumentParser(
        description="Generate Cartesia Sonic-3.6 Taglish voiceover and mux cleanly into a product video."
    )
    parser.add_argument("--list-voices", action="store_true", help="List available Cartesia voices and exit.")
    parser.add_argument("--search", default=None, help="Optional filter string for --list-voices.")
    parser.add_argument("--account", default="1", help="Account slot (e.g. 1=Armando, 2=Jayson, 3=Mary Jane).")
    parser.add_argument("--voice-id", default=None, help="Explicit Cartesia voice UUID (overrides .env).")
    parser.add_argument("--model-id", default=os.environ.get("CARTESIA_MODEL_ID", DEFAULT_MODEL_ID))
    parser.add_argument("--language", default=DEFAULT_LANGUAGE, help="Cartesia language code (default: tl).")
    parser.add_argument("--speed", type=float, default=DEFAULT_SPEED, help="Speech speed 0.6–1.5 (default: 1.0).")
    parser.add_argument("--volume", type=float, default=DEFAULT_VOLUME, help="Speech volume 0.5–2.0 (default: 1.0).")
    parser.add_argument("--emotion", default=None, help="Optional Cartesia emotion hint.")
    parser.add_argument("--text", default=None, help="Inline voiceover transcript.")
    parser.add_argument("--script-file", type=Path, default=None, help="Path to a plain-text script file.")
    parser.add_argument("--segments-json", type=Path, default=None, help="Path to timed voiceover segments JSON.")
    parser.add_argument("--video", type=Path, default=None, help="Input rendered MP4 to mux voiceover into.")
    parser.add_argument("--output", type=Path, default=None, help="Output MP4 path (default: <stem>_VO.mp4).")
    parser.add_argument("--audio-out", type=Path, default=None, help="Optional path to keep the generated WAV.")
    parser.add_argument("--meta-out", type=Path, default=None, help="Optional JSON metadata report path.")
    parser.add_argument("--lead-in", type=float, default=DEFAULT_LEAD_IN_SEC, help="Lead-in silence in seconds.")
    parser.add_argument("--overwrite", action="store_true", help="Allow overwriting an existing output file.")
    parser.add_argument("--dry-run", action="store_true", help="Estimate pacing and credits without calling Cartesia.")
    args = parser.parse_args()

    api_key = resolve_api_key()

    if args.list_voices:
        voices = list_cartesia_voices(api_key, language=args.language if args.language != "all" else None, search=args.search)
        print(json.dumps({"count": len(voices), "voices": voices}, indent=2, ensure_ascii=False))
        return 0

    voice_id = resolve_voice_id(args.account, args.voice_id)
    video_dur = probe_video_duration(args.video) if args.video and args.video.exists() else None

    segments: list[dict] | None = None
    transcript = ""
    if args.segments_json:
        raw_seg = json.loads(args.segments_json.read_text(encoding="utf-8"))
        segments = parse_segments_spec(raw_seg)
        transcript = " ".join(s["text"] for s in segments)
    elif args.script_file:
        transcript = args.script_file.read_text(encoding="utf-8").strip()
    elif args.text:
        transcript = args.text.strip()
    else:
        parser.error("Provide --text, --script-file, --segments-json, or --list-voices.")

    budget = estimate_script_budget(transcript, video_duration_sec=video_dur)
    if args.dry_run:
        print(
            json.dumps(
                {
                    "dry_run": True,
                    "account": args.account,
                    "voice_id_configured": bool(voice_id),
                    "model_id": args.model_id,
                    "language": args.language,
                    "segments_count": len(segments) if segments else 1,
                    "budget": budget,
                },
                indent=2,
                ensure_ascii=False,
            )
        )
        return 0

    if args.video:
        if not args.video.exists():
            raise FileNotFoundError(f"Input video not found: {args.video}")
        out_mp4 = args.output or default_vo_output_path(args.video)
        if out_mp4.exists() and not args.overwrite:
            raise FileExistsError(f"Output file already exists: {out_mp4}. Pass --overwrite to replace it.")
    else:
        out_mp4 = None

    with tempfile.TemporaryDirectory(prefix="cartesia_vo_") as td:
        tmp_dir = Path(td)
        total_credits = 0
        placed_segments: list[dict] = []

        if segments:
            seg_wavs: list[tuple[float, Path, float]] = []
            for seg in segments:
                seg_wav = tmp_dir / f"seg_{seg['index']:02d}.wav"
                res = synthesize_tts_wav(
                    seg["text"],
                    voice_id,
                    seg_wav,
                    api_key=api_key,
                    model_id=args.model_id,
                    language=args.language,
                    speed=seg["speed"],
                    volume=args.volume,
                    emotion=seg["emotion"] or args.emotion,
                )
                total_credits += res["estimated_credits"]
                seg_wavs.append((seg["start_sec"], seg_wav, res["duration_sec"]))

            mixed_wav = args.audio_out or (tmp_dir / "voiceover_mixed.wav")
            _, placed_segments = build_timeline_audio_mix(
                seg_wavs,
                mixed_wav,
                total_duration_sec=video_dur,
                normalize_lufs=True,
            )
            final_wav = mixed_wav
            prealigned = True
        else:
            final_wav = args.audio_out or (tmp_dir / "voiceover.wav")
            res = synthesize_tts_wav(
                transcript,
                voice_id,
                final_wav,
                api_key=api_key,
                model_id=args.model_id,
                language=args.language,
                speed=args.speed,
                volume=args.volume,
                emotion=args.emotion,
            )
            total_credits = res["estimated_credits"]
            prealigned = False

        report: dict[str, object] = {
            "account": args.account,
            "model_id": args.model_id,
            "language": args.language,
            "credits_used": total_credits,
            "audio_wav": str(final_wav) if args.audio_out else None,
            "segments": placed_segments or None,
            "budget": budget,
        }

        if args.video and out_mp4 is not None:
            mux_info = mux_voiceover_into_video(
                args.video,
                final_wav,
                out_mp4,
                lead_in_sec=args.lead_in,
                normalize_lufs=True,
                auto_fit=True,
                prealigned=prealigned,
            )
            report.update(mux_info)
        elif not args.audio_out:
            # If no --video and no --audio-out were given, persist a sensible WAV next to cwd
            fallback_wav = Path("temp") / f"voiceover_account{args.account}.wav"
            fallback_wav.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(final_wav, fallback_wav)
            report["audio_wav"] = str(fallback_wav)

        if args.meta_out:
            args.meta_out.parent.mkdir(parents=True, exist_ok=True)
            args.meta_out.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")

        print(json.dumps(report, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
