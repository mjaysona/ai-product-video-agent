"""Upload an edited video as a draft to TikTok using the TikTok Content Posting API."""

from __future__ import annotations

import argparse
import json
import math
import os
from pathlib import Path
import sys
import time
import urllib.error
import urllib.parse
import urllib.request


INIT_URL = "https://open.tiktokapis.com/v2/post/publish/inbox/video/init/"
STATUS_URL = "https://open.tiktokapis.com/v2/post/publish/status/fetch/"
TOKEN_URL = "https://open.tiktokapis.com/v2/oauth/token/"
USER_INFO_URL = "https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name"
DEFAULT_REDIRECT_URI = "https://monocerum.github.io/ai-product-video-agent/"
DEFAULT_CHUNK_SIZE = 64 * 1024 * 1024  # 64 MB (single chunk for <= 64 MB videos)
MIN_CHUNK_SIZE = 5 * 1024 * 1024  # 5 MB TikTok minimum multipart chunk size
MAX_SINGLE_CHUNK_SIZE = 64 * 1024 * 1024  # 64 MB TikTok maximum chunk size
MULTIPART_CHUNK_SIZE = 10 * 1024 * 1024  # 10 MB reliable multipart chunk size for > 64 MB videos
POLL_TIMEOUT_SECONDS = 300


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


def _upsert_env_keys(updates: dict[str, str]) -> None:
    for k, v in updates.items():
        os.environ[k] = v
    env_path = Path.cwd() / ".env"
    if not env_path.is_file() and env_path.parent.exists():
        lines = []
    elif env_path.is_file():
        lines = env_path.read_text(encoding="utf-8").splitlines()
    else:
        return
    prefixes = tuple(f"{k}=" for k in updates)
    kept = [line for line in lines if not line.strip().startswith(prefixes)]
    for k, v in updates.items():
        kept.append(f"{k}={v}")
    env_path.write_text("\n".join(kept) + "\n", encoding="utf-8")


def _account_suffix(account: str | None) -> str:
    if not account:
        return ""
    cleaned = "".join(ch if ch.isalnum() else "_" for ch in account.strip().upper()).strip("_")
    return f"_{cleaned}" if cleaned else ""


