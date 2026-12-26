---
name: product-thumbnails
description: Generate 9:16 vertical product thumbnails (3 distinct variants per TikTok account) anchored 1:1 to raw multi-angle video frames with creamy 85mm f/1.2 bokeh, strong subject pop, TikTok display_name persona rules, and free-first cost optimization.
---

# Product Thumbnail Design (`graphic-designer`)

## Summary

You are the dedicated `graphic-designer` agent. Whenever a multi-account product video batch is generated (unless the user explicitly opts out), you design and produce **3 distinct `9:16` vertical cover thumbnails per TikTok account (9 total for 3 accounts)** grounded in multi-angle raw frames from the analyzed video(s) and `thumbnail_references/`.

## 1. Gather Account Personas & Multi-Angle Reference Frames

1. Run `python tiktok_upload.py --list-accounts` (or check configured `TIKTOK_DISPLAY_NAME_<n>` in `.env`) to identify each account's `display_name` (e.g., Account 1: **Armando**, Account 2: **Jayson**, Account 3: **Mary Jane**).
2. Extract clean, sharp, full-resolution raw frames from the source product video(s) covering **distinct full-product angles and demonstrations** (e.g., front hero, 3/4 angled profile, handheld hold, lifestyle wear/use, desk mat/shelf showcase). **NEVER select extreme macro or ultra-zoomed partial shots** where the product's edges are cropped off (e.g., showing only a zipper, snap button, corner, rim, or ~1/3 of the product). Save extracted frames under `temp/thumb_src_<product>/`.
3. **Mandatory Full-Product, Dead-Centered Pre-Crop BEFORE Generation (Solves Wide-Shot, Extreme-Macro & Off-Center Drift):**
   - Never pass uncropped, distant wide shots, extreme cropped-in macros, or off-center raw frames directly into `generate_image` while instructing "exact same position" — the model will faithfully keep the product too small, cut off, or shifted off to one side.
   - Before making ANY image-generation call, **locally pre-crop every reference frame cleanly around the ENTIRE product's visual bounding box** (ignoring extended hands/arms or empty desk space) into a `9:16` vertical hero crop where:
     - **100% of the recognizable product silhouette is cleanly visible inside the frame** (never cropped off at the left/right/top/bottom edges — **ZERO extreme macro / partial-product thumbnails**).
     - The product's visual center sits **DEAD-CENTER at `(x = 50%, y = 50%)`** inside both the `9:16` canvas and **TikTok's `3:4` profile-grid center safe zone** (so nothing looks lopsided or clipped on the TikTok profile page).
     - **Generous left & right breathing space (NO cramped/suffocating crops):** The full product fills **~60–72% of the frame width** (NEVER > 76%) with **at least `12–15%` clean, open background breathing margin on BOTH the left and right sides** (plus comfortable top/bottom clearance inside `3:4`). Even when the whole product technically fits inside the frame, **NEVER allow the product's left/right edges to sit close to or kiss the frame borders** — it feels cramped and suffocating.
   - Generate a **crosshair + `3:4` TikTok grid QA contact sheet** (`python generate_thumbnails.py --qa-sheet temp/thumb_src_<product>/`) and **inspect it visually (`view_file`) FIRST** to confirm every single full product sits dead-on the cyan `(50%, 50%)` crosshair with clear `>= 12–15%` left/right breathing space inside the yellow `3:4` safe box before spending a single generation call.
4. Inspect `thumbnail_references/` as needed for desk composition consistency.

## 2. Design Rules (Apply Strictly to Every Thumbnail)

1. **Full-Product Dead-Centered Hero Framing (`x=50%, y=50%`), Breathable Margins & Strict 1:1 Scale/Proportions:**
   - Anchor EVERY thumbnail directly to its **full-product, breathable dead-centered** pre-cropped raw frame(s) so the **entire recognizable product** sits dead-center (`x = 50%, y = 50%`) inside both `9:16` and TikTok's `3:4` profile-grid crop, filling **~60–72% of the frame width** with **at least `12–15%` open breathing margin on BOTH left and right edges** (and comfortable top/bottom margin).
   - **NEVER generate cramped/suffocating edge-to-edge crops** (where the product nearly touches the left and right edges with little/no horizontal background space) and **NEVER generate extreme zoomed-in macro or cropped-off partial product thumbnails** (no shots where only a zipper, corner, rim, or partial side of the product is shown).
   - Never instruct the model to preserve an off-center raw position; explicitly require dead-center placement with generous left/right background space while maintaining the **EXACT 1:1 real-world geometry, height-to-width ratio, finish, color, logo placement, and scale relative to the hand and desk**.
   - **NEVER** widen, shorten, bloat, or shrink the product, and **NEVER** invent extra buttons, logos, text overlays, watermarks, or mismatched accessories.
