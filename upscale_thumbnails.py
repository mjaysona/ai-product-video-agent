"""Photorealistic free AI upscaler (4x_NMKD-Siax_200k + DSLR micro-texture finish).

Restores crisp product edges, wood pores, matte anodized aluminum, and woven fabric
micro-texture after cropping, zooming, or dead-centering thumbnails — avoiding the
waxy/smudged plastic smoothing of default Real-ESRGAN at $0 API cost.

Runs automatically on NVIDIA CUDA GPU in Google Colab (~2-3s/image) or falls back
gracefully to CPU (~2 min/image) with zero basicsr/torchvision dependency breakage.
"""

from __future__ import annotations

import argparse
import json
import re
import urllib.request
from pathlib import Path

from PIL import Image, ImageFilter

DEFAULT_MODEL_NAME = "4x_NMKD-Siax_200k.pth"
DEFAULT_MODEL_URL = (
    "https://huggingface.co/uwg/upscaler/resolve/main/ESRGAN/4x_NMKD-Siax_200k.pth"
)
DEFAULT_MODEL_CACHE_DIR = Path.home() / ".cache" / "ai_product_video_agent" / "upscale_models"
DEFAULT_TARGET_SIZE = (1080, 1920)
IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp"}


def is_torch_available() -> bool:
    """Return True if PyTorch and NumPy are available for local/GPU AI upscaling."""
    try:
        import numpy  # noqa: F401
        import torch  # noqa: F401

        return True
    except Exception:
        return False


def resolve_device(requested: str = "auto") -> str:
    """Resolve PyTorch compute device ('cuda' when available in auto mode, else 'cpu')."""
    mode = (requested or "auto").strip().lower()
    if mode not in {"auto", "cuda", "cpu"}:
        raise ValueError(f"Unsupported --device '{requested}'. Choose from: auto, cuda, cpu.")
    if mode == "cpu":
        return "cpu"
    import torch

    if torch.cuda.is_available():
        return "cuda"
    if mode == "cuda":
        raise RuntimeError("CUDA device was explicitly requested, but torch.cuda.is_available() is False.")
    return "cpu"


def ensure_model_weights(
    model_path: Path | None = None,
    *,
    model_url: str = DEFAULT_MODEL_URL,
) -> Path:
    """Ensure 4x_NMKD-Siax_200k.pth is cached locally, downloading once if missing."""
    if model_path is not None:
        target = Path(model_path)
    else:
        # Reuse repo-local temp cache if already present; otherwise use persistent user cache
        repo_local = Path(__file__).resolve().parent / "temp" / "upscale_demo" / "models" / DEFAULT_MODEL_NAME
        if repo_local.is_file() and repo_local.stat().st_size > 1_000_000:
            return repo_local
        target = DEFAULT_MODEL_CACHE_DIR / DEFAULT_MODEL_NAME

    if target.is_file() and target.stat().st_size > 1_000_000:
        return target

    target.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = target.with_suffix(".pth.part")
    urllib.request.urlretrieve(model_url, str(tmp_path))
    tmp_path.replace(target)
    return target


def convert_old_esrgan_state_dict(state: dict) -> dict:
    """Map legacy ESRGAN checkpoint keys (`model.*`) to standard RRDBNet keys."""
    if "conv_first.weight" in state:
        return state
    new_sd: dict = {}
    for k, v in state.items():
        if k.startswith("model.0."):
            nk = k.replace("model.0.", "conv_first.")
        elif k.startswith("model.1.sub.23."):
            nk = k.replace("model.1.sub.23.", "conv_body.")
        elif k.startswith("model.1.sub."):
            m = re.match(r"model\.1\.sub\.(\d+)\.RDB(\d+)\.conv(\d+)\.0\.(.+)", k)
            if not m:
                raise KeyError(f"Unrecognized ESRGAN key: {k}")
            nk = f"body.{m.group(1)}.rdb{m.group(2)}.conv{m.group(3)}.{m.group(4)}"
        elif k.startswith("model.3."):
            nk = k.replace("model.3.", "conv_up1.")
        elif k.startswith("model.6."):
            nk = k.replace("model.6.", "conv_up2.")
        elif k.startswith("model.8."):
            nk = k.replace("model.8.", "conv_hr.")
        elif k.startswith("model.10."):
            nk = k.replace("model.10.", "conv_last.")
        else:
            raise KeyError(f"Unrecognized ESRGAN key: {k}")
        new_sd[nk] = v
    return new_sd


