"""Upload edited vertical product videos to Facebook Pages as Reels (DRAFT by default)
via the official Meta Graph API (3-phase Reels Publishing API).

Supports:
- Multiple Facebook Pages via slots `1`, `2`, `3` matching TikTok accounts:
    FB_PAGE_ID_1 / FB_PAGE_TOKEN_1 / FB_PAGE_NAME_1  (Account 1 — Armando)
    FB_PAGE_ID_2 / FB_PAGE_TOKEN_2 / FB_PAGE_NAME_2  (Account 2 — Jayson)
    FB_PAGE_ID_3 / FB_PAGE_TOKEN_3 / FB_PAGE_NAME_3  (Account 3 — Mary Jane)
- Safe default: `video_state=DRAFT` (appears in Meta Business Suite), with optional
  `--state SCHEDULED --scheduled-time <unix_ts>` or `--state PUBLISHED`.
- Attached Reel caption/description + hashtags (`--description` / `--description-file`).
- `--sync-pages` helper to exchange a short-lived User Token (`FB_USER_TOKEN`) +
  `FB_APP_ID` + `FB_APP_SECRET` into never-expiring Page Access Tokens for your Pages.
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import time
import urllib.error
import urllib.parse
import urllib.request


DEFAULT_GRAPH_VERSION = "v25.0"
GRAPH_BASE = "https://graph.facebook.com"
RUPLOAD_BASE = "https://rupload.facebook.com"
POLL_TIMEOUT_SECONDS = 240
VALID_STATES = ("DRAFT", "SCHEDULED", "PUBLISHED")


def _read_env_file_key(name: str) -> str:
    for env_path in (Path.cwd() / ".env", Path(__file__).resolve().parent / ".env"):
        if not env_path.is_file():
            continue
        for raw_line in env_path.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, _, v = line.partition("=")
            if k.strip() == name:
                val = v.strip()
                if len(val) >= 2 and val[0] == val[-1] and val[0] in ("'", '"'):
                    val = val[1:-1]
                if val:
                    return val
    return ""


def _get_config_value(name: str) -> str:
    env_val = _read_env_file_key(name)
    if env_val:
        return env_val
    return os.environ.get(name, "").strip()


def _upsert_env_keys(updates: dict[str, str], env_path: Path | None = None) -> None:
    for k, v in updates.items():
        os.environ[k] = v
    target = env_path or (Path.cwd() / ".env")
    if target.is_file():
        lines = target.read_text(encoding="utf-8").splitlines()
    elif target.parent.exists():
        lines = []
    else:
        return
    prefixes = tuple(f"{k}=" for k in updates)
    kept = [line for line in lines if not line.strip().startswith(prefixes)]
    for k, v in updates.items():
        kept.append(f"{k}={v}")
    target.write_text("\n".join(kept) + "\n", encoding="utf-8")


def _account_suffix(account: str | None) -> str:
    if not account:
        return ""
    cleaned = "".join(ch if ch.isalnum() else "_" for ch in account.strip().upper()).strip("_")
    return f"_{cleaned}" if cleaned else ""


def _graph_version() -> str:
    return _get_config_value("FB_GRAPH_VERSION") or DEFAULT_GRAPH_VERSION


def resolve_page_credentials(
    account: str | None = None,
    *,
    explicit_page_id: str | None = None,
    explicit_token: str | None = None,
) -> tuple[str, str, str]:
    """Resolve (page_id, page_token, page_name) for an account slot without printing tokens."""
    suffix = _account_suffix(account)
    page_id = (explicit_page_id or "").strip() or _get_config_value(f"FB_PAGE_ID{suffix}")
    token = (explicit_token or "").strip() or _get_config_value(f"FB_PAGE_TOKEN{suffix}")
    page_name = _get_config_value(f"FB_PAGE_NAME{suffix}")

    if not page_id and suffix:
        page_id = _get_config_value("FB_PAGE_ID")
    if not token and suffix:
        token = _get_config_value("FB_PAGE_TOKEN")
    if not page_name and suffix:
        page_name = _get_config_value("FB_PAGE_NAME")

    return page_id, token, page_name


def list_configured_pages() -> list[dict]:
    """List configured Facebook Page slots (1, 2, 3, or named) without exposing any tokens."""
    discovered: set[str] = set()
    env_keys = list(os.environ.keys())
    for env_path in (Path.cwd() / ".env", Path(__file__).resolve().parent / ".env"):
        if env_path.is_file():
            for raw_line in env_path.read_text(encoding="utf-8").splitlines():
                line = raw_line.strip()
                if line and not line.startswith("#") and "=" in line:
                    env_keys.append(line.split("=", 1)[0].strip())

    for key in env_keys:
        if key == "FB_PAGE_ID":
            discovered.add("default")
        elif key.startswith("FB_PAGE_ID_"):
            slot = key[len("FB_PAGE_ID_") :].strip()
            if slot:
                discovered.add(slot)

    pages: list[dict] = []
    for slot in sorted(discovered):
        acct = None if slot == "default" else slot
        pid, tok, pname = resolve_page_credentials(acct)
        if pid:
            pages.append(
                {
                    "account": slot,
                    "page_id": pid,
                    "page_name": pname or None,
                    "has_token": bool(tok),
                }
            )
    return pages


def _http_json(url: str, *, method: str = "GET", form_data: dict[str, str] | None = None, headers: dict[str, str] | None = None, timeout: float = 60.0) -> dict:
    req_headers = dict(headers or {})
    body: bytes | None = None
    if form_data is not None:
        body = urllib.parse.urlencode(form_data).encode("utf-8")
        req_headers.setdefault("Content-Type", "application/x-www-form-urlencoded")
    req = urllib.request.Request(url, data=body, headers=req_headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        err_body = exc.read().decode("utf-8", errors="replace")[:500]
        raise RuntimeError(f"Facebook API {method} {url.split('?')[0]} failed (HTTP {exc.code}): {err_body}") from exc


def exchange_for_long_lived_user_token(
    short_lived_token: str,
    app_id: str,
    app_secret: str,
    *,
    graph_version: str | None = None,
) -> str:
    """Exchange a short-lived User Access Token for a 60-day long-lived User Access Token."""
    ver = graph_version or _graph_version()
    params = urllib.parse.urlencode(
        {
            "grant_type": "fb_exchange_token",
            "client_id": app_id.strip(),
            "client_secret": app_secret.strip(),
            "fb_exchange_token": short_lived_token.strip(),
        }
    )
    data = _http_json(f"{GRAPH_BASE}/{ver}/oauth/access_token?{params}", method="GET")
    token = str(data.get("access_token") or "").strip()
    if not token:
        raise RuntimeError(f"Failed to exchange for long-lived user token: {data}")
    return token


def fetch_managed_pages(user_access_token: str, *, graph_version: str | None = None) -> list[dict]:
    """Fetch all Facebook Pages managed by the user (returns never-expiring Page tokens when given a long-lived user token)."""
    ver = graph_version or _graph_version()
    params = urllib.parse.urlencode(
        {
            "fields": "id,name,access_token,tasks",
            "access_token": user_access_token.strip(),
        }
    )
    data = _http_json(f"{GRAPH_BASE}/{ver}/me/accounts?{params}", method="GET")
    raw_pages = data.get("data") or []
    result: list[dict] = []
    for p in raw_pages:
        if not isinstance(p, dict) or not p.get("id"):
            continue
        result.append(
            {
                "id": str(p["id"]),
                "name": str(p.get("name") or ""),
                "access_token": str(p.get("access_token") or ""),
                "tasks": p.get("tasks") or [],
            }
        )
    return result


def start_reel_upload_session(
    page_id: str,
    page_token: str,
    *,
    graph_version: str | None = None,
) -> tuple[str, str]:
    """Phase 1: Initialize Facebook Reels upload session on graph.facebook.com."""
    ver = graph_version or _graph_version()
    url = f"{GRAPH_BASE}/{ver}/{page_id}/video_reels"
    data = _http_json(
        url,
        method="POST",
        form_data={
            "upload_phase": "start",
            "access_token": page_token,
        },
    )
    video_id = str(data.get("video_id") or "").strip()
    upload_url = str(data.get("upload_url") or f"{RUPLOAD_BASE}/video-upload/{ver}/{video_id}").strip()
    if not video_id:
        raise RuntimeError(f"Meta Reels start phase returned no video_id: {data}")
    return video_id, upload_url


def upload_reel_file_bytes(
    upload_url: str,
    page_token: str,
    video_path: Path,
    *,
    timeout: float = 300.0,
) -> dict:
    """Phase 2: Upload local MP4 bytes directly to Meta's rupload.facebook.com host."""
    if not video_path.is_file():
        raise FileNotFoundError(f"Video file not found: {video_path}")
    raw_bytes = video_path.read_bytes()
    file_size = len(raw_bytes)
    if file_size <= 0:
        raise ValueError(f"Video file is empty: {video_path}")

    req = urllib.request.Request(
        upload_url,
        data=raw_bytes,
        headers={
            "Authorization": f"OAuth {page_token}",
            "offset": "0",
            "file_size": str(file_size),
            "Content-Type": "application/octet-stream",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = resp.read().decode("utf-8", errors="replace").strip()
            return json.loads(body) if body else {"success": True}
    except urllib.error.HTTPError as exc:
        err_body = exc.read().decode("utf-8", errors="replace")[:500]
        raise RuntimeError(f"Facebook rupload failed (HTTP {exc.code}): {err_body}") from exc


def finish_reel_upload(
    page_id: str,
    page_token: str,
    video_id: str,
    *,
    video_state: str = "DRAFT",
    description: str | None = None,
    title: str | None = None,
    scheduled_publish_time: int | None = None,
    graph_version: str | None = None,
) -> dict:
    """Phase 3: Finalize Reel as DRAFT (default), SCHEDULED, or PUBLISHED."""
    state = (video_state or "DRAFT").strip().upper()
    if state not in VALID_STATES:
        raise ValueError(f"Invalid video_state '{video_state}'. Must be one of: {', '.join(VALID_STATES)}")
    if state == "SCHEDULED":
        if not scheduled_publish_time:
            raise ValueError("scheduled_publish_time (Unix timestamp, 10m–29d ahead) is required when state=SCHEDULED.")

    ver = graph_version or _graph_version()
    url = f"{GRAPH_BASE}/{ver}/{page_id}/video_reels"
    form: dict[str, str] = {
        "upload_phase": "finish",
        "video_id": video_id,
        "video_state": state,
        "access_token": page_token,
    }
    if description and description.strip():
        form["description"] = description.strip()
    if title and title.strip():
        form["title"] = title.strip()
    if state == "SCHEDULED" and scheduled_publish_time:
        form["scheduled_publish_time"] = str(int(scheduled_publish_time))

    return _http_json(url, method="POST", form_data=form)


def fetch_reel_status(
    video_id: str,
    page_token: str,
    *,
    graph_version: str | None = None,
) -> dict:
    """Query Meta Graph API for Reel upload/processing status."""
    ver = graph_version or _graph_version()
    params = urllib.parse.urlencode({"fields": "status", "access_token": page_token})
    return _http_json(f"{GRAPH_BASE}/{ver}/{video_id}?{params}", method="GET")


def upload_reel_to_page(
    video_path: Path,
    *,
    account: str | None = None,
    page_id: str | None = None,
    page_token: str | None = None,
    video_state: str = "DRAFT",
    description: str | None = None,
    title: str | None = None,
    scheduled_publish_time: int | None = None,
    poll_status: bool = True,
    poll_timeout_sec: int = POLL_TIMEOUT_SECONDS,
) -> dict:
    """End-to-end 3-phase Facebook Page Reel upload (DRAFT by default)."""
    resolved_pid, resolved_tok, resolved_name = resolve_page_credentials(
        account, explicit_page_id=page_id, explicit_token=page_token
    )
    if not resolved_pid or not resolved_tok:
        slot_label = f"account {account}" if account else "default account"
        raise RuntimeError(
            f"Missing Facebook Page credentials for {slot_label}. "
            f"Set FB_PAGE_ID{_account_suffix(account)} and FB_PAGE_TOKEN{_account_suffix(account)} "
            "(or run `python facebook_upload.py --sync-pages`)."
        )

    video_id, upload_url = start_reel_upload_session(resolved_pid, resolved_tok)
    upload_res = upload_reel_file_bytes(upload_url, resolved_tok, video_path)
    finish_res = finish_reel_upload(
        resolved_pid,
        resolved_tok,
        video_id,
        video_state=video_state,
        description=description,
        title=title,
        scheduled_publish_time=scheduled_publish_time,
    )

    final_status: dict | None = None
    if poll_status:
        deadline = time.time() + max(10, int(poll_timeout_sec))
        while time.time() < deadline:
            try:
                st_resp = fetch_reel_status(video_id, resolved_tok)
                final_status = st_resp.get("status") if isinstance(st_resp, dict) else None
                v_status = str((final_status or {}).get("video_status") or "").lower()
                if v_status in ("ready", "error", "processing_complete"):
                    break
            except Exception:
                break
            time.sleep(3)

    return {
        "platform": "facebook_reels",
        "account": account or "default",
        "page_id": resolved_pid,
        "page_name": resolved_name or None,
        "video_file": str(video_path),
        "file_size_bytes": video_path.stat().st_size,
        "video_id": video_id,
        "video_state": (video_state or "DRAFT").strip().upper(),
        "has_description": bool(description and description.strip()),
        "upload_response": upload_res,
        "finish_response": finish_res,
        "status": final_status,
    }


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Upload edited vertical product videos as Facebook Page Reels (DRAFT by default)."
    )
    parser.add_argument("video", nargs="?", type=Path, default=None, help="Path to local 9:16 MP4 video.")
    parser.add_argument("--account", default="1", help="Account slot (1=Armando, 2=Jayson, 3=Mary Jane).")
    parser.add_argument("--page-id", default=None, help="Explicit Facebook Page ID (overrides env/.env).")
    parser.add_argument("--state", default="DRAFT", choices=VALID_STATES, help="Reel state (default: DRAFT).")
    parser.add_argument("--scheduled-time", type=int, default=None, help="Unix timestamp for --state SCHEDULED (10m–29d ahead).")
    parser.add_argument("--description", default=None, help="Reel caption + hashtags.")
    parser.add_argument("--description-file", type=Path, default=None, help="Read Reel caption + hashtags from a text file.")
    parser.add_argument("--title", default=None, help="Optional Reel title.")
    parser.add_argument("--no-poll", action="store_true", help="Return right after finish without polling processing status.")
    parser.add_argument("--list-accounts", action="store_true", help="List configured Facebook Page slots (no tokens printed).")
    parser.add_argument("--sync-pages", action="store_true", help="Exchange FB_USER_TOKEN (+ FB_APP_ID/FB_APP_SECRET) for never-expiring Page tokens and save to .env.")
    parser.add_argument("--dry-run", action="store_true", help="Validate video file and Page slot without uploading.")
    args = parser.parse_args()

    if args.list_accounts:
        print(json.dumps({"pages": list_configured_pages()}, indent=2, ensure_ascii=False))
        return 0

    if args.sync_pages:
        user_tok = _get_config_value("FB_USER_TOKEN")
        app_id = _get_config_value("FB_APP_ID")
        app_secret = _get_config_value("FB_APP_SECRET")
        if not user_tok:
            raise RuntimeError("FB_USER_TOKEN is not set. Save it in Project Settings > Environment or .env first.")
        long_tok = user_tok
        exchanged = False
        if app_id and app_secret:
            long_tok = exchange_for_long_lived_user_token(user_tok, app_id, app_secret)
            exchanged = True
        pages = fetch_managed_pages(long_tok)
        if not pages:
            raise RuntimeError("No Facebook Pages returned by /me/accounts. Check pages_show_list & pages_manage_posts permissions.")
        updates: dict[str, str] = {}
        summary: list[dict] = []
        for idx, p in enumerate(pages, start=1):
            updates[f"FB_PAGE_ID_{idx}"] = p["id"]
            updates[f"FB_PAGE_NAME_{idx}"] = p["name"]
            if p["access_token"]:
                updates[f"FB_PAGE_TOKEN_{idx}"] = p["access_token"]
            summary.append(
                {
                    "slot": str(idx),
                    "page_id": p["id"],
                    "page_name": p["name"],
                    "has_token": bool(p["access_token"]),
                    "can_create_content": "CREATE_CONTENT" in (p.get("tasks") or []) or not p.get("tasks"),
                }
            )
        _upsert_env_keys(updates)
        print(
            json.dumps(
                {
                    "synced": True,
                    "exchanged_to_never_expiring_page_tokens": exchanged,
                    "pages_saved": summary,
                },
                indent=2,
                ensure_ascii=False,
            )
        )
        return 0

    if not args.video:
        parser.error("Provide a video path, --list-accounts, or --sync-pages.")

    description = args.description
    if args.description_file:
        description = args.description_file.read_text(encoding="utf-8").strip()

    if args.dry_run:
        pid, tok, pname = resolve_page_credentials(args.account, explicit_page_id=args.page_id)
        print(
            json.dumps(
                {
                    "dry_run": True,
                    "account": args.account,
                    "page_id": pid or None,
                    "page_name": pname or None,
                    "has_token": bool(tok),
                    "video_exists": args.video.is_file(),
                    "file_size_bytes": args.video.stat().st_size if args.video.is_file() else None,
                    "video_state": args.state,
                    "has_description": bool(description and description.strip()),
                },
                indent=2,
                ensure_ascii=False,
            )
        )
        return 0

    result = upload_reel_to_page(
        args.video,
        account=args.account,
        page_id=args.page_id,
        video_state=args.state,
        description=description,
        title=args.title,
        scheduled_publish_time=args.scheduled_time,
        poll_status=not args.no_poll,
    )
    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
