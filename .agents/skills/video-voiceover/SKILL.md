---
name: video-voiceover
description: Write timeline-synced Taglish (default), Filipino, or English voiceover scripts from final-video-analysis.json, synthesize speech via Cartesia Sonic-3.6 (generate_voiceover.py) with per-beat caching and zero-cutoff safeguards, burn minimalist soft-shadow lowercase Inter Medium word-by-word subtitles, and mux -14 LUFS audio cleanly into Normal (20–45s) product videos for Account 1 (Armando) and Account 3 (Mary Jane).
---

# Video Voiceover Creation & Integration (`voiceover-agent`)

This skill belongs to the dedicated `voiceover-agent`.

## 1. Locked-In Account & Duration Scope

| Duration Tier | Account 1 (Armando) | Account 2 (Jayson) | Account 3 (Mary Jane) |
| :--- | :--- | :--- | :--- |
| **Short (10–15s)** | Quick visual showcase *(no VO)* | Quick visual showcase *(no VO)* | Quick visual showcase *(no VO)* |
| **Normal (20–45s)** | **Male VO + minimalist word subtitles** | Fast/velocity visual *(no VO)* | **Female VO + minimalist word subtitles** |
| **Long (45s+)** | Detailed visual showcase *(no VO)* | Fast/velocity visual *(no VO)* | Detailed visual showcase *(no VO)* |

- **Locked-in Cartesia `sonic-3.6` (`tl`) Presets** (built into `generate_voiceover.py` — overridable via CLI or `.env`):
  - **Account 1 — Armando:** `voice_id = 91e72442-c0fc-46a9-b949-4ac132b6f0eb`, `emotion = excited`, `speed = 1.5`, `volume = 1.0`, calibrated rate `~16.0 chars/sec`.
  - **Account 3 — Mary Jane:** **Sanya** (`voice_id = 432fc642-6a83-4975-b77a-c605903b5ba6`), `emotion = calm`, `speed = 1.0`, `volume = 1.0`, calibrated rate `~13.3 chars/sec`.
- **Required inputs:**
  - Rendered Normal-tier MP4 (`20–45s`) and its `final-video-analysis.json` (or `edit_plan.json` + `scene-analysis.json`).
  - `CARTESIA_API_KEY` in environment or `.env` (NEVER print tokens or secrets; if missing in a remote chat, prompt securely via `<credential-card>` or Project Settings → Environment).
- **Commercial licensing note:** Cartesia's Free tier (`20,000` credits/month) is for testing/evaluation only; commercial TikTok Shop monetization requires Cartesia Pro (`$5/month`, `100,000` credits/month).

## 2. Script Writing Rules (Natural, Grounded Taglish)

1. **Persona voices:**
   - **Account 1 (Armando):** Chill, practical, everyday Pinoy buddy tone — energetic (`excited`, `1.5x`) without sounding like a cheesy radio announcer.
   - **Account 3 (Mary Jane):** Warm, relatable, conversational Pinay tone (`calm`, `1.0x`) — fresh phrasing (never recycle cliché fillers like `"hihi"`).
   - **Strict content guards:** No emojis, **no "yellow basket" / cart CTAs** (accounts do not have TikTok Shop yellow basket yet — skip basket/cart CTAs unless explicitly requested), no em-dashes `—`, and **zero unverified claims** (only mention benefits visibly proven on screen).
   - **Organic, context-aware closing line (no canned list):** When analyzing the video and writing the script, end the final beat with a **short, natural closing nudge (`~3–6 words`)** written fresh from the **product, use case/intent, video mood, and account persona** (never pick from a fixed/recycled template list, and keep zero yellow basket/cart mentions — always budgeted inside `video_duration - 1.5s` so it finishes cleanly before the video ends).
2. **Calibrated Per-Beat Budget (Zero-Cutoff Prevention — `0` Credits):**
   - Always aim for the final beat to finish at **`video_duration - 1.5s`** so speech + captions ALWAYS end cleanly before the video finishes:
     - **Armando (`excited`, `1.5x`):** `~16.0 chars/sec` (~`2.3–2.4 words/sec`)
     - **Mary Jane (`calm`, `1.0x`):** `~13.3 chars/sec` (~`2.0–2.1 words/sec`)
   - Use natural commas and periods so Cartesia pauses and inflects naturally (the subtitle sanitizer strips punctuation automatically for on-screen display).