def build_rrdbnet_4x(*, num_in_ch: int = 3, num_out_ch: int = 3, num_feat: int = 64, num_block: int = 23, num_grow_ch: int = 32):
    """Construct pure-PyTorch RRDBNet (4x scale) with zero basicsr/torchvision dependency."""
    import torch
    import torch.nn as nn
    import torch.nn.functional as F

    class ResidualDenseBlock(nn.Module):
        def __init__(self) -> None:
            super().__init__()
            self.conv1 = nn.Conv2d(num_feat, num_grow_ch, 3, 1, 1)
            self.conv2 = nn.Conv2d(num_feat + num_grow_ch, num_grow_ch, 3, 1, 1)
            self.conv3 = nn.Conv2d(num_feat + 2 * num_grow_ch, num_grow_ch, 3, 1, 1)
            self.conv4 = nn.Conv2d(num_feat + 3 * num_grow_ch, num_grow_ch, 3, 1, 1)
            self.conv5 = nn.Conv2d(num_feat + 4 * num_grow_ch, num_feat, 3, 1, 1)
            self.lrelu = nn.LeakyReLU(negative_slope=0.2, inplace=True)

        def forward(self, x: torch.Tensor) -> torch.Tensor:
            x1 = self.lrelu(self.conv1(x))
            x2 = self.lrelu(self.conv2(torch.cat((x, x1), 1)))
            x3 = self.lrelu(self.conv3(torch.cat((x, x1, x2), 1)))
            x4 = self.lrelu(self.conv4(torch.cat((x, x1, x2, x3), 1)))
            x5 = self.conv5(torch.cat((x, x1, x2, x3, x4), 1))
            return x5 * 0.2 + x

    class RRDB(nn.Module):
        def __init__(self) -> None:
            super().__init__()
            self.rdb1 = ResidualDenseBlock()
            self.rdb2 = ResidualDenseBlock()
            self.rdb3 = ResidualDenseBlock()

        def forward(self, x: torch.Tensor) -> torch.Tensor:
            out = self.rdb1(x)
            out = self.rdb2(out)
            out = self.rdb3(out)
            return out * 0.2 + x

    class RRDBNet(nn.Module):
        def __init__(self) -> None:
            super().__init__()
            self.conv_first = nn.Conv2d(num_in_ch, num_feat, 3, 1, 1)
            self.body = nn.Sequential(*[RRDB() for _ in range(num_block)])
            self.conv_body = nn.Conv2d(num_feat, num_feat, 3, 1, 1)
            self.conv_up1 = nn.Conv2d(num_feat, num_feat, 3, 1, 1)
            self.conv_up2 = nn.Conv2d(num_feat, num_feat, 3, 1, 1)
            self.conv_hr = nn.Conv2d(num_feat, num_feat, 3, 1, 1)
            self.conv_last = nn.Conv2d(num_feat, num_out_ch, 3, 1, 1)
            self.lrelu = nn.LeakyReLU(negative_slope=0.2, inplace=True)

        def forward(self, x: torch.Tensor) -> torch.Tensor:
            feat = self.conv_first(x)
            body_feat = self.conv_body(self.body(feat))
            feat = feat + body_feat
            feat = self.lrelu(self.conv_up1(F.interpolate(feat, scale_factor=2, mode="nearest")))
            feat = self.lrelu(self.conv_up2(F.interpolate(feat, scale_factor=2, mode="nearest")))
            return self.conv_last(self.lrelu(self.conv_hr(feat)))

    return RRDBNet()


def load_upscaler_model(
    model_path: Path | None = None,
    *,
    device: str = "auto",
) -> tuple[object, str]:
    """Load 4x_NMKD-Siax_200k into memory once for fast batch reuse."""
    import torch

    resolved_dev = resolve_device(device)
    weights = ensure_model_weights(model_path)
    state = torch.load(str(weights), map_location="cpu", weights_only=False)
    state = state.get("params_ema") or state.get("params") or state
    state = convert_old_esrgan_state_dict(state)

    model = build_rrdbnet_4x()
    model.load_state_dict(state, strict=True)
    model.eval()
    if resolved_dev == "cuda":
        model = model.half().to("cuda")
    return model, resolved_dev


