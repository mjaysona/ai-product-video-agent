"""Unit tests for TikTok chunk upload planning in tiktok_upload.py."""

import unittest

import tiktok_upload


MB = 1024 * 1024


class ComputeChunkPlanTests(unittest.TestCase):
    def test_single_chunk_for_files_up_to_64mb(self) -> None:
        for size in (1 * MB, 41 * MB, 63 * MB, 64 * MB):
            chunk_size, total_chunks = tiktok_upload._compute_chunk_plan(size)
            self.assertEqual(chunk_size, size)
            self.assertEqual(total_chunks, 1)

    def test_multipart_for_67mb_and_68mb_videos(self) -> None:
        for size in (67 * MB, 68 * MB, 100 * MB):
            chunk_size, total_chunks = tiktok_upload._compute_chunk_plan(size)
            self.assertGreaterEqual(chunk_size, tiktok_upload.MIN_CHUNK_SIZE)
            self.assertLessEqual(chunk_size, tiktok_upload.MAX_SINGLE_CHUNK_SIZE)
            self.assertGreaterEqual(total_chunks, 2)
            self.assertEqual(total_chunks, size // chunk_size)
            # Final chunk (chunk_size + remainder) must stay <= 128 MB
            final_chunk = size - chunk_size * (total_chunks - 1)
            self.assertLessEqual(final_chunk, 128 * MB)

    def test_custom_smaller_chunk_size_clamped_to_valid_range(self) -> None:
        chunk_size, total_chunks = tiktok_upload._compute_chunk_plan(35 * MB, chunk_size=10 * MB)
        self.assertEqual(chunk_size, 10 * MB)
        self.assertEqual(total_chunks, 3)


if __name__ == "__main__":
    unittest.main()
