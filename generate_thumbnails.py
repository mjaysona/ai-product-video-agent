"""Generate 9:16 vertical product thumbnails with shallow f/1.2 bokeh, strong subject pop, and account-persona styling.

Cost-optimized fallback CLI (use Antigravity's built-in `generate_image` first at $0 API cost):
- Defaults to `gemini-3.1-flash-lite-image` pinned to `image_size="1K"` (~$0.034/img standard).
- Supports `--batch` (Gemini Batch API, ~50% off -> ~$0.017/img) plus `--batch-submit-only` / `--batch-poll`.
- Pre-resizes reference frames locally (`<= 1024px` max edge JPEG via FFmpeg) for lighter, faster uploads.
- Supports `--skip-existing` so already-verified thumbnails are never regenerated or double-billed.
"""

from __future__ import annotations

import argparse
import json
import mimetypes
import os
from pathlib import Path
import shutil
import subprocess
import time
from typing import Iterable


DEFAULT_MODEL = "gemini-3.1-flash-lite-image"
DEFAULT_ASPECT_RATIO = "9:16"
DEFAULT_IMAGE_SIZE = "1K"
DEFAULT_MAX_REF_DIM = 1024
BOKEH_DIRECTIVE = (
    "Shot on an 85mm f/1.2 prime lens with deep, creamy natural background bokeh "
    "so distracting background details melt softly out of focus while the product "
    "stays razor-sharp with crisp micro-contrast, subtle rim-light separation, and "
    "strong subject pop."
)
FIDELITY_DIRECTIVE = (
    "Preserve the EXACT 1:1 product size, height-to-width proportions, geometry, "
    "scale relative to the hand and desk, finish, color, and branding shown in the "
    "raw video frames—do NOT widen, shorten, bloat, or shrink the product. Do not "
    "invent extra buttons, logos, text, watermarks, or mismatched accessories. Keep "
    "the composition clean, vertical 9:16, and true to the product's real use case."
)
PERSONA_DIRECTIVES: dict[str, str] = {
    "feminine": (
        "Retain the EXACT same real desk setup and thumbnail framing rules from the "
        "reference footage—do NOT replace the background with girly props, pink flowers, "
        "or pastel furniture. Shift the background lighting to clean, soft neutral-white "
        "lighting (soft white desk lamp glow and clean neutral-white ambient wall light, "
        "removing heavy orange cast and keeping zero blue tint). Whenever hands appear "
        "in the shot, make them naturally feminine, slender young woman's hands with "
        "clean natural short nails and realistic skin texture (no flashy or over-glammed "
        "jewelry)."
    ),
    "masculine": (
        "Retain the real dark-wood / matte charcoal minimalist desk setup with warm "
        "amber desk lamp accents. Whenever hands appear in the shot, use natural "
        "masculine hands."
    ),
    "neutral": (
        "Retain the real minimalist desk setup and clean lighting from the reference footage."
    ),
}

_FEMININE_FIRST_NAMES = {
    "mary", "maria", "jane", "anna", "ana", "anne", "sarah", "sara", "grace", "joy",
    "rose", "angel", "angela", "michelle", "nicole", "jenny", "jennifer", "jessica",
    "ashley", "chloe", "sophia", "sofia", "emily", "emma", "hannah", "rachel",
    "patricia", "andrea", "camille", "bea", "bianca", "claire", "ella", "kim",
    "kimberly", "karen", "kate", "kath", "katherine", "kristine", "christine",
    "louise", "mae", "may", "mia", "nina", "paula", "princess", "queen", "roxanne",
    "sheila", "stephanie", "trixie", "vanessa", "wendy", "yvette",
}
_MASCULINE_FIRST_NAMES = {
    "armando", "jayson", "jason", "john", "mark", "michael", "mike", "james", "david",
    "joseph", "josh", "joshua", "daniel", "ryan", "kevin", "christian", "chris",
    "paolo", "paulo", "miguel", "carlos", "carlo", "marco", "marcus", "jerome",
    "anthony", "robert", "richard", "edward", "eric", "bryan", "brian", "kenneth",
    "ken", "vincent", "vince", "patrick", "rafael", "ralph", "raymond", "ronald",
    "steven", "steve", "thomas", "tom", "william", "will",
}
_BATCH_TERMINAL_STATES = {
    "JOB_STATE_SUCCEEDED",
    "JOB_STATE_PARTIALLY_SUCCEEDED",
    "JOB_STATE_FAILED",
    "JOB_STATE_CANCELLED",
    "JOB_STATE_EXPIRED",
}


