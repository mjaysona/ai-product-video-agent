"""Generate natural Taglish/Filipino/English voiceovers via Cartesia Sonic-3.6, build word-by-word
zero-spacer subtitles from Cartesia word timestamps, and mux/burn cleanly into product videos.

Supports:
- Listing available Cartesia voices (`--list-voices --language tl`) to pick per-account voices.
- Continuous single-script narration (`--text` / `--script-file`) or scene-timed segments (`--segments-json`)
  grounded in `final-video-analysis.json`.
- Exact per-word timestamps via Cartesia SSE (`POST /tts/sse` with `add_timestamps=true`, zero extra credits)
  converted into continuous word-by-word `.srt` / `.ass` cues with NO blank gaps/spacers between words.
- `--dry-run` mode to validate word-count pacing and estimate Cartesia character credits before calling the API.
- Lossless video muxing (`-c:v copy`) when audio-only, or clean H.264 re-encode with `libass` subtitle burn-in
  when `--burn-subtitles` is enabled — always normalizing to `-14 LUFS` TikTok loudness and preserving the
  original muted video (`<stem>_VO.mp4` by default).
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import urllib.error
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
DEFAULT_TAIL_MARGIN_SEC = 0.55
DEFAULT_BUDGET_TAIL_SEC = 1.50
MAX_ATEMPO_FIT = 1.15
MAX_RESCUE_ATEMPO = 1.06
DEFAULT_MAX_SILENCE_HOLD_SEC = 1.0
DEFAULT_CACHE_DIR = Path("temp/cartesia_cache")

# Locked-in per-account Cartesia defaults (Normal 20-45s videos for Armando & Mary Jane; Jayson stays visual-only)
ACCOUNT_VOICE_PRESETS: dict[str, dict[str, object]] = {
    "1": {
        "name": "Armando",
        "voice_id": "91e72442-c0fc-46a9-b949-4ac132b6f0eb",
        "model_id": DEFAULT_MODEL_ID,
        "language": DEFAULT_LANGUAGE,
        "speed": 1.5,
        "volume": 1.0,
        "emotion": "excited",
        "chars_per_sec": 16.0,
    },
    "3": {
        "name": "Mary Jane",
        "voice_name": "Sanya",
        "voice_id": "432fc642-6a83-4975-b77a-c605903b5ba6",
        "model_id": DEFAULT_MODEL_ID,
        "language": DEFAULT_LANGUAGE,
        "speed": 1.0,
        "volume": 1.0,
        "emotion": "calm",
        "chars_per_sec": 13.3,
    },
}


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


def get_account_preset(account: str | None) -> dict[str, object]:
    """Return locked-in Cartesia preset for an account slot (if configured)."""
    if not account:
        return {}
    return dict(ACCOUNT_VOICE_PRESETS.get(str(account).strip(), {}))


def resolve_voice_id(account: str | None, explicit_voice_id: str | None = None) -> str:
    """Resolve Cartesia voice ID: CLI flag > per-account .env > built-in account preset > generic .env."""
    if explicit_voice_id and explicit_voice_id.strip():
        return explicit_voice_id.strip()
    if account:
        acct_key = f"CARTESIA_VOICE_ID_{account.strip().upper()}"
        if os.environ.get(acct_key, "").strip():
            return os.environ[acct_key].strip()
        preset_vid = str(get_account_preset(account).get("voice_id") or "").strip()
        if preset_vid:
            return preset_vid
    return os.environ.get("CARTESIA_VOICE_ID", "").strip()


def resolve_account_defaults(
    account: str | None,
    *,
    speed: float | None = None,
    volume: float | None = None,
    emotion: str | None = None,
) -> dict[str, object]:
    """Resolve effective speed, volume, emotion, and calibrated chars_per_sec for an account."""
    preset = get_account_preset(account)
    eff_speed = float(speed) if speed is not None else float(preset.get("speed", DEFAULT_SPEED))
    eff_volume = float(volume) if volume is not None else float(preset.get("volume", DEFAULT_VOLUME))
    eff_emotion = emotion if emotion is not None else (str(preset["emotion"]) if preset.get("emotion") else None)
    clamped = clamp_generation_config(speed=eff_speed, volume=eff_volume)
    if "chars_per_sec" in preset and speed is None and emotion is None:
        cps = float(preset["chars_per_sec"])
    else:
        cps = estimate_chars_per_sec(clamped["speed"], eff_emotion)
    return {
        "speed": clamped["speed"],
        "volume": clamped["volume"],
        "emotion": eff_emotion,
        "chars_per_sec": cps,
    }


def estimate_chars_per_sec(speed: float = DEFAULT_SPEED, emotion: str | None = None) -> float:
    """Calibrated Cartesia Sonic-3.6 Taglish speaking rate in characters/sec (including natural pauses)."""
    base = 13.3 + max(0.0, float(speed) - 1.0) * 5.0
    if emotion and emotion.strip().lower() == "excited":
        base += 0.3
    elif emotion and emotion.strip().lower() == "calm":
        base -= 0.2
    return round(max(9.0, min(20.0, base)), 2)


TAGLISH_CONSONANT_PREFIXES = frozenset({"mag", "nag", "pag", "pang"})
TAGLISH_VOWEL_PREFIXES = frozenset({"ka", "naka", "pa", "ma", "na", "pinaka", "maka", "paki"})
_VOWELS = frozenset("aeiou")
_SINGLE_HYPHEN_WORD_RE = re.compile(r"\b([A-Za-z]+)-([A-Za-z]+)\b")


def prepare_tts_transcript(transcript: str) -> tuple[str, dict[str, str]]:
    """Join Taglish prefix-hyphen blends (e.g. 'ka-clean' -> 'kaclean', 'mag-refill' -> 'magrefill')
    for natural pause-free Cartesia speech, returning a map to restore original hyphenated spelling
    in burned subtitles. Preserves reduplications ('araw-araw'), multi-hyphen words ('pang-araw-araw'),
    English compounds ('flip-up', 'd-ring'), and vowel+vowel pairs ('naka-attach').
    """
    display_map: dict[str, str] = {}
    tokens = transcript.split()
    out_tokens: list[str] = []

    for tok in tokens:
        # Leave multi-hyphen words like 'pang-araw-araw' untouched
        if tok.count("-") != 1:
            out_tokens.append(tok)
            continue

        def _replace(match: re.Match[str]) -> str:
            lhs, rhs = match.group(1), match.group(2)
            l_low, r_low = lhs.lower(), rhs.lower()
            if l_low == r_low or len(r_low) < 2:
                return match.group(0)
            should_join = False
            if l_low in TAGLISH_CONSONANT_PREFIXES:
                should_join = True
            elif l_low in TAGLISH_VOWEL_PREFIXES and r_low[0] not in _VOWELS:
                should_join = True
            if not should_join:
                return match.group(0)
            joined = f"{lhs}{rhs}"
            display_map[joined.lower()] = f"{l_low}-{r_low}"
            return joined

        out_tokens.append(_SINGLE_HYPHEN_WORD_RE.sub(_replace, tok))

    return " ".join(out_tokens), display_map


def restore_display_words(word_cues: list[dict], display_map: dict[str, str]) -> list[dict]:
    """Restore original hyphenated display words (e.g. 'kaclean' -> 'ka-clean') on returned word cues."""
    if not display_map or not word_cues:
        return word_cues
    restored: list[dict] = []
    for cue in word_cues:
        raw_w = str(cue.get("word") or "")
        key = clean_subtitle_word(raw_w)
        if key in display_map:
            restored.append({**cue, "word": display_map[key]})
        else:
            restored.append(cue)
    return restored


def resolve_pronunciation_dict_id(explicit_id: str | None = None) -> str:
    """Resolve optional Cartesia pronunciation_dict_id from CLI flag or .env."""
    if explicit_id and explicit_id.strip():
        return explicit_id.strip()
    return os.environ.get("CARTESIA_PRONUNCIATION_DICT_ID", "").strip()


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
    pronunciation_dict_id: str | None = None,
    sse_with_timestamps: bool = False,
) -> dict:
    """Build a valid Cartesia POST /tts/bytes or /tts/sse JSON payload."""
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

    container = "raw" if sse_with_timestamps else "wav"
    payload: dict[str, object] = {
        "model_id": (model_id or DEFAULT_MODEL_ID).strip(),
        "transcript": cleaned,
        "voice": {"id": voice_id.strip()},
        "output_format": {
            "container": container,
            "encoding": "pcm_s16le",
            "sample_rate": int(sample_rate),
        },
        "generation_config": gen_cfg,
    }
    if language and language.strip():
        payload["language"] = language.strip()
    if pronunciation_dict_id and pronunciation_dict_id.strip():
        payload["pronunciation_dict_id"] = pronunciation_dict_id.strip()
    if sse_with_timestamps:
        payload["add_timestamps"] = True
        payload["use_normalized_timestamps"] = False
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


def parse_cartesia_sse_stream(raw_sse_text: str) -> tuple[bytes, list[dict]]:
    """Parse Cartesia /tts/sse response text into raw PCM bytes + per-word timestamp list."""
    pcm_chunks: list[bytes] = []
    word_cues: list[dict] = []

    for raw_line in raw_sse_text.splitlines():
        line = raw_line.strip()
        if not line.startswith("data:"):
            continue
        data_str = line[5:].strip()
        if not data_str or data_str == "[DONE]":
            continue
        try:
            event = json.loads(data_str)
        except json.JSONDecodeError:
            continue
        ev_type = str(event.get("type") or "")
        if ev_type == "error":
            raise RuntimeError(
                f"Cartesia SSE error: {event.get('message') or event.get('error_code') or event}"
            )
        if ev_type == "chunk" and event.get("data"):
            pcm_chunks.append(base64.b64decode(event["data"]))
        elif ev_type == "timestamps" and isinstance(event.get("word_timestamps"), dict):
            wt = event["word_timestamps"]
            words = wt.get("words") or []
            starts = wt.get("start") or []
            ends = wt.get("end") or []
            for w, s, e in zip(words, starts, ends):
                cleaned = str(w).strip()
                if not cleaned:
                    continue
                word_cues.append(
                    {
                        "word": cleaned,
                        "start_sec": max(0.0, float(s)),
                        "end_sec": max(float(s) + 0.04, float(e)),
                    }
                )
    return b"".join(pcm_chunks), word_cues


def _write_pcm_to_wav(pcm_bytes: bytes, output_wav: Path, sample_rate: int = DEFAULT_SAMPLE_RATE) -> None:
    output_wav.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(output_wav), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(int(sample_rate))
        wf.writeframes(pcm_bytes)


def distribute_words_fallback(transcript: str, duration_sec: float) -> list[dict]:
    """Fallback proportional word timing if an SSE response omits word timestamps."""
    words = [w.strip() for w in transcript.split() if w.strip()]
    if not words or duration_sec <= 0:
        return []
    weights = [max(1, len(w)) for w in words]
    total_w = float(sum(weights))
    cursor = 0.0
    cues: list[dict] = []
    for w, wt in zip(words, weights):
        span = duration_sec * (wt / total_w)
        cues.append(
            {
                "word": w,
                "start_sec": round(cursor, 3),
                "end_sec": round(cursor + span, 3),
            }
        )
        cursor += span
    return cues


def clean_subtitle_word(word: str) -> str:
    """Normalize a spoken word for minimalist subtitles: lowercase, strip special chars except in-word hyphens."""
    cleaned = re.sub(r"[^0-9a-zA-Z\-]", "", str(word).lower())
    cleaned = re.sub(r"-{2,}", "-", cleaned).strip("-")
    return cleaned


def build_word_cues_no_spacers(
    raw_cues: list[dict],
    *,
    offset_sec: float = 0.0,
    tempo: float = 1.0,
    max_bridge_gap_sec: float | None = DEFAULT_MAX_SILENCE_HOLD_SEC,
    max_end_sec: float | None = None,
) -> list[dict]:
    """Normalize per-word cues with zero-spacer handoffs during speech and auto-clear during long pauses.

    Words are normalized to lowercase with special characters removed (preserving hyphens inside words).
    - If silence between consecutive words is `<= max_bridge_gap_sec` (default `1.0s`), the current word
      bridges straight into the next word with zero blank gap.
    - If silence exceeds `max_bridge_gap_sec` (e.g. `> 1.0s` without voice), the subtitle is removed
      once `max_bridge_gap_sec` seconds of silence have passed until the next spoken word starts.
    """
    scale = tempo if tempo and tempo > 0 else 1.0
    cues: list[dict] = []
    for item in raw_cues:
        w = clean_subtitle_word(str(item.get("word") or ""))
        if not w:
            continue
        s = offset_sec + max(0.0, float(item.get("start_sec", 0.0))) / scale
        e = offset_sec + max(float(item.get("start_sec", 0.0)) + 0.04, float(item.get("end_sec", s + 0.1))) / scale
        cues.append({"word": w, "start_sec": s, "end_sec": e})

    cues.sort(key=lambda c: c["start_sec"])

    for i in range(len(cues) - 1):
        cur = cues[i]
        nxt = cues[i + 1]
        if nxt["start_sec"] < cur["start_sec"] + 0.04:
            nxt["start_sec"] = cur["start_sec"] + 0.04
        gap = nxt["start_sec"] - cur["end_sec"]
        if gap < 0 or max_bridge_gap_sec is None or gap <= max_bridge_gap_sec:
            # Zero-spacer handoff: current word stays visible right until next word appears
            cur["end_sec"] = nxt["start_sec"]
        else:
            # Voice has been silent longer than max_bridge_gap_sec (default 1.0s): remove subtitle after 1.0s
            cur["end_sec"] = cur["end_sec"] + max_bridge_gap_sec

    result: list[dict] = []
    for c in cues:
        s = round(max(0.0, c["start_sec"]), 3)
        e = round(max(s + 0.04, c["end_sec"]), 3)
        if max_end_sec is not None:
            if s >= max_end_sec:
                continue
            e = round(min(e, max_end_sec), 3)
            if e <= s + 0.02:
                continue
        result.append({"word": c["word"], "start_sec": s, "end_sec": e})
    return result


def _fmt_srt_time(sec: float) -> str:
    ms_total = max(0, int(round(sec * 1000)))
    h = ms_total // 3_600_000
    m = (ms_total % 3_600_000) // 60_000
    s = (ms_total % 60_000) // 1000
    ms = ms_total % 1000
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def _fmt_ass_time(sec: float) -> str:
    cs_total = max(0, int(round(sec * 100)))
    h = cs_total // 360_000
    m = (cs_total % 360_000) // 6_000
    s = (cs_total % 6_000) // 100
    cs = cs_total % 100
    return f"{h}:{m:02d}:{s:02d}.{cs:02d}"


def write_word_srt(cues: list[dict], srt_path: Path) -> Path:
    """Write 1-word-per-cue .srt file."""
    lines: list[str] = []
    for idx, c in enumerate(cues, start=1):
        lines.append(str(idx))
        lines.append(f"{_fmt_srt_time(c['start_sec'])} --> {_fmt_srt_time(c['end_sec'])}")
        lines.append(c["word"])
        lines.append("")
    srt_path.parent.mkdir(parents=True, exist_ok=True)
    srt_path.write_text("\n".join(lines), encoding="utf-8")
    return srt_path


def write_word_ass(
    cues: list[dict],
    ass_path: Path,
    *,
    play_res_x: int = 1080,
    play_res_y: int = 1920,
    font_name: str = "Inter Medium",
    font_size: int = 68,
    margin_v: int = 470,
) -> Path:
    """Write minimalist 1-word-at-a-time ASS subtitles: razor-sharp lowercase Inter + soft diffused dark drop shadow (no border, no box fill)."""
    header = "\n".join(
        [
            "[Script Info]",
            "ScriptType: v4.00+",
            f"PlayResX: {play_res_x}",
            f"PlayResY: {play_res_y}",
            "ScaledBorderAndShadow: yes",
            "",
            "[V4+ Styles]",
            "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
            # Layer 0: soft diffused dark drop shadow behind letters (no hard outline, no box fill)
            f"Style: TikTokShadow,{font_name},{font_size},&HFF000000,&HFF000000,&H45000000,&H45000000,0,0,0,0,100,100,1,0,1,8,0,2,90,90,{margin_v},1",
            # Layer 1: razor-sharp pure white minimalist text on top (Outline=0, Shadow=0)
            f"Style: TikTokWord,{font_name},{font_size},&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,1,0,1,0,0,2,90,90,{margin_v},1",
            "",
            "[Events]",
            "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
        ]
    )
    events: list[str] = []
    for c in cues:
        escaped = c["word"].replace("\\", "\\\\").replace("{", "\\{").replace("}", "\\}")
        start_ts = _fmt_ass_time(c["start_sec"])
        end_ts = _fmt_ass_time(c["end_sec"])
        # Soft blurred dark shadow underneath (Layer 0)
        events.append(
            f"Dialogue: 0,{start_ts},{end_ts},TikTokShadow,,0,0,0,,{{\\blur14\\yshad4}}{escaped}"
        )
        # Razor-sharp white Inter text cleanly on top (Layer 1)
        events.append(
            f"Dialogue: 1,{start_ts},{end_ts},TikTokWord,,0,0,0,,{escaped}"
        )
    ass_path.parent.mkdir(parents=True, exist_ok=True)
    ass_path.write_text(header + "\n" + "\n".join(events) + "\n", encoding="utf-8")
    return ass_path


def compute_tts_cache_key(
    *,
    model_id: str,
    voice_id: str,
    language: str,
    speed: float,
    volume: float,
    emotion: str | None,
    transcript: str,
    with_timestamps: bool,
    pronunciation_dict_id: str | None = None,
) -> str:
    """Stable short hash for caching synthesized beat WAV + word timestamps."""
    clamped = clamp_generation_config(speed=speed, volume=volume)
    raw = json.dumps(
        {
            "model_id": (model_id or DEFAULT_MODEL_ID).strip(),
            "voice_id": voice_id.strip(),
            "language": (language or "").strip(),
            "speed": clamped["speed"],
            "volume": clamped["volume"],
            "emotion": (emotion or "").strip(),
            "pronunciation_dict_id": (pronunciation_dict_id or "").strip(),
            "transcript": " ".join(transcript.strip().split()),
            "with_timestamps": bool(with_timestamps),
        },
        sort_keys=True,
        ensure_ascii=False,
    )
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:20]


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
    pronunciation_dict_id: str | None = None,
    smooth_taglish: bool = True,
    with_timestamps: bool = False,
    cache_dir: Path | None = None,
    api_version: str = DEFAULT_API_VERSION,
    timeout: float = 60.0,
) -> dict:
    """Synthesize speech via Cartesia (/tts/bytes or /tts/sse for word timestamps) with Taglish smoothing & beat cache."""
    if smooth_taglish:
        tts_transcript, display_map = prepare_tts_transcript(transcript)
    else:
        tts_transcript, display_map = transcript, {}

    cache_key = compute_tts_cache_key(
        model_id=model_id,
        voice_id=voice_id,
        language=language,
        speed=speed,
        volume=volume,
        emotion=emotion,
        pronunciation_dict_id=pronunciation_dict_id,
        transcript=tts_transcript,
        with_timestamps=with_timestamps,
    )
    if cache_dir is not None:
        cached_wav = cache_dir / f"{cache_key}.wav"
        cached_meta = cache_dir / f"{cache_key}.json"
        if cached_wav.exists() and cached_meta.exists():
            try:
                meta = json.loads(cached_meta.read_text(encoding="utf-8"))
                output_wav.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(cached_wav, output_wav)
                return {
                    "wav_path": str(output_wav),
                    "characters": len(tts_transcript.strip()),
                    "estimated_credits": 0,
                    "cached": True,
                    "cache_key": cache_key,
                    "duration_sec": round(float(meta.get("duration_sec") or probe_wav_duration(output_wav)), 3),
                    "word_cues": restore_display_words(meta.get("word_cues") or [], display_map),
                }
            except Exception:
                pass

    payload = build_tts_payload(
        tts_transcript,
        voice_id,
        model_id=model_id,
        language=language,
        sample_rate=sample_rate,
        speed=speed,
        volume=volume,
        emotion=emotion,
        pronunciation_dict_id=pronunciation_dict_id,
        sse_with_timestamps=with_timestamps,
    )
    data = json.dumps(payload).encode("utf-8")
    endpoint = "/tts/sse" if with_timestamps else "/tts/bytes"
    req = urllib.request.Request(
        f"{CARTESIA_API_BASE}{endpoint}",
        data=data,
        headers=_cartesia_headers(api_key, api_version),
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw_body = resp.read()
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")[:400]
        raise RuntimeError(f"Cartesia {endpoint} failed (HTTP {exc.code}): {body}") from exc

    word_cues: list[dict] = []
    if with_timestamps:
        pcm_bytes, word_cues = parse_cartesia_sse_stream(raw_body.decode("utf-8", errors="replace"))
        if not pcm_bytes:
            raise RuntimeError("Cartesia SSE returned empty audio stream.")
        _write_pcm_to_wav(pcm_bytes, output_wav, sample_rate=sample_rate)
    else:
        if not raw_body:
            raise RuntimeError("Cartesia returned empty audio bytes.")
        output_wav.parent.mkdir(parents=True, exist_ok=True)
        output_wav.write_bytes(raw_body)

    dur_sec = probe_wav_duration(output_wav)
    if with_timestamps and not word_cues:
        word_cues = distribute_words_fallback(tts_transcript, dur_sec)
    word_cues = restore_display_words(word_cues, display_map)

    if cache_dir is not None:
        cache_dir.mkdir(parents=True, exist_ok=True)
        shutil.copy2(output_wav, cache_dir / f"{cache_key}.wav")
        (cache_dir / f"{cache_key}.json").write_text(
            json.dumps(
                {
                    "cache_key": cache_key,
                    "duration_sec": round(dur_sec, 3),
                    "word_cues": word_cues,
                },
                indent=2,
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )

    return {
        "wav_path": str(output_wav),
        "characters": len(tts_transcript.strip()),
        "estimated_credits": len(tts_transcript.strip()),
        "cached": False,
        "cache_key": cache_key,
        "duration_sec": round(dur_sec, 3),
        "word_cues": word_cues,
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


def estimate_script_budget(
    text: str,
    video_duration_sec: float | None = None,
    *,
    speed: float = DEFAULT_SPEED,
    emotion: str | None = None,
    chars_per_sec: float | None = None,
) -> dict:
    """Estimate credit cost and spoken duration using calibrated character rate (aiming 1.5s before video end)."""
    cleaned = " ".join(text.split())
    words = len(cleaned.split()) if cleaned else 0
    chars = len(cleaned)
    cps = float(chars_per_sec) if chars_per_sec and chars_per_sec > 0 else estimate_chars_per_sec(speed, emotion)
    est_sec = round(chars / cps, 2) if chars else 0.0
    fits = True
    recommended_max_chars = None
    recommended_max_words = None
    target_end_sec = None
    if video_duration_sec is not None and video_duration_sec > 0:
        target_end_sec = round(max(1.0, video_duration_sec - DEFAULT_BUDGET_TAIL_SEC), 2)
        usable = max(1.0, target_end_sec - DEFAULT_LEAD_IN_SEC)
        recommended_max_chars = max(30, int(usable * cps))
        recommended_max_words = max(5, int(recommended_max_chars / 6.0))
        fits = est_sec <= usable
    return {
        "words": words,
        "characters": chars,
        "chars_per_sec": cps,
        "estimated_credits": chars,
        "estimated_duration_sec": est_sec,
        "video_duration_sec": round(video_duration_sec, 3) if video_duration_sec else None,
        "target_end_sec": target_end_sec,
        "recommended_max_chars": recommended_max_chars,
        "recommended_max_words": recommended_max_words,
        "fits_comfortably": fits,
    }


def estimate_segments_budget(
    segments: list[dict],
    video_duration_sec: float | None = None,
    *,
    chars_per_sec: float | None = None,
) -> dict:
    """Simulate per-beat placement BEFORE calling Cartesia (0 credits) to catch overflowing beats early."""
    beat_checks: list[dict] = []
    cursor_sec = 0.0
    total_chars = 0
    total_words = 0
    overflow_beats: list[int] = []

    for idx, seg in enumerate(segments):
        cleaned = " ".join(str(seg["text"]).split())
        chars = len(cleaned)
        words = len(cleaned.split()) if cleaned else 0
        total_chars += chars
        total_words += words
        cps = float(chars_per_sec) if chars_per_sec and chars_per_sec > 0 else estimate_chars_per_sec(
            seg.get("speed", DEFAULT_SPEED), seg.get("emotion")
        )
        est_dur = round(chars / cps, 2) if chars else 0.0
        req_start = float(seg.get("start_sec", 0.0))
        proj_start = round(max(req_start, cursor_sec), 2)
        proj_end = round(proj_start + est_dur, 2)
        next_req = float(segments[idx + 1]["start_sec"]) if idx + 1 < len(segments) else (
            max(proj_start + 1.0, video_duration_sec - DEFAULT_BUDGET_TAIL_SEC) if video_duration_sec else None
        )
        pushes_next = (next_req is not None) and (proj_end + 0.08 > next_req)
        if pushes_next:
            overflow_beats.append(int(seg["index"]))
        beat_checks.append(
            {
                "index": seg["index"],
                "requested_start_sec": round(req_start, 2),
                "projected_start_sec": proj_start,
                "projected_end_sec": proj_end,
                "estimated_duration_sec": est_dur,
                "characters": chars,
                "pushes_next_beat": pushes_next,
            }
        )
        cursor_sec = proj_end + 0.08

    projected_end = beat_checks[-1]["projected_end_sec"] if beat_checks else 0.0
    target_end = round(max(1.0, video_duration_sec - DEFAULT_BUDGET_TAIL_SEC), 2) if video_duration_sec else None
    fits = (target_end is None) or (projected_end <= target_end)
    return {
        "words": total_words,
        "characters": total_chars,
        "estimated_credits": total_chars,
        "projected_end_sec": projected_end,
        "video_duration_sec": round(video_duration_sec, 3) if video_duration_sec else None,
        "target_end_sec": target_end,
        "fits_comfortably": fits,
        "overflow_beats": overflow_beats,
        "beats": beat_checks,
    }


def parse_segments_spec(
    raw: object,
    *,
    default_speed: float = DEFAULT_SPEED,
    default_emotion: str | None = None,
) -> list[dict]:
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
        speed = float(item.get("speed", default_speed))
        emotion = item.get("emotion", default_emotion)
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
    end_buffer_sec: float = DEFAULT_TAIL_MARGIN_SEC,
    max_rescue_atempo: float = MAX_RESCUE_ATEMPO,
    max_early_pull_sec: float = 0.35,
) -> tuple[Path, list[dict]]:
    """Arrange timed segment WAVs on a clean 48kHz stereo track without overlapping or cutting off the ending.

    If the last beat would land past `total_duration_sec - end_buffer_sec`:
    1) Gently pull beats earlier (up to `max_early_pull_sec` before requested_start) to close wasted gaps.
    2) If still over, apply a tiny synced `atempo` (capped at `max_rescue_atempo`, default 1.06x) and record
       `rescue_atempo` on each placed segment so word-by-word subtitles scale in lockstep.
    """
    ffmpeg = _find_binary("ffmpeg")
    if not segment_wavs:
        raise ValueError("No segment WAVs provided.")

    def _layout(pull_early: float, min_gap: float) -> list[tuple[float, float, float]]:
        cursor = 0.0
        out: list[tuple[float, float, float]] = []
        for req_start, _, dur in segment_wavs:
            target_start = max(0.0, req_start - pull_early)
            start = max(target_start, cursor)
            end = start + dur
            out.append((req_start, start, end))
            cursor = end + min_gap
        return out

    layout = _layout(pull_early=0.0, min_gap=0.08)
    target_end = (total_duration_sec - end_buffer_sec) if (total_duration_sec and total_duration_sec > end_buffer_sec + 0.5) else None

    if target_end is not None and layout[-1][2] > target_end and max_early_pull_sec > 0:
        # Step 1: gentle gap pull (capped at max_early_pull_sec so visuals stay synced)
        needed_pull = min(max_early_pull_sec, layout[-1][2] - target_end)
        layout = _layout(pull_early=needed_pull, min_gap=0.06)

    rescue_atempo = 1.0
    if target_end is not None and layout[-1][2] > target_end and max_rescue_atempo > 1.0:
        # Step 2: tiny synced atempo rescue (capped at 1.06x so speech stays natural)
        needed_ratio = layout[-1][2] / target_end
        rescue_atempo = min(max_rescue_atempo, round(needed_ratio, 4))
        if rescue_atempo <= 1.005:
            rescue_atempo = 1.0

    placed: list[dict] = []
    inputs: list[str] = []
    filter_parts: list[str] = []
    labels: list[str] = []

    for idx, ((req_start, raw_start, raw_end), (_, wav_path, dur_sec)) in enumerate(zip(layout, segment_wavs)):
        delay_ms = max(0, int(round(raw_start * 1000)))
        inputs.extend(["-i", str(wav_path)])
        lbl = f"s{idx}"
        filter_parts.append(
            f"[{idx}:a]aformat=sample_rates=48000:channel_layouts=stereo,"
            f"adelay={delay_ms}|{delay_ms}[{lbl}]"
        )
        labels.append(f"[{lbl}]")
        placed.append(
            {
                "index": idx + 1,
                "requested_start_sec": round(req_start, 3),
                "actual_start_sec": round(raw_start / rescue_atempo, 3),
                "actual_end_sec": round(raw_end / rescue_atempo, 3),
                "duration_sec": round(dur_sec / rescue_atempo, 3),
                "rescue_atempo": rescue_atempo,
            }
        )

    mix_tail = f"{''.join(labels)}amix=inputs={len(labels)}:duration=longest:dropout_transition=0:normalize=0"
    post_filters = ["highpass=f=80"]
    if rescue_atempo > 1.005:
        post_filters.append(f"atempo={rescue_atempo:.4f}")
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


def _escape_ffmpeg_filter_path(path: Path) -> str:
    return (
        str(path.resolve())
        .replace("\\", "/")
        .replace(":", "\\:")
        .replace("'", "\\'")
    )


def mux_voiceover_into_video(
    video_path: Path,
    audio_wav: Path,
    output_mp4: Path,
    *,
    lead_in_sec: float = DEFAULT_LEAD_IN_SEC,
    normalize_lufs: bool = True,
    auto_fit: bool = True,
    prealigned: bool = False,
    burn_ass_path: Path | None = None,
) -> dict:
    """Mux voiceover WAV into an MP4 (lossless `-c:v copy`, or H.264 encode when burning ASS subtitles)."""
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

    if burn_ass_path is not None:
        esc_ass = _escape_ffmpeg_filter_path(burn_ass_path)
        video_args = [
            "-vf",
            f"ass='{esc_ass}'",
            "-c:v",
            "libx264",
            "-preset",
            "medium",
            "-crf",
            "18",
            "-pix_fmt",
            "yuv420p",
        ]
    else:
        video_args = ["-c:v", "copy"]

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
            *video_args,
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
        "subtitles_burned": burn_ass_path is not None,
        "truncated_risk": (not prealigned) and (audio_dur / atempo_applied + lead_in_sec > video_dur),
    }


def default_vo_output_path(video_path: Path, burned_subtitles: bool = False) -> Path:
    suffix = "_VO_SUB" if burned_subtitles else "_VO"
    return video_path.with_name(f"{video_path.stem}{suffix}{video_path.suffix}")


def main() -> int:
    load_env_file(Path(".env"))

    parser = argparse.ArgumentParser(
        description="Generate Cartesia Sonic-3.6 Taglish voiceover (+ optional zero-spacer word-by-word subtitles) and mux into a product video."
    )
    parser.add_argument("--list-voices", action="store_true", help="List available Cartesia voices and exit.")
    parser.add_argument("--search", default=None, help="Optional filter string for --list-voices.")
    parser.add_argument("--account", default="1", help="Account slot (e.g. 1=Armando, 2=Jayson, 3=Mary Jane).")
    parser.add_argument("--voice-id", default=None, help="Explicit Cartesia voice UUID (overrides .env).")
    parser.add_argument("--model-id", default=os.environ.get("CARTESIA_MODEL_ID", DEFAULT_MODEL_ID))
    parser.add_argument("--language", default=DEFAULT_LANGUAGE, help="Cartesia language code (default: tl).")
    parser.add_argument("--speed", type=float, default=None, help="Speech speed 0.6–1.5 (defaults to account preset).")
    parser.add_argument("--volume", type=float, default=None, help="Speech volume 0.5–2.0 (defaults to account preset).")
    parser.add_argument("--emotion", default=None, help="Optional Cartesia emotion hint (defaults to account preset).")
    parser.add_argument("--pronunciation-dict-id", default=None, help="Optional Cartesia pronunciation dictionary ID (overrides CARTESIA_PRONUNCIATION_DICT_ID).")
    parser.add_argument("--no-taglish-smooth", action="store_true", help="Disable automatic Taglish prefix hyphen joining (e.g. ka-clean -> kaclean) for TTS.")
    parser.add_argument("--text", default=None, help="Inline voiceover transcript.")
    parser.add_argument("--script-file", type=Path, default=None, help="Path to a plain-text script file.")
    parser.add_argument("--segments-json", type=Path, default=None, help="Path to timed voiceover segments JSON.")
    parser.add_argument("--video", type=Path, default=None, help="Input rendered MP4 to mux voiceover into.")
    parser.add_argument("--output", type=Path, default=None, help="Output MP4 path (default: <stem>_VO.mp4 or <stem>_VO_SUB.mp4).")
    parser.add_argument("--audio-out", type=Path, default=None, help="Optional path to keep the generated WAV.")
    parser.add_argument("--srt-out", type=Path, default=None, help="Optional path to save word-by-word .srt cues.")
    parser.add_argument("--word-subtitles", action="store_true", help="Request Cartesia SSE word timestamps and emit continuous word-by-word cues (no spacers).")
    parser.add_argument("--burn-subtitles", action="store_true", help="Burn word-by-word zero-spacer subtitles directly onto the video (implies --word-subtitles).")
    parser.add_argument("--cache-dir", type=Path, default=DEFAULT_CACHE_DIR, help="Per-beat audio + timestamp cache dir (0 credits on unchanged beats).")
    parser.add_argument("--no-cache", action="store_true", help="Disable per-beat Cartesia cache.")
    parser.add_argument("--meta-out", type=Path, default=None, help="Optional JSON metadata report path.")
    parser.add_argument("--lead-in", type=float, default=DEFAULT_LEAD_IN_SEC, help="Lead-in silence in seconds.")
    parser.add_argument("--overwrite", action="store_true", help="Allow overwriting an existing output file.")
    parser.add_argument("--dry-run", action="store_true", help="Estimate pacing and credits without calling Cartesia.")
    args = parser.parse_args()

    api_key = resolve_api_key()
    want_word_subs = bool(args.word_subtitles or args.burn_subtitles or args.srt_out)
    cache_dir = None if args.no_cache else args.cache_dir
    pronunciation_dict_id = resolve_pronunciation_dict_id(args.pronunciation_dict_id) or None
    smooth_taglish = not bool(args.no_taglish_smooth)

    if args.list_voices:
        voices = list_cartesia_voices(
            api_key,
            language=args.language if args.language != "all" else None,
            search=args.search,
        )
        print(json.dumps({"count": len(voices), "voices": voices}, indent=2, ensure_ascii=False))
        return 0

    voice_id = resolve_voice_id(args.account, args.voice_id)
    acct_defaults = resolve_account_defaults(
        args.account, speed=args.speed, volume=args.volume, emotion=args.emotion
    )
    eff_speed = float(acct_defaults["speed"])
    eff_volume = float(acct_defaults["volume"])
    eff_emotion = acct_defaults["emotion"] if isinstance(acct_defaults["emotion"], str) else None
    eff_cps = float(acct_defaults["chars_per_sec"])

    video_dur = probe_video_duration(args.video) if args.video and args.video.exists() else None

    segments: list[dict] | None = None
    transcript = ""
    if args.segments_json:
        raw_seg = json.loads(args.segments_json.read_text(encoding="utf-8"))
        segments = parse_segments_spec(raw_seg, default_speed=eff_speed, default_emotion=eff_emotion)
        transcript = " ".join(s["text"] for s in segments)
    elif args.script_file:
        transcript = args.script_file.read_text(encoding="utf-8").strip()
    elif args.text:
        transcript = args.text.strip()
    else:
        parser.error("Provide --text, --script-file, --segments-json, or --list-voices.")

    budget = (
        estimate_segments_budget(segments, video_duration_sec=video_dur, chars_per_sec=eff_cps)
        if segments
        else estimate_script_budget(
            transcript, video_duration_sec=video_dur, speed=eff_speed, emotion=eff_emotion, chars_per_sec=eff_cps
        )
    )
    if args.dry_run:
        print(
            json.dumps(
                {
                    "dry_run": True,
                    "account": args.account,
                    "voice_id": voice_id or None,
                    "voice_id_configured": bool(voice_id),
                    "model_id": args.model_id,
                    "language": args.language,
                    "speed": eff_speed,
                    "volume": eff_volume,
                    "emotion": eff_emotion,
                    "pronunciation_dict_id": pronunciation_dict_id,
                    "smooth_taglish": smooth_taglish,
                    "segments_count": len(segments) if segments else 1,
                    "word_subtitles": want_word_subs,
                    "burn_subtitles": bool(args.burn_subtitles),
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
        out_mp4 = args.output or default_vo_output_path(args.video, burned_subtitles=bool(args.burn_subtitles))
        if out_mp4.exists() and not args.overwrite:
            raise FileExistsError(f"Output file already exists: {out_mp4}. Pass --overwrite to replace it.")
    else:
        out_mp4 = None

    with tempfile.TemporaryDirectory(prefix="cartesia_vo_") as td:
        tmp_dir = Path(td)
        total_credits = 0
        cached_beats = 0
        placed_segments: list[dict] = []
        combined_word_cues: list[dict] = []
        rescue_atempo_used = 1.0
        speech_end_sec: float | None = None

        if segments:
            seg_wavs: list[tuple[float, Path, float]] = []
            raw_seg_words: list[list[dict]] = []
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
                    volume=eff_volume,
                    emotion=seg["emotion"] or eff_emotion,
                    pronunciation_dict_id=pronunciation_dict_id,
                    smooth_taglish=smooth_taglish,
                    with_timestamps=want_word_subs,
                    cache_dir=cache_dir,
                )
                total_credits += res["estimated_credits"]
                if res.get("cached"):
                    cached_beats += 1
                seg_wavs.append((seg["start_sec"], seg_wav, res["duration_sec"]))
                raw_seg_words.append(res.get("word_cues") or [])

            mixed_wav = args.audio_out or (tmp_dir / "voiceover_mixed.wav")
            _, placed_segments = build_timeline_audio_mix(
                seg_wavs,
                mixed_wav,
                total_duration_sec=video_dur,
                normalize_lufs=True,
                end_buffer_sec=DEFAULT_TAIL_MARGIN_SEC,
                max_rescue_atempo=MAX_RESCUE_ATEMPO,
            )
            final_wav = mixed_wav
            prealigned = True
            rescue_atempo_used = float(placed_segments[0].get("rescue_atempo", 1.0)) if placed_segments else 1.0
            speech_end_sec = float(placed_segments[-1]["actual_end_sec"]) if placed_segments else None

            if want_word_subs:
                shifted_all: list[dict] = []
                for placed, wlist in zip(placed_segments, raw_seg_words):
                    base_start = placed["actual_start_sec"]
                    beat_tempo = float(placed.get("rescue_atempo", 1.0)) or 1.0
                    for wc in wlist:
                        shifted_all.append(
                            {
                                "word": wc["word"],
                                "start_sec": base_start + (wc["start_sec"] / beat_tempo),
                                "end_sec": base_start + (wc["end_sec"] / beat_tempo),
                            }
                        )
                max_end = (video_dur - 0.15) if video_dur else None
                combined_word_cues = build_word_cues_no_spacers(
                    shifted_all,
                    offset_sec=0.0,
                    tempo=1.0,
                    max_bridge_gap_sec=DEFAULT_MAX_SILENCE_HOLD_SEC,  # remove subtitle after 1.0s without voice
                    max_end_sec=max_end,
                )
        else:
            final_wav = args.audio_out or (tmp_dir / "voiceover.wav")
            res = synthesize_tts_wav(
                transcript,
                voice_id,
                final_wav,
                api_key=api_key,
                model_id=args.model_id,
                language=args.language,
                speed=eff_speed,
                volume=eff_volume,
                emotion=eff_emotion,
                pronunciation_dict_id=pronunciation_dict_id,
                smooth_taglish=smooth_taglish,
                with_timestamps=want_word_subs,
                cache_dir=cache_dir,
            )
            total_credits = res["estimated_credits"]
            if res.get("cached"):
                cached_beats = 1
            prealigned = False
            audio_dur = res["duration_sec"]
            atempo_est = 1.0
            if video_dur and video_dur > 0:
                usable = max(0.5, video_dur - args.lead_in - DEFAULT_TAIL_MARGIN_SEC)
                if audio_dur > usable:
                    atempo_est = min(MAX_ATEMPO_FIT, round(audio_dur / usable, 3))
            rescue_atempo_used = atempo_est
            speech_end_sec = round(args.lead_in + (audio_dur / atempo_est), 3)
            if want_word_subs:
                max_end = (video_dur - 0.15) if video_dur else None
                combined_word_cues = build_word_cues_no_spacers(
                    res.get("word_cues") or [],
                    offset_sec=args.lead_in,
                    tempo=atempo_est,
                    max_bridge_gap_sec=DEFAULT_MAX_SILENCE_HOLD_SEC,  # remove subtitle after 1.0s without voice
                    max_end_sec=max_end,
                )

        srt_written: str | None = None
        ass_to_burn: Path | None = None
        if want_word_subs and combined_word_cues:
            if args.srt_out:
                write_word_srt(combined_word_cues, args.srt_out)
                srt_written = str(args.srt_out)
            if args.burn_subtitles:
                ass_to_burn = write_word_ass(combined_word_cues, tmp_dir / "voiceover_words.ass")

        report: dict[str, object] = {
            "account": args.account,
            "voice_id": voice_id,
            "model_id": args.model_id,
            "language": args.language,
            "speed": eff_speed,
            "volume": eff_volume,
            "emotion": eff_emotion,
            "credits_used": total_credits,
            "cached_beats": cached_beats,
            "rescue_atempo_applied": rescue_atempo_used,
            "speech_end_sec": speech_end_sec,
            "audio_wav": str(final_wav) if args.audio_out else None,
            "srt_path": srt_written,
            "word_count": len(combined_word_cues) if want_word_subs else None,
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
                burn_ass_path=ass_to_burn,
            )
            if prealigned and speech_end_sec is not None and video_dur is not None:
                mux_info["truncated_risk"] = speech_end_sec > (video_dur - 0.15)
                mux_info["atempo_applied"] = rescue_atempo_used
            report.update(mux_info)
        elif not args.audio_out:
            fallback_wav = Path("temp") / f"voiceover_account{args.account}.wav"
            fallback_wav.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(final_wav, fallback_wav)
            report["audio_wav"] = str(fallback_wav)

        if args.meta_out:
            args.meta_out.parent.mkdir(parents=True, exist_ok=True)
            if want_word_subs:
                report["word_cues"] = combined_word_cues
            args.meta_out.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")

        print(json.dumps(report, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
