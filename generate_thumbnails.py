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
    "Frame the product tightly and DEAD-CENTERED horizontally and vertically "
    "(x=50%, y=50%) inside both the 9:16 frame and TikTok's 3:4 profile-grid center "
    "safe zone (filling ~65-80% of the frame width as the unmistakable hero—never "
    "leave the product off to one side or clipped near the bottom edge). Preserve "
    "the EXACT 1:1 product size, height-to-width proportions, geometry, scale "
    "relative to the hand and desk, finish, color, and branding shown in the raw "
    "video frames—do NOT widen, shorten, bloat, or shrink the product. Do not invent "
    "extra buttons, logos, text, watermarks, or mismatched accessories. Keep the "
    "composition clean, vertical 9:16, and true to the product's real use case."
)
CLEANUP_DIRECTIVE = (
    "Remove all visible dust specks, white lint, fuzz, fingerprints, smudges, and stray "
    "debris from the product, lenses, desk mat, laptop, and surrounding surfaces so "
    "everything looks spotless and studio-clean while preserving authentic matte, metal, "
    "and woven-fabric textures."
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
        CLEANUP_DIRECTIVE,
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


def clean_surface_dust(
    image_path: Path,
    output_path: Path | None = None,
    *,
    smooth_bg_max: int = 95,
    smooth_texture_max: int = 9,
    smooth_p95_margin: int = 12,
    lint_peak_min: int = 210,
    lint_p95_margin: int = 66,
    max_blob_area: int = 120,
    dilate_px: int = 1,
) -> dict:
    """Remove isolated bright dust/lint specks locally using pure Python + Pillow ($0 API cost).

    Uses a 2-regime surrounding-ring detector so smooth dark surfaces (lenses, matte laptops,
    bokeh areas) are scrubbed of subtle dust while crisp textured fabrics only lose obvious
    pure-white lint specks without blurring normal weave or specular product edges.
    """
    from collections import deque
    from PIL import Image, ImageFilter

    src_img = Image.open(image_path).convert("RGB")
    w, h = src_img.size
    gray = src_img.convert("L")
    med = gray.filter(ImageFilter.MedianFilter(size=11))
    g_px = gray.load()
    m_px = med.load()

    cand = [[False] * w for _ in range(h)]
    for y in range(4, h - 4):
        for x in range(4, w - 4):
            bg = m_px[x, y]
            g = g_px[x, y]
            if bg <= smooth_bg_max and (g - bg) >= 14:
                cand[y][x] = True
            elif bg <= 145 and g >= lint_peak_min and (g - bg) >= 58:
                cand[y][x] = True

    visited = [[False] * w for _ in range(h)]
    speck_mask = [[False] * w for _ in range(h)]
    speck_count = 0

    for y in range(4, h - 4):
        for x in range(4, w - 4):
            if not cand[y][x] or visited[y][x]:
                continue
            q = deque([(x, y)])
            visited[y][x] = True
            comp: list[tuple[int, int]] = []
            min_x = max_x = x
            min_y = max_y = y
            while q:
                cx, cy = q.popleft()
                comp.append((cx, cy))
                if cx < min_x:
                    min_x = cx
                if cx > max_x:
                    max_x = cx
                if cy < min_y:
                    min_y = cy
                if cy > max_y:
                    max_y = cy
                for ny in range(max(1, cy - 1), min(h - 1, cy + 2)):
                    for nx in range(max(1, cx - 1), min(w - 1, cx + 2)):
                        if cand[ny][nx] and not visited[ny][nx]:
                            visited[ny][nx] = True
                            q.append((nx, ny))

            area = len(comp)
            bw = max_x - min_x + 1
            bh = max_y - min_y + 1
            if area > max_blob_area or max(bw, bh) > 22:
                continue

            comp_set = set(comp)
            ring_vals: list[int] = []
            for py in range(max(0, min_y - 4), min(h, max_y + 5)):
                for px in range(max(0, min_x - 4), min(w, max_x + 5)):
                    if (px, py) in comp_set:
                        continue
                    if (min_x - 1 <= px <= max_x + 1) and (min_y - 1 <= py <= max_y + 1):
                        continue
                    ring_vals.append(g_px[px, py])
            if len(ring_vals) < 12:
                continue
            ring_vals.sort()
            p50 = ring_vals[len(ring_vals) // 2]
            p90 = ring_vals[int(len(ring_vals) * 0.90)]
            p95 = ring_vals[int(len(ring_vals) * 0.95)]
            ring_texture = p90 - p50
            peak_val = max(g_px[px, py] for px, py in comp)

            keep = False
            if ring_texture <= smooth_texture_max and p50 <= smooth_bg_max:
                if (peak_val - p95) >= smooth_p95_margin:
                    keep = True
            else:
                if peak_val >= lint_peak_min and (peak_val - p95) >= lint_p95_margin and area >= 2:
                    keep = True
            if not keep:
                continue

            speck_count += 1
            for px, py in comp:
                for dy in range(-dilate_px, dilate_px + 1):
                    for dx in range(-dilate_px, dilate_px + 1):
                        nx, ny = px + dx, py + dy
                        if 0 <= nx < w and 0 <= ny < h:
                            speck_mask[ny][nx] = True

    out_img = src_img.copy()
    o_px = out_img.load()
    masked_coords = [(x, y) for y in range(h) for x in range(w) if speck_mask[y][x]]
    unfilled = set(masked_coords)
    filled_vals: dict[tuple[int, int], tuple[float, float, float]] = {}

    while unfilled:
        progress: list[tuple[tuple[int, int], tuple[float, float, float]]] = []
        for x, y in unfilled:
            sr = sg = sb = cnt = 0.0
            for dy in (-1, 0, 1):
                for dx in (-1, 0, 1):
                    if dx == 0 and dy == 0:
                        continue
                    nx, ny = x + dx, y + dy
                    if 0 <= nx < w and 0 <= ny < h and (nx, ny) not in unfilled:
                        r, g, b = filled_vals[(nx, ny)] if (nx, ny) in filled_vals else o_px[nx, ny]
                        sr += r
                        sg += g
                        sb += b
                        cnt += 1
            if cnt > 0:
                progress.append(((x, y), (sr / cnt, sg / cnt, sb / cnt)))
        if not progress:
            break
        for coord, val in progress:
            filled_vals[coord] = val
            unfilled.remove(coord)

    for _ in range(10):
        nxt: dict[tuple[int, int], tuple[float, float, float]] = {}
        for x, y in masked_coords:
            sr = sg = sb = cnt = 0.0
            for dx, dy in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                nx, ny = x + dx, y + dy
                if 0 <= nx < w and 0 <= ny < h:
                    r, g, b = filled_vals[(nx, ny)] if (nx, ny) in filled_vals else o_px[nx, ny]
                    sr += r
                    sg += g
                    sb += b
                    cnt += 1
            nxt[(x, y)] = (sr / cnt, sg / cnt, sb / cnt)
        filled_vals = nxt

    for (x, y), (r, g, b) in filled_vals.items():
        o_px[x, y] = (int(round(r)), int(round(g)), int(round(b)))

    dest = output_path or image_path
    dest.parent.mkdir(parents=True, exist_ok=True)
    save_kwargs = {"quality": 94} if dest.suffix.lower() in {".jpg", ".jpeg"} else {}
    out_img.save(dest, **save_kwargs)
    return {
        "input_path": str(image_path),
        "output_path": str(dest),
        "specks_removed": speck_count,
        "pixels_inpainted": len(masked_coords),
    }


def render_centering_qa_sheet(
    image_paths: list[Path],
    output_path: Path,
    *,
    cols: int = 3,
    tile_width: int = 324,
    tile_height: int = 576,
    gap: int = 8,
) -> dict:
    """Render a QA contact sheet overlaying a cyan (50%, 50%) crosshair and yellow 3:4 TikTok profile-grid box."""
    from PIL import Image, ImageDraw

    if not image_paths:
        raise ValueError("image_paths must contain at least one image.")
    cols = max(1, min(cols, len(image_paths)))
    rows = (len(image_paths) + cols - 1) // cols
    sheet = Image.new(
        "RGB",
        (cols * tile_width + (cols - 1) * gap, rows * tile_height + (rows - 1) * gap),
        (18, 18, 18),
    )

    grid_h = int(round(tile_width * 4 / 3))
    y0 = max(0, (tile_height - grid_h) // 2)
    y1 = min(tile_height - 1, y0 + grid_h)

    for idx, img_path in enumerate(image_paths):
        tile = Image.open(img_path).convert("RGB").resize((tile_width, tile_height), Image.LANCZOS)
        draw = ImageDraw.Draw(tile, "RGBA")
        # Cyan dead-center crosshair (x=50%, y=50%)
        draw.line([(tile_width // 2, 0), (tile_width // 2, tile_height)], fill=(0, 235, 255, 195), width=2)
        draw.line([(0, tile_height // 2), (tile_width, tile_height // 2)], fill=(0, 235, 255, 195), width=2)
        # Yellow 3:4 TikTok profile-grid center safe crop box
        draw.rectangle([2, y0, tile_width - 3, y1], outline=(255, 220, 40, 210), width=3)
        r, c = divmod(idx, cols)
        sheet.paste(tile, (c * (tile_width + gap), r * (tile_height + gap)))

    output_path.parent.mkdir(parents=True, exist_ok=True)
    save_kwargs = {"quality": 92} if output_path.suffix.lower() in {".jpg", ".jpeg"} else {}
    sheet.save(output_path, **save_kwargs)
    return {
        "output_path": str(output_path),
        "count": len(image_paths),
        "grid": f"{rows}x{cols}",
        "size": f"{sheet.size[0]}x{sheet.size[1]}",
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=(
            "Generate 9:16 vertical product thumbnails (3 per account) using "
            "gemini-3.1-flash-lite-image at 1K (plus --batch 50%-off, --clean-dust, and --qa-sheet)."
        )
    )
    parser.add_argument("spec", nargs="?", type=Path, default=None, help="Path to thumbnail batch spec JSON")
    parser.add_argument("--output-dir", required=False, type=Path, default=None, help="Output directory for generated thumbnails")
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
    parser.add_argument(
        "--clean-dust",
        type=Path,
        default=None,
        help="Run local $0 Pillow dust/lint removal on an image file or directory of JPG/PNG thumbnails",
    )
    parser.add_argument(
        "--upscale",
        type=Path,
        default=None,
        help="Run free photorealistic AI upscale (4x_NMKD-Siax_200k + DSLR finish -> 1080x1920) on an image file or directory",
    )
    parser.add_argument(
        "--upscale-device",
        choices=("auto", "cuda", "cpu"),
        default="auto",
        help="Compute device for --upscale (default: auto -> CUDA GPU if available, else CPU)",
    )
    parser.add_argument(
        "--only-if-smaller",
        action="store_true",
        help="With --upscale, skip images already >= 1080x1920",
    )
    parser.add_argument(
        "--qa-sheet",
        type=Path,
        default=None,
        help="Build a centering QA contact sheet (cyan 50%/50% crosshair + yellow 3:4 TikTok grid) from a directory of images",
    )
    parser.add_argument(
        "--qa-output",
        type=Path,
        default=None,
        help="Output image path for --qa-sheet (default: <qa-sheet>/centering_qa_sheet.jpg)",
    )
    args = parser.parse_args(argv)

    if args.upscale is not None:
        import upscale_thumbnails

        res = upscale_thumbnails.upscale_path(
            args.upscale,
            args.output_dir,
            device=args.upscale_device,
            only_if_smaller=args.only_if_smaller,
        )
        print(json.dumps(res, indent=2))
        return 0

    if args.qa_sheet is not None:
        src = args.qa_sheet
        files = [src] if src.is_file() else sorted(
            p for p in src.iterdir()
            if p.is_file() and p.suffix.lower() in {".jpg", ".jpeg", ".png"} and "qa_sheet" not in p.name.lower()
        )
        qa_out = args.qa_output or ((src.parent if src.is_file() else src) / "centering_qa_sheet.jpg")
        print(json.dumps(render_centering_qa_sheet(files, qa_out), indent=2))
        return 0

    if args.clean_dust is not None:
        target = args.clean_dust
        files = [target] if target.is_file() else sorted(
            p for p in target.iterdir() if p.suffix.lower() in {".jpg", ".jpeg", ".png"}
        )
        cleaned = []
        for fp in files:
            dest = (args.output_dir / fp.name) if args.output_dir else fp
            cleaned.append(clean_surface_dust(fp, dest))
        print(json.dumps({"cleaned": cleaned}, indent=2))
        return 0

    if args.output_dir is None:
        parser.error("--output-dir is required unless --clean-dust, --qa-sheet, or --upscale is used.")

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
        parser.error("spec is required unless --batch-poll, --clean-dust, --qa-sheet, or --upscale is specified.")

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
