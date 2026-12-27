---
name: facebook-reels-upload
description: Upload rendered vertical product videos to Facebook Pages as Reels DRAFTS (default), SCHEDULED, or PUBLISHED via the Meta Graph API (facebook_upload.py), attaching persona-matched captions and hashtags. Only run when the user explicitly asks to upload to Facebook.
---

# Facebook Page Reels Upload (`social-media-agent`)

This skill belongs to the dedicated `social-media-agent` alongside `tiktok-draft-upload`.

## 1. Strict Gate & Safety Rules

1. **Explicit trigger only:** Run ONLY when the user explicitly asks to upload video(s) to Facebook.
2. **Default to `DRAFT`:** Always upload with `--state DRAFT` (appears in Meta Business Suite under Drafts) unless the user explicitly asks to `--state SCHEDULED` (with `--scheduled-time`) or `--state PUBLISHED`.
3. **Facebook Pages only:** Meta's Graph API supports **Facebook Pages** (not personal profiles or Groups). Map the 3 Pages to account slots `1` (Armando), `2` (Jayson), and `3` (Mary Jane) via `FB_PAGE_ID_1..3` + `FB_PAGE_TOKEN_1..3`.
4. **Never print secrets or delete `.env`:** Never read, print, or log `FB_PAGE_TOKEN_*`, `FB_USER_TOKEN`, or `FB_APP_SECRET`.

## 2. One-Time Token Setup (`--sync-pages`)

When `FB_USER_TOKEN` (from Graph API Explorer with `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`), `FB_APP_ID`, and `FB_APP_SECRET` are set in Project Settings → Environment or `.env`:
```bash
python facebook_upload.py --sync-pages
```
- Automatically exchanges the short-lived token for a long-lived user token, fetches `/me/accounts`, and saves **never-expiring Page Access Tokens** (`FB_PAGE_ID_1..3`, `FB_PAGE_TOKEN_1..3`, `FB_PAGE_NAME_1..3`) into `.env`.
- Always check `python facebook_upload.py --list-accounts` to verify which slot (`1`, `2`, `3`) maps to Armando, Jayson, and Mary Jane before uploading!

## 3. Uploading Reels with Captions

Because Facebook Reels natively accept captions + hashtags on upload, pass the persona-matched caption from `marketing-agent` directly via `--description`:
```bash
python facebook_upload.py \
  "output/<product>_9styles/01_Armando_Slow_V1_VO_SUB.mp4" \
  --account 1 \
  --state DRAFT \
  --description "<short relatable caption + up to 5 lowercase hashtags>"
```
- **Limits:** `9:16` MP4 (`1080×1920`, `3–90s`, `30fps`), up to **30 API-published Reels per Page per 24h**.
- Report each `video_id`, `page_name`, `video_state`, and processing `status` back to the user cleanly.