2. **Real Desk Consistency & Account-Persona Styling (by TikTok `display_name`):**
   - **Retain the exact same real desk setup and thumbnail framing rules across ALL accounts** — NEVER replace the background with overly girly props, pink flowers, fairy lights, or pastel furniture.
   - **Male accounts** (e.g., **Armando**, **Jayson**): warm-amber minimalist desk lighting matching the real desk setup + natural masculine hands whenever hands appear.
   - **Female accounts** (e.g., **Mary Jane**): retain the **exact same real desk setup**, adjusting **only** two things:
     1. **Hands:** naturally feminine, slender young woman's hands with clean natural short nails and realistic skin texture (no flashy or over-glammed jewelry).
     2. **Background lighting:** clean, soft **neutral-white background lighting** (soft white desk lamp glow and neutral-white ambient wall light — removing heavy orange cast and keeping zero blue tint).
3. **Optical Bokeh, Subject Pop & Spotless Dust/Lint Removal:**
   - Apply deep, authentic **`85mm f/1.2` creamy natural background bokeh** so background elements (monitor, wall, lamp, plant, keyboard, shelf) melt smoothly out of focus while the product stays **razor-sharp with crisp micro-contrast, subtle edge/rim separation, and strong subject pop**.
   - **Spotless surfaces (dust/lint removal):** Explicitly instruct `generate_image` / `generate_thumbnails.py` to remove all visible dust specks, white lint, fuzz, fingerprints, smudges, and stray hairs from the product, lenses, desk mat, laptop, and surrounding surfaces while keeping realistic matte and woven-fabric textures. If isolated dust or white lint specks remain on dark lenses, matte laptops, or desk mats after generation, run the built-in **$0 local Python/Pillow dust cleaner** (`python generate_thumbnails.py --clean-dust "output/<product>_thumbnails"`) instead of regenerating.
4. **Distinct Angles & Narrative Fit (3 Variants × 3 Accounts = 9 Unique Shots):**
   - Give each account 3 clearly distinct visual angles/actions matching its videos and the product's real use case (no duplicate compositions or reused static backdrops; never generate scenes that contradict the product's narrative).
5. **Photorealistic Free AI Upscaling (`4x_NMKD-Siax_200k` + DSLR Micro-Texture Finish — $0 Cost):**
   - Always prevent quality loss first by cropping/dead-centering the **original full-res raw video frame** *before* generation/bokeh.
   - Whenever any thumbnail is cropped, zoomed, re-centered, or generated below `1080×1920`, **NEVER rely solely on blurry Pillow Lanczos stretching** and **NEVER use waxy/over-smoothed default Real-ESRGAN**. Instead, run the built-in **$0 photorealistic AI upscaler** ([`upscale_thumbnails.py`](../../../upscale_thumbnails.py) — `4x_NMKD-Siax_200k` + natural DSLR surface micro-texture & fine luminance sensor grain, preserving real wood pores, matte aluminum, woven fabric, and 100% exact 1:1 logos):
     ```bash
     python generate_thumbnails.py --upscale "output/<product>_thumbnails" --only-if-smaller
     # Or directly:
     python upscale_thumbnails.py "output/<product>_thumbnails" --only-if-smaller
     ```
   - Runs automatically inside [`colab_gpu_thumbnails.py`](../../../colab_gpu_thumbnails.py) and [`colab_pipeline.ipynb`](../../../colab_pipeline.ipynb) (`RUN_AI_UPSCALE = True`, ~2–3s/img on Colab T4/L4 GPU; CPU fallback on VM when needed).

## 3. Cost-Optimized Generation Waterfall (Free-First + Mandatory Quota Prompt)

Always follow this exact order to minimize `GEMINI_API_KEY` spend:

