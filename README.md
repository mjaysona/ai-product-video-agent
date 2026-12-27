# AI Product Video Editing Agent

Analyze raw product footage with the Gemini API, trim setup/fails/repetitions into a multi-account suite of **9 muted 9:16 vertical product videos (`1080x1920`, exact `30 fps` CFR H.264/AAC)** ready for TikTok music overlay, optionally generate **9 matching `9:16` bokeh thumbnails**, and upload finished videos directly to TikTok as drafts with short, relatable one-liner captions.

---

## Fork & Setup Guide

Follow these steps after forking or cloning the repository:

### 1. Prerequisites & Dependencies
- Python `3.10+`
- FFmpeg / FFprobe on `PATH` (or `imageio-ffmpeg`, installed via `requirements.txt`)
- Antigravity with access to this workspace

Install Python dependencies:
```bash
python -m pip install -r requirements.txt
```

### 2. Create Your `.env` File
Copy `.env.example` to `.env` (`.env` is gitignored — never commit API keys or tokens, and **never delete `.env`** once TikTok tokens/expiry timestamps are saved):
```bash
cp .env.example .env
```

Set your **Gemini API key** in `.env`:
```env
GEMINI_API_KEY=your_google_ai_studio_api_key
```
> Running `video_analysis.py` uploads source videos to Google's Gemini Files API and may incur API usage/charges. Use only footage you are authorized to upload.

### 3. (Optional) Configure TikTok Draft Upload for Your Fork
Skip this section if you only want local video editing/rendering. To upload drafts to your own TikTok account(s):

1. **Enable Live GitHub Pages for Terms, Privacy Policy & Redirect URI:**
   - In your forked GitHub repository, go to **Settings → Pages**, set **Source** to **Deploy from a branch**, select the `main` branch and `/docs` folder (`docs/index.html`, `docs/terms.html`, `docs/privacy.html`, `docs/.nojekyll`), and click **Save**.
   - Wait until GitHub Pages finishes deploying so your site is **live** at `https://<your-github-username>.github.io/<your-repo-name>/` — you will use this live GitHub Pages URL as your TikTok Sandbox **Redirect URI** and **URL property**.
