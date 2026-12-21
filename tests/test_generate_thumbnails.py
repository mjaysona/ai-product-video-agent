import unittest

import generate_thumbnails


class TestGenerateThumbnails(unittest.TestCase):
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
        self.assertIn("EXACT 1:1 product size", prompt)
        self.assertIn("clean, soft neutral-white", prompt)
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
                    "scene_brief": "Held over a cozy cream aesthetic desk.",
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


if __name__ == "__main__":
    unittest.main()
