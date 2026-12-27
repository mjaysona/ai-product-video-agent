import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock
import wave

import generate_voiceover


def _write_sine_wav(path: Path, duration_sec: float = 0.8, sample_rate: int = 44100) -> None:
    """Create a tiny valid 16-bit PCM WAV file for local mux/mix tests."""
    import math
    import struct

    n_frames = int(duration_sec * sample_rate)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        frames = bytearray()
        for i in range(n_frames):
            val = int(12000 * math.sin(2.0 * math.pi * 440.0 * i / sample_rate))
            frames.extend(struct.pack("<h", val))
        wf.writeframes(bytes(frames))


def _write_test_mp4(path: Path, duration_sec: float = 2.0) -> None:
    """Create a tiny muted synthetic MP4 via FFmpeg."""
    ffmpeg = generate_voiceover._find_binary("ffmpeg")
    subprocess.run(
        [
            ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            f"color=c=black:s=180x320:r=30:d={duration_sec}",
            "-f",
            "lavfi",
            "-i",
            f"anullsrc=r=48000:cl=stereo:d={duration_sec}",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-shortest",
            str(path),
        ],
        check=True,
    )


class TestGenerateVoiceover(unittest.TestCase):
    def test_build_tts_payload_clamps_speed_and_volume(self) -> None:
        payload = generate_voiceover.build_tts_payload(
            "Akala ko maliit lang pero kasya lahat.",
            "voice-uuid-armando",
            language="tl",
            speed=2.4,
            volume=0.1,
            emotion="calm",
        )
        self.assertEqual(payload["model_id"], "sonic-3.6")
        self.assertEqual(payload["language"], "tl")
        self.assertEqual(payload["voice"], {"id": "voice-uuid-armando"})
        self.assertEqual(payload["generation_config"]["speed"], 1.5)
        self.assertEqual(payload["generation_config"]["volume"], 0.5)
        self.assertEqual(payload["generation_config"]["emotion"], "calm")

    def test_resolve_voice_id_prefers_cli_then_account_env_then_default(self) -> None:
        with mock.patch.dict(
            os.environ,
            {"CARTESIA_VOICE_ID_1": "armando-voice", "CARTESIA_VOICE_ID": "fallback-voice"},
            clear=False,
        ):
            self.assertEqual(generate_voiceover.resolve_voice_id("1", "cli-voice"), "cli-voice")
            self.assertEqual(generate_voiceover.resolve_voice_id("1"), "armando-voice")
            self.assertEqual(generate_voiceover.resolve_voice_id("2"), "fallback-voice")

    def test_estimate_script_budget_checks_video_fit(self) -> None:
        short_script = "Akala ko maliit lang pero kasya phone, wallet, at powerbank."
        res_ok = generate_voiceover.estimate_script_budget(short_script, video_duration_sec=10.0)
        self.assertTrue(res_ok["fits_comfortably"])
        self.assertEqual(res_ok["estimated_credits"], len(short_script))

        long_script = " ".join(["salita"] * 60)
        res_over = generate_voiceover.estimate_script_budget(long_script, video_duration_sec=10.0)
        self.assertFalse(res_over["fits_comfortably"])

    def test_parse_segments_spec_sorts_and_validates(self) -> None:
        segs = generate_voiceover.parse_segments_spec(
            {
                "segments": [
                    {"start_sec": 4.2, "text": "May hidden pocket pa sa likod."},
                    {"start_sec": 0.25, "text": "Solid pang daily bag.", "speed": 1.1},
                ]
            }
        )
        self.assertEqual(len(segs), 2)
        self.assertEqual(segs[0]["start_sec"], 0.25)
        self.assertEqual(segs[1]["start_sec"], 4.2)

    def test_mux_and_timeline_mix_produce_valid_vo_mp4(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            vid = root / "01_Armando_Slow_V1.mp4"
            wav1 = root / "beat1.wav"
            wav2 = root / "beat2.wav"
            mixed = root / "mixed.wav"
            out_mp4 = generate_voiceover.default_vo_output_path(vid)

            _write_test_mp4(vid, duration_sec=2.5)
            _write_sine_wav(wav1, duration_sec=0.6)
            _write_sine_wav(wav2, duration_sec=0.6)

            _, placed = generate_voiceover.build_timeline_audio_mix(
                [(0.2, wav1, 0.6), (0.5, wav2, 0.6)],
                mixed,
                total_duration_sec=2.5,
                normalize_lufs=True,
            )
            # Second beat should automatically shift past beat1 + 0.12s gap (no overlap!)
            self.assertGreaterEqual(placed[1]["actual_start_sec"], placed[0]["actual_end_sec"] + 0.1)

            mux_res = generate_voiceover.mux_voiceover_into_video(
                vid, mixed, out_mp4, prealigned=True
            )
            self.assertTrue(out_mp4.exists())
            self.assertEqual(out_mp4.name, "01_Armando_Slow_V1_VO.mp4")
            self.assertFalse(mux_res["truncated_risk"])
            self.assertFalse(mux_res["subtitles_burned"])
            self.assertGreater(generate_voiceover.probe_video_duration(out_mp4), 2.0)

    def test_parse_cartesia_sse_stream_and_zero_spacer_cues(self) -> None:
        import base64
        import json

        pcm_sample = b"\x00\x01\x02\x03" * 20
        b64 = base64.b64encode(pcm_sample).decode("ascii")
        sse_lines = [
            f"data: {json.dumps({'type': 'chunk', 'data': b64})}",
            f"data: {json.dumps({'type': 'timestamps', 'word_timestamps': {'words': ['Solid', 'pang', 'daily'], 'start': [0.05, 0.40, 0.90], 'end': [0.30, 0.65, 1.25]}})}",
            "data: [DONE]",
        ]
        pcm_out, raw_cues = generate_voiceover.parse_cartesia_sse_stream("\n".join(sse_lines))
        self.assertEqual(pcm_out, pcm_sample)
        self.assertEqual([c["word"] for c in raw_cues], ["Solid", "pang", "daily"])

        bridged = generate_voiceover.build_word_cues_no_spacers(raw_cues, offset_sec=0.25)
        self.assertEqual(len(bridged), 3)
        self.assertEqual([c["word"] for c in bridged], ["solid", "pang", "daily"])
        # Zero blank spacers between every consecutive word
        for i in range(len(bridged) - 1):
            self.assertEqual(bridged[i]["end_sec"], bridged[i + 1]["start_sec"])
        self.assertAlmostEqual(bridged[0]["start_sec"], 0.30, places=3)

        # Verify punctuation stripping while preserving in-word dashes
        self.assertEqual(generate_voiceover.clean_subtitle_word("Clean,"), "clean")
        self.assertEqual(generate_voiceover.clean_subtitle_word("texture!"), "texture")
        self.assertEqual(generate_voiceover.clean_subtitle_word("'tong"), "tong")
        self.assertEqual(generate_voiceover.clean_subtitle_word("Pang-araw-araw."), "pang-araw-araw")
        self.assertEqual(generate_voiceover.clean_subtitle_word("—"), "")

    def test_word_srt_ass_and_ffmpeg_subtitle_burn_in(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            vid = root / "01_Armando_Slow_V1.mp4"
            wav = root / "vo.wav"
            srt = root / "words.srt"
            ass = root / "words.ass"
            out_sub = generate_voiceover.default_vo_output_path(vid, burned_subtitles=True)

            _write_test_mp4(vid, duration_sec=2.0)
            _write_sine_wav(wav, duration_sec=1.2)

            cues = generate_voiceover.build_word_cues_no_spacers(
                [
                    {"word": "Clean,", "start_sec": 0.1, "end_sec": 0.4},
                    {"word": "pang-araw-araw!", "start_sec": 0.6, "end_sec": 0.8},
                    {"word": "Daily.", "start_sec": 1.0, "end_sec": 1.4},
                ]
            )
            generate_voiceover.write_word_srt(cues, srt)
            generate_voiceover.write_word_ass(cues, ass)

            srt_text = srt.read_text(encoding="utf-8")
            ass_text = ass.read_text(encoding="utf-8")
            self.assertIn("00:00:00,100 --> 00:00:00,600", srt_text)
            self.assertIn("\nclean\n", srt_text)
            self.assertIn("\npang-araw-araw\n", srt_text)
            self.assertIn("TikTokShadow,Inter Medium,68", ass_text)
            self.assertIn("TikTokWord,Inter Medium,68", ass_text)
            self.assertIn("Dialogue: 1,0:00:00.10,0:00:00.60,TikTokWord,,0,0,0,,clean", ass_text)

            mux_res = generate_voiceover.mux_voiceover_into_video(
                vid, wav, out_sub, burn_ass_path=ass
            )
            self.assertTrue(out_sub.exists())
            self.assertEqual(out_sub.name, "01_Armando_Slow_V1_VO_SUB.mp4")
            self.assertTrue(mux_res["subtitles_burned"])
            self.assertGreater(generate_voiceover.probe_video_duration(out_sub), 1.8)


if __name__ == "__main__":
    unittest.main()
