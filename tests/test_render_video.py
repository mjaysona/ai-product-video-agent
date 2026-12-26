import unittest

import render_video


class TestRenderVideo(unittest.TestCase):
    def test_all_nine_presets_have_speed_gte_one_and_muted_audio(self) -> None:
        self.assertEqual(len(render_video.STYLE_PRESETS), 9)
        for name, preset in render_video.STYLE_PRESETS.items():
            self.assertGreaterEqual(preset["speed"], 1.0, f"{name} must never go below 1.0x")
            self.assertEqual(preset["audio_mode"], "mute", f"{name} must be muted")

    def test_speed_below_one_rejected(self) -> None:
        with self.assertRaises(ValueError):
            render_video.build_video_filter(speed=0.85, frames=60, zoom_start=1.0, zoom_end=1.08, curve="ease_in_out")
        with self.assertRaises(ValueError):
            render_video.resolve_clip_settings(
                {"video_id": "video_1", "start_sec": 0.0, "end_sec": 2.5, "speed": 0.9},
                index=0,
                total=2,
                style="account1_slow_v1",
            )

    def test_build_zoom_expression_fast_in_out_branchless(self) -> None:
        expr = render_video.build_zoom_expression(1.0, 1.14, 48, curve="fast_in_out")
        self.assertIn("max(1.0,", expr)
        self.assertIn("0.5+0.5*", expr)
        self.assertNotIn("pow(", expr)

    def test_account1_slow_v1_has_no_zoom_animation(self) -> None:
        clip = {"video_id": "video_1", "start_sec": 5.2, "end_sec": 7.6}
        for i in range(4):
            cfg = render_video.resolve_clip_settings(clip, index=i, total=4, style="account1_slow_v1")
            self.assertEqual((cfg["zoom_start"], cfg["zoom_end"]), (1.0, 1.0))

    def test_account2_fast_v3_velocity_remix_and_boomerang(self) -> None:
        c_ramp = render_video.resolve_clip_settings(
            {"video_id": "video_1", "start_sec": 1.0, "end_sec": 3.4, "velocity_mode": "ramp_up"},
            index=0,
            total=4,
            style="account2_fast_v3",
        )
        c_boom = render_video.resolve_clip_settings(
            {"video_id": "video_1", "start_sec": 4.0, "end_sec": 6.6, "velocity_mode": "ramp_down_boomerang"},
            index=1,
            total=4,
            style="account2_fast_v3",
        )
        c_clean = render_video.resolve_clip_settings(
            {"video_id": "video_1", "start_sec": 7.0, "end_sec": 8.6, "velocity_mode": "flash_clean"},
            index=2,
            total=4,
            style="account2_fast_v3",
        )
        c_end = render_video.resolve_clip_settings(
            {"video_id": "video_1", "start_sec": 9.0, "end_sec": 11.8},
            index=3,
            total=4,
            style="account2_fast_v3",
        )
        self.assertEqual((c_ramp["velocity_mode"], c_ramp["zoom_curve"]), ("ramp_up", "velocity_ramp_up"))
        self.assertEqual((c_boom["velocity_mode"], c_boom["zoom_curve"]), ("ramp_down_boomerang", "velocity_boomerang"))
        self.assertEqual((c_clean["velocity_mode"], c_clean["zoom_start"], c_clean["zoom_end"]), ("flash_clean", 1.0, 1.0))
        self.assertEqual((c_end["velocity_mode"], c_end["zoom_curve"]), ("ramp_down", "bounce_close"))
        fc, est_dur = render_video.build_boomerang_filter_complex(raw_dur=2.6, zoom_start=1.0, zoom_end=1.16)
        self.assertIn("reverse", fc)
        self.assertIn("concat=n=4", fc)
        self.assertGreater(est_dur, 1.0)

    def test_account3_normal_zooms_only_static_or_final_clip(self) -> None:
        demo = render_video.resolve_clip_settings(
            {"video_id": "video_1", "start_sec": 1.0, "end_sec": 3.0, "is_static": False},
            index=0,
            total=3,
            style="account3_normal_v1",
        )
        static = render_video.resolve_clip_settings(
            {"video_id": "video_1", "start_sec": 4.0, "end_sec": 6.0, "is_static": True},
            index=1,
            total=3,
            style="account3_normal_v1",
        )
        self.assertEqual((demo["zoom_start"], demo["zoom_end"]), (1.0, 1.0))
        self.assertNotEqual(static["zoom_start"], static["zoom_end"])

    def test_account2_fast_v2_beat_bounce_patterns(self) -> None:
        clip = {"video_id": "video_1", "start_sec": 1.0, "end_sec": 3.8}
        curves = [
            render_video.resolve_clip_settings(clip, index=i, total=6, style="account2_fast_v2")["zoom_curve"]
            for i in range(6)
        ]
        self.assertEqual(
            curves,
            ["bounce_open", "drum_fast_slow", "double_pump", "drum_slow_fast", "bounce_in_out", "bounce_close"],
        )
        for c in ("bounce_open", "bounce_in_out", "double_pump", "drum_fast_slow", "drum_slow_fast", "bounce_close"):
            expr = render_video.build_zoom_expression(1.0, 1.22, 54, curve=c)
            self.assertIn("max(1.0,", expr)
            self.assertNotIn("pow(", expr)

    def test_resolve_clip_settings_rejects_forbidden_transitions(self) -> None:
        for bad in ("dissolve", "pixelize", "slideleft", "smoothleft"):
            with self.assertRaises(ValueError):
                render_video.resolve_clip_settings(
                    {"video_id": "video_1", "start_sec": 0.0, "end_sec": 2.0, "transition_out": bad},
                    index=0,
                    total=2,
                    style="account1_slow_v1",
                )

    def test_compute_sanitized_bounds_trims_leading_and_trailing_flash_frames(self) -> None:
        # Leading 2-frame flash cut at +0.086s (score 7.38)
        s1, e1, meta1 = render_video.compute_sanitized_bounds(117.5, 119.1, [(0.086, 7.38)])
        self.assertTrue(meta1["trimmed"])
        self.assertAlmostEqual(s1, 117.646, places=3)
        self.assertAlmostEqual(e1, 119.1, places=3)

        # Trailing 3-frame flash cut at +1.683s in a 1.80s clip (score 9.70)
        s2, e2, meta2 = render_video.compute_sanitized_bounds(132.0, 133.8, [(1.683, 9.70)])
        self.assertTrue(meta2["trimmed"])
        self.assertAlmostEqual(s2, 132.0, places=3)
        self.assertAlmostEqual(e2, 133.623, places=3)

    def test_compute_sanitized_bounds_ignores_normal_mid_motion_but_splits_hard_mid_cut(self) -> None:
        # Moderate close-up hand motion at mid-clip (score 5.9 < 15.0) must NOT be split
        s1, e1, meta1 = render_video.compute_sanitized_bounds(141.4, 143.6, [(0.881, 5.90)])
        self.assertFalse(meta1["trimmed"])
        self.assertEqual((s1, e1), (141.4, 143.6))

        # Unmistakable full scene cut in mid-clip (score 24.5 >= 15.0) picks longest clean span
        s2, e2, meta2 = render_video.compute_sanitized_bounds(10.0, 13.0, [(1.1, 24.5)])
        self.assertTrue(meta2["trimmed"])
        self.assertAlmostEqual(s2, 11.16, places=3)
        self.assertAlmostEqual(e2, 13.0, places=3)

    def test_compute_sanitized_bounds_slides_short_clip_past_early_jump_cut(self) -> None:
        # Mirrors the 121.6-122.8s short clip with a raw empty-to-product jump cut at +0.47s (122.07s):
        # remaining span (0.67s) is < 0.80s, so with max_source_sec provided it slides cleanly past the cut!
        s, e, meta = render_video.compute_sanitized_bounds(
            121.6,
            122.8,
            [(0.47, 22.0)],
            max_source_sec=220.0,
        )
        self.assertTrue(meta["trimmed"])
        self.assertAlmostEqual(s, 122.13, places=3)
        self.assertAlmostEqual(e, 123.33, places=3)
        self.assertGreaterEqual(e - s, 0.80)

    def test_resolve_video_encoder_cpu_nvenc_and_auto(self) -> None:
        from unittest import mock

        enc_cpu, args_cpu = render_video.resolve_video_encoder("cpu")
        self.assertEqual(enc_cpu, "libx264")
        self.assertIn("libx264", args_cpu)
        self.assertIn("-crf", args_cpu)

        enc_gpu, args_gpu = render_video.resolve_video_encoder("nvenc")
        self.assertEqual(enc_gpu, "h264_nvenc")
        self.assertIn("h264_nvenc", args_gpu)
        self.assertIn("-cq", args_gpu)

        with mock.patch.object(render_video, "detect_nvenc_available", return_value=True):
            enc_auto_on, _ = render_video.resolve_video_encoder("auto")
            self.assertEqual(enc_auto_on, "h264_nvenc")

        with mock.patch.object(render_video, "detect_nvenc_available", return_value=False):
            enc_auto_off, _ = render_video.resolve_video_encoder("auto")
            self.assertEqual(enc_auto_off, "libx264")

        with self.assertRaises(ValueError):
            render_video.resolve_video_encoder("vulkan")

    def test_validate_style_plan_enforces_v1_durations_and_v3_reverses(self) -> None:
        # Account 1 V1 & Account 3 V1 require strictly 0.8-1.2s clips
        valid_v1 = [
            {"start_sec": 0.0, "end_sec": 0.8},
            {"start_sec": 2.0, "end_sec": 3.0},
            {"start_sec": 5.0, "end_sec": 6.2},
        ]
        self.assertEqual(render_video.validate_style_plan(valid_v1, "account1_slow_v1"), [])
        self.assertEqual(render_video.validate_style_plan(valid_v1, "account3_normal_v1"), [])

        bad_v1 = [
            {"start_sec": 0.0, "end_sec": 0.5},  # too short
            {"start_sec": 2.0, "end_sec": 4.5},  # too long
        ]
        errs_a1 = render_video.validate_style_plan(bad_v1, "account1_slow_v1")
        errs_a3 = render_video.validate_style_plan(bad_v1, "account3_normal_v1")
        self.assertEqual(len(errs_a1), 2)
        self.assertEqual(len(errs_a3), 2)

        # Account 2 V3 requires at least 3 reverse-playback ('ramp_down_boomerang') clips
        only_one_rev = [
            {"start_sec": 0.0, "end_sec": 2.5, "velocity_mode": "ramp_up"},
            {"start_sec": 3.0, "end_sec": 5.5, "velocity_mode": "ramp_down_boomerang"},
            {"start_sec": 6.0, "end_sec": 8.0, "velocity_mode": "flash_clean"},
        ]
        errs_v3 = render_video.validate_style_plan(only_one_rev, "account2_fast_v3")
        self.assertEqual(len(errs_v3), 1)
        self.assertIn("at least 3", errs_v3[0])

        three_revs = [
            {"start_sec": 0.0, "end_sec": 2.5, "velocity_mode": "ramp_down_boomerang"},
            {"start_sec": 3.0, "end_sec": 5.5, "velocity_mode": "ramp_down_boomerang"},
            {"start_sec": 6.0, "end_sec": 8.5, "velocity_mode": "ramp_down_boomerang"},
            {"start_sec": 9.0, "end_sec": 11.5, "velocity_mode": "ramp_down"},
        ]
        self.assertEqual(render_video.validate_style_plan(three_revs, "account2_fast_v3"), [])

    def test_entry_shots_default_to_1_5x_and_pass_v1_output_duration_validation(self) -> None:
        # 1.50s raw entry shot with is_entry=True resolves to 1.5x -> 1.00s output (valid inside 0.8-1.2s!)
        entry_clip = {"start_sec": 187.15, "end_sec": 188.65, "is_entry": True}
        cfg_slow = render_video.resolve_clip_settings(entry_clip, index=0, total=3, style="account1_slow_v1")
        cfg_norm = render_video.resolve_clip_settings(entry_clip, index=0, total=3, style="account3_normal_v1")
        self.assertEqual(cfg_slow["speed"], 1.5)
        self.assertEqual(cfg_norm["speed"], 1.5)
        self.assertEqual(render_video.validate_style_plan([entry_clip], "account1_slow_v1"), [])
        self.assertEqual(render_video.validate_style_plan([entry_clip], "account3_normal_v1"), [])

        # Entry shot that is still too long even at 1.5x (3.0s / 1.5 = 2.0s > 1.2s) MUST fail V1 validation
        too_long_entry = {"start_sec": 10.0, "end_sec": 13.0, "is_entry": True}
        self.assertEqual(len(render_video.validate_style_plan([too_long_entry], "account1_slow_v1")), 1)

    def test_same_angle_multi_item_sequence_account_speeds_and_validation(self) -> None:
        import video_analysis

        # Account-aware default speeds inside an action_sequence_group:
        # Slow -> 1.0x (and strips fade between beats), Normal -> 1.4x, Fast -> 1.5x
        beat1 = {"start_sec": 10.0, "end_sec": 10.7, "action_sequence_group": "bag_drop_1", "transition_out": "fade"}
        beat2 = {"start_sec": 12.0, "end_sec": 12.7, "action_sequence_group": "bag_drop_1", "is_sequence_last": True, "transition_out": "fade"}

        slow_b1 = render_video.resolve_clip_settings(beat1, index=0, total=3, style="account1_slow_v1")
        slow_b2 = render_video.resolve_clip_settings(beat2, index=1, total=3, style="account1_slow_v1")
        norm_b1 = render_video.resolve_clip_settings(beat1, index=0, total=3, style="account3_normal_v1")
        fast_b1 = render_video.resolve_clip_settings(beat1, index=0, total=3, style="account2_fast_v1")

        self.assertEqual(slow_b1["speed"], 1.0)
        self.assertIsNone(slow_b1["transition_out"])  # forced instant hard cut inside sequence!
        self.assertEqual(slow_b2["transition_out"], "fade")  # fade allowed after final item lands
        self.assertEqual(norm_b1["speed"], 1.4)
        self.assertEqual(fast_b1["speed"], 1.5)

        # Validation: 2+ rapid beats (0.5s output) pass V1 ONLY when sharing action_sequence_group and hard-cutting
        valid_seq = [
            {"start_sec": 10.0, "end_sec": 10.7, "action_sequence_group": "bag_drop_1", "transition_out": "none"},
            {"start_sec": 12.0, "end_sec": 12.7, "action_sequence_group": "bag_drop_1", "transition_out": "fade"},
        ]
        self.assertEqual(render_video.validate_style_plan(valid_seq, "account1_slow_v1"), [])
        self.assertEqual(render_video.validate_style_plan(valid_seq, "account3_normal_v1"), [])

        # Mid-sequence fade MUST fail validation
        bad_fade_seq = [
            {"start_sec": 10.0, "end_sec": 10.7, "action_sequence_group": "bag_drop_1", "transition_out": "fade"},
            {"start_sec": 12.0, "end_sec": 12.7, "action_sequence_group": "bag_drop_1", "transition_out": "none"},
        ]
        self.assertEqual(len(render_video.validate_style_plan(bad_fade_seq, "account1_slow_v1")), 1)

        # Single isolated clip with action_sequence_group does NOT qualify (still must meet 0.8s V1 min)
        solo_seq = [{"start_sec": 10.0, "end_sec": 10.5, "action_sequence_group": "bag_drop_1"}]
        self.assertEqual(len(render_video.validate_style_plan(solo_seq, "account1_slow_v1")), 1)

        # video_analysis.summarize_action_sequences groups >=2 kept segments and ignores singletons
        summary = video_analysis.summarize_action_sequences([
            {"start_sec": 10.0, "end_sec": 11.2, "action_sequence_group": "bag_drop_1"},
            {"start_sec": 12.0, "end_sec": 13.4, "action_sequence_group": "bag_drop_1"},
            {"start_sec": 20.0, "end_sec": 21.5, "action_sequence_group": "solo_tag"},
            {"start_sec": 30.0, "end_sec": 32.0, "action_sequence_group": ""},
        ])
        self.assertEqual(len(summary), 1)
        self.assertEqual(summary[0]["group"], "bag_drop_1")
        self.assertEqual(summary[0]["count"], 2)
        self.assertEqual((summary[0]["window_start_sec"], summary[0]["window_end_sec"]), (10.0, 13.4))

    def test_beat_bounce_rapid_clips_use_single_alternating_zoom_and_contiguity_check(self) -> None:
        # Rapid action_sequence_group or < 1.0s clips on beat_bounce MUST NOT get multi-pulse bounce curves;
        # they alternate 1 clean zoom-in (1.00->1.12) and 1 clean zoom-out (1.12->1.00) per clip.
        seq_clips = [
            {"start_sec": 113.5, "end_sec": 114.15, "action_sequence_group": "bag_pack"},
            {"start_sec": 118.55, "end_sec": 119.25, "action_sequence_group": "bag_pack"},
            {"start_sec": 122.35, "end_sec": 123.30, "action_sequence_group": "bag_pack"},
        ]
        c0 = render_video.resolve_clip_settings(seq_clips[0], index=10, total=20, style="account2_fast_v2")
        c1 = render_video.resolve_clip_settings(seq_clips[1], index=11, total=20, style="account2_fast_v2")
        c2 = render_video.resolve_clip_settings(seq_clips[2], index=12, total=20, style="account2_fast_v2")
        self.assertEqual((c0["zoom_curve"], c0["zoom_start"], c0["zoom_end"]), ("ease_in_out", 1.00, 1.12))
        self.assertEqual((c1["zoom_curve"], c1["zoom_start"], c1["zoom_end"]), ("ease_in_out", 1.12, 1.00))
        self.assertEqual((c2["zoom_curve"], c2["zoom_start"], c2["zoom_end"]), ("ease_in_out", 1.00, 1.12))

        # Normal >= 1.0s clip on beat_bounce still receives standard beat_bounce pulse curve
        normal_clip = {"start_sec": 10.0, "end_sec": 12.6}  # 2.6 / 1.5 = 1.73s
        cn = render_video.resolve_clip_settings(normal_clip, index=4, total=20, style="account2_fast_v2")
        self.assertIn(cn["zoom_curve"], ("drum_fast_slow", "double_pump", "drum_slow_fast", "bounce_in_out"))

        # Split non-contiguous action_sequence_group clips MUST fail validate_style_plan
        split_seq = [
            {"start_sec": 10.0, "end_sec": 10.7, "action_sequence_group": "bag_pack"},
            {"start_sec": 12.0, "end_sec": 12.7, "action_sequence_group": "bag_pack"},
            {"start_sec": 30.0, "end_sec": 32.0},  # unrelated clip splitting the sequence!
            {"start_sec": 15.0, "end_sec": 15.7, "action_sequence_group": "bag_pack"},
        ]
        errs = render_video.validate_style_plan(split_seq, "account2_fast_v2")
        self.assertTrue(any("splits action_sequence_group" in e for e in errs), f"Expected split error, got: {errs}")


if __name__ == "__main__":
    unittest.main()
