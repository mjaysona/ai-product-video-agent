import tempfile
import unittest
from pathlib import Path
from unittest import mock

import upload_to_drive


class TestUploadToDrive(unittest.TestCase):
    def test_uploads_videos_and_thumbnails_as_siblings_in_source_product_folder(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            vids_dir = root / "videos"
            thumbs_dir = root / "thumbs"
            vids_dir.mkdir()
            thumbs_dir.mkdir()
            (vids_dir / "01_Armando_Slow_V1.mp4").write_bytes(b"mp4")
            (thumbs_dir / "01_Armando_Thumb_V1.jpg").write_bytes(b"jpg")

            mkdir_calls: list[tuple[str, str]] = []
            upload_calls: list[tuple[str, str]] = []

            def fake_run(args: list[str], *, expect_json: bool = False):
                if args[:2] == ["readonly", "capabilities"]:
                    return {"capabilities": {"canAddChildren": True}}
                if args[:2] == ["readonly", "ls"]:
                    return []
                if args[:2] == ["mutate", "mkdir"]:
                    name = args[2]
                    parent = args[4]
                    mkdir_calls.append((name, parent))
                    return {"id": f"id_{name.replace(' ', '_')}"}
                if args[:2] == ["mutate", "upload"]:
                    fpath = Path(args[2]).name
                    parent = args[4]
                    upload_calls.append((fpath, parent))
                    return {"id": f"file_{fpath}"}
                raise AssertionError(f"Unexpected gdrive call: {args}")

            with mock.patch.object(upload_to_drive, "_run_gdrive", side_effect=fake_run):
                res = upload_to_drive.upload_product_outputs(
                    product_folder_id="SRC_PRODUCT_ID",
                    videos_dir=vids_dir,
                    thumbnails_dir=thumbs_dir,
                )

            # Both '9 Styles' and 'Thumbnails' MUST be direct children (siblings) of SRC_PRODUCT_ID
            self.assertEqual(
                mkdir_calls,
                [("9 Styles", "SRC_PRODUCT_ID"), ("Thumbnails", "SRC_PRODUCT_ID")],
            )
            self.assertEqual(res["target_root_folder_id"], "SRC_PRODUCT_ID")
            self.assertFalse(res["used_fallback"])
            self.assertEqual(res["videos"]["parent_folder_id"], "SRC_PRODUCT_ID")
            self.assertEqual(res["thumbnails"]["parent_folder_id"], "SRC_PRODUCT_ID")
            # Thumbnails MUST NOT be placed inside the videos folder!
            self.assertNotEqual(res["thumbnails"]["parent_folder_id"], res["videos"]["folder_id"])
            self.assertEqual(
                upload_calls,
                [
                    ("01_Armando_Slow_V1.mp4", "id_9_Styles"),
                    ("01_Armando_Thumb_V1.jpg", "id_Thumbnails"),
                ],
            )

    def test_updates_existing_files_in_place_without_duplicates(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            thumbs_dir = Path(td)
            (thumbs_dir / "01_Thumb.jpg").write_bytes(b"new_jpg")
            (thumbs_dir / "02_Thumb.jpg").write_bytes(b"second_jpg")

            actions: list[tuple[str, str]] = []

            def fake_run(args: list[str], *, expect_json: bool = False):
                if args[:2] == ["readonly", "capabilities"]:
                    return {"capabilities": {"canAddChildren": True}}
                if args[:3] == ["readonly", "ls", "SRC_ID"]:
                    return [{"id": "EXISTING_THUMBS_ID", "name": "Thumbnails", "mimeType": "application/vnd.google-apps.folder"}]
                if args[:3] == ["readonly", "ls", "EXISTING_THUMBS_ID"]:
                    return [{"id": "EXISTING_FILE_1", "name": "01_Thumb.jpg", "mimeType": "image/jpeg"}]
                if args[:2] == ["mutate", "update"]:
                    actions.append(("update", args[2]))
                    return ""
                if args[:2] == ["mutate", "upload"]:
                    actions.append(("upload", Path(args[2]).name))
                    return {"id": "NEW_FILE_2"}
                raise AssertionError(f"Unexpected gdrive call: {args}")

            with mock.patch.object(upload_to_drive, "_run_gdrive", side_effect=fake_run):
                res = upload_to_drive.upload_product_outputs(
                    product_folder_id="SRC_ID",
                    thumbnails_dir=thumbs_dir,
                )

            self.assertEqual(actions, [("update", "EXISTING_FILE_1"), ("upload", "02_Thumb.jpg")])
            self.assertEqual(res["thumbnails"]["folder_id"], "EXISTING_THUMBS_ID")
            self.assertEqual([f["action"] for f in res["thumbnails"]["files"]], ["updated", "uploaded"])

    def test_raises_clear_permission_error_unless_fallback_allowed(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            vids_dir = Path(td)
            (vids_dir / "01.mp4").write_bytes(b"mp4")

            def fake_denied(args: list[str], *, expect_json: bool = False):
                raise upload_to_drive.DrivePermissionError("permission denied on file SRC_LOCKED")

            with mock.patch.object(upload_to_drive, "_run_gdrive", side_effect=fake_denied):
                with self.assertRaises(upload_to_drive.DrivePermissionError) as ctx:
                    upload_to_drive.upload_product_outputs(
                        product_folder_id="SRC_LOCKED",
                        videos_dir=vids_dir,
                    )
            self.assertIn("SRC_LOCKED", str(ctx.exception))

    def test_explicit_fallback_preserves_sibling_structure_under_product_folder(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            vids_dir = root / "v"
            thumbs_dir = root / "t"
            vids_dir.mkdir()
            thumbs_dir.mkdir()
            (vids_dir / "01.mp4").write_bytes(b"mp4")
            (thumbs_dir / "01.jpg").write_bytes(b"jpg")

            mkdir_calls: list[tuple[str, str]] = []

            def fake_run(args: list[str], *, expect_json: bool = False):
                if args[:3] == ["readonly", "capabilities", "SRC_LOCKED"]:
                    raise upload_to_drive.DrivePermissionError("404 notFound")
                if args[:2] == ["readonly", "ls"]:
                    return []
                if args[:2] == ["mutate", "mkdir"]:
                    mkdir_calls.append((args[2], args[4]))
                    return {"id": f"id_{args[2].replace(' ', '_')}"}
                if args[:2] == ["mutate", "upload"]:
                    return {"id": "uploaded_id"}
                raise AssertionError(f"Unexpected gdrive call: {args}")

            with mock.patch.object(upload_to_drive, "_run_gdrive", side_effect=fake_run):
                res = upload_to_drive.upload_product_outputs(
                    product_folder_id="SRC_LOCKED",
                    videos_dir=vids_dir,
                    thumbnails_dir=thumbs_dir,
                    fallback_root_id="ROOT_PRODUCT_VIDEOS",
                    product_name="Omega Tumbler Gray",
                    allow_fallback=True,
                )

            self.assertTrue(res["used_fallback"])
            self.assertEqual(
                mkdir_calls,
                [
                    ("Omega Tumbler Gray", "ROOT_PRODUCT_VIDEOS"),
                    ("9 Styles", "id_Omega_Tumbler_Gray"),
                    ("Thumbnails", "id_Omega_Tumbler_Gray"),
                ],
            )
            self.assertEqual(res["videos"]["parent_folder_id"], "id_Omega_Tumbler_Gray")
            self.assertEqual(res["thumbnails"]["parent_folder_id"], "id_Omega_Tumbler_Gray")


if __name__ == "__main__":
    unittest.main()
