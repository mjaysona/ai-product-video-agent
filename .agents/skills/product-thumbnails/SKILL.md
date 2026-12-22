---
name: product-thumbnails
description: Generate 9:16 vertical product thumbnails (3 distinct variants per TikTok account) anchored 1:1 to raw multi-angle video frames with creamy 85mm f/1.2 bokeh, strong subject pop, TikTok display_name persona rules, and free-first cost optimization.
---

# Product Thumbnail Design (`graphic-designer`)

## Summary

You are the dedicated `graphic-designer` agent. Whenever a multi-account product video batch is generated (unless the user explicitly opts out), you design and produce **3 distinct `9:16` vertical cover thumbnails per TikTok account (9 total for 3 accounts)** grounded in multi-angle raw frames from the analyzed video(s) and `thumbnail_references/`.

## 1. Gather Account Personas & Multi-Angle Reference Frames

1. Run `python tiktok_upload.py --list-accounts` (or check configured `TIKTOK_DISPLAY_NAME_<n>` in `.env`) to identify each account's `display_name` (e.g., Account 1: **Armando**, Account 2: **Jayson**, Account 3: **Mary Jane**).
2. Extract clean, sharp, full-resolution raw frames from the source product video(s) covering **distinct product angles and demonstrations** (e.g., front hero, 45° detail close-up, handheld hold, lifestyle wear/use, desk mat/shelf showcase). Save extracted frames under `temp/thumb_src_<product>/`.
3. **Mandatory Tight Zoomed Pre-Crop BEFORE Generation (Solves Wide-Shot Drift):**
   - Never pass distant wide shots directly into `generate_image` when asking for 1:1 scale — the model will faithfully keep the product small and distant.
   - Before making ANY image-generation call, **locally pre-crop every reference frame tightly around the product** (Python/Pillow or FFmpeg) into a `9:16` vertical hero crop where the product fills **~65–80% of the frame width** (with ~10–15% clean breathing margin and enough background setup visible for bokeh).
   - Build a 3×3 contact sheet of the cropped reference frames and **inspect it visually (`view_file`) FIRST** to confirm zero clipped edges, zero motion blur, and bold mobile-readable product sizing before spending a single generation call.
4. Inspect `thumbnail_references/` as needed for desk composition consistency.

## 2. Design Rules (Apply Strictly to Every Thumbnail)

1. **Tight Product-Focused Framing & Strict 1:1 Scale/Proportions:**
   - Anchor EVERY thumbnail directly to its **tightly zoomed, pre-cropped** raw product frame(s) so the product is large, centered/hero-framed (**~65–80% of the 9:16 width**), and instantly recognizable on small mobile TikTok grids.
   - Maintain the **EXACT 1:1 real-world geometry, height-to-width ratio, finish, color, logo placement, and scale relative to the hand and desk** shown in the cropped reference frame.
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

## 3. Cost-Optimized Generation Waterfall (Free-First + Mandatory Quota Prompt)

Always follow this exact order to minimize `GEMINI_API_KEY` spend:

1. **Tier 1 — Built-in Antigravity `generate_image` (First Choice — $0 on `GEMINI_API_KEY`):**
   - Generate thumbnails using Antigravity's built-in `generate_image` tool first (`AspectRatio: "9:16"`, passing the **tightly zoomed pre-cropped** local reference frames via `ImagePaths`), then copy each saved output into `output/<product>_thumbnails/<filename>.jpg`.
   - This uses your Antigravity session quota at **$0 API cost**.
   - If existing generated bokeh thumbnails only need a tighter zoom crop or minor dust cleanup, perform that **locally with Python/Pillow at $0** instead of burning generation quota.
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

1. Inspect ALL generated thumbnails visually (`view_file`) before delivering:
   - Verify **1:1 product scale/proportions** against the raw extracted video frames.
   - Verify **creamy `f/1.2` bokeh & subject pop**.
   - Verify **hands and lighting** match each account's `display_name` persona (warm amber + natural male hands for male accounts; clean neutral-white lighting + naturally feminine hands on the real desk for female accounts).
   - Never re-roll the whole batch when fixing 1 shot — regenerate **only** the failing filename(s) (via `generate_image` or `--only <filename> --overwrite`).
2. **Google Drive Delivery Layout (Sibling `Thumbnails/` in Source Product Root):**
   - Upload all 9 verified thumbnails into a **`Thumbnails/` folder directly inside the source product's root Google Drive folder that was used** (e.g., `Omega Tumbler Gray/Thumbnails/`), as a **sibling** of the 9-videos folder — **NEVER** nested inside the 9-videos folder (`9 Styles/`).
   - Use [`upload_to_drive.py`](../../../upload_to_drive.py) so existing files are updated in-place and `gdrive` write permission on the source product folder is checked first:
     ```bash
     python upload_to_drive.py \
       --product-folder-id "<SOURCE_PRODUCT_FOLDER_ID>" \
       --thumbnails-dir "output/<product>_thumbnails"
     ```
   - If `gdrive` lacks write permission on that pre-existing subfolder (Google Drive's `drive.file` scope), stop and ask the user to grant access / attach that source product folder before uploading (or ask whether they want `--allow-fallback`). Provide a clickable folder bookmark once uploaded.