def load_env_file(env_path: Path) -> None:
    """Load simple KEY=VALUE lines from .env into os.environ if not already set."""
    if not env_path.exists():
        return
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = value


def infer_persona_from_name(display_name: str) -> str:
    """Infer thumbnail visual persona ('feminine', 'masculine', or 'neutral') from a TikTok display_name."""
    tokens = [t.strip().lower() for t in display_name.replace("-", " ").replace("_", " ").split() if t.strip()]
    for tok in tokens:
        if tok in _FEMININE_FIRST_NAMES:
            return "feminine"
    for tok in tokens:
        if tok in _MASCULINE_FIRST_NAMES:
            return "masculine"
    return "neutral"


def build_thumbnail_prompt(
    product_name: str,
    scene_brief: str,
    *,
    persona: str | None = None,
    display_name: str = "",
    enhance_bokeh: bool = True,
    extra_notes: str = "",
) -> str:
    """Build a consistent 9:16 thumbnail prompt with persona, bokeh, and product fidelity rules."""
    resolved_persona = (persona or "").strip().lower()
    if not resolved_persona and display_name.strip():
        resolved_persona = infer_persona_from_name(display_name)
    if resolved_persona not in PERSONA_DIRECTIVES:
        resolved_persona = "neutral"

    parts = [
        f"Create a vertical 9:16 TikTok cover thumbnail featuring the {product_name.strip()}.",
        scene_brief.strip(),
        PERSONA_DIRECTIVES[resolved_persona],
        FIDELITY_DIRECTIVE,
    ]
    if enhance_bokeh:
        parts.append(BOKEH_DIRECTIVE)
    if extra_notes.strip():
        parts.append(extra_notes.strip())
    return " ".join(p for p in parts if p)


def validate_spec(spec: dict) -> list[dict]:
    """Validate a thumbnail batch spec JSON and return its normalized variant entries."""
    if not isinstance(spec, dict):
        raise ValueError("Thumbnail spec must be a JSON object.")
    product_name = str(spec.get("product_name", "")).strip()
    if not product_name:
        raise ValueError("Thumbnail spec requires a non-empty 'product_name'.")
    variants = spec.get("variants")
    if not isinstance(variants, list) or not variants:
        raise ValueError("Thumbnail spec requires a non-empty 'variants' list.")

    normalized: list[dict] = []
    for idx, entry in enumerate(variants, start=1):
        if not isinstance(entry, dict):
            raise ValueError(f"Variant #{idx} must be a JSON object.")
        filename = str(entry.get("filename", "")).strip()
        scene_brief = str(entry.get("scene_brief", "")).strip()
        ref_images = entry.get("reference_images", [])
        if not filename:
            raise ValueError(f"Variant #{idx} is missing 'filename'.")
        if not scene_brief:
            raise ValueError(f"Variant #{idx} is missing 'scene_brief'.")
        if not isinstance(ref_images, list) or not ref_images:
            raise ValueError(f"Variant #{idx} must provide at least one path in 'reference_images'.")
        display_name = str(entry.get("display_name", "")).strip()
        raw_persona = str(entry.get("persona", "")).strip().lower()
        if raw_persona and raw_persona not in PERSONA_DIRECTIVES:
            raise ValueError(
                f"Variant #{idx} has invalid persona '{raw_persona}'. "
                f"Allowed: {', '.join(sorted(PERSONA_DIRECTIVES))}."
            )
        persona = raw_persona or (infer_persona_from_name(display_name) if display_name else "neutral")
        normalized.append(
            {
                "filename": filename,
                "account": str(entry.get("account", "")).strip(),
                "display_name": display_name,
                "persona": persona,
                "scene_brief": scene_brief,
                "reference_images": [str(p) for p in ref_images],
                "enhance_bokeh": bool(entry.get("enhance_bokeh", True)),
                "extra_notes": str(entry.get("extra_notes", "")).strip(),
            }
        )
    return normalized


def prepare_reference_bytes(path: Path, *, max_dim: int = DEFAULT_MAX_REF_DIM) -> tuple[bytes, str]:
    """Load a reference image, downscaling locally to <= max_dim JPEG via FFmpeg when available."""
    if not path.exists():
        raise FileNotFoundError(f"Reference image not found: {path}")
    raw_mime = mimetypes.guess_type(path.name)[0] or "image/jpeg"
    if max_dim <= 0:
        return path.read_bytes(), raw_mime

    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        return path.read_bytes(), raw_mime

    vf = f"scale='min({max_dim},iw)':'min({max_dim},ih)':force_original_aspect_ratio=decrease"
    proc = subprocess.run(
        [
            ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            str(path),
            "-frames:v",
            "1",
            "-vf",
            vf,
            "-f",
            "image2pipe",
            "-vcodec",
            "mjpeg",
            "-q:v",
            "3",
            "-",
        ],
        capture_output=True,
    )
    if proc.returncode == 0 and proc.stdout:
        return proc.stdout, "image/jpeg"
    return path.read_bytes(), raw_mime


