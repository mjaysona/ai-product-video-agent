"""Upload rendered product videos and thumbnails into the writable Google Drive root folder.

Target Google Drive layout (Option A — created directly inside the writable `Product Videos/`
root folder so `gdrive` never hits Google Drive's `drive.file` 404/permission block on
pre-existing user-created product subfolders):

    Product Videos/                        <-- writable root folder (--root-folder-id)
    └── <Product Name> - Outputs/          <-- app-owned product output folder
        ├── 9 Styles/                      <-- rendered videos (+ any *_Short.mp4 companions)
        │   ├── 01_...mp4
        │   └── ...
        └── Thumbnails/                    <-- sibling folder (NEVER nested inside 9 Styles/)
            ├── 01_...jpg
            └── ...

If a file with the same name already exists inside the target subfolder, it is updated
in-place (`gdrive mutate update`) to avoid duplicates and preserve Drive file IDs/links.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys


DEFAULT_VIDEOS_FOLDER_NAME = "9 Styles"
DEFAULT_THUMBNAILS_FOLDER_NAME = "Thumbnails"
DEFAULT_OUTPUT_FOLDER_SUFFIX = " - Outputs"
VIDEO_EXTENSIONS = {".mp4", ".mov", ".m4v", ".webm"}
IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp"}


class DrivePermissionError(RuntimeError):
    """Raised when gdrive lacks write/visibility access to a Drive folder."""


def _find_gdrive() -> str:
    exe = shutil.which("gdrive")
    if not exe:
        raise FileNotFoundError("Required executable 'gdrive' was not found on PATH.")
    return exe


def _extract_drive_id(resp: str | dict | list) -> str:
    """Extract a Google Drive file/folder ID from JSON dict or plain-text gdrive mutate output."""
    if isinstance(resp, dict) and resp.get("id"):
        return str(resp["id"])
    if isinstance(resp, str):
        m = re.search(r"\bID:\s*([a-zA-Z0-9_-]{10,})", resp)
        if m:
            return m.group(1)
        m2 = re.search(r"/folders/([a-zA-Z0-9_-]{10,})|/file/d/([a-zA-Z0-9_-]{10,})", resp)
        if m2:
            return m2.group(1) or m2.group(2)
    return ""


def format_output_folder_name(product_name: str, suffix: str = DEFAULT_OUTPUT_FOLDER_SUFFIX) -> str:
    """Return `<Product Name> - Outputs` without duplicating the suffix if already present."""
    clean = product_name.strip()
    if not clean:
        raise ValueError("product_name cannot be empty.")
    if suffix and not clean.lower().endswith(suffix.lower()):
        return f"{clean}{suffix}"
    return clean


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

    # Note: gdrive `mutate mkdir` prints plain text (only `readonly` commands output JSON).
    created = _run_gdrive(["mutate", "mkdir", name, "--parent", parent_id], expect_json=False)
    created_id = _extract_drive_id(created)
    if created_id:
        return created_id
    # Re-list parent folder to reliably resolve the newly created folder's Drive ID.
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
                expect_json=False,
            )
            file_id = _extract_drive_id(resp)
            results.append({"name": file_path.name, "id": file_id, "action": "uploaded"})
    return results


def upload_product_outputs(
    *,
    root_folder_id: str | None = None,
    product_name: str | None = None,
    product_folder_id: str | None = None,
    videos_dir: Path | None = None,
    thumbnails_dir: Path | None = None,
    videos_folder_name: str = DEFAULT_VIDEOS_FOLDER_NAME,
    thumbnails_folder_name: str = DEFAULT_THUMBNAILS_FOLDER_NAME,
    output_folder_suffix: str = DEFAULT_OUTPUT_FOLDER_SUFFIX,
    fallback_root_id: str | None = None,
    allow_fallback: bool = False,
    update_existing: bool = True,
) -> dict:
    """Upload videos and thumbnails as SIBLING folders under `<root>/<Product Name> - Outputs/`.

    Recommended Option A layout (avoids Google Drive `drive.file` scope blocks on pre-existing
    source product subfolders):
      - `<root_folder_id>/<Product Name> - Outputs/<videos_folder_name>/`      (default: `9 Styles/`)
      - `<root_folder_id>/<Product Name> - Outputs/<thumbnails_folder_name>/`  (default: `Thumbnails/`)

    If `root_folder_id` is omitted and only `product_folder_id` is supplied, uploads directly as
    siblings inside `product_folder_id` (backward-compatible direct mode).
    """
    if videos_dir is None and thumbnails_dir is None:
        raise ValueError("Provide at least one of videos_dir or thumbnails_dir.")

    used_fallback = False
    output_folder_name: str | None = None

    if root_folder_id:
        if not product_name or not product_name.strip():
            raise ValueError("product_name is required when uploading into root_folder_id.")
        output_folder_name = format_output_folder_name(product_name, suffix=output_folder_suffix)
        target_root_id = ensure_subfolder(root_folder_id, output_folder_name)
    elif product_folder_id:
        target_root_id = product_folder_id
        try:
            writable = check_folder_writable(product_folder_id)
            if not writable:
                raise DrivePermissionError(
                    f"gdrive does not have canAddChildren permission on folder '{product_folder_id}'."
                )
        except DrivePermissionError as exc:
            if not allow_fallback or not fallback_root_id or not product_name:
                raise DrivePermissionError(
                    f"Cannot write into Drive folder '{product_folder_id}' ({exc}). "
                    "Use --root-folder-id <PRODUCT_VIDEOS_ROOT_ID> --product-name '<Name>' "
                    "to create '<Name> - Outputs/' directly in the writable root folder."
                ) from exc
            output_folder_name = format_output_folder_name(product_name, suffix=output_folder_suffix)
            target_root_id = ensure_subfolder(fallback_root_id, output_folder_name)
            used_fallback = True
    else:
        raise ValueError("Provide --root-folder-id + --product-name (recommended) or --product-folder-id.")

    summary: dict = {
        "root_folder_id": root_folder_id or fallback_root_id,
        "source_product_folder_id": product_folder_id,
        "output_folder_name": output_folder_name,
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


DEFAULT_COLAB_NOTEBOOK_PATH = Path(__file__).resolve().parent / "colab_pipeline.ipynb"
JSON_EXTENSIONS = {".json"}


def configure_colab_notebook(
    notebook_path: Path,
    *,
    product_folder_name: str,
    plans_folder_override: str = "",
    thumbs_crop_folder_override: str = "",
    videos_out_subfolder: str = DEFAULT_VIDEOS_FOLDER_NAME,
    run_render_videos: bool = True,
    run_gpu_thumbnails: bool = True,
    auto_shutdown_gpu: bool = True,
    github_branch: str | None = None,
) -> Path:
    """Update Cell 1 #@param configuration fields in colab_pipeline.ipynb cleanly."""
    nb = json.loads(notebook_path.read_text(encoding="utf-8"))
    replacements: dict[str, str] = {
        "PRODUCT_FOLDER_NAME": f'PRODUCT_FOLDER_NAME = {json.dumps(product_folder_name)} #@param {{type:"string"}}\n',
        "PLANS_FOLDER_OVERRIDE": f'PLANS_FOLDER_OVERRIDE = {json.dumps(plans_folder_override)} #@param {{type:"string"}}\n',
        "THUMBS_CROP_FOLDER_OVERRIDE": f'THUMBS_CROP_FOLDER_OVERRIDE = {json.dumps(thumbs_crop_folder_override)} #@param {{type:"string"}}\n',
        "VIDEOS_OUT_SUBFOLDER": f'VIDEOS_OUT_SUBFOLDER = {json.dumps(videos_out_subfolder)} #@param {{type:"string"}}\n',
        "RUN_RENDER_VIDEOS": f'RUN_RENDER_VIDEOS = {bool(run_render_videos)} #@param {{type:"boolean"}}\n',
        "RUN_GPU_THUMBNAILS": f'RUN_GPU_THUMBNAILS = {bool(run_gpu_thumbnails)} #@param {{type:"boolean"}}\n',
        "AUTO_SHUTDOWN_GPU": f'AUTO_SHUTDOWN_GPU = {bool(auto_shutdown_gpu)} #@param {{type:"boolean"}}',
    }
    if github_branch is not None:
        replacements["GITHUB_BRANCH"] = f'GITHUB_BRANCH = {json.dumps(github_branch)} #@param {{type:"string"}}\n'

    config_cell = None
    for cell in nb.get("cells", []):
        if cell.get("cell_type") == "code" and any("PRODUCT_FOLDER_NAME" in line for line in cell.get("source", [])):
            config_cell = cell
            break
    if config_cell is None:
        raise ValueError(f"Could not locate Configuration cell in {notebook_path}")

    new_source: list[str] = []
    seen: set[str] = set()
    for line in config_cell["source"]:
        matched_key = None
        for key in replacements:
            if line.lstrip().startswith(f"{key} ="):
                matched_key = key
                break
        if matched_key is not None:
            val = replacements[matched_key]
            # Keep trailing newline consistent with original cell lines
            if line.endswith("\n") and not val.endswith("\n"):
                val += "\n"
            elif not line.endswith("\n") and val.endswith("\n"):
                val = val.rstrip("\n")
            new_source.append(val)
            seen.add(matched_key)
        else:
            new_source.append(line)

    config_cell["source"] = new_source
    notebook_path.write_text(json.dumps(nb, indent=2) + "\n", encoding="utf-8")
    return notebook_path