1. **Tier 1 — Built-in Antigravity `generate_image` (First Choice — $0 on `GEMINI_API_KEY`):**
   - Generate thumbnails using Antigravity's built-in `generate_image` tool first (`AspectRatio: "9:16"`, passing the **full-product, breathable dead-centered pre-cropped** local reference frames via `ImagePaths`), then copy each saved output into `output/<product>_thumbnails/<filename>.jpg`.
   - This uses your Antigravity session quota at **$0 API cost**.
   - **Colab GPU Hybrid Option (Google AI Pro 200 monthly CCUs — $0 API cost, no 5h cooldown):** When the user selects **Google Colab GPU** at the start of the run, stage dead-centered reference crops with `python upload_to_drive.py --stage-colab ... --thumb-crops-dir "temp/thumb_src_<product>"` (which populates `THUMBS_CROP_FOLDER_OVERRIDE` in [`colab_pipeline.ipynb`](../../../colab_pipeline.ipynb) automatically so pre-existing Drive subfolders don't hit `drive.file` limits). Running [`colab_gpu_thumbnails.py`](../../../colab_gpu_thumbnails.py) on a Colab T4/L4 GPU applies **photorealistic `4x_NMKD-Siax_200k` + DSLR micro-texture AI upscaling + 100% pixel-exact BiRefNet foreground segmentation + creamy `f/1.2` optical bokeh + persona desk lighting + dust cleanup** at `1080×1920` in ~30–45s total, saving free Tier 1 `generate_image` quota strictly for any 1–2 generative feminine hand-swap shots (e.g., Mary Jane handheld frames).
   - If existing generated bokeh thumbnails only need a tighter zoom crop, re-centering, dust cleanup, or photorealistic upscaling back to crisp `1080×1920`, perform those **locally/on Colab at $0** (`--clean-dust` + `--upscale`) instead of burning generation quota.
2. **Mandatory User Prompt When Tier 1 Hits Quota (NEVER Auto-Fallback to Paid API):**
   - If `generate_image` fails with quota exhaustion (`RESOURCE_EXHAUSTED` / cooldown window), **STOP immediately** and save all thumbnails generated so far.
   - **Prompt the user** (using `ask_question` with clear choices, reporting the exact cooldown time and how many thumbnails remain) asking whether they want to:
     - **Wait for the Tier 1 free quota to reset** (keep completed files and resume remaining thumbnails later at $0 API cost),
     - **Switch to Tier 2 paid API (`gemini-3.1-flash-lite-image` at `1K`)** — standard (~$0.034/img) or `--batch` (~$0.017/img, 50% off), or
     - **Finish locally with Python/Pillow ($0)** if only tighter framing/polish is needed on existing images.
   - **NEVER silently invoke paid `generate_thumbnails.py` without explicit user approval.**
3. **Tier 2 — Low-Cost Paid Fallback (`generate_thumbnails.py` with `gemini-3.1-flash-lite-image` at `1K`, ONLY After User Approval):**
   - Save the batch manifest under `temp/<run-id>_thumbnails_spec.json` and run `generate_thumbnails.py` with `--skip-existing` so any thumbnails already produced in Tier 1 are preserved and never double-billed:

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

1. Inspect ALL generated thumbnails visually (`view_file`), including a centering QA sheet (`python generate_thumbnails.py --qa-sheet "output/<product>_thumbnails"`), before delivering:
   - Verify **dead-center alignment (`x = 50%, y = 50%`)** on the cyan crosshair, **clear `>= 12–15%` open left and right breathing margins** (NEVER cramped/suffocating edge-to-edge crops where the product nears the frame borders), and clean clearance inside the yellow `3:4` TikTok profile-grid box (re-center locally via Python/Pillow at $0 if any shot drifts slightly off-center, or pull back/regenerate if cramped).
   - Verify **1:1 product scale/proportions** against the raw extracted video frames.
   - Verify **creamy `f/1.2` bokeh & subject pop**.
   - Verify **hands and lighting** match each account's `display_name` persona (warm amber + natural male hands for male accounts; clean neutral-white lighting + naturally feminine hands on the real desk for female accounts).
   - Never re-roll the whole batch when fixing 1 shot — regenerate **only** the failing filename(s) (via `generate_image` or `--only <filename> --overwrite`).
2. **Google Drive Delivery Layout (`Product Videos/` Root — Option A):**
   - Upload all 9 verified thumbnails into **`Product Videos/<Product Name> - Outputs/Thumbnails/`** directly inside the writable `Product Videos/` root folder — as a **sibling** of `9 Styles/` (NEVER nested inside `9 Styles/`, and never failing on pre-existing user-created product subfolders blocked by Google Drive's `drive.file` scope).
   - Use [`upload_to_drive.py`](../../../upload_to_drive.py) so existing files are updated in-place without duplicates:
     ```bash
     python upload_to_drive.py \
       --root-folder-id "<DRIVE_PRODUCT_VIDEOS_ROOT_ID>" \
       --product-name "<Product Name>" \
       --thumbnails-dir "output/<product>_thumbnails"
     ```
   - Provide a clickable folder bookmark once uploaded.
