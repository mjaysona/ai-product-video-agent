---
name: video-voiceover
description: Write timeline-synced Taglish (default), Filipino, or English voiceover scripts from final-video-analysis.json, synthesize speech via Cartesia Sonic-3.6 (generate_voiceover.py), and mux -14 LUFS audio losslessly into rendered product videos. Currently opt-in and focused on testing Account 1 (Armando) with voiceover audio only.
---

# Video Voiceover Creation & Integration (`voiceover-agent`)

This skill belongs to the dedicated `voiceover-agent`.

## 1. Current Scope & Prerequisites

1. **Opt-in testing focus (Account 1 — Armando first):**
   - Run ONLY when the user requests voiceover (do not silently add voiceovers to muted batches while testing).
   - Produce **voiceover audio only** for now (skip on-screen captions/subtitles until the user asks to enable them later).
2. **Required inputs:**
   - Rendered video MP4 path (e.g., `output/<product>_9styles/01_Armando_Slow_V1_....mp4`) and its `final-video-analysis.json` (or `edit_plan.json` + `scene-analysis.json`).
   - `CARTESIA_API_KEY` in environment or `.env` (NEVER print tokens or secrets; if missing in a remote chat, prompt securely via `<credential-card>` instead of asking the user to paste keys in chat).
   - Account voice ID (`CARTESIA_VOICE_ID_1` for Armando, or pass `--voice-id <uuid>`). To discover available Tagalog/Taglish voices:
     ```bash
     python generate_voiceover.py --list-voices --language tl
     ```
3. **Commercial licensing note:** Cartesia's Free tier (`20,000` credits/month) is for testing/evaluation only; commercial TikTok Shop monetization requires Cartesia Pro (`$5/month`, `100,000` credits/month).

## 2. Script Writing Rules (Natural, Grounded Taglish)

1. **Persona voice (Account 1 — Armando):**
   - Calm, practical, everyday Pinoy tone — like recommending a solid find to a barkada.
   - **No corny radio-announcer hype**, no robotic translations, no emojis, **no "yellow basket" CTAs** (account does not have TikTok Shop yellow basket yet — skip basket/cart CTAs unless explicitly requested), and **zero unverified claims** (only mention benefits visibly proven in the clips — e.g., what fits inside the bag, the hidden pocket, the built-in straw, how it looks when worn).
2. **Tight pacing budget (never cut off mid-sentence):**
   - Target **~`2.4–2.6 words/sec`** of usable duration (`video_duration - 0.55s` for `0.25s` lead-in and `0.30s` clean tail):
     - `12–15s` Short video → **~26–36 words**
     - `20–25s` Normal video → **~45–60 words**
     - `30–40s` Normal/Long video → **~68–95 words**
   - Use natural commas and periods so Cartesia `sonic-3.6` pauses and inflects like a real person (never send a punctuation-free wall of text).
3. **Choose Continuous vs. Scene-Timed Mode & Optional Word-by-Word Subtitles:**
   - **Continuous narration (`--text` / `--script-file`):** Best for short `10–25s` punchy clips where one smooth conversational flow feels most human.
   - **Scene-timed beats (`--segments-json`):** Best for longer demos (`25s+`) where each spoken sentence should land right when a specific clip appears (`start_sec` aligned to `output_start_sec` in `final-video-analysis.json`).
   - **Word-by-word subtitles with zero spacers (`--burn-subtitles --srt-out ...`):** Uses Cartesia's `POST /tts/sse` (`add_timestamps: true`, **$0 extra credits**) to capture exact per-word timings, bridges consecutive words so there are **zero blank gaps/spacers** between words, normalizes every word to **all lowercase** with **special characters stripped** (commas, periods, `!`, `?`, quotes removed — **except hyphens inside words** like `pang-araw-araw`), and burns razor-sharp minimalist **`Inter Medium`** white text over a **2-layer soft diffused dark drop shadow** (no letter border, no solid rectangle box fill) in the TikTok lower-middle safe zone (`<stem>_VO_SUB.mp4`).

## 3. Dry-Run Budget Check & Synthesis

1. **Always dry-run first** (0 credits spent) to verify word count, estimated duration, and character credits:
   ```bash
   python generate_voiceover.py \
     --account 1 \
     --video "output/<product>/01_Armando_Slow_V1.mp4" \
     --segments-json "temp/<run>_armando_vo.json" \
     --dry-run
   ```
2. **Synthesize & mux losslessly (`-c:v copy`, `-14 LUFS`):**
   ```bash
   python generate_voiceover.py \
     --account 1 \
     --language tl \
     --video "output/<product>/01_Armando_Slow_V1.mp4" \
     --segments-json "temp/<run>_armando_vo.json" \
     --audio-out "temp/<run>_armando_vo.wav" \
     --meta-out "temp/<run>_armando_vo_meta.json"
   ```
   - Writes **`01_Armando_Slow_V1_VO.mp4`** alongside the original muted render (preserving the muted version for A/B comparison unless `--overwrite` is explicitly requested).

## 4. Verification & Delivery

1. Confirm from the JSON output that `"truncated_risk"` is `false` and `atempo_applied <= 1.15`. If `truncated_risk` is `true`, tighten the script by 4–8 words and re-synthesize rather than speeding speech unnaturally.
2. Upload the `_VO.mp4` test clip to Drive (or return the local/Drive preview link) along with the exact Taglish script used and Cartesia credits spent so the user can listen on a phone speaker and give feedback on voice, pacing, and tone.