def stage_colab_job(
    *,
    staging_root_id: str,
    product_name: str,
    plans_dir: Path | None = None,
    analysis_file: Path | None = None,
    thumb_crops_dir: Path | None = None,
    staging_folder_name: str | None = None,
    videos_out_subfolder: str = DEFAULT_VIDEOS_FOLDER_NAME,
    notebook_path: Path = DEFAULT_COLAB_NOTEBOOK_PATH,
    colab_notebook_id: str | None = None,
    auto_shutdown_gpu: bool = True,
    update_existing: bool = True,
) -> dict:
    """Stage plan JSONs, scene-analysis.json, and optional thumb crops to Drive & update Colab notebook."""
    if plans_dir is None and thumb_crops_dir is None:
        raise ValueError("Provide at least one of plans_dir or thumb_crops_dir for --stage-colab.")

    job_folder_name = (staging_folder_name or f"{product_name} - Colab Job").strip()
    job_folder_id = ensure_subfolder(staging_root_id, job_folder_name)

    plans_override = ""
    uploaded_plans: list[dict] = []
    if plans_dir is not None:
        plans_drive_id = ensure_subfolder(job_folder_id, "plans")
        uploaded_plans = upload_directory_files(
            plans_dir,
            plans_drive_id,
            allowed_extensions=JSON_EXTENSIONS,
            update_existing=update_existing,
        )
        if analysis_file is not None:
            if not analysis_file.is_file():
                raise FileNotFoundError(f"Analysis file not found: {analysis_file}")
            existing_entries = list_folder_entries(plans_drive_id) if update_existing else []
            existing = find_child_by_name(existing_entries, analysis_file.name, folder_only=False) if update_existing else None
            if existing and existing.get("id"):
                fid = str(existing["id"])
                _run_gdrive(["mutate", "update", fid, str(analysis_file)])
                uploaded_plans.append({"name": analysis_file.name, "id": fid, "action": "updated"})
            else:
                resp = _run_gdrive(["mutate", "upload", str(analysis_file), "--parent", plans_drive_id], expect_json=False)
                fid = _extract_drive_id(resp)
                uploaded_plans.append({"name": analysis_file.name, "id": fid, "action": "uploaded"})
        plans_override = f"{job_folder_name}/plans"

    thumbs_override = ""
    uploaded_crops: list[dict] = []
    if thumb_crops_dir is not None:
        crops_drive_id = ensure_subfolder(job_folder_id, "thumb_crops")
        uploaded_crops = upload_directory_files(
            thumb_crops_dir,
            crops_drive_id,
            allowed_extensions=IMAGE_EXTENSIONS,
            update_existing=update_existing,
        )
        thumbs_override = f"{job_folder_name}/thumb_crops"

    configure_colab_notebook(
        notebook_path,
        product_folder_name=product_name,
        plans_folder_override=plans_override,
        thumbs_crop_folder_override=thumbs_override,
        videos_out_subfolder=videos_out_subfolder,
        run_render_videos=plans_dir is not None,
        run_gpu_thumbnails=thumb_crops_dir is not None,
        auto_shutdown_gpu=auto_shutdown_gpu,
    )

    notebook_url = None
    if colab_notebook_id:
        _run_gdrive(["mutate", "update", colab_notebook_id, str(notebook_path)])
        notebook_url = f"https://colab.research.google.com/drive/{colab_notebook_id}"

    return {
        "mode": "stage_colab",
        "product_name": product_name,
        "staging_folder_name": job_folder_name,
        "staging_folder_id": job_folder_id,
        "plans_folder_override": plans_override,
        "thumbs_crop_folder_override": thumbs_override,
        "videos_out_subfolder": videos_out_subfolder,
        "plans_files": uploaded_plans,
        "thumb_crop_files": uploaded_crops,
        "colab_notebook_id": colab_notebook_id,
        "colab_notebook_url": notebook_url,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=(
            "Upload rendered 9-style videos and thumbnails as sibling folders inside "
            "<Product Videos Root>/<Product Name> - Outputs/ (9 Styles/ and Thumbnails/), "
            "or stage plans/crops and configure colab_pipeline.ipynb for a 1-click Google Colab GPU run."
        )
    )
    parser.add_argument(
        "--stage-colab",
        action="store_true",
        help="Stage plans/scene-analysis/thumb crops to Drive and pre-configure colab_pipeline.ipynb",
    )
    parser.add_argument(
        "--root-folder-id",
        default=None,
        help="Writable Google Drive Product Videos root folder ID (recommended Option A: creates '<Product Name> - Outputs/' directly in root)",
    )
    parser.add_argument(
        "--output-folder-suffix",
        default=DEFAULT_OUTPUT_FOLDER_SUFFIX,
        help=f"Suffix appended to --product-name under --root-folder-id (default: '{DEFAULT_OUTPUT_FOLDER_SUFFIX}')",
    )
    parser.add_argument(
        "--product-folder-id",
        default=None,
        help="Optional direct writable Drive folder ID (only use if gdrive has write access directly inside that folder)",
    )
    parser.add_argument("--videos-dir", type=Path, default=None, help="Local directory containing rendered .mp4 videos")
    parser.add_argument("--thumbnails-dir", type=Path, default=None, help="Local directory containing generated thumbnails")
    parser.add_argument(
        "--videos-folder-name",
        default=DEFAULT_VIDEOS_FOLDER_NAME,
        help=f"Subfolder name for rendered videos (default: '{DEFAULT_VIDEOS_FOLDER_NAME}')",
    )
    parser.add_argument(
        "--thumbnails-folder-name",
        default=DEFAULT_THUMBNAILS_FOLDER_NAME,
        help=f"Sibling subfolder name for thumbnails (default: '{DEFAULT_THUMBNAILS_FOLDER_NAME}')",
    )
    parser.add_argument(
        "--fallback-root-id",
        default=None,
        help="Optional fallback parent Drive folder ID (used ONLY when --product-folder-id is blocked and --allow-fallback is set)",
    )
    parser.add_argument(
        "--product-name",
        default=None,
        help="Product name (required with --root-folder-id, --allow-fallback, or --stage-colab)",
    )
    parser.add_argument(
        "--allow-fallback",
        action="store_true",
        help="Allow falling back to <fallback-root-id>/<product-name> - Outputs/ if --product-folder-id is blocked",
    )
    parser.add_argument(
        "--staging-root-id",
        default=None,
        help="Writable Drive Product Videos root folder ID for --stage-colab",
    )
    parser.add_argument(
        "--staging-folder-name",
        default=None,
        help="Optional custom staging subfolder name under --staging-root-id for --stage-colab",
    )
    parser.add_argument("--plans-dir", type=Path, default=None, help="Local directory of plan JSONs for --stage-colab")
    parser.add_argument("--analysis-file", type=Path, default=None, help="Local scene-analysis.json for --stage-colab")
    parser.add_argument("--thumb-crops-dir", type=Path, default=None, help="Local dead-centered 9:16 crop folder for --stage-colab")
    parser.add_argument(
        "--notebook-path",
        type=Path,
        default=DEFAULT_COLAB_NOTEBOOK_PATH,
        help="Path to local colab_pipeline.ipynb to configure for --stage-colab",
    )
    parser.add_argument(
        "--colab-notebook-id",
        default=None,
        help="Drive file ID of colab_pipeline.ipynb to update in-place after staging",
    )
    parser.add_argument(
        "--no-auto-shutdown",
        action="store_true",
        help="Set AUTO_SHUTDOWN_GPU=False in colab_pipeline.ipynb when using --stage-colab",
    )
    parser.add_argument(
        "--no-update-existing",
        action="store_true",
        help="Always create new Drive files instead of updating matching filenames in-place",
    )
    args = parser.parse_args(argv)

    if args.stage_colab:
        if not args.staging_root_id or not args.product_name:
            parser.error("--stage-colab requires --staging-root-id and --product-name.")
        result = stage_colab_job(
            staging_root_id=args.staging_root_id,
            product_name=args.product_name,
            plans_dir=args.plans_dir,
            analysis_file=args.analysis_file,
            thumb_crops_dir=args.thumb_crops_dir,
            staging_folder_name=args.staging_folder_name,
            videos_out_subfolder=args.videos_folder_name,
            notebook_path=args.notebook_path,
            colab_notebook_id=args.colab_notebook_id,
            auto_shutdown_gpu=not args.no_auto_shutdown,
            update_existing=not args.no_update_existing,
        )
        print(json.dumps(result, indent=2))
        return 0

    if not args.root_folder_id and not args.product_folder_id:
        parser.error("Provide --root-folder-id + --product-name (recommended) or --product-folder-id.")
    if args.root_folder_id and not args.product_name:
        parser.error("--product-name is required when using --root-folder-id.")

    result = upload_product_outputs(
        root_folder_id=args.root_folder_id,
        product_name=args.product_name,
        product_folder_id=args.product_folder_id,
        videos_dir=args.videos_dir,
        thumbnails_dir=args.thumbnails_dir,
        videos_folder_name=args.videos_folder_name,
        thumbnails_folder_name=args.thumbnails_folder_name,
        output_folder_suffix=args.output_folder_suffix,
        fallback_root_id=args.fallback_root_id,
        allow_fallback=args.allow_fallback,
        update_existing=not args.no_update_existing,
    )
    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
