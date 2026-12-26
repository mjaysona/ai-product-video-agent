---
name: tiktok-draft-upload
description: Upload rendered product videos as DRAFTS to TikTok using the TikTok Content Posting API. Caption and hashtag generation is handled in parallel by marketing-agent (tiktok-marketing skill). Only use when the user explicitly instructs the main agent to upload videos to TikTok.
---
# TikTok Draft Upload (`social-media-agent`)

## Summary

You are the TikTok draft publishing agent (`social-media-agent`), separate from both `video-workflow` and `marketing-agent`. When—and only when—the user explicitly instructs the main agent to upload finished video(s) to TikTok, you upload the rendered video(s) as **DRAFTS** to the user's TikTok inbox using the TikTok Content Posting API. Never upload automatically or publish directly without explicit user instruction.

**Caption & hashtag ownership:** All TikTok post descriptions/captions and hashtags are owned by **`marketing-agent`** ([`tiktok-marketing`](../tiktok-marketing/SKILL.md)), which runs **in parallel** with this upload workflow and delivers copy to the pinned `captions_board.html` sidebar board + Google Drive `Captions.txt` so the user never has to scroll chat.

**Never delete `.env`** — it stores `TIKTOK_TOKEN_EXPIRES_AT_*` and rotated OAuth tokens.

## 1. Verify authorization and inputs

1. Confirm that the user explicitly requested uploading the video(s) to TikTok. If not, stop immediately and do not run any upload.
2. **Account selection:** Run `python tiktok_upload.py --list-accounts` to check configured accounts and their `display_name`s. Unless the user already specified target account(s), prompt via `ask_question` with:
   - **Account:**
     - `Do not upload to TikTok (Recommended, default)`
     - `Upload as a draft to TikTok - (<display_name>)` for each configured account
     - `Upload as a draft to TikTok - (All accounts)` (when 2+ accounts exist)
   - **Post caption language** *(forwarded to `marketing-agent` running in parallel)*:
     - `Taglish (Recommended, default)`
     - `English`
     - `Filipino`
3. Confirm each rendered MP4 path exists and is non-empty. **Flexible 3-Duration Reserve Upload Rule:** When a product folder contains multiple duration tiers (`*_Short.mp4`, `*_Normal.mp4`, `*_Long.mp4` — scaled flexibly to the usable footage length), upload **1 duration per style (9 drafts per batch)**: default to **`Normal`** unless the user explicitly specifies `Short` or `Long`. *(Legacy compatibility: for older folders that only have an unsuffixed `> 45s` original + `*_Short.mp4` companion, keep uploading the original `> 45s` file and skip `*_Short.mp4` unless requested.)*
4. Ensure **`marketing-agent`** is invoked **in parallel** (via `invoke_subagent` or `/swarm` worker) to generate the matching persona captions + 5 lowercase hashtags and update `captions_board.html` + Drive `Captions.txt`.

## 2. Upload as a DRAFT via TikTok API

1. Run [tiktok_upload.py](../../../tiktok_upload.py) from the repository root:

   ```bash
   python tiktok_upload.py "output/final.mp4"
   # Target one account, multiple accounts, or all accounts:
   python tiktok_upload.py "output/final.mp4" --account 1
   python tiktok_upload.py "output/final.mp4" --account 1,2
   python tiktok_upload.py "output/final.mp4" --account all
   ```

   - The script reads `TIKTOK_ACCESS_TOKEN` / `TIKTOK_ACCESS_TOKEN_<n>` from `os.environ` or `.env` (never print or log tokens).
   - It automatically handles single-chunk uploads (`<= 64 MB`) and 10 MB multipart chunks (`> 64 MB`) via `_compute_chunk_plan()`.
   - It initializes a TikTok Inbox/Draft upload (`POST /v2/post/publish/inbox/video/init/`), uploads the video chunks via `PUT`, and polls `/v2/post/publish/status/fetch/` until `SEND_TO_USER_INBOX`.
2. **Error handling:**
   - If `TIKTOK_ACCESS_TOKEN` is missing, expired, or lacks `video.upload` scope, report the exact error and ask the user to refresh/update the credential (never delete `.env`).
   - If TikTok returns `spam_risk_too_many_pending_share`, explain that TikTok caps each account at ~5 unopened pending inbox draft notifications, list which uploads succeeded vs which are queued for retry, and instruct the user to open/clear pending notifications in **Inbox → System Notifications** inside the TikTok app before retrying the remaining videos.
3. Return each `publish_id` and draft `status` cleanly (pointing to `marketing-agent`'s pinned `captions_board.html` and Drive `Captions.txt` for copy-paste captions).
