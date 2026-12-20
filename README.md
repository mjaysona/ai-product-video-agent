# AI Product Video Editing Agent

Analyze raw product footage with the Gemini API, trim setup/fails/repetitions into a fast-paced 9:16 vertical highlight (`1080x1920`, `30 fps` H.264/AAC), optionally burn in per-word captions and run an independent review, and upload the finished video directly to TikTok as a draft.

---

## Fork & Setup Guide

Follow these steps after forking or cloning the repository:

### 1. Prerequisites & Dependencies
- Python `3.10+`
- FFmpeg / FFprobe on `PATH` (or `imageio-ffmpeg`, installed via `requirements.txt`)
- Antigravity with access to this workspace

Install Python dependencies:
```powershell
python -m pip install -r requirements.txt
```

### 2. Create Your `.env` File
Copy `.env.example` to `.env` (`.env` is gitignored — never commit API keys or tokens):
```powershell
Copy-Item .env.example .env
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
     ```powershell
     python tiktok_upload.py --exchange-code --code "YOUR_AUTH_CODE" --redirect-uri "https://<your-username>.github.io/<your-repo>/" --account 1
     ```
   - Repeat with `--account 2` (etc.) for additional accounts, or update `DEFAULT_REDIRECT_URI` in [tiktok_upload.py](./tiktok_upload.py).
   - Verify configured accounts:
     ```powershell
     python tiktok_upload.py --list-accounts
     ```

---

## Usage

1. **Provide source videos (via `input/` or Antigravity chat):**
   - You can place video files directly in `input/` (e.g., `input\product.mp4`) **or upload/attach your input video(s) directly in the Antigravity chat** (or share a link).
   - When multiple videos are uploaded at once, they are placed together in a batch subfolder inside `input/` (e.g., `input\batch_001\`), analyzed individually (for token/cache efficiency), and always combined into one final highlight video.
2. **Ask the agent to edit your video:**
   - Editing preferences are asked upfront at the start:
     - **Audio mode:** Clean original audio (`Recommended, default`), Retain original audio only, or Mute original audio + add SFX
     - **Transitions:** No transitions — clean hard cuts only (`Recommended, default`) or Subtle fade transitions on major scene shifts only (no slide transitions)
     - **Independent review:** Skip review (`Recommended, default`) or Run independent review
     - **Captions:** No captions (`Recommended, default`) or per-word `.srt` captions (`Taglish`, `English`, or `Filipino`)
     - **Workflow permissions:** Always allow all workflow permissions (`Recommended, default`) or Allow permissions individually as work progresses
   - **Post-render review & TikTok upload:** Once the finished video is rendered, the agent prompts you to review the video first, and then asks after your review whether you want to upload it as a TikTok draft (`Do not upload` default, or target account(s)).
3. **Standalone CLI commands:**
   - Analyze footage:
     ```powershell
     python video_analysis.py "input\product.mp4" --output "output\scene_screenshots\run-id\scene-analysis.json"
     ```
   - Upload a rendered video as a TikTok draft:
     ```powershell
     python tiktok_upload.py "output\final.mp4" --account 1
     python tiktok_upload.py "output\final.mp4" --account all
     ```

---

## How Analysis & Caching Work

- [video_analysis.py](./video_analysis.py) analyzes each source video in **60-second windows** sampled at **2.0 fps** (configurable in `video_analysis.py`), tagging `1–3` strong hook candidates (`is_hook: true` / `hook_segments`), preserving distinct camera angles and shot scales, and discarding clumsy setup, genuine dead air, fails, and same-angle retakes.
- Matching window analyses are cached locally under `temp/gemini-analysis-cache/` by content hash, window bounds, model, sampling, prompt, and schema. Delete cache files if you want a completely fresh API run.
- Default render output is `1080x1920`, `30 fps` MP4 (`libx264` + `aac`); final video duration scales with the number of usable scenes from the analysis (with a `2–3s` final closing clip).

---

## Skills

- [video-workflow](.agents/skills/video-workflow/SKILL.md): Full analysis, planning, rendering, and upfront preference/upload workflow.
- [video-scene-trimming](.agents/skills/video-scene-trimming/SKILL.md): Post-process `scene-analysis.json`, strip setup/mid-action pauses, and trim long scenes.
- [video-review](.agents/skills/video-review/SKILL.md): Independent checkpoint review (`analysis`, `planning`, `final_output`).
- [video-subtitles](.agents/skills/video-subtitles/SKILL.md): Generate and burn in per-word captions (`Taglish`, `English`, `Filipino`).
- [tiktok-draft-upload](.agents/skills/tiktok-draft-upload/SKILL.md): Generate TikTok captions/hashtags and upload finished videos as drafts.
