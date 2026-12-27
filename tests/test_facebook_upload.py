import io
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import facebook_upload


class _FakeResponse:
    def __init__(self, payload: dict) -> None:
        self._data = json.dumps(payload).encode("utf-8")

    def read(self) -> bytes:
        return self._data

    def __enter__(self) -> "_FakeResponse":
        return self

    def __exit__(self, *args) -> None:
        return None


class TestFacebookUpload(unittest.TestCase):
    def test_resolve_and_list_configured_pages_never_exposes_tokens(self) -> None:
        env = {
            "FB_PAGE_ID_1": "111",
            "FB_PAGE_TOKEN_1": "secret-tok-1",
            "FB_PAGE_NAME_1": "Armando Page",
            "FB_PAGE_ID_3": "333",
            "FB_PAGE_TOKEN_3": "secret-tok-3",
            "FB_PAGE_NAME_3": "Mary Jane Page",
        }
        with mock.patch.dict(os.environ, env, clear=True), mock.patch.object(
            facebook_upload, "_read_env_file_key", return_value=""
        ):
            pid, tok, pname = facebook_upload.resolve_page_credentials("3")
            self.assertEqual((pid, tok, pname), ("333", "secret-tok-3", "Mary Jane Page"))

            pages = facebook_upload.list_configured_pages()
            serialized = json.dumps(pages)
            self.assertNotIn("secret-tok-1", serialized)
            self.assertNotIn("secret-tok-3", serialized)
            slots = {p["account"]: p for p in pages}
            self.assertEqual(slots["1"]["page_id"], "111")
            self.assertTrue(slots["1"]["has_token"])
            self.assertEqual(slots["3"]["page_name"], "Mary Jane Page")

    def test_upload_reel_to_page_three_phase_draft_flow(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            mp4 = Path(td) / "sample.mp4"
            mp4.write_bytes(b"\x00\x00\x00\x18ftypmp42" + b"0" * 1024)

            calls: list[tuple[str, str, dict, bytes | None]] = []

            def fake_urlopen(req, timeout=60):
                url = req.full_url
                method = req.get_method()
                headers = dict(req.header_items())
                data = req.data
                calls.append((method, url, headers, data))
                if url.endswith("/video_reels") and b"upload_phase=start" in (data or b""):
                    return _FakeResponse(
                        {
                            "video_id": "999888777",
                            "upload_url": "https://rupload.facebook.com/video-upload/v25.0/999888777",
                        }
                    )
                if "rupload.facebook.com" in url:
                    return _FakeResponse({"success": True})
                if url.endswith("/video_reels") and b"upload_phase=finish" in (data or b""):
                    return _FakeResponse({"success": True})
                if "fields=status" in url:
                    return _FakeResponse({"status": {"video_status": "ready"}})
                raise AssertionError(f"Unexpected URL: {url}")

            env = {
                "FB_PAGE_ID_1": "1001",
                "FB_PAGE_TOKEN_1": "page-secret-token",
                "FB_PAGE_NAME_1": "Armando Finds",
            }
            with mock.patch.dict(os.environ, env, clear=True), mock.patch.object(
                facebook_upload, "_read_env_file_key", return_value=""
            ), mock.patch("urllib.request.urlopen", side_effect=fake_urlopen):
                res = facebook_upload.upload_reel_to_page(
                    mp4,
                    account="1",
                    video_state="DRAFT",
                    description="Solid daily sling bag #slingbag #dailycarry",
                )

            self.assertEqual(res["video_id"], "999888777")
            self.assertEqual(res["video_state"], "DRAFT")
            self.assertEqual(res["page_id"], "1001")
            self.assertTrue(res["has_description"])
            self.assertEqual(res["status"]["video_status"], "ready")
            self.assertEqual(len(calls), 4)
            # Verify Phase 2 sent raw bytes + OAuth header + file_size to rupload
            _, rupload_url, rupload_headers, rupload_body = calls[1]
            self.assertIn("rupload.facebook.com", rupload_url)
            self.assertEqual(rupload_headers.get("Authorization"), "OAuth page-secret-token")
            self.assertEqual(rupload_headers.get("File_size"), str(mp4.stat().st_size))
            self.assertEqual(len(rupload_body or b""), mp4.stat().st_size)
            # Verify Phase 3 sent DRAFT + description
            finish_body = (calls[2][3] or b"").decode("utf-8")
            self.assertIn("video_state=DRAFT", finish_body)
            self.assertIn("description=Solid+daily+sling+bag", finish_body)

    def test_scheduled_state_requires_timestamp(self) -> None:
        with self.assertRaises(ValueError):
            facebook_upload.finish_reel_upload(
                "1001", "tok", "vid1", video_state="SCHEDULED", scheduled_publish_time=None
            )

    def test_exchange_and_fetch_managed_pages(self) -> None:
        def fake_urlopen(req, timeout=60):
            if "oauth/access_token" in req.full_url:
                return _FakeResponse({"access_token": "long-lived-user-tok"})
            if "/me/accounts" in req.full_url:
                return _FakeResponse(
                    {
                        "data": [
                            {"id": "11", "name": "Page A", "access_token": "perm-tok-a", "tasks": ["CREATE_CONTENT"]},
                            {"id": "22", "name": "Page B", "access_token": "perm-tok-b", "tasks": ["CREATE_CONTENT"]},
                            {"id": "33", "name": "Page C", "access_token": "perm-tok-c", "tasks": ["CREATE_CONTENT"]},
                        ]
                    }
                )
            raise AssertionError(req.full_url)

        with mock.patch("urllib.request.urlopen", side_effect=fake_urlopen):
            long_tok = facebook_upload.exchange_for_long_lived_user_token("short-tok", "app1", "sec1")
            self.assertEqual(long_tok, "long-lived-user-tok")
            pages = facebook_upload.fetch_managed_pages(long_tok)
            self.assertEqual(len(pages), 3)
            self.assertEqual([p["name"] for p in pages], ["Page A", "Page B", "Page C"])


if __name__ == "__main__":
    unittest.main()