3. **Zero-Spacer Minimalist Word-by-Word Subtitles (`--burn-subtitles --srt-out ...`):**
   - Uses Cartesia `POST /tts/sse` (`add_timestamps: true`, **$0 extra credits**) for exact per-word timings.
   - Bridges consecutive words with **zero blank gaps/spacers** during active speech (`<= 1.0s` pause), and **automatically removes the subtitle after `1.0s` without voice** during longer silent pauses until the next spoken word begins.
   - Normalizes every word to **all lowercase** with **special characters stripped** (commas, periods, `!`, `?`, quotes removed — **except hyphens inside words** like `pang-araw-araw` or `d-ring`).
   - Burns razor-sharp minimalist **`Inter Medium`** white text over a **2-layer soft diffused dark drop shadow** (no letter border, no solid rectangle box fill) in the TikTok lower-middle safe zone (`<stem>_VO_SUB.mp4`).
4. **Natural Taglish Pronunciation (`0` extra credits):**
   - **Auto Taglish prefix smoothing (default ON):** `generate_voiceover.py` automatically joins Tagalog-prefix + English-root hyphens (e.g. `ka-clean` → `kaclean`, `mag-refill` → `magrefill`, `naka-bubble` → `nakabubble`) in the text sent to Cartesia so there's zero awkward pause, while automatically restoring the original hyphenated spelling (`ka-clean`, `mag-refill`) in the burned subtitles (preserving reduplications like `araw-araw`, multi-hyphen words like `pang-araw-araw`, and English compounds like `flip-up` / `d-ring`).
   - **Optional Cartesia Pronunciation Dictionary:** Pass `--pronunciation-dict-id <id>` (or set `CARTESIA_PRONUNCIATION_DICT_ID` in `.env`) to apply a custom Cartesia dictionary for recurring brand names or acronyms.

## 3. Zero-Extra-Cost Workflow (Dry-Run + Beat Cache + Synced Rescue)

1. **Always dry-run first (`0` credits)** to verify every individual beat's projected window and confirm `fits_comfortably: true` before calling Cartesia:
   ```bash
   python generate_voiceover.py \
     --account 1 \
     --video "output/<product>/01_Armando_Slow_V1.mp4" \
     --segments-json "temp/<run>_armando_vo.json" \
     --burn-subtitles \
     --dry-run
   ```
   *(If `overflow_beats` is non-empty or `fits_comfortably` is `false`, tighten the flagged beats BEFORE calling Cartesia.)*
2. **Synthesize with per-beat caching & zero-cutoff rescue:**
   ```bash
   python generate_voiceover.py \
     --account 1 \
     --video "output/<product>/01_Armando_Slow_V1.mp4" \
     --segments-json "temp/<run>_armando_vo.json" \
     --burn-subtitles \
     --srt-out "temp/<run>_armando_words.srt" \
     --meta-out "temp/<run>_armando_vo_meta.json"
   ```
   - **Per-beat cache (`temp/cartesia_cache`):** Unchanged beats reuse their cached WAV + word timestamps (`0` credits); rewriting 1 beat only pays for that 1 beat.
   - **Zero-cutoff rescue (`0` credits):** If the final beat still lands past `video_duration - 0.55s`, `build_timeline_audio_mix` gently pulls gaps (`<= 0.35s`) and applies a tiny synced `atempo` (`<= 1.06x`), scaling all word subtitle timestamps in lockstep so voice + captions never cut off.
   - Writes **`<stem>_VO_SUB.mp4`** alongside the original clean render (preserving the muted version unless `--overwrite` is explicitly requested).

## 4. Verification & Delivery

1. Confirm from the JSON output that `"truncated_risk"` is `false`, `"speech_end_sec" <= video_duration_sec - 0.5`, and `"rescue_atempo_applied" <= 1.06`.
2. Upload the `_VO_SUB.mp4` preview to Google Drive and share the clickable preview link, spoken script, and Cartesia credits spent (including `cached_beats`).
