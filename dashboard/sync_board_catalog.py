"""Sync local product captions JSONs, 3-duration Drive video IDs, and thumbnails into dashboard/data/initial-catalog.json."""

from __future__ import annotations

import json
from pathlib import Path
from PIL import Image


REPO_ROOT = Path(__file__).resolve().parent.parent
DASHBOARD_DIR = Path(__file__).resolve().parent
MEDIA_ROOT = DASHBOARD_DIR / "public" / "media" / "thumbnails"
CATALOG_OUT = DASHBOARD_DIR / "data" / "initial-catalog.json"
DRIVE_IDS_PATH = REPO_ROOT / "temp" / "drive_catalog_ids.json"


def _resolve_duration_ids(vname: str, vid_map: dict[str, str]) -> dict[str, str]:
    """Resolve Short (10-15s), Normal (20-45s), and Long (50s+) Drive file IDs.

    Supports both the 3-tier naming convention (*_Short.mp4, *_Normal.mp4, *_Long.mp4)
    and legacy folders where an unsuffixed MP4 may optionally have a *_Short.mp4 companion.
    """
    stem = vname[:-4] if vname.lower().endswith(".mp4") else vname
    for suffix in ("_Short", "_Normal", "_Long"):
        if stem.endswith(suffix):
            stem = stem[: -len(suffix)]
            break

    short_id = vid_map.get(f"{stem}_Short.mp4", "")
    normal_id = vid_map.get(f"{stem}_Normal.mp4", "")
    long_id = vid_map.get(f"{stem}_Long.mp4", "")
    legacy_id = vid_map.get(f"{stem}.mp4", "") or vid_map.get(vname, "")

    if normal_id or long_id:
        primary_id = normal_id or long_id or short_id or legacy_id
    elif legacy_id and short_id:
        # Legacy >45s cut + <=45s companion: map legacy original to Long and companion to Normal
        long_id = legacy_id
        normal_id = short_id
        short_id = ""
        primary_id = long_id
    else:
        normal_id = legacy_id
        primary_id = legacy_id

    return {
        "driveFileId": primary_id,
        "shortDriveFileId": short_id,
        "normalDriveFileId": normal_id,
        "longDriveFileId": long_id,
    }


def sync_catalog(sources: list[tuple[str, str, str, str, bool]]) -> dict:
    drive_ids = json.loads(DRIVE_IDS_PATH.read_text(encoding="utf-8")) if DRIVE_IDS_PATH.is_file() else {}
    MEDIA_ROOT.mkdir(parents=True, exist_ok=True)
    CATALOG_OUT.parent.mkdir(parents=True, exist_ok=True)

    catalog = []
    for slug, title, post_json_rel, thumb_dir_rel, already_uploaded in sources:
        post_json_path = REPO_ROOT / post_json_rel
        thumb_dir_path = REPO_ROOT / thumb_dir_rel
        if not post_json_path.is_file():
            continue
        d = json.loads(post_json_path.read_text(encoding="utf-8"))
        d_ids = drive_ids.get(slug, {})
        vid_map = d_ids.get("videos", {})
        th_map = d_ids.get("thumbs", {})

        out_tdir = MEDIA_ROOT / slug
        out_tdir.mkdir(parents=True, exist_ok=True)
        thumbs = []
        if thumb_dir_path.is_dir():
            for idx, tf in enumerate(sorted(thumb_dir_path.glob("*.jpg")), start=1):
                dst = out_tdir / tf.name
                img = Image.open(tf).convert("RGB")
                img.save(dst, "JPEG", quality=86, optimize=True, progressive=True)
                acct, dname = ("1", "Armando") if idx <= 3 else (("2", "Jayson") if idx <= 6 else ("3", "Mary Jane"))
                thumbs.append(
                    {
                        "id": f"t{idx}",
                        "index": idx,
                        "account": acct,
                        "displayName": dname,
                        "filename": tf.name,
                        "imageUrl": f"/media/thumbnails/{slug}/{tf.name}",
                        "downloadUrl": f"/api/thumbnails/{slug}/{tf.name}",
                        "driveFileId": th_map.get(tf.name, ""),
                        "used": False,
                    }
                )

        posts = []
        for p in d.get("posts", []):
            idx = int(p.get("index", len(posts) + 1))
            vname = Path(p.get("video_path", f"Video_{idx}.mp4")).name
            full = (p.get("full_post_text") or p.get("full_text") or "").strip()
            cap = (p.get("caption") or "").strip()
            tags = p.get("hashtags", [])
            tag_str = " ".join(tags) if isinstance(tags, list) else str(tags)
            if not cap and full:
                cap = full.split("\n\n")[0].strip()
            dur_ids = _resolve_duration_ids(vname, vid_map)
            posts.append(
                {
                    "id": f"v{idx}",
                    "index": idx,
                    "account": str(p.get("account", "")),
                    "displayName": p.get("display_name", ""),
                    "videoFilename": vname,
                    **dur_ids,
                    "caption": cap,
                    "hashtags": tag_str,
                    "draftStatus": "SEND_TO_USER_INBOX" if already_uploaded else "NOT_UPLOADED",
                    "posted": False,
                }
            )

        catalog.append(
            {
                "id": slug,
                "name": title,
                "language": d.get("language", "Taglish"),
                "videoFolderId": d_ids.get("videoFolderId", ""),
                "thumbFolderId": d_ids.get("thumbFolderId", ""),
                "used": False,
                "posts": posts,
                "thumbnails": thumbs,
            }
        )

    CATALOG_OUT.write_text(json.dumps(catalog, ensure_ascii=False, indent=2), encoding="utf-8")
    return {"products": len(catalog), "thumbnails": sum(len(c["thumbnails"]) for c in catalog)}


if __name__ == "__main__":
    default_sources = [
        ("brown_leather_sling_bag_01", "Brown Leather Sling Bag 01", "temp/brown_leather_sling_bag_01_tiktok_post.json", "output/brown_leather_sling_bag_01_thumbnails", True),
        ("sun_shades_01", "Sun Shades 01", "temp/20261223_sun_shades_01_9styles_tiktok_post.json", "output/sun_shades_01_thumbnails", True),
        ("omega_tumbler_green", "Omega Tumbler Green", "temp/20261222_omega_tumbler_green_9styles_tiktok_post.json", "output/omega_tumbler_green_thumbnails", True),
        ("omega_tumbler_gray", "Omega Tumbler Gray", "temp/20261220_omega_tumbler_gray_9styles_tiktok_post.json", "output/omega_tumbler_gray_thumbnails", True),
    ]
    print(json.dumps(sync_catalog(default_sources)))
