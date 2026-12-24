import tempfile
import unittest
from pathlib import Path
from unittest import mock

import numpy as np
from PIL import Image

import colab_gpu_thumbnails
import upscale_thumbnails


class _Dummy4xModel:
    """Fast mock 4x upscaler returning nearest-neighbor 4x tensor for offline unit tests."""

    def __call__(self, patch):
        import torch.nn.functional as F

        return F.interpolate(patch, scale_factor=4, mode="nearest")


class TestUpscaleThumbnails(unittest.TestCase):
    def test_convert_old_esrgan_state_dict_maps_legacy_keys(self) -> None:
        legacy = {
            "model.0.weight": 1,
            "model.1.sub.0.RDB1.conv1.0.weight": 2,
            "model.1.sub.22.RDB3.conv5.0.bias": 3,
            "model.1.sub.23.weight": 4,
            "model.3.weight": 5,
            "model.6.bias": 6,
            "model.8.weight": 7,
            "model.10.bias": 8,
        }
        mapped = upscale_thumbnails.convert_old_esrgan_state_dict(legacy)
        self.assertEqual(mapped["conv_first.weight"], 1)
        self.assertEqual(mapped["body.0.rdb1.conv1.weight"], 2)
        self.assertEqual(mapped["body.22.rdb3.conv5.bias"], 3)
        self.assertEqual(mapped["conv_body.weight"], 4)
        self.assertEqual(mapped["conv_up1.weight"], 5)
        self.assertEqual(mapped["conv_up2.bias"], 6)
        self.assertEqual(mapped["conv_hr.weight"], 7)
        self.assertEqual(mapped["conv_last.bias"], 8)

    def test_add_photoreal_camera_finish_restores_subtle_texture_and_preserves_size(self) -> None:
        sr = Image.new("RGB", (64, 64), (40, 42, 46))
        orig = Image.new("RGB", (64, 64), (40, 42, 46))
        out = upscale_thumbnails.add_photoreal_camera_finish(sr, orig, grain_sigma=2.5, blend_orig_hf=0.22)
        self.assertEqual(out.size, (64, 64))
        arr = np.array(out, dtype=np.float32)
        # Subtle micro-grain means non-zero std while staying very close to the original matte tone
        self.assertGreater(float(arr.std()), 0.5)
        self.assertLess(float(arr.std()), 8.0)
        self.assertAlmostEqual(float(arr.mean()), 42.6, delta=3.0)

    def test_upscale_image_photoreal_and_only_if_smaller(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            src_small = Path(td) / "small.jpg"
            out_path = Path(td) / "small_up.jpg"
            Image.new("RGB", (36, 64), (90, 75, 65)).save(src_small, quality=95)

            dummy_bundle = (_Dummy4xModel(), "cpu")
            res = upscale_thumbnails.upscale_file(
                src_small,
                out_path,
                target_size=(108, 192),
                model_bundle=dummy_bundle,
                only_if_smaller=True,
            )
            self.assertFalse(res["skipped"])
            self.assertEqual(res["input_resolution"], "36x64")
            self.assertEqual(res["upscaled_resolution"], "144x256")
            self.assertEqual(res["output_resolution"], "108x192")
            self.assertEqual(Image.open(out_path).size, (108, 192))

            # Already at target resolution -> skipped cleanly when only_if_smaller=True
            res_skip = upscale_thumbnails.upscale_file(
                out_path,
                out_path,
                target_size=(108, 192),
                model_bundle=dummy_bundle,
                only_if_smaller=True,
            )
            self.assertTrue(res_skip["skipped"])

    def test_colab_gpu_thumbnails_invokes_photoreal_upscaler_when_smaller_than_target(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            in_path = Path(td) / "01_Armando_Thumb_V1.jpg"
            out_path = Path(td) / "out.jpg"
            Image.new("RGB", (45, 80), (80, 60, 50)).save(in_path, quality=95)

            dummy_bundle = (_Dummy4xModel(), "cpu")
            res = colab_gpu_thumbnails.enhance_thumbnail(
                in_path,
                out_path,
                bokeh_radius=4.0,
                target_size=(90, 160),
                clean_dust=False,
                mask_backend="fallback",
                ai_upscale=True,
                upscaler_bundle=dummy_bundle,
            )
            self.assertEqual(res["resolution"], "90x160")
            self.assertIn("4x_NMKD-Siax_200k.pth", res["upscale_backend"])
            self.assertEqual(Image.open(out_path).size, (90, 160))

            # When ai_upscale=False, uses plain Lanczos
            res_off = colab_gpu_thumbnails.enhance_thumbnail(
                in_path,
                out_path,
                bokeh_radius=4.0,
                target_size=(90, 160),
                clean_dust=False,
                mask_backend="fallback",
                ai_upscale=False,
            )
            self.assertEqual(res_off["upscale_backend"], "lanczos")


if __name__ == "__main__":
    unittest.main()