def _extract_image_bytes(response) -> bytes:
    """Extract raw image bytes from a google-genai GenerateContentResponse."""
    candidates = getattr(response, "candidates", None) or []
    for cand in candidates:
        content = getattr(cand, "content", None)
        parts = getattr(content, "parts", None) or []
        for part in parts:
            inline = getattr(part, "inline_data", None)
            if inline is not None and getattr(inline, "data", None):
                return bytes(inline.data)
    raise RuntimeError("Gemini response did not contain any generated image bytes.")


def _select_target_variants(
    variants: list[dict],
    output_dir: Path,
    *,
    overwrite: bool = False,
    skip_existing: bool = False,
    only_filenames: Iterable[str] | None = None,
) -> list[dict]:
    filter_set = set(only_filenames) if only_filenames else None
    selected: list[dict] = []
    for variant in variants:
        filename = variant["filename"]
        if filter_set is not None and filename not in filter_set:
            continue
        out_path = output_dir / filename
        if out_path.exists():
            if skip_existing and not overwrite:
                continue
            if not overwrite:
                raise FileExistsError(
                    f"Output thumbnail already exists (pass --overwrite or --skip-existing): {out_path}"
                )
        selected.append(variant)
    return selected


def _build_variant_contents(
    product_name: str,
    variant: dict,
    *,
    max_ref_dim: int = DEFAULT_MAX_REF_DIM,
) -> list:
    from google.genai import types

    prompt = build_thumbnail_prompt(
        product_name,
        variant["scene_brief"],
        persona=variant["persona"],
        display_name=variant["display_name"],
        enhance_bokeh=variant["enhance_bokeh"],
        extra_notes=variant["extra_notes"],
    )
    contents: list = []
    for rp_str in variant["reference_images"]:
        data, mime_type = prepare_reference_bytes(Path(rp_str), max_dim=max_ref_dim)
        contents.append(types.Part.from_bytes(data=data, mime_type=mime_type))
    contents.append(prompt)
    return contents


def build_inlined_batch_requests(
    product_name: str,
    variants: list[dict],
    *,
    aspect_ratio: str = DEFAULT_ASPECT_RATIO,
    image_size: str = DEFAULT_IMAGE_SIZE,
    max_ref_dim: int = DEFAULT_MAX_REF_DIM,
) -> list:
    """Build google.genai.types.InlinedRequest objects for ~50%-off Batch API thumbnail runs."""
    from google.genai import types

    requests = []
    for variant in variants:
        contents = _build_variant_contents(product_name, variant, max_ref_dim=max_ref_dim)
        requests.append(
            types.InlinedRequest(
                contents=contents,
                config=types.GenerateContentConfig(
                    response_modalities=["IMAGE"],
                    image_config=types.ImageConfig(
                        aspect_ratio=aspect_ratio,
                        image_size=image_size,
                    ),
                ),
                metadata={
                    "filename": variant["filename"],
                    "account": variant["account"],
                    "display_name": variant["display_name"],
                    "persona": variant["persona"],
                },
            )
        )
    return requests


def _save_batch_job_outputs(
    job,
    output_dir: Path,
    *,
    fallback_variants: list[dict] | None = None,
    model: str = DEFAULT_MODEL,
    aspect_ratio: str = DEFAULT_ASPECT_RATIO,
    image_size: str = DEFAULT_IMAGE_SIZE,
) -> list[dict]:
    dest = getattr(job, "dest", None)
    responses = getattr(dest, "inlined_responses", None) or []
    if not responses:
        raise RuntimeError(f"Batch job {getattr(job, 'name', '')} finished without inlined_responses.")

    output_dir.mkdir(parents=True, exist_ok=True)
    results: list[dict] = []
    for idx, item in enumerate(responses):
        err = getattr(item, "error", None)
        meta = getattr(item, "metadata", None) or {}
        fallback = fallback_variants[idx] if fallback_variants and idx < len(fallback_variants) else {}
        filename = str(meta.get("filename") or fallback.get("filename") or f"thumb_{idx + 1:02d}.jpg")
        if err:
            results.append({"filename": filename, "error": str(err)})
            continue
        img_bytes = _extract_image_bytes(getattr(item, "response", None))
        out_path = output_dir / filename
        out_path.write_bytes(img_bytes)
        results.append(
            {
                "filename": filename,
                "account": str(meta.get("account") or fallback.get("account") or ""),
                "display_name": str(meta.get("display_name") or fallback.get("display_name") or ""),
                "persona": str(meta.get("persona") or fallback.get("persona") or ""),
                "output_path": str(out_path),
                "size_bytes": len(img_bytes),
                "model": model,
                "aspect_ratio": aspect_ratio,
                "image_size": image_size,
                "batch_job": getattr(job, "name", None),
            }
        )
    return results


