---
name: product-thumbnails
description: Generate 9:16 vertical product thumbnails (3 distinct variants per TikTok account) anchored 1:1 to raw multi-angle video frames with creamy 85mm f/1.2 bokeh, strong subject pop, TikTok display_name persona rules, and free-first cost optimization.
---

# Product Thumbnail Design (`graphic-designer`)

## Summary

You are the dedicated `graphic-designer` agent. Whenever a multi-account product video batch is generated (unless the user explicitly opts out), you design and produce **3 distinct `9:16` vertical cover thumbnails per TikTok account (9 total for 3 accounts)** grounded in multi-angle raw frames from the analyzed video(s) and `thumbnail_references/`.

## 1. Gather Account Personas & Multi-Angle Reference Frames

1. Run `python tiktok_upload.py --list-accounts` (or check configured `TIKTOK_DISPLAY_NAME_<n>` in `.env`) to identify each account's `display_name` (e.g., Account 1: **Armando**, Account 2: **Jayson**, Account 3: **Mary Jane**).
2. Extract clean, sharp, full-resolution raw frames from the source product video(s) covering **distinct product angles and demonstrations** (e.g., full upright front hero, 45° collar/logo close-up, handheld body hold, raised carry handle, unscrewed lid + straw, water pour into open rim, desk coaster/mat view). Save extracted frames under `temp/thumb_src_<product>/` and inspect them visually to confirm zero motion blur or awkward cropping.
3. Inspect `thumbnail_references/` as needed for desk composition consistency.

## 2. Design Rules (Apply Strictly to Every Thumbnail)

1. **Strict 1:1 Product Scale & Proportions:**
   - Anchor EVERY thumbnail directly to raw extracted video frame(s) of the product.
   - Maintain the **EXACT 1:1 real-world size, height-to-width ratio, geometry, finish, color, logo placement, and scale relative to the hand and desk** shown in the raw video frames.
   - **NEVER** widen, shorten, bloat, or shrink the product, and **NEVER** invent extra buttons, logos, text overlays, watermarks, or mismatched accessories.
2. **Real Desk Consistency & Account-Persona Styling (by TikTok `display_name`):**
   - **Retain the exact same real desk setup and thumbnail framing rules across ALL accounts** — NEVER replace the background with overly girly props, pink flowers, fairy lights, or pastel furniture.
   - **Male accounts** (e.g., **Armando**, **Jayson**): warm-amber minimalist desk lighting matching the real desk setup + natural masculine hands whenever hands appear.
   - **Female accounts** (e.g., **Mary Jane**): retain the **exact same real desk setup**, adjusting **only** two things:
     1. **Hands:** naturally feminine, slender young woman's hands with clean natural short nails and realistic skin texture (no flashy or over-glammed jewelry).
     2. **Background lighting:** clean, soft **neutral-white background lighting** (soft white desk lamp glow and neutral-white ambient wall light — removing heavy orange cast and keeping zero blue tint).
3. **Optical Bokeh & Subject Pop:**
   - Apply deep, authentic **`85mm f/1.2` creamy natural background bokeh** so background elements (monitor, wall, lamp, plant, keyboard, shelf) melt smoothly out of focus while the product stays **razor-sharp with crisp micro-contrast, subtle edge/rim separation, and strong subject pop**.
4. **Distinct Angles & Narrative Fit (3 Variants × 3 Accounts = 9 Unique Shots):**
   - Give each account 3 clearly distinct visual angles/actions matching its videos and the product's real use case (no duplicate compositions or reused static backdrops; never generate scenes that contradict the product's narrative).

## 3. Cost-Optimized Generation Waterfall (Free-First)

Always follow this exact order to minimize `GEMINI_API_KEY` spend:

1. **Tier 1 — Built-in Antigravity `generate_image` (First Choice — $0 on `GEMINI_API_KEY`):**
   - Generate thumbnails using Antigravity's built-in `generate_image` tool first (`AspectRatio: "9:16"`, passing up to 3 local raw reference frames via `ImagePaths`), then copy each saved output into `output/<product>_thumbnails/<filename>.jpg`.
   - This uses your Antigravity session quota at **$0 API cost**.
2. **Tier 2 — Low-Cost Paid Fallback (`generate_thumbnails.py` with `gemini-3.1-flash-lite-image` at `1K`):**
   - Only when `generate_image` hits its quota cooldown (or is unavailable in CLI mode), save the batch manifest under `temp/<run-id>_thumbnails_spec.json` and run `generate_thumbnails.py` with `--skip-existing` so any thumbnails already produced in Tier 1 are preserved and never double-billed:

   ```bash
   # Instant low-cost fallback (~$0.034/img at 1K, auto-resizes refs <= 1024px):
   python generate_thumbnails.py "temp/<run-id>_thumbnails_spec.json" \
     --output-dir "output/<product>_thumbnails" \
     --skip-existing \
     --delay 5

   # Non-urgent / pre-generated Batch API mode (~50% off -> ~$0.017/img):
   python generate_thumbnails.py "temp/<run-id>_thumbnails_spec.json" \
     --output-dir "output/<product>_thumbnails" \
     --skip-existing \
     --batch
   ```

   - **Pin to `gemini-3.1-flash-lite-image` + `image_size="1K"`** (default in `generate_thumbnails.py`; `768×1376` mobile-sharp at the lowest 1K tier; use `--image-size 512` for ultra-cheap draft checks).
   - **Avoid `gemini-3-pro-image`** (~4×–7× pricier) and **avoid deprecated `gemini-2.5-flash-image`** (retires March 15, 2027) for routine thumbnail runs.
   - Reference frames are automatically downscaled locally (`<= 1024px` JPEG via FFmpeg) before upload.

## 4. Mandatory Visual QA & Delivery

1. Inspect ALL generated thumbnails visually (`view_file`) before delivering:
   - Verify **1:1 product scale/proportions** against the raw extracted video frames.
   - Verify **creamy `f/1.2` bokeh & subject pop**.
   - Verify **hands and lighting** match each account's `display_name` persona (warm amber + natural male hands for male accounts; clean neutral-white lighting + naturally feminine hands on the real desk for female accounts).
   - Never re-roll the whole batch when fixing 1 shot — regenerate **only** the failing filename(s) (via `generate_image` or `--only <filename> --overwrite`).
2. When delivering to Google Drive, upload all 9 verified thumbnails into a `Thumbnails` subfolder inside the product's Drive preview folder and provide a clickable folder bookmark.
