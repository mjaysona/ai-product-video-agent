---
name: product-thumbnails
description: Generate 9:16 vertical product thumbnails (3 distinct variants per TikTok account) anchored 1:1 to raw multi-angle video frames with creamy 85mm f/1.2 bokeh, strong subject pop, and TikTok display_name persona rules.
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
   - Give each account 3 clearly distinct visual angles/actions matching its videos and the product's real use case (no duplicate compositions within the same account; never generate scenes that contradict the product's narrative).

## 3. Generate, Visually Inspect & Deliver

1. Save a thumbnail batch spec JSON under `temp/<run-id>_thumbnails_spec.json` and run `generate_thumbnails.py` (default model: `gemini-3.1-flash-image`, aspect ratio: `9:16`):

   ```bash
   python generate_thumbnails.py "temp/<run-id>_thumbnails_spec.json" \
     --output-dir "output/<product>_thumbnails" \
     --delay 5 \
     --overwrite
   ```

   - Use `--delay 5` (default in `generate_thumbnails.py`) and built-in `429` retry backoff so multi-image batches never trip burst spend-cap rate limits.
2. **Mandatory Visual QA:** Inspect ALL generated thumbnails visually (`view_file`) before delivering:
   - Verify **1:1 product scale/proportions** against the raw extracted video frames.
   - Verify **creamy `f/1.2` bokeh & subject pop**.
   - Verify **hands and lighting** match each account's `display_name` persona (warm amber + natural male hands for male accounts; clean neutral-white lighting + naturally feminine hands on the real desk for female accounts).
   - Regenerate any variant that drifts in size, narrative, hand appearance, or lighting color (`--only <filename> --overwrite`).
3. When delivering to Google Drive, upload all 9 verified thumbnails into a `Thumbnails` subfolder inside the product's Drive preview folder and provide a clickable folder bookmark.
