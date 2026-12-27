import subprocess
import tempfile
import unittest
from pathlib import Path

import generate_thumbnails


class TestGenerateThumbnails(unittest.TestCase):
    def test_cost_optimized_defaults(self) -> None:
        self.assertEqual(generate_thumbnails.DEFAULT_MODEL, "gemini-3.1-flash-lite-image")
        self.assertEqual(generate_thumbnails.DEFAULT_IMAGE_SIZE, "1K")
        self.assertEqual(generate_thumbnails.DEFAULT_ASPECT_RATIO, "9:16")
        self.assertEqual(generate_thumbnails.DEFAULT_MAX_REF_DIM, 1024)

    def test_infer_persona_from_display_name(self) -> None:
        self.assertEqual(generate_thumbnails.infer_persona_from_name("Mary Jane"), "feminine")
        self.assertEqual(generate_thumbnails.infer_persona_from_name("Armando"), "masculine")
        self.assertEqual(generate_thumbnails.infer_persona_from_name("Jayson"), "masculine")
        self.assertEqual(generate_thumbnails.infer_persona_from_name("Desk Studio"), "neutral")

    def test_build_thumbnail_prompt_applies_feminine_persona_from_name(self) -> None:
        prompt = generate_thumbnails.build_thumbnail_prompt(
            "Omega Laura Matte Gray Tumbler",
            "Held over a soft pastel desk setup.",
            display_name="Mary Jane",
            enhance_bokeh=True,
        )
        self.assertIn("9:16", prompt)
        self.assertIn("x=50%, y=50%", prompt)
        self.assertIn("3:4 profile-grid", prompt)
        self.assertIn("65-80%", prompt)
        self.assertIn("EXACT 1:1 product size", prompt)
        self.assertIn("dust specks", prompt)
        self.assertIn("do NOT alter the room lighting", prompt)
        self.assertNotIn("neutral-white", prompt)
        self.assertIn("naturally feminine", prompt)
        self.assertIn("85mm f/1.2", prompt)
        self.assertIn("strong subject pop", prompt)
        self.assertIn("Do not invent extra buttons", prompt)

    def test_build_thumbnail_prompt_can_disable_bokeh(self) -> None:
        prompt = generate_thumbnails.build_thumbnail_prompt(
            "Omega Laura Matte Gray Tumbler",
            "Wide desk setup flat-lay.",
            persona="masculine",
            enhance_bokeh=False,
        )
        self.assertNotIn("85mm f/1.2", prompt)
        self.assertIn("natural masculine hands", prompt)

    def test_validate_spec_infers_persona_and_defaults(self) -> None:
        spec = {
            "product_name": "Omega Tumbler Gray",
            "variants": [
                {
                    "filename": "07_MaryJane_Thumb_V1.jpg",
                    "account": "3",
                    "display_name": "Mary Jane",
                    "scene_brief": "Held over a cozy desk.",
                    "reference_images": ["temp/frame_01.jpg"],
                }
            ],
        }
        variants = generate_thumbnails.validate_spec(spec)
        self.assertEqual(len(variants), 1)
        self.assertTrue(variants[0]["enhance_bokeh"])
        self.assertEqual(variants[0]["persona"], "feminine")
        self.assertEqual(variants[0]["filename"], "07_MaryJane_Thumb_V1.jpg")

    def test_validate_spec_rejects_missing_or_invalid_fields(self) -> None:
        with self.assertRaises(ValueError):
            generate_thumbnails.validate_spec({"product_name": "", "variants": []})
        with self.assertRaises(ValueError):
            generate_thumbnails.validate_spec(
                {
                    "product_name": "Omega Tumbler",
                    "variants": [{"filename": "a.jpg", "scene_brief": "Hero", "reference_images": []}],
                }
            )
        with self.assertRaises(ValueError):
            generate_thumbnails.validate_spec(
                {
                    "product_name": "Omega Tumbler",
                    "variants": [
                        {
                            "filename": "a.jpg",
                            "persona": "unknown_style",
                            "scene_brief": "Hero",
                            "reference_images": ["a.png"],
                        }
                    ],
                }
            )

    def test_select_target_variants_skip_existing_and_only(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            out_dir = Path(td)
            (out_dir / "a.jpg").write_bytes(b"existing")
            variants = [
                {"filename": "a.jpg"},
                {"filename": "b.jpg"},
                {"filename": "c.jpg"},
            ]
            # Without overwrite or skip_existing -> raises FileExistsError
            with self.assertRaises(FileExistsError):
                generate_thumbnails._select_target_variants(variants, out_dir)
            # With skip_existing -> skips a.jpg
            kept = generate_thumbnails._select_target_variants(variants, out_dir, skip_existing=True)
            self.assertEqual([v["filename"] for v in kept], ["b.jpg", "c.jpg"])
            # With only + overwrite -> keeps only a.jpg
            only_a = generate_thumbnails._select_target_variants(
                variants, out_dir, overwrite=True, only_filenames=["a.jpg"]
            )
            self.assertEqual([v["filename"] for v in only_a], ["a.jpg"])

    def test_prepare_reference_bytes_downscales_large_image(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            img_path = Path(td) / "tall.png"
            subprocess.run(
                [
                    "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
                    "-f", "lavfi", "-i", "color=c=gray:s=1080x1920:d=0.1",
                    "-frames:v", "1", str(img_path),
                ],
                check=True,
            )
            data, mime = generate_thumbnails.prepare_reference_bytes(img_path, max_dim=1024)
            self.assertEqual(mime, "image/jpeg")
            self.assertGreater(len(data), 100)
            # Verify output JPEG dimensions <= 1024
            resized = Path(td) / "resized.jpg"
            resized.write_bytes(data)
            dims = subprocess.check_output(
                [
                    "ffprobe", "-v", "error", "-select_streams", "v:0",
                    "-show_entries", "stream=width,height", "-of", "csv=p=0", str(resized),
                ],
                text=True,
            ).strip()
            w, h = map(int, dims.split(","))
            self.assertLessEqual(max(w, h), 1024)
            self.assertEqual((w, h), (576, 1024))

    def test_build_inlined_batch_requests_pins_1k_9_16(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            img_path = Path(td) / "ref.png"
            subprocess.run(
                [
                    "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
                    "-f", "lavfi", "-i", "color=c=green:s=540x960:d=0.1",
                    "-frames:v", "1", str(img_path),
                ],
                check=True,
            )
            variants = generate_thumbnails.validate_spec(
                {
                    "product_name": "Omega Tumbler Green",
                    "variants": [
                        {
                            "filename": "07_MaryJane_Thumb_V1.jpg",
                            "account": "3",
                            "display_name": "Mary Jane",
                            "scene_brief": "Held cleanly over desk.",
                            "reference_images": [str(img_path)],
                        }
                    ],
                }
            )
            reqs = generate_thumbnails.build_inlined_batch_requests(
                "Omega Tumbler Green", variants, aspect_ratio="9:16", image_size="1K"
            )
            self.assertEqual(len(reqs), 1)
            self.assertEqual(reqs[0].config.image_config.aspect_ratio, "9:16")
            self.assertEqual(reqs[0].config.image_config.image_size, "1K")
            self.assertEqual(reqs[0].metadata["filename"], "07_MaryJane_Thumb_V1.jpg")

    def test_clean_surface_dust_removes_isolated_specks_preserves_large_highlights(self) -> None:
        from PIL import Image

        with tempfile.TemporaryDirectory() as td:
            src = Path(td) / "dusty.png"
            out = Path(td) / "clean.png"
            # Dark 64x64 surface with a tiny 2x2 white dust speck and a large 24x24 highlight block
            im = Image.new("RGB", (64, 64), (24, 24, 26))
            px = im.load()
            for dy in range(2):
                for dx in range(2):
                    px[16 + dx, 16 + dy] = (230, 230, 230)
            for y in range(32, 56):
                for x in range(32, 56):
                    px[x, y] = (240, 240, 240)
            im.save(src)

            res = generate_thumbnails.clean_surface_dust(src, out)
            self.assertGreaterEqual(res["specks_removed"], 1)
            cleaned = Image.open(out).convert("RGB")
            # Tiny dust speck should be blended back into dark surface
            self.assertLess(cleaned.getpixel((16, 16))[0], 50)
            # Large highlight region must remain untouched
            self.assertGreater(cleaned.getpixel((44, 44))[0], 220)

    def test_render_centering_qa_sheet_draws_guides(self) -> None:
        from PIL import Image

        with tempfile.TemporaryDirectory() as td:
            d = Path(td)
            imgs = []
            for i in range(2):
                p = d / f"thumb_{i}.jpg"
                Image.new("RGB", (180, 320), (30, 30, 30)).save(p)
                imgs.append(p)
            qa_path = d / "qa.jpg"
            res = generate_thumbnails.render_centering_qa_sheet(imgs, qa_path, cols=2, tile_width=180, tile_height=320)
            self.assertTrue(qa_path.exists())
            self.assertEqual(res["count"], 2)
            self.assertEqual(res["grid"], "1x2")
            out = Image.open(qa_path).convert("RGB")
            # Center pixel of tile 0 should have cyan crosshair overlay (blue/green >> red)
            r, g, b = out.getpixel((90, 160))
            self.assertGreater(b, r + 50)
            self.assertGreater(g, r + 50)


if __name__ == "__main__":
    unittest.main()
