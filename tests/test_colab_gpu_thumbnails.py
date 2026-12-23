import tempfile
import unittest
from pathlib import Path
from PIL import Image

import colab_gpu_thumbnails


class TestColabGpuThumbnails(unittest.TestCase):
    def test_infer_persona_from_camel_case_filenames(self) -> None:
        self.assertEqual(colab_gpu_thumbnails.infer_persona_from_filename("07_MaryJane_Thumb_V1.jpg"), "feminine")
        self.assertEqual(colab_gpu_thumbnails.infer_persona_from_filename("01_Armando_Thumb_V1.jpg"), "masculine")
        self.assertEqual(colab_gpu_thumbnails.infer_persona_from_filename("04_Jayson_Thumb_V1.jpg"), "masculine")
        self.assertEqual(colab_gpu_thumbnails.infer_persona_from_filename("99_Studio_Thumb.jpg"), "neutral")

    def test_feminine_background_neutralizes_warm_orange_cast(self) -> None:
        # Warm orange desk sample (R > B)
        warm = Image.new("RGB", (64, 64), (160, 120, 90))
        styled = colab_gpu_thumbnails.style_background_for_persona(warm, "feminine", bokeh_radius=2.0)
        r, g, b = styled.getpixel((32, 32))
        # Red-to-blue gap should shrink significantly (cooler/cleaner neutral white balance)
        self.assertLess(r - b, 160 - 90 - 15)

    def test_enhance_thumbnail_preserves_center_and_builds_qa_sheet(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            in_dir = Path(td) / "in"
            out_dir = Path(td) / "out"
            in_dir.mkdir()

            # Synthetic 9:16 image: high-contrast striped background + solid dark product center with 1 dust speck
            im = Image.new("RGB", (180, 320), (140, 100, 70))
            px = im.load()
            for y in range(320):
                for x in range(180):
                    if (x // 4) % 2 == 0:
                        px[x, y] = (170, 130, 95)
            # Dark product box in dead center
            for y in range(120, 200):
                for x in range(50, 130):
                    px[x, y] = (22, 22, 24)
            # Tiny 2x2 white dust speck inside dark product
            for dy in range(2):
                for dx in range(2):
                    px[85 + dx, 155 + dy] = (235, 235, 235)
            im.save(in_dir / "07_MaryJane_Thumb_V1.jpg", quality=95)

            res = colab_gpu_thumbnails.process_directory(
                in_dir,
                out_dir,
                bokeh_radius=6.0,
                target_size=(180, 320),
                clean_dust=True,
                mask_backend="fallback",
                build_qa_sheet=True,
            )
            self.assertEqual(len(res["processed"]), 1)
            self.assertEqual(res["processed"][0]["persona"], "feminine")
            self.assertEqual(res["processed"][0]["resolution"], "180x320")
            self.assertGreaterEqual(res["processed"][0]["dust_specks_removed"], 1)
            self.assertTrue((out_dir / "07_MaryJane_Thumb_V1.jpg").exists())
            self.assertTrue((out_dir / "centering_qa_sheet.jpg").exists())

            out_im = Image.open(out_dir / "07_MaryJane_Thumb_V1.jpg").convert("RGB")
            # Dust speck inside center product was cleaned back to dark
            self.assertLess(out_im.getpixel((85, 155))[0], 55)


if __name__ == "__main__":
    unittest.main()