def poll_batch_job(
    job_name: str,
    output_dir: Path,
    *,
    poll_interval_sec: float = 15.0,
    timeout_sec: float = 3600.0,
    fallback_variants: list[dict] | None = None,
    model: str = DEFAULT_MODEL,
    aspect_ratio: str = DEFAULT_ASPECT_RATIO,
    image_size: str = DEFAULT_IMAGE_SIZE,
) -> dict:
    """Poll an existing Gemini Batch API job until completion and save output thumbnails."""
    load_env_file(Path(".env"))
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError("GEMINI_API_KEY is not set in the environment or .env.")

    from google import genai

    client = genai.Client(api_key=api_key)
    deadline = time.time() + timeout_sec
    job = client.batches.get(name=job_name)
    state_name = getattr(getattr(job, "state", None), "name", str(getattr(job, "state", "")))

    while state_name not in _BATCH_TERMINAL_STATES:
        if time.time() >= deadline:
            return {"batch_job": job_name, "state": state_name, "status": "timeout_still_running"}
        time.sleep(poll_interval_sec)
        job = client.batches.get(name=job_name)
        state_name = getattr(getattr(job, "state", None), "name", str(getattr(job, "state", "")))

    if state_name not in ("JOB_STATE_SUCCEEDED", "JOB_STATE_PARTIALLY_SUCCEEDED"):
        raise RuntimeError(f"Batch job {job_name} ended with state {state_name}: {getattr(job, 'error', None)}")

    generated = _save_batch_job_outputs(
        job,
        output_dir,
        fallback_variants=fallback_variants,
        model=model,
        aspect_ratio=aspect_ratio,
        image_size=image_size,
    )
    return {"batch_job": job_name, "state": state_name, "generated": generated}


