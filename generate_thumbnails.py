"""Generate 9:16 vertical product thumbnails with shallow f/1.2 bokeh, strong subject pop, and account-persona styling.

Combines setup/product composition cues from `thumbnail_references/` with multi-angle
extracted product frames from the video analysis using Google GenAI (`gemini-3-pro-image`).
Adapts lighting, desk/lifestyle aesthetics, and hand appearance to match each TikTok
account's creator persona (inferred from `display_name` or set explicitly via `persona`).
"""

from __future__ import annotations

import argparse
import json
import mimetypes
import os
from pathlib import Path
from typing import Iterable


DEFAULT_MODEL = "gemini-3.1-flash-image"
DEFAULT_ASPECT_RATIO = "9:16"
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


def generate_batch(
    spec_path: Path,
    output_dir: Path,
    *,
    model: str = DEFAULT_MODEL,
    aspect_ratio: str = DEFAULT_ASPECT_RATIO,
    overwrite: bool = False,
    only_filenames: Iterable[str] | None = None,
    delay_sec: float = 5.0,
    max_retries: int = 3,
) -> list[dict]:
    """Generate all thumbnail variants described in spec_path using google-genai."""
    import time

    load_env_file(Path(".env"))
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError("GEMINI_API_KEY is not set in the environment or .env.")

    from google import genai
    from google.genai import types

    spec = json.loads(spec_path.read_text(encoding="utf-8"))
    product_name = spec["product_name"].strip()
    variants = validate_spec(spec)
    filter_set = set(only_filenames) if only_filenames else None

    output_dir.mkdir(parents=True, exist_ok=True)
    client = genai.Client(api_key=api_key)
    results: list[dict] = []
    generated_so_far = 0

    for variant in variants:
        filename = variant["filename"]
        if filter_set is not None and filename not in filter_set:
            continue
        out_path = output_dir / filename
        if out_path.exists() and not overwrite:
            raise FileExistsError(f"Output thumbnail already exists (pass --overwrite): {out_path}")

        ref_paths = [Path(p) for p in variant["reference_images"]]
        for rp in ref_paths:
            if not rp.exists():
                raise FileNotFoundError(f"Reference image not found: {rp}")

        prompt = build_thumbnail_prompt(
            product_name,
            variant["scene_brief"],
            persona=variant["persona"],
            display_name=variant["display_name"],
            enhance_bokeh=variant["enhance_bokeh"],
            extra_notes=variant["extra_notes"],
        )

        contents: list = []
        for rp in ref_paths:
            mime_type = mimetypes.guess_type(rp.name)[0] or "image/jpeg"
            contents.append(types.Part.from_bytes(data=rp.read_bytes(), mime_type=mime_type))
        contents.append(prompt)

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
                        image_config=types.ImageConfig(aspect_ratio=aspect_ratio),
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
            }
        )
    return results


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Generate 9:16 vertical product thumbnails (3 per account) with account-persona styling, f/1.2 bokeh, and subject pop."
    )
    parser.add_argument("spec", type=Path, help="Path to thumbnail batch spec JSON")
    parser.add_argument("--output-dir", required=True, type=Path, help="Output directory for generated thumbnails")
    parser.add_argument("--model", default=DEFAULT_MODEL, help=f"Gemini image model (default: {DEFAULT_MODEL})")
    parser.add_argument("--aspect-ratio", default=DEFAULT_ASPECT_RATIO, help="Output aspect ratio (default: 9:16)")
    parser.add_argument("--delay", type=float, default=5.0, help="Seconds to pause between sequential image calls (default: 5.0)")
    parser.add_argument("--only", nargs="*", default=None, help="Optional subset of variant filenames to generate")
    parser.add_argument("--overwrite", action="store_true", help="Overwrite existing output thumbnails")
    args = parser.parse_args(argv)

    results = generate_batch(
        spec_path=args.spec,
        output_dir=args.output_dir,
        model=args.model,
        aspect_ratio=args.aspect_ratio,
        overwrite=args.overwrite,
        only_filenames=args.only,
        delay_sec=args.delay,
    )
    print(json.dumps({"generated": results}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