def add_photoreal_camera_finish(
    sr_img: Image.Image,
    orig_resized: Image.Image,
    *,
    grain_sigma: float = 2.6,
    blend_orig_hf: float = 0.22,
    clarity_percent: int = 35,
    seed: int = 42,
) -> Image.Image:
    """Restore subtle natural DSLR micro-texture & fine luminance sensor grain (zero waxy look)."""
    import numpy as np

    sr = np.array(sr_img.convert("RGB"), dtype=np.float32)
    orig = np.array(orig_resized.convert("RGB"), dtype=np.float32)

    # 1. Blend clamped original high-frequency texture back (preserves wood/matte micro-texture without ringing)
    orig_low = np.array(orig_resized.convert("RGB").filter(ImageFilter.GaussianBlur(radius=1.6)), dtype=np.float32)
    orig_hf = np.clip(orig - orig_low, -14.0, 14.0)
    combined = sr + float(blend_orig_hf) * orig_hf

    # 2. Ultra-fine luminance-only camera sensor micro-grain (stronger in midtones, gentle in shadows/highlights)
    if grain_sigma > 0:
        rng = np.random.default_rng(seed)
        h, w, _ = combined.shape
        luma = 0.299 * combined[:, :, 0] + 0.587 * combined[:, :, 1] + 0.114 * combined[:, :, 2]
        weight = np.clip(0.35 + 0.65 * (1.0 - np.abs(luma / 255.0 - 0.35) * 1.4), 0.2, 1.0)
        noise = rng.normal(0.0, float(grain_sigma), size=(h, w)).astype(np.float32) * weight
        combined = combined + noise[:, :, None]

    out_im = Image.fromarray(np.clip(np.round(combined), 0, 255).astype(np.uint8))
    if clarity_percent > 0:
        out_im = out_im.filter(ImageFilter.UnsharpMask(radius=0.8, percent=int(clarity_percent), threshold=2))
    return out_im


def upscale_image_photoreal(
    image: Image.Image,
    *,
    target_size: tuple[int, int] = DEFAULT_TARGET_SIZE,
    model_bundle: tuple[object, str] | None = None,
    model_path: Path | None = None,
    device: str = "auto",
    tile: int = 256,
    pad: int = 16,
    camera_finish: bool = True,
    grain_sigma: float = 2.6,
    blend_orig_hf: float = 0.22,
) -> tuple[Image.Image, dict]:
    """Upscale a PIL RGB image via 4x_NMKD-Siax_200k + DSLR micro-texture finish -> target_size."""
    import numpy as np
    import torch

    src = image.convert("RGB")
    orig_size = src.size
    model, resolved_dev = model_bundle if model_bundle is not None else load_upscaler_model(model_path, device=device)

    rgb_np = np.array(src)
    h, w, _ = rgb_np.shape
    scale = 4
    out_np = np.zeros((h * scale, w * scale, 3), dtype=np.float32)
    img_t = torch.from_numpy(rgb_np.astype(np.float32) / 255.0).permute(2, 0, 1).unsqueeze(0)

    tiles_x = (w + tile - 1) // tile
    tiles_y = (h + tile - 1) // tile
    with torch.no_grad():
        for y in range(tiles_y):
            for x in range(tiles_x):
                x0, x1 = x * tile, min((x + 1) * tile, w)
                y0, y1 = y * tile, min((y + 1) * tile, h)
                px0, px1 = max(x0 - pad, 0), min(x1 + pad, w)
                py0, py1 = max(y0 - pad, 0), min(y1 + pad, h)

                patch = img_t[:, :, py0:py1, px0:px1]
                if resolved_dev == "cuda":
                    patch = patch.half().to("cuda")
                pred = model(patch).float().cpu().squeeze(0).permute(1, 2, 0).clamp(0.0, 1.0).numpy()

                ox0, ox1 = (x0 - px0) * scale, (x1 - px0) * scale
                oy0, oy1 = (y0 - py0) * scale, (y1 - py0) * scale
                out_np[y0 * scale : y1 * scale, x0 * scale : x1 * scale] = pred[oy0:oy1, ox0:ox1]

    up_img = Image.fromarray(np.clip(np.round(out_np * 255.0), 0, 255).astype(np.uint8))
    sr_resized = up_img.resize(target_size, Image.Resampling.LANCZOS) if up_img.size != target_size else up_img

    if camera_finish:
        orig_resized = src.resize(target_size, Image.Resampling.LANCZOS) if src.size != target_size else src
        final_img = add_photoreal_camera_finish(
            sr_resized,
            orig_resized,
            grain_sigma=grain_sigma,
            blend_orig_hf=blend_orig_hf,
        )
    else:
        final_img = sr_resized

    meta = {
        "model": DEFAULT_MODEL_NAME,
        "device": resolved_dev,
        "input_resolution": f"{orig_size[0]}x{orig_size[1]}",
        "upscaled_resolution": f"{up_img.size[0]}x{up_img.size[1]}",
        "output_resolution": f"{final_img.size[0]}x{final_img.size[1]}",
        "camera_finish": bool(camera_finish),
    }
    return final_img, meta


