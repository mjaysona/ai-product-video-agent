"""Upload rendered product videos and thumbnails into the source Google Drive product folder.

Target Google Drive layout inside the source product folder that was used:

    <Source Product Folder>/
    ├── <original raw source clips...>
    ├── 9 Styles/          <-- rendered videos folder (--videos-folder-name, default: "9 Styles")
    │   ├── 01_...mp4
    │   └── ...
    └── Thumbnails/        <-- sibling folder directly in the source product root (NOT inside 9 Styles/)
        ├── 01_...jpg
        └── ...

If a file with the same name already exists inside the target subfolder, it is updated
in-place (`gdrive mutate update`) to avoid duplicates and preserve Drive file IDs/links.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import shutil
import subprocess
import sys


DEFAULT_VIDEOS_FOLDER_NAME = "9 Styles"
DEFAULT_THUMBNAILS_FOLDER_NAME = "Thumbnails"
VIDEO_EXTENSIONS = {".mp4", ".mov", ".m4v", ".webm"}
IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp"}


class DrivePermissionError(RuntimeError):
    """Raised when gdrive lacks write/visibility access to a pre-existing Drive folder."""


def _find_gdrive() -> str:
    exe = shutil.which("gdrive")
    if not exe:
        raise FileNotFoundError("Required executable 'gdrive' was not found on PATH.")
    return exe


def _run_gdrive(args: list[str], *, expect_json: bool = False) -> str | dict | list:
    cmd = [_find_gdrive(), *args]
    if expect_json and "--json" not in cmd:
        cmd.append("--json")
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        err = (proc.stderr or proc.stdout or "").strip()
        lower = err.lower()
        if "permission denied" in lower or "error 404" in lower or "notfound" in lower:
            raise DrivePermissionError(err)
        raise RuntimeError(f"gdrive command failed ({' '.join(args)}): {err}")
    out = proc.stdout.strip()
    if expect_json:
        return json.loads(out) if out else {}
    return out


def check_folder_writable(folder_id: str) -> bool:
    """Return True if gdrive can read and add children to folder_id; raise DrivePermissionError if blocked."""
    data = _run_gdrive(
        ["readonly", "capabilities", folder_id, "--filter", "canAddChildren,canEdit"],
        expect_json=True,
    )
    if isinstance(data, dict):
        caps = data.get("capabilities", data)
        if isinstance(caps, dict):
            if "canAddChildren" in caps:
                return bool(caps["canAddChildren"])
            if "canEdit" in caps:
                return bool(caps["canEdit"])
    return True


def list_folder_entries(folder_id: str) -> list[dict]:
    """List direct children of a Google Drive folder as normalized dicts."""
    raw = _run_gdrive(["readonly", "ls", folder_id], expect_json=True)
    if isinstance(raw, list):
        return raw
    if isinstance(raw, dict):
        for key in ("files", "items", "entries"):
            if isinstance(raw.get(key), list):
                return raw[key]
    return []


def find_child_by_name(entries: list[dict], name: str, *, folder_only: bool = False) -> dict | None:
    """Return the first Drive entry matching exact name (optionally restricted to folders)."""
    for entry in entries:
        if entry.get("name") != name:
            continue
        mime = str(entry.get("mimeType") or entry.get("type") or "")
        is_folder = mime == "application/vnd.google-apps.folder" or mime == "folder"
        if folder_only and not is_folder:
            continue
        return entry
    return None


def ensure_subfolder(parent_id: str, name: str) -> str:
    """Return the ID of child folder `name` under `parent_id`, creating it if absent."""
    entries = list_folder_entries(parent_id)
    existing = find_child_by_name(entries, name, folder_only=True)
    if existing and existing.get("id"):
        return str(existing["id"])

    created = _run_gdrive(["mutate", "mkdir", name, "--parent", parent_id], expect_json=True)
    if isinstance(created, dict) and created.get("id"):
        return str(created["id"])
    # Re-list if CLI returned non-JSON or alternate schema
    entries_after = list_folder_entries(parent_id)
    found = find_child_by_name(entries_after, name, folder_only=True)
    if found and found.get("id"):
        return str(found["id"])
    raise RuntimeError(f"Created subfolder '{name}' under '{parent_id}' but could not resolve its Drive ID.")


def upload_directory_files(
    local_dir: Path,
    drive_folder_id: str,
    *,
    allowed_extensions: set[str],
    update_existing: bool = True,
) -> list[dict]:
    """Upload matching files from local_dir into drive_folder_id (updating existing files in-place)."""
    if not local_dir.is_dir():
        raise FileNotFoundError(f"Local directory does not exist: {local_dir}")

    files = sorted(
        p for p in local_dir.iterdir()
        if p.is_file() and p.suffix.lower() in allowed_extensions
    )
    if not files:
        return []

    existing_entries = list_folder_entries(drive_folder_id) if update_existing else []
    results: list[dict] = []
    for file_path in files:
        existing = find_child_by_name(existing_entries, file_path.name, folder_only=False) if update_existing else None
        if existing and existing.get("id"):
            file_id = str(existing["id"])
            _run_gdrive(["mutate", "update", file_id, str(file_path)])
            results.append({"name": file_path.name, "id": file_id, "action": "updated"})
        else:
            resp = _run_gdrive(
                ["mutate", "upload", str(file_path), "--parent", drive_folder_id],
                expect_json=True,
            )
            file_id = str(resp.get("id", "")) if isinstance(resp, dict) else ""
            results.append({"name": file_path.name, "id": file_id, "action": "uploaded"})
    return results


def upload_product_outputs(
    product_folder_id: str,
    *,
    videos_dir: Path | None = None,
    thumbnails_dir: Path | None = None,
    videos_folder_name: str = DEFAULT_VIDEOS_FOLDER_NAME,
    thumbnails_folder_name: str = DEFAULT_THUMBNAILS_FOLDER_NAME,
    fallback_root_id: str | None = None,
    product_name: str | None = None,
    allow_fallback: bool = False,
    update_existing: bool = True,
) -> dict:
    """Upload videos and thumbnails as SIBLING folders directly inside `product_folder_id`.

    Layout inside target root folder:
      - `<target_root>/<videos_folder_name>/`      (default: `9 Styles/`)
      - `<target_root>/<thumbnails_folder_name>/`  (default: `Thumbnails/`)
    """
    if videos_dir is None and thumbnails_dir is None:
        raise ValueError("Provide at least one of videos_dir or thumbnails_dir.")

    target_root_id = product_folder_id
    used_fallback = False

    try:
        writable = check_folder_writable(product_folder_id)
        if not writable:
            raise DrivePermissionError(
                f"gdrive does not have canAddChildren permission on source folder '{product_folder_id}'."
            )
    except DrivePermissionError as exc:
        if not allow_fallback or not fallback_root_id or not product_name:
            raise DrivePermissionError(
                f"Cannot write into source Drive folder '{product_folder_id}' ({exc}). "
                "Grant gdrive access / attach this specific product folder in Project Resources "
                f"(https://drive.google.com/drive/folders/{product_folder_id}), "
                "or re-run with --allow-fallback --fallback-root-id <ROOT_ID> --product-name '<Name>'."
            ) from exc
        target_root_id = ensure_subfolder(fallback_root_id, product_name.strip())
        used_fallback = True

    summary: dict = {
        "source_product_folder_id": product_folder_id,
        "target_root_folder_id": target_root_id,
        "target_root_url": f"https://drive.google.com/drive/folders/{target_root_id}",
        "used_fallback": used_fallback,
        "videos": None,
        "thumbnails": None,
    }

    if videos_dir is not None:
        videos_drive_id = ensure_subfolder(target_root_id, videos_folder_name)
        uploaded_videos = upload_directory_files(
            videos_dir,
            videos_drive_id,
            allowed_extensions=VIDEO_EXTENSIONS,
            update_existing=update_existing,
        )
        summary["videos"] = {
            "folder_name": videos_folder_name,
            "parent_folder_id": target_root_id,
            "folder_id": videos_drive_id,
            "folder_url": f"https://drive.google.com/drive/folders/{videos_drive_id}",
            "files": uploaded_videos,
        }

    if thumbnails_dir is not None:
        # IMPORTANT: Thumbnails folder is created directly inside target_root_id
        # (sibling of the 9-videos folder, NEVER nested inside the 9-videos folder).
        thumbs_drive_id = ensure_subfolder(target_root_id, thumbnails_folder_name)
        uploaded_thumbs = upload_directory_files(
            thumbnails_dir,
            thumbs_drive_id,
            allowed_extensions=IMAGE_EXTENSIONS,
            update_existing=update_existing,
        )
        summary["thumbnails"] = {
            "folder_name": thumbnails_folder_name,
            "parent_folder_id": target_root_id,
            "folder_id": thumbs_drive_id,
            "folder_url": f"https://drive.google.com/drive/folders/{thumbs_drive_id}",
            "files": uploaded_thumbs,
        }

    return summary


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=(
            "Upload rendered 9-style videos and thumbnails as sibling folders directly inside "
            "the source Google Drive product folder (<SourceFolder>/9 Styles and <SourceFolder>/Thumbnails)."
        )
    )
    parser.add_argument(
        "--product-folder-id",
        required=True,
        help="Google Drive folder ID of the source product folder that was used (e.g. Omega Tumbler Gray)",
    )
    parser.add_argument("--videos-dir", type=Path, default=None, help="Local directory containing rendered .mp4 videos")
    parser.add_argument("--thumbnails-dir", type=Path, default=None, help="Local directory containing generated thumbnails")
    parser.add_argument(
        "--videos-folder-name",
        default=DEFAULT_VIDEOS_FOLDER_NAME,
        help=f"Subfolder name for rendered videos inside the source product folder (default: '{DEFAULT_VIDEOS_FOLDER_NAME}')",
    )
    parser.add_argument(
        "--thumbnails-folder-name",
        default=DEFAULT_THUMBNAILS_FOLDER_NAME,
        help=f"Sibling subfolder name for thumbnails inside the source product folder (default: '{DEFAULT_THUMBNAILS_FOLDER_NAME}')",
    )
    parser.add_argument(
        "--fallback-root-id",
        default=None,
        help="Optional fallback parent Drive folder ID (used ONLY when --allow-fallback is set)",
    )
    parser.add_argument(
        "--product-name",
        default=None,
        help="Product folder name to create under --fallback-root-id when --allow-fallback is used",
    )
    parser.add_argument(
        "--allow-fallback",
        action="store_true",
        help="Allow falling back to <fallback-root-id>/<product-name>/ if gdrive lacks write access to --product-folder-id",
    )
    parser.add_argument(
        "--no-update-existing",
        action="store_true",
        help="Always create new Drive files instead of updating matching filenames in-place",
    )
    args = parser.parse_args(argv)

    result = upload_product_outputs(
        product_folder_id=args.product_folder_id,
        videos_dir=args.videos_dir,
        thumbnails_dir=args.thumbnails_dir,
        videos_folder_name=args.videos_folder_name,
        thumbnails_folder_name=args.thumbnails_folder_name,
        fallback_root_id=args.fallback_root_id,
        product_name=args.product_name,
        allow_fallback=args.allow_fallback,
        update_existing=not args.no_update_existing,
    )
    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
