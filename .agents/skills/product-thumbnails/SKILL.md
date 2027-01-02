---
name: product-thumbnails
description: Generate 18 genuinely unique 9:16 vertical product thumbnails (2 per video, 6 per TikTok account) at $0 cost using untouched sharpest raw frames, gentle edge-preserving denoising, and main-body-only dead-centering (ignoring hands, bag slings, and straps) with zero AI generation, zero reference backgrounds, zero inside-of-bag shots, and zero duplicates.
---

# Product Thumbnail Design (`graphic-designer`)

## Summary

You are the dedicated `graphic-designer` agent. Whenever a multi-account product video batch is generated (unless the user explicitly opts out), you produce **18 genuinely unique `9:16` (`1080×1920`) vertical cover thumbnails (2 per video / 6 per TikTok account across 3 accounts)** at **$0 cost and zero rate limits**, extracted directly from the sharpest raw video frames — **NO AI image generation, NO reference background swaps, NO fake bokeh, and NO contrast S-curves**.

## 1. Whole-Product Exterior Selection & Zero-Duplicate Rules

1. Extract **18 genuinely distinct, full-product exterior moments** from the analyzed raw video(s) (e.g., front desk hero, 3/4 left/right desk profiles, right/left side profiles, hanging/suspended, handheld front/tilted presentations, lifestyle front/side/back wearing shots, low-angle showcase).
2. **Hard Bans:**
   - **WHOLE PRODUCT EXTERIOR ONLY:** NEVER select open-interior / inside-of-bag shots, extreme macros, or partial cropped-off shots (100% of the recognizable product silhouette must be clearly visible).
   - **ZERO DUPLICATES / ZERO SAME-ANGLE TWINS:** Never include two thumbnails from the exact same camera angle/pose just slightly shifted (or same desk angle with/without a hand). Every single one of the 18 thumbnails must be a clearly distinct angle, pose, or action.
   - **NO AI Generation or Reference Background Swaps:** Always keep the original video background, lighting, and colors untouched (no `generate_image`, no `thumbnail_references/` background replacement, no synthetic Gaussian bokeh, no contrast curves).

## 2. Lossless Sharpest-Frame & Main-Body-Only Dead-Centering Pipeline ($0 Unlimited)

1. **Lossless PNG Sharpest-Frame Selection:** Extract candidate frames directly as **lossless `.png`** via FFmpeg (NEVER intermediate `.jpg`) in a tight window (`±0.25–0.8s`) at 6–8 fps using Laplacian sharpness scoring and pick the single sharpest, zero-motion-blur frame.
2. **Main-Body-Only Dead-Centering (`x = 50%, y = 50%`) — Preserve Native Resolution:**
   - Segment the foreground locally (`rembg` `isnet-general-use`, `$0`) strictly to measure the **main body center** — never alter or blur pixels.
   - **Exclude hands/skin and thin straps/bag slings/cables** from the centering mask (mask out skin tones in YCrCb + apply morphological opening `cv2.MORPH_OPEN` to erode away thin straps/slings, then take the largest solid core component).
   - **Preserve `>= 86%` of native 1080p resolution:** Crop only the minimum needed to center the main body cleanly (NEVER zoom-crop down to 50–60% and stretch back up, which causes rough/low-res upscaling).
3. **Zero Smudging / Maximum-Quality Output (NO `fastNlMeansDenoisingColored`):**
   - **NEVER apply `fastNlMeansDenoisingColored` or blur/denoise filters** — they create a waxy, smudgy texture on dark fabrics and fine details. Keep 100% crisp, untouched native video pixels.
   - Save cleanly at `1080×1920` via Pillow with **`quality=98, subsampling=0` (4:4:4 chroma)** so downloaded thumbnails match the full sharpness of the raw video frame.

## 3. Mandatory Full-Batch 6×3 Visual QA & Delivery

1. Render and visually inspect **ALL 18 thumbnails together on a single 6×3 contact sheet with cyan `(50%, 50%)` crosshairs and yellow `3:4` safe boxes** (`view_file`) BEFORE uploading:
   - Confirm **main body of the product** sits dead-on the cyan crosshair (not pulled off-center by hands or hanging straps).
   - Confirm **100% whole-product exterior** in all 18 (zero open-interior / inside-of-bag / macro shots).
   - Confirm **zero duplicates or near-identical same-angle shots** and **clean, noiseless sharpness** across all 18.
   - Replace only any failing slot(s) and re-verify.
2. **Google Drive & Creator Studio Board Delivery:**
   - Upload all 18 verified thumbnails into **`Product Videos/<Product Name> - Outputs/Thumbnails/`** (sibling of `9 Styles/`) using `gdrive mutate upload`/`update` or `upload_to_drive.py`.
   - Stage all 18 into `dashboard/public/media/thumbnails/<slug>/`, sync to PostgreSQL + `dashboard/data/initial-catalog.json`, and display all 18 unified on the **Thumbnails** tab regardless of account.