def upscale_file(
    input_path: Path,
    output_path: Path | None = None,
    *,
    target_size: tuple[int, int] = DEFAULT_TARGET_SIZE,
    model_bundle: tuple[object, str] | None = None,
    model_path: Path | None = None,
    device: str = "auto",
    camera_finish: bool = True,
    only_if_smaller: bool = False,
) -> dict:
    """Upscale one thumbnail file on disk (optionally skipping if already >= target_size)."""
    dest = output_path or input_path
    src = Image.open(input_path).convert("RGB")
    if only_if_smaller and src.size[0] >= target_size[0] and src.size[1] >= target_size[1]:
        return {
            "input_path": str(input_path),
            "output_path": str(dest),
            "skipped": True,
            "reason": f"Already {src.size[0]}x{src.size[1]} >= {target_size[0]}x{target_size[1]}",
        }

    out_img, meta = upscale_image_photoreal(
        src,
        target_size=target_size,
        model_bundle=model_bundle,
        model_path=model_path,
        device=device,
        camera_finish=camera_finish,
    )
    dest.parent.mkdir(parents=True, exist_ok=True)
    save_kwargs = {"quality": 95} if dest.suffix.lower() in {".jpg", ".jpeg"} else {}
    out_img.save(dest, **save_kwargs)
    return {
        "input_path": str(input_path),
        "output_path": str(dest),
        "skipped": False,
        **meta,
    }


def upscale_path(
    target: Path,
    output_dir: Path | None = None,
    *,
    target_size: tuple[int, int] = DEFAULT_TARGET_SIZE,
    model_path: Path | None = None,
    device: str = "auto",
    camera_finish: bool = True,
    only_if_smaller: bool = False,
) -> dict:
    """Upscale a single image file or an entire directory of thumbnails (reusing loaded weights)."""
    files = [target] if target.is_file() else sorted(
        p for p in target.iterdir()
        if p.is_file() and p.suffix.lower() in IMAGE_EXTENSIONS and "qa_sheet" not in p.name.lower()
    )
    if not files:
        raise ValueError(f"No thumbnail images found at: {target}")

    bundle = load_upscaler_model(model_path, device=device)
    results: list[dict] = []
    for fp in files:
        dest = (output_dir / fp.name) if output_dir is not None else fp
        results.append(
            upscale_file(
                fp,
                dest,
                target_size=target_size,
                model_bundle=bundle,
                device=device,
                camera_finish=camera_finish,
                only_if_smaller=only_if_smaller,
            )
        )
    return {"upscaled": results}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=(
            "Photorealistic free AI upscaler (4x_NMKD-Siax_200k + DSLR micro-texture finish) "
            "for cropped/re-centered 9:16 thumbnails -> crisp 1080x1920 at $0 API cost."
        )
    )
    parser.add_argument("target", type=Path, help="Input image file or directory of thumbnails")
    parser.add_argument("--output-dir", type=Path, default=None, help="Optional output directory (default: overwrite in-place)")
    parser.add_argument("--width", type=int, default=1080, help="Target width (default: 1080)")
    parser.add_argument("--height", type=int, default=1920, help="Target height (default: 1920)")
    parser.add_argument("--device", choices=("auto", "cuda", "cpu"), default="auto", help="Compute device (default: auto)")
    parser.add_argument("--model-path", type=Path, default=None, help="Optional local path to 4x_NMKD-Siax_200k.pth")
    parser.add_argument("--no-camera-finish", action="store_true", help="Disable DSLR micro-texture / grain finish")
    parser.add_argument("--only-if-smaller", action="store_true", help="Skip images already >= target resolution")
    args = parser.parse_args(argv)

    res = upscale_path(
        args.target,
        args.output_dir,
        target_size=(args.width, args.height),
        model_path=args.model_path,
        device=args.device,
        camera_finish=not args.no_camera_finish,
        only_if_smaller=args.only_if_smaller,
    )
    print(json.dumps(res, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