def generate_batch(
    spec_path: Path,
    output_dir: Path,
    *,
    model: str = DEFAULT_MODEL,
    aspect_ratio: str = DEFAULT_ASPECT_RATIO,
    image_size: str = DEFAULT_IMAGE_SIZE,
    max_ref_dim: int = DEFAULT_MAX_REF_DIM,
    overwrite: bool = False,
    skip_existing: bool = False,
    only_filenames: Iterable[str] | None = None,
    delay_sec: float = 5.0,
    max_retries: int = 3,
    use_batch_api: bool = False,
    batch_submit_only: bool = False,
    batch_poll_interval_sec: float = 15.0,
) -> dict:
    """Generate all thumbnail variants described in spec_path using google-genai."""
    load_env_file(Path(".env"))
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError("GEMINI_API_KEY is not set in the environment or .env.")

    from google import genai
    from google.genai import types

    spec = json.loads(spec_path.read_text(encoding="utf-8"))
    product_name = spec["product_name"].strip()
    variants = validate_spec(spec)
    output_dir.mkdir(parents=True, exist_ok=True)
    target_variants = _select_target_variants(
        variants,
        output_dir,
        overwrite=overwrite,
        skip_existing=skip_existing,
        only_filenames=only_filenames,
    )
    if not target_variants:
        return {"generated": [], "skipped": len(variants)}

    client = genai.Client(api_key=api_key)

    if use_batch_api:
        inlined_requests = build_inlined_batch_requests(
            product_name,
            target_variants,
            aspect_ratio=aspect_ratio,
            image_size=image_size,
            max_ref_dim=max_ref_dim,
        )
        job = client.batches.create(
            model=model,
            src=inlined_requests,
            config=types.CreateBatchJobConfig(display_name=f"thumbs-{spec_path.stem}"),
        )
        state_name = getattr(getattr(job, "state", None), "name", str(getattr(job, "state", "")))
        if batch_submit_only:
            return {
                "batch_job": job.name,
                "state": state_name,
                "submitted_count": len(target_variants),
                "model": model,
                "image_size": image_size,
            }
        return poll_batch_job(
            job.name,
            output_dir,
            poll_interval_sec=batch_poll_interval_sec,
            fallback_variants=target_variants,
            model=model,
            aspect_ratio=aspect_ratio,
            image_size=image_size,
        )

    results: list[dict] = []
    generated_so_far = 0

    for variant in target_variants:
        filename = variant["filename"]
        out_path = output_dir / filename
        contents = _build_variant_contents(product_name, variant, max_ref_dim=max_ref_dim)

        if generated_so_far > 0 and delay_sec > 0:
            time.sleep(delay_sec)

        response = None
        for attempt in range(1, max_retries + 1):
            try:
                response = client.models.generate_content(
                    model=model,
                    contents=contents,
                    config=types.GenerateContentConfig(
                        response_modalities=["IMAGE"],
                        image_config=types.ImageConfig(
                            aspect_ratio=aspect_ratio,
                            image_size=image_size,
                        ),
                    ),
                )
                break
            except Exception as exc:
                if "429" in str(exc) and attempt < max_retries:
                    wait = max(15.0, delay_sec * (2 ** attempt))
                    time.sleep(wait)
                    continue
                raise

        img_bytes = _extract_image_bytes(response)
        out_path.write_bytes(img_bytes)
        generated_so_far += 1
        results.append(
            {
                "filename": filename,
                "account": variant["account"],
                "display_name": variant["display_name"],
                "persona": variant["persona"],
                "output_path": str(out_path),
                "size_bytes": len(img_bytes),
                "model": model,
                "aspect_ratio": aspect_ratio,
                "image_size": image_size,
            }
        )
    return {"generated": results}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=(
            "Generate 9:16 vertical product thumbnails (3 per account) using "
            "gemini-3.1-flash-lite-image at 1K (plus optional --batch 50%-off mode)."
        )
    )
    parser.add_argument("spec", nargs="?", type=Path, default=None, help="Path to thumbnail batch spec JSON")
    parser.add_argument("--output-dir", required=True, type=Path, help="Output directory for generated thumbnails")
    parser.add_argument("--model", default=DEFAULT_MODEL, help=f"Gemini image model (default: {DEFAULT_MODEL})")
    parser.add_argument("--aspect-ratio", default=DEFAULT_ASPECT_RATIO, help="Output aspect ratio (default: 9:16)")
    parser.add_argument(
        "--image-size",
        default=DEFAULT_IMAGE_SIZE,
        choices=("512", "1K", "2K"),
        help=f"Output image size tier (default: {DEFAULT_IMAGE_SIZE}; use 512 for cheap drafts)",
    )
    parser.add_argument(
        "--max-ref-dim",
        type=int,
        default=DEFAULT_MAX_REF_DIM,
        help=f"Downscale reference uploads to <= N px max edge JPEG via FFmpeg (default: {DEFAULT_MAX_REF_DIM}; 0 to disable)",
    )
    parser.add_argument("--delay", type=float, default=5.0, help="Seconds to pause between sequential calls (default: 5.0)")
    parser.add_argument("--only", nargs="*", default=None, help="Optional subset of variant filenames to generate")
    parser.add_argument("--skip-existing", action="store_true", help="Skip variants whose output files already exist")
    parser.add_argument("--overwrite", action="store_true", help="Overwrite existing output thumbnails")
    parser.add_argument("--batch", action="store_true", help="Use Gemini Batch API (~50%% off standard image output rates)")
    parser.add_argument("--batch-submit-only", action="store_true", help="Submit --batch job and exit immediately with job name")
    parser.add_argument("--batch-poll", default=None, help="Poll an existing Batch API job name and download its outputs")
    args = parser.parse_args(argv)

    if args.batch_poll:
        out = poll_batch_job(
            args.batch_poll,
            args.output_dir,
            model=args.model,
            aspect_ratio=args.aspect_ratio,
            image_size=args.image_size,
        )
        print(json.dumps(out, indent=2))
        return 0

    if args.spec is None:
        parser.error("spec is required unless --batch-poll is specified.")

    out = generate_batch(
        spec_path=args.spec,
        output_dir=args.output_dir,
        model=args.model,
        aspect_ratio=args.aspect_ratio,
        image_size=args.image_size,
        max_ref_dim=args.max_ref_dim,
        overwrite=args.overwrite,
        skip_existing=args.skip_existing,
        only_filenames=args.only,
        delay_sec=args.delay,
        use_batch_api=args.batch or args.batch_submit_only,
        batch_submit_only=args.batch_submit_only,
    )
    print(json.dumps(out, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