2. **Create a TikTok Developer App & Sandbox:**
   - In [TikTok for Developers](https://developers.tiktok.com/), create an app with **Login Kit** (`user.info.basic`) and **Content Posting API** (`video.upload`).
   - Create a **Sandbox** inside your app (Sandbox is used for testing and personal draft uploads without needing Production App Review).
   - In the **Sandbox** settings, set your **Redirect URI** and **URL properties** to your GitHub Pages URL.
   - Download TikTok's URL verification `.txt` file, replace `docs/tiktok*.txt` in your fork with your own verification file, commit, and push so GitHub Pages serves it.
   - Add your TikTok account(s) under **Sandbox → Target Users** (up to 10 accounts).
3. **Add Sandbox Client Credentials to `.env`:**
   Use the `client_key` and `client_secret` from your **Sandbox** (not the Production keys):
   ```env
   TIKTOK_CLIENT_KEY=your_sandbox_client_key
   TIKTOK_CLIENT_SECRET=your_sandbox_client_secret
   ```
4. **Authorize Each Account & Exchange the Code:**
   - Open TikTok's OAuth authorize URL (replacing `YOUR_CLIENT_KEY` and `redirect_uri` with your own Sandbox client key and live GitHub Pages URL):
     ```text
     https://www.tiktok.com/v2/auth/authorize/?client_key=YOUR_CLIENT_KEY&scope=user.info.basic,video.upload&response_type=code&redirect_uri=https://<your-username>.github.io/<your-repo>/&state=auth
     ```
   - Click **Continue** to authorize the app, then copy the `code=` query parameter from the redirect URL and exchange it into `.env` (saves `TIKTOK_ACCESS_TOKEN_1`, `TIKTOK_REFRESH_TOKEN_1`, `TIKTOK_TOKEN_EXPIRES_AT_1`, and `TIKTOK_DISPLAY_NAME_1`):
     ```bash
     python tiktok_upload.py --exchange-code --code "YOUR_AUTH_CODE" --redirect-uri "https://<your-username>.github.io/<your-repo>/" --account 1
     ```
   - Repeat with `--account 2`, `--account 3` (etc.) for additional accounts, or update `DEFAULT_REDIRECT_URI` in [tiktok_upload.py](./tiktok_upload.py).
   - Verify configured accounts:
     ```bash
     python tiktok_upload.py --list-accounts
     ```

---

## 9-Style Muted Account Preset Matrix

By default, the agent generates **3 distinct muted videos per account (9 total)** with **varied `1–3` clip opening hooks (`2` ideal, `1` min, `3` max — never ugly/partial/poorly-lit/uncentered shots, never box/plastic/unwrapping)**, **fast `1.5x` mid-entry product actions (starting after the product is already in frame — zero empty lead-in frames)**, **same-angle multi-item rapid match-cut sequences** (2+ takes of the same action/angle with different items cut instantaneously on action completion at account-aware speeds: `1.0x` Slow, `1.4x` Normal, `1.5x` Fast, verified via `$0` `0.1s` contact sheets), **strictly `speed >= 1.0x`**, **100% muted stereo AAC output** (ready for adding TikTok songs in-app), **no clip cap**, and **zero forbidden transitions** (`dissolve`, `pixelize`, `slide*`, `smooth*`):

| Account & Pacing | Preset (`--style`) | Label | Key Behavior |
|---|---|---|---|
| **Account 1 — Slow** *(for slow/chill TikTok songs, `1.0x`; V2–V3 active `<3.0s`, `3.0s` still-only holds)* | `account1_slow_v1` | Snappy Action & Clean Showcase | `1.0x` (`1.5x` on mid-entry shots), **zero zoom**, **`0.8–1.2s` output clips ONLY** (exact actions; no-action clips use steady middle with zero shake/enter/exit), sparing `0.30s` section fades |
| | `account1_slow_v2` | Aesthetic Lifestyle Mood | `1.0x`, no box, gentle `1.00 ↔ 1.08` cosine breathing, soft `0.30s` fades |
| | `account1_slow_v3` | Close-Up Detail Study | `1.0x`, macro/detail focus, slow `1.10 → 1.00` pull-out reveals, 100% hard cuts |
| **Account 2 — Fast** *(for upbeat/high-BPM TikTok songs, `1.5x–2.4x`; 100% hard cuts)* | `account2_fast_v1` | Fast-In/Out Multi-Angle | `1.5x`, alternating `1.00 ↔ 1.14` quintic fast-in/out + settle closing |
| | `account2_fast_v2` | Zero-Box Beat-Bounce Blitz | `1.5x`, no box, peak-synced `1.00 → 1.22x` drum-beat bounce surging into every cut |
| | `account2_fast_v3` | Velocity & Boomerang Remix | Non-chronological wild cut, **at least `3–4` reverse-playback (`ramp_down_boomerang`) clips**, lighter `1.16x` bounce, quadratic `ramp_up`/`ramp_down`, `0.7–1.0s` zero-bounce `flash_clean` cuts |
| **Account 3 — Normal** *(all-rounder for any TikTok song, `1.0x`; 100% hard cuts)* | `account3_normal_v1` | Snappy Action & Clean Showcase | `1.0x`, **`0.8–1.2s` clips ONLY** (same action/steady-middle rule as Account 1 V1), selective `10%` linear zooms on static/hero shots only |
| | `account3_normal_v2` | Product-First Demo | `1.0x`, no box, selective `1.00 ↔ 1.08` cosine zooms on static/hero shots only |
| | `account3_normal_v3` | Curated Top-Angles Cut | `1.0x`, tighter cuts, selective `1.10 → 1.00` ease-out settle on static/hero shots only |

---

## Usage

1. **Provide source videos (via `input/` or Antigravity chat):**
   - Place video files inside `input/` (e.g., `input/product.mp4`) or attach/link them directly in chat.
   - Multiple videos uploaded together are analyzed individually in one `video_analysis.py` run (preserving local window caching) and combined across the edit plans.
2. **Ask the agent to generate videos:**
   - Default workflow produces a **flexible 3-duration reserve library across all 9 account styles (18–27 videos per product at \$0 extra Gemini API cost)**: **`Short` (`10–15s`)**, **`Normal`**, and **`Long`** scaled proportionally to each product's unique usable footage (`T >= 50s`: `10–15s` / `25–42s` / `50s+`; `30–49s`: `10–15s` / `~55–75%` / `~90–100%`; `< 30s`: `Short` + `Normal` only, keeping `>= 8–10s` separation with zero padding) — each duration tier opens with a **distinct hook clip** to avoid duplicate suppression (`Normal` is the default TikTok draft upload, with `Short`/`Long` ready as reserve cuts in Drive and **Creator Studio Board**) — **plus 9 matching `9:16` thumbnails (3 per account)** automatically delegated to **`graphic-designer`**.
   - **`graphic-designer`** (`product-thumbnails` skill + `generate_thumbnails.py`) **locally pre-crops raw frames cleanly around the full product (`x = 50%, y = 50%` inside TikTok's `3:4` profile-grid safe zone, ~60–72% frame width with >= 12–15% open left/right breathing margin — NEVER cramped/suffocating edge-to-edge crops or extreme zoomed-in macro / cropped-off partial shots)** and verifies with `--qa-sheet` crosshairs before calling Antigravity's built-in `generate_image` (**$0** on `GEMINI_API_KEY`). If Tier 1 hits its rolling quota, it **pauses and prompts you** with the cooldown timer before ever touching paid Tier 2 (`gemini-3.1-flash-lite-image` at `1K` with `--skip-existing`, pre-resized `<= 1024px` references, or `--batch` ~50%-off mode). Every thumbnail preserves 1:1 product scale, `85mm f/1.2` creamy bokeh, strong subject pop, spotless dust/lint cleanup (prompt + optional `$0` `--clean-dust` Pillow pass), and TikTok `display_name` persona styling (naturally feminine hands with original desk lighting for **Mary Jane**; warm-amber lighting & male hands for **Armando** / **Jayson**).
   - Post-render **TikTok marketing & draft uploads** run **`marketing-agent`** and **`social-media-agent`** in parallel: `marketing-agent` writes **1 single short, relatable Taglish sentence** matched to each account's `display_name` voice + **5 all-lowercase hashtags**, updates the pinned sidebar **`captions_board.html`** (1-click Copy, zero chat scrolling), and uploads **`Captions.txt`** into `Product Videos/<Product Name> - Outputs/` on Drive while `social-media-agent` uploads the original videos as TikTok drafts.
3. **Standalone CLI commands:**
   - Analyze footage:
     ```bash
     python video_analysis.py "input/product.mp4" --output "output/scene_screenshots/run-id/scene-analysis.json"
     ```
   - Extract a `$0` `0.1s` labeled contact sheet to pick frame-accurate timestamps for a same-angle multi-item sequence:
     ```bash
     python render_video.py --sequence-sheet "input/product.mp4" --seq-start 41.5 --seq-end 55.8 --output "temp/seq_bag_drop.jpg"
     ```
   - Render an edit plan using any of the 9 account style presets (CPU `libx264`, NVIDIA GPU `h264_nvenc`, or `--hwaccel auto`):
     ```bash
     python render_video.py "temp/plan_account1_v1.json" \
       --analysis "output/scene_screenshots/run-id/scene-analysis.json" \
       --style account1_slow_v1 \
       --audio mute \
       --hwaccel auto \
       --output "output/01_Account1_Slow_V1.mp4"
     ```
   - Generate, QA-check centering, dust-clean, photorealistically AI-upscale (`4x_NMKD-Siax_200k` + DSLR micro-texture finish at `$0` — zero plastic/waxy smoothing), or GPU-enhance 9:16 bokeh thumbnails:
     ```bash
     python generate_thumbnails.py "temp/thumbnail_spec.json" --output-dir "output/thumbnails" --skip-existing --delay 5
     python generate_thumbnails.py "temp/thumbnail_spec.json" --output-dir "output/thumbnails" --skip-existing --batch
     python generate_thumbnails.py --qa-sheet "output/thumbnails"
     python generate_thumbnails.py --clean-dust "output/thumbnails"
     python generate_thumbnails.py --upscale "output/thumbnails" --only-if-smaller
     python colab_gpu_thumbnails.py --input-dir "temp/thumb_crops" --output-dir "output/thumbnails"
     ```
   - **Google Colab GPU 1-Click Pipeline ([`colab_pipeline.ipynb`](colab_pipeline.ipynb)):** At the start of every run, the agent prompts whether to render here on the cloud VM (hands-free, best for 1–3 quick tests) or via **Google Colab GPU** (~2–3× faster for full 9-video + 9-thumbnail batches using Google AI Pro's 200 monthly CCUs). When Colab is chosen, stage plans + crops and pre-configure the notebook in one command, then open Colab (`Runtime → Change runtime type → T4 GPU` or `L4 GPU`) and click **Runtime → Run all** (ignore any harmless `"Saving failed"` notebook-log autosave banner; MP4s/thumbnails write directly to `Product Videos/<Product>/9 Styles/` and `Thumbnails/`, and `runtime.unassign()` disconnects automatically so zero idle compute units are burned):
     ```bash
     python upload_to_drive.py --stage-colab \
       --staging-root-id "<DRIVE_PRODUCT_VIDEOS_ROOT_ID>" \
       --product-name "Omega Tumbler Green" \
       --plans-dir "temp/plans" \
       --analysis-file "output/scene_screenshots/run-id/scene-analysis.json" \
       --thumb-crops-dir "temp/thumb_src_product" \
       --colab-notebook-id "<DRIVE_COLAB_NOTEBOOK_FILE_ID>"
     ```
   - Upload locally rendered videos and thumbnails into the writable Google Drive `Product Videos/` root under `<Product Name> - Outputs/` (`9 Styles/` and sibling `Thumbnails/`):
     ```bash
     python upload_to_drive.py \
       --root-folder-id "<DRIVE_PRODUCT_VIDEOS_ROOT_ID>" \
       --product-name "<Product Name>" \
       --videos-dir "output/<product>_9styles" \
       --thumbnails-dir "output/<product>_thumbnails"
     ```
   - Upload a rendered video as a TikTok draft:
     ```bash
     python tiktok_upload.py "output/01_Account1_Slow_V1.mp4" --account 1
     python tiktok_upload.py "output/final.mp4" --account all
     ```
   - Run unit tests:
     ```bash
     python -m unittest discover -s tests -v
     ```

---

## How Analysis & Caching Work

- [video_analysis.py](./video_analysis.py) analyzes each source video in **60-second windows** sampled at **2.0 fps**, tagging `1–3` strong hook candidates (`is_hook: true` / `hook_segments`), preserving all distinct camera angles and shot scales (no clip cap), and discarding clumsy setup, genuine dead air, fails, and true same-angle retakes.
- Matching window analyses are cached locally under `temp/gemini-analysis-cache/` by content hash, window bounds, model, sampling, prompt, and schema. Delete cache files if you want a completely fresh API run.
- Default render output is `1080x1920`, exact `30/1` CFR MP4 (`libx264` + muted `48 kHz` stereo `aac`), with total duration scaling naturally with the number of usable scenes.

---

## Skills & Specialist Agents

- [video-workflow](.agents/skills/video-workflow/SKILL.md): Full analysis, 9-style muted account matrix planning (diverse 2–3 clip hooks), rendering, automatic `graphic-designer` thumbnail delegation, and post-render upload workflow.
- [product-thumbnails](.agents/skills/product-thumbnails/SKILL.md) / [graphic-designer](.agents/agents/graphic-designer.md): Dedicated graphic designer agent for 9:16 scale-locked bokeh product thumbnails (3 per account, TikTok `display_name` persona lighting & hands).
- [video-scene-trimming](.agents/skills/video-scene-trimming/SKILL.md): Post-process `scene-analysis.json`, strip setup/mid-action pauses, preserve all distinct angles (no clip cap), and apply per-account duration/stillness rules.
- [video-review](.agents/skills/video-review/SKILL.md) / [video-review-agent](.agents/agents/video-review-agent.md): Independent checkpoint review (`analysis`, `planning`, `final_output`).
- [video-subtitles](.agents/skills/video-subtitles/SKILL.md) / [video-subtitle-agent](.agents/agents/video-subtitle-agent.md): Generate and burn in per-word captions (`Taglish`, `English`, `Filipino`) when explicitly requested.
- [video-voiceover](.agents/skills/video-voiceover/SKILL.md) / [voiceover-agent](.agents/agents/voiceover-agent.md): Dedicated voiceover agent (`generate_voiceover.py` via Cartesia `sonic-3.6`) that adds timeline-synced Taglish voiceovers (with organic context-aware closing lines, zero yellow basket CTAs, automatic Taglish prefix smoothing, optional `pronunciation_dict_id`, per-beat caching, and zero-cutoff rescue) + minimalist soft-shadow lowercase `Inter Medium` word-by-word subtitles (`1.0s` silence auto-clear) to **Normal (`20–45s`)** videos for **Account 1 (Armando)** and **Account 3 (Mary Jane — Sanya)** (`<stem>_VO_SUB.mp4`).
- [tiktok-marketing](.agents/skills/tiktok-marketing/SKILL.md) / [marketing-agent](.agents/agents/marketing-agent.md): Dedicated marketing agent that runs in parallel to generate single-sentence persona-matched TikTok descriptions + 5 lowercase hashtags, updates the pinned sidebar `captions_board.html` copy-board (1-click Copy, zero chat scrolling), and uploads `Captions.txt` to Google Drive.
- [tiktok-draft-upload](.agents/skills/tiktok-draft-upload/SKILL.md) / [facebook-reels-upload](.agents/skills/facebook-reels-upload/SKILL.md) / [social-media-agent](.agents/agents/social-media-agent.md): Dedicated publishing agent for uploading finished product videos as **TikTok drafts** (`tiktok_upload.py`) and/or **Facebook Page Reels drafts** (`facebook_upload.py`, with attached captions & optional scheduling).