def fetch_display_name(token: str) -> str:
    req = urllib.request.Request(USER_INFO_URL, headers={"Authorization": f"Bearer {token}"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    return (data.get("data", {}).get("user", {}).get("display_name") or "").strip()


def _save_token_response(data: dict, account: str | None = None) -> dict:
    token = data.get("access_token")
    if not token:
        raise RuntimeError(f"Token request failed: {data.get('error')} {data.get('error_description')}")
    suffix = _account_suffix(account)
    updates = {f"TIKTOK_ACCESS_TOKEN{suffix}": token}
    refresh = data.get("refresh_token")
    if refresh:
        updates[f"TIKTOK_REFRESH_TOKEN{suffix}"] = refresh
    expires_in = data.get("expires_in")
    if isinstance(expires_in, (int, float)) and expires_in > 0:
        updates[f"TIKTOK_TOKEN_EXPIRES_AT{suffix}"] = str(int(time.time()) + int(expires_in))
    display_name = ""
    try:
        display_name = fetch_display_name(token)
        if display_name:
            updates[f"TIKTOK_DISPLAY_NAME{suffix}"] = display_name
    except Exception:
        pass
    _upsert_env_keys(updates)
    return {
        "saved": True,
        "account": account or "default",
        "display_name": display_name or None,
        "has_refresh_token": bool(refresh),
        "scope": data.get("scope"),
        "expires_in": expires_in,
    }


def list_configured_accounts() -> list[dict]:
    keys: set[str] = set(os.environ.keys())
    env_path = Path.cwd() / ".env"
    if env_path.is_file():
        for line in env_path.read_text(encoding="utf-8").splitlines():
            s = line.strip()
            if s and not s.startswith("#") and "=" in s:
                keys.add(s.split("=", 1)[0].strip())
    accounts = []
    seen = set()
    for k in sorted(keys):
        if k.startswith("TIKTOK_ACCESS_TOKEN"):
            suffix = k[len("TIKTOK_ACCESS_TOKEN"):]
            acct = suffix.lstrip("_").lower() if suffix else "default"
            if acct in seen:
                continue
            seen.add(acct)
            name = _get_config_value(f"TIKTOK_DISPLAY_NAME{suffix}")
            if not name:
                try:
                    tok = get_access_token(account=None if acct == "default" else acct)
                    name = fetch_display_name(tok)
                    if name:
                        _upsert_env_keys({f"TIKTOK_DISPLAY_NAME{suffix}": name})
                except Exception:
                    name = ""
            accounts.append({"account": acct, "display_name": name or None})
    numbered = [a for a in accounts if a["account"] != "default"]
    return numbered if numbered else accounts


def resolve_accounts(account_args: list[str] | None) -> list[str | None]:
    if not account_args:
        return [None]
    raw_items: list[str] = []
    for item in account_args:
        raw_items.extend(part.strip() for part in item.split(",") if part.strip())
    if any(item.lower() == "all" for item in raw_items):
        listed = list_configured_accounts()
        if not listed:
            return [None]
        return [None if a["account"] == "default" else a["account"] for a in listed]
    deduped: list[str | None] = []
    for item in raw_items:
        val = None if item.lower() == "default" else item
        if val not in deduped:
            deduped.append(val)
    return deduped or [None]


def refresh_access_token(account: str | None = None) -> dict:
    suffix = _account_suffix(account)
    ck = _get_config_value("TIKTOK_CLIENT_KEY")
    cs = _get_config_value("TIKTOK_CLIENT_SECRET")
    rt = _get_config_value(f"TIKTOK_REFRESH_TOKEN{suffix}")
    if not ck or not cs or not rt:
        raise ValueError(
            f"TIKTOK_CLIENT_KEY, TIKTOK_CLIENT_SECRET, and TIKTOK_REFRESH_TOKEN{suffix} are required to refresh."
        )
    body = urllib.parse.urlencode(
        {
            "client_key": ck,
            "client_secret": cs,
            "grant_type": "refresh_token",
            "refresh_token": rt,
        }
    ).encode("utf-8")
    req = urllib.request.Request(
        TOKEN_URL,
        data=body,
        method="POST",
        headers={"Content-Type": "application/x-www-form-urlencoded"},
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    return _save_token_response(data, account=account)


def get_access_token(account: str | None = None) -> str:
    suffix = _account_suffix(account)
    token = _get_config_value(f"TIKTOK_ACCESS_TOKEN{suffix}")
    expires_at_raw = _get_config_value(f"TIKTOK_TOKEN_EXPIRES_AT{suffix}")
    has_refresh = bool(_get_config_value(f"TIKTOK_REFRESH_TOKEN{suffix}"))
    needs_refresh = not token
    if expires_at_raw and expires_at_raw.isdigit():
        if int(expires_at_raw) <= int(time.time()) + 60:
            needs_refresh = True
    if needs_refresh and has_refresh:
        refresh_access_token(account=account)
        token = _get_config_value(f"TIKTOK_ACCESS_TOKEN{suffix}")
    if token:
        return token
    raise ValueError(
        f"TIKTOK_ACCESS_TOKEN{suffix} (or TIKTOK_REFRESH_TOKEN{suffix} with client credentials) is required. "
        "Set it in the process environment or .env."
    )


def _post_json(url: str, token: str, payload: dict) -> dict:
    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        method="POST",
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json; charset=UTF-8",
        },
    )
    with urllib.request.urlopen(req, timeout=60) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _compute_chunk_plan(video_size: int, chunk_size: int = DEFAULT_CHUNK_SIZE) -> tuple[int, int]:
    """Compute TikTok-compliant (chunk_size, total_chunk_count) for any video_size.

    TikTok Content Posting API rules:
    - Single-chunk upload (total_chunk_count == 1) is only valid when video_size <= 64 MB
      and chunk_size == video_size.
    - For video_size > 64 MB (or explicit smaller chunk_size), chunk_size must be in
      [5 MB, 64 MB] and total_chunk_count = video_size // chunk_size >= 2 (trailing bytes
      are appended to the final chunk, which stays well under TikTok's 128 MB max).
    """
    if video_size <= MAX_SINGLE_CHUNK_SIZE and video_size <= chunk_size:
        return video_size, 1

    if chunk_size >= MAX_SINGLE_CHUNK_SIZE:
        effective_chunk = MULTIPART_CHUNK_SIZE
    else:
        effective_chunk = min(max(chunk_size, MIN_CHUNK_SIZE), MAX_SINGLE_CHUNK_SIZE)

    if video_size // effective_chunk < 2:
        effective_chunk = max(MIN_CHUNK_SIZE, min(MULTIPART_CHUNK_SIZE, video_size // 2))

    total_chunks = max(1, video_size // effective_chunk)
    if total_chunks > 1000:
        effective_chunk = min(MAX_SINGLE_CHUNK_SIZE, math.ceil(video_size / 1000))
        total_chunks = max(1, video_size // effective_chunk)
    return effective_chunk, total_chunks


def upload_draft(video_path: Path, chunk_size: int = DEFAULT_CHUNK_SIZE, account: str | None = None) -> dict:
    if not video_path.is_file():
        raise FileNotFoundError(f"Video not found: {video_path}")
    suffix = _account_suffix(account)
    token = get_access_token(account=account)
    video_size = video_path.stat().st_size
    if video_size <= 0:
        raise ValueError(f"Video file is empty: {video_path}")

    effective_chunk, total_chunks = _compute_chunk_plan(video_size, chunk_size)

    init_payload = {
        "source_info": {
            "source": "FILE_UPLOAD",
            "video_size": video_size,
            "chunk_size": effective_chunk,
            "total_chunk_count": total_chunks,
        }
    }
    try:
        init_resp = _post_json(INIT_URL, token, init_payload)
    except urllib.error.HTTPError as exc:
        if exc.code == 401 and _get_config_value(f"TIKTOK_REFRESH_TOKEN{suffix}"):
            refresh_access_token(account=account)
            token = _get_config_value(f"TIKTOK_ACCESS_TOKEN{suffix}")
            init_resp = _post_json(INIT_URL, token, init_payload)
        else:
            raise
    err = init_resp.get("error", {})
    if err.get("code") not in (None, "ok"):
        raise RuntimeError(f"TikTok init failed: {err}")

    data = init_resp.get("data", {})
    publish_id = data.get("publish_id")
    upload_url = data.get("upload_url")
    if not publish_id or not upload_url:
        raise RuntimeError(f"TikTok init did not return publish_id/upload_url: {init_resp}")

    with video_path.open("rb") as f:
        offset = 0
        for chunk_idx in range(total_chunks):
            read_size = (video_size - offset) if chunk_idx == total_chunks - 1 else effective_chunk
            chunk = f.read(read_size)
            if not chunk:
                break
            end = offset + len(chunk) - 1
            req = urllib.request.Request(
                upload_url,
                data=chunk,
                method="PUT",
                headers={
                    "Content-Type": "video/mp4",
                    "Content-Length": str(len(chunk)),
                    "Content-Range": f"bytes {offset}-{end}/{video_size}",
                },
            )
            with urllib.request.urlopen(req, timeout=180) as resp:
                if resp.status not in (200, 201, 206):
                    raise RuntimeError(f"Chunk upload failed with HTTP {resp.status}")
            offset = end + 1

    deadline = time.monotonic() + POLL_TIMEOUT_SECONDS
    while True:
        status_resp = _post_json(STATUS_URL, token, {"publish_id": publish_id})
        status_data = status_resp.get("data", {})
        status = status_data.get("status")
        if status in ("SEND_TO_USER_INBOX", "PUBLISH_COMPLETE"):
            return {"publish_id": publish_id, "status": status, "data": status_data}
        if status == "FAILED":
            raise RuntimeError(f"TikTok draft processing failed: {status_data}")
        if time.monotonic() >= deadline:
            raise TimeoutError(f"Timed out waiting for TikTok draft status (publish_id={publish_id}).")
        time.sleep(3)


def exchange_code_from_env(
    redirect_uri: str = DEFAULT_REDIRECT_URI,
    account: str | None = None,
    auth_code: str | None = None,
) -> dict:
    ck = _get_config_value("TIKTOK_CLIENT_KEY")
    cs = _get_config_value("TIKTOK_CLIENT_SECRET")
    raw_code = (auth_code or "").strip() or _get_config_value("ONE_TIME_AUTHORIZATION")
    if not ck or not cs or not raw_code:
        raise ValueError("TIKTOK_CLIENT_KEY, TIKTOK_CLIENT_SECRET, and ONE_TIME_AUTHORIZATION must be set in .env.")
    code = urllib.parse.unquote(raw_code)
    body = urllib.parse.urlencode(
        {
            "client_key": ck,
            "client_secret": cs,
            "code": code,
            "grant_type": "authorization_code",
            "redirect_uri": redirect_uri,
        }
    ).encode("utf-8")
    req = urllib.request.Request(
        TOKEN_URL,
        data=body,
        method="POST",
        headers={"Content-Type": "application/x-www-form-urlencoded"},
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    return _save_token_response(data, account=account)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("video", nargs="?", type=Path, help="Path to the rendered MP4 video")
    parser.add_argument("--chunk-size", type=int, default=DEFAULT_CHUNK_SIZE, help="Upload chunk size in bytes")
    parser.add_argument(
        "--account",
        action="append",
        default=None,
        help="Target account suffix (repeatable, comma-separated, or 'all' for all configured accounts)",
    )
    parser.add_argument("--exchange-code", action="store_true", help="Exchange authorization code for access + refresh tokens")
    parser.add_argument("--code", default=None, help="Optional one-time authorization code (overrides ONE_TIME_AUTHORIZATION)")
    parser.add_argument("--list-accounts", action="store_true", help="List configured TikTok accounts and their display names")
    parser.add_argument("--refresh-token", action="store_true", help="Refresh TIKTOK_ACCESS_TOKEN using TIKTOK_REFRESH_TOKEN")
    parser.add_argument("--redirect-uri", default=DEFAULT_REDIRECT_URI, help="OAuth redirect URI")
    args = parser.parse_args()
    try:
        if args.list_accounts:
            print(json.dumps(list_configured_accounts(), indent=2))
            return 0
        targets = resolve_accounts(args.account)
        if args.exchange_code:
            result = exchange_code_from_env(redirect_uri=args.redirect_uri, account=targets[0], auth_code=args.code)
            print(json.dumps(result, indent=2))
            return 0
        if args.refresh_token:
            results = [refresh_access_token(account=acct) for acct in targets]
            print(json.dumps(results[0] if len(results) == 1 else results, indent=2))
            return 0
        if not args.video:
            parser.error("video path is required unless --exchange-code, --refresh-token, or --list-accounts is set")
        if len(targets) == 1:
            result = upload_draft(args.video, chunk_size=args.chunk_size, account=targets[0])
            print(json.dumps(result, indent=2))
        else:
            results = []
            for acct in targets:
                res = upload_draft(args.video, chunk_size=args.chunk_size, account=acct)
                res["account"] = acct or "default"
                res["display_name"] = _get_config_value(f"TIKTOK_DISPLAY_NAME{_account_suffix(acct)}") or None
                results.append(res)
            print(json.dumps(results, indent=2))
        return 0
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        print(f"TikTok API HTTP {exc.code}: {body}", file=sys.stderr)
    except Exception as exc:
        print(f"TikTok draft upload failed: {exc}", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
