#!/usr/bin/env python3
from __future__ import annotations

import argparse
import html
import hashlib
import ipaddress
import json
import mimetypes
import os
import re
import socket
import sys
import tempfile
import time
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, unquote, urljoin, urlparse

import requests
from bs4 import BeautifulSoup

ROOT = Path(__file__).resolve().parents[1] / "helpers"
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from media_upload import plugin_enabled, plugin_upload
from pipeline_common import atomic_write_json, atomic_write_text, utc_now  # noqa: E402


COS_PREFIX = "https://pcweb.shanghuiyidisk.com/"
MPVIDEO_RE = re.compile(r"mp/readtemplate\?[^\"'<>]+action=mpvideo", re.IGNORECASE)
MP4_RE = re.compile(r"https?://[^\"'<>\\]+?\.mp4(?:\?[^\"'<>\\]*)?", re.IGNORECASE)
ESCAPED_MP4_RE = re.compile(r"https?:\\\\/\\\\/[^\"'<>]+?\.mp4(?:\?[^\"'<>]*)?", re.IGNORECASE)
VIDEO_URL_KEYS_RE = re.compile(
    r"""(?:"(?:url|mp4_url|video_url|play_url|src)"\s*:\s*|(?:url|mp4_url|video_url|play_url|src)\s*=\s*)(["'])(.*?)\1""",
    re.IGNORECASE | re.DOTALL,
)
VIDEO_TAG_RE = re.compile(r"<video\b[^>]*>", re.IGNORECASE | re.DOTALL)
POSTER_ATTR_RE = re.compile(
    r"""(?P<prefix>\bposter\s*=\s*)(?P<quote>["'])(?P<url>.*?)(?P=quote)""",
    re.IGNORECASE | re.DOTALL,
)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Upload WeChat mpvideo files and covers to COS, rewrite iframes, and backfill existing posters.")
    parser.add_argument("--content-json", required=True)
    parser.add_argument("--shid", required=True)
    parser.add_argument("--summary-json", required=True)
    parser.add_argument("--cos-config", default=str(ROOT / "category-content-cos-uploader/scripts/cosConfig.config"))
    parser.add_argument("--cookie", default=os.environ.get("WECHAT_MP_COOKIE", ""))
    parser.add_argument("--cookie-file")
    parser.add_argument("--mp-token", default="")
    parser.add_argument("--mp-token-file")
    parser.add_argument("--timeout", type=int, default=60)
    parser.add_argument("--retries", type=int, default=3)
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--allow-partial-exit-zero", action="store_true")
    return parser.parse_args()


def load_cookie(args: argparse.Namespace) -> str:
    if args.cookie_file:
        return Path(args.cookie_file).read_text(encoding="utf-8-sig").strip()
    return args.cookie.strip()


def load_mp_token(args: argparse.Namespace) -> str:
    if getattr(args, "mp_token_file", None):
        return Path(args.mp_token_file).read_text(encoding="utf-8-sig").strip()
    return args.mp_token.strip()


def load_json_array(path: str | Path) -> list[dict[str, Any]]:
    payload = json.loads(Path(path).read_text(encoding="utf-8-sig"))
    if not isinstance(payload, list):
        raise ValueError(f"{path} must contain a JSON array")
    return [item for item in payload if isinstance(item, dict)]


def read_cos_config(config_path: str) -> dict[str, str]:
    config = {
        "Region": os.environ.get("COS_REGION", ""),
        "SecretId": os.environ.get("COS_SECRET_ID", ""),
        "SecretKey": os.environ.get("COS_SECRET_KEY", ""),
        "prodBucket": os.environ.get("COS_BUCKET", ""),
    }
    if all(config.values()):
        return config

    parsed: dict[str, str] = {}
    with open(config_path, "r", encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line or ":" not in line:
                continue
            key, value = line.split(":", 1)
            value = value.strip()
            while value and (value[0] in "'\"" or value[-1] in "'\","):
                if value[0] in "'\"":
                    value = value[1:]
                if value and value[-1] in "'\",":
                    value = value[:-1]
            parsed[key.strip()] = value.strip()

    required = ["Region", "SecretId", "SecretKey", "prodBucket"]
    missing = [key for key in required if not parsed.get(key)]
    if missing:
        raise ValueError(f"Missing COS config keys: {', '.join(missing)}")
    return parsed


def build_client(config: dict[str, str]):
    from qcloud_cos import CosConfig, CosS3Client

    cos_config = CosConfig(
        Region=config["Region"],
        SecretId=config["SecretId"],
        SecretKey=config["SecretKey"],
    )
    return CosS3Client(cos_config)


def normalize_wechat_url(value: str) -> str:
    return html.unescape(value or "").replace("\\/", "/").strip()


def normalize_cover_url(value: str, base_url: str = "") -> str:
    """Decode WeChat's encoded data-cover value and make it downloadable."""
    normalized = normalize_wechat_url(value)
    for _ in range(2):
        parsed = urlparse(normalized)
        if parsed.scheme in {"http", "https"} or normalized.startswith("//"):
            break
        decoded = normalize_wechat_url(unquote(normalized))
        if decoded == normalized:
            break
        normalized = decoded
    if normalized.startswith("//"):
        return f"https:{normalized}"
    parsed = urlparse(normalized)
    if parsed.scheme in {"http", "https"}:
        return normalized
    if normalized and base_url:
        return urljoin(base_url, normalized)
    return normalized


def extract_vid(url: str) -> str:
    query = parse_qs(urlparse(normalize_wechat_url(url)).query)
    vid = (query.get("vid") or [""])[0]
    return vid.strip()


def iframe_candidates(content: str) -> list[dict[str, str]]:
    soup = BeautifulSoup(content or "", "html.parser")
    candidates: list[dict[str, str]] = []
    for iframe in soup.find_all("iframe"):
        data_src = normalize_wechat_url(str(iframe.get("data-src") or iframe.get("src") or ""))
        data_mpvid = str(iframe.get("data-mpvid") or "").strip()
        if not data_mpvid and data_src:
            data_mpvid = extract_vid(data_src)
        if not data_mpvid and not MPVIDEO_RE.search(data_src):
            continue
        candidates.append(
            {
                "vid": data_mpvid,
                "playerUrl": data_src,
                "cover": normalize_cover_url(str(iframe.get("data-cover") or "")),
                "ratio": str(iframe.get("data-ratio") or ""),
                "width": str(iframe.get("data-w") or ""),
                "iframeHtml": str(iframe),
            }
        )
    return candidates


def video_poster_candidates(content: str) -> list[dict[str, str]]:
    """Find existing video posters without reserializing the article HTML."""
    candidates: list[dict[str, str]] = []
    for video_match in VIDEO_TAG_RE.finditer(content or ""):
        video_html = video_match.group(0)
        poster_match = POSTER_ATTR_RE.search(video_html)
        if poster_match is None:
            continue
        poster = normalize_cover_url(poster_match.group("url"))
        if not poster:
            continue
        candidates.append(
            {
                "cover": poster,
                "videoHtml": video_html,
            }
        )
    return candidates


def replace_video_poster(candidate: dict[str, str], poster_url: str) -> str:
    video_html = candidate["videoHtml"]
    match = POSTER_ATTR_RE.search(video_html)
    if match is None:
        raise ValueError("video poster candidate no longer contains a video tag")
    escaped_url = html.escape(poster_url, quote=True)
    return video_html[: match.start("url")] + escaped_url + video_html[match.end("url") :]


def decode_candidate_url(value: str) -> str:
    value = html.unescape(value or "").strip()
    value = value.replace("\\/", "/")
    value = value.encode("utf-8").decode("unicode_escape", errors="ignore")
    return html.unescape(value).strip()


def extract_video_urls(player_html: str) -> list[str]:
    urls: list[str] = []
    seen: set[str] = set()

    for pattern in (MP4_RE, ESCAPED_MP4_RE):
        for match in pattern.finditer(player_html):
            candidate = decode_candidate_url(match.group(0))
            if candidate and candidate not in seen:
                seen.add(candidate)
                urls.append(candidate)

    for match in VIDEO_URL_KEYS_RE.finditer(player_html):
        candidate = decode_candidate_url(match.group(2))
        if ".mp4" in candidate.lower() and candidate not in seen:
            seen.add(candidate)
            urls.append(candidate)

    return urls


def request_headers(referer: str, cookie: str = "") -> dict[str, str]:
    headers = {
        "Accept": "*/*",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.7",
        "Referer": referer or "https://mp.weixin.qq.com/",
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36"
        ),
    }
    if cookie:
        headers["Cookie"] = cookie
    return headers


def fetch_text(url: str, referer: str, cookie: str, timeout: int, retries: int) -> str:
    last_error: Exception | None = None
    for attempt in range(1, max(1, retries) + 1):
        try:
            response = requests.get(url, headers=request_headers(referer, cookie), timeout=timeout)
            response.raise_for_status()
            response.encoding = response.encoding or response.apparent_encoding
            return response.text
        except Exception as exc:
            last_error = exc
            if attempt >= max(1, retries):
                break
            time.sleep(min(2 ** attempt, 8))
    raise RuntimeError(f"fetch failed: {last_error}") from last_error


def resolve_video_url(player_url: str, article_url: str, cookie: str, timeout: int, retries: int) -> str:
    if not player_url:
        raise ValueError("missing mpvideo player URL")
    player_html = fetch_text(player_url, article_url, cookie, timeout, retries)
    urls = extract_video_urls(player_html)
    if not urls:
        raise RuntimeError("could not find a direct mp4 URL in mpvideo player HTML")
    return urls[0]


def select_video_url(payload: dict[str, Any]) -> str:
    url_info = payload.get("url_info")
    if not isinstance(url_info, list) or not url_info:
        raise RuntimeError("video API response does not contain url_info")

    preferred_formats = [10002, 10003, 10004, 20003]
    by_format: dict[int, dict[str, Any]] = {}
    for item in url_info:
        if isinstance(item, dict):
            try:
                by_format[int(item.get("format_id"))] = item
            except (TypeError, ValueError):
                pass

    selected = None
    for format_id in preferred_formats:
        if format_id in by_format:
            selected = by_format[format_id]
            break
    selected = selected or next((item for item in url_info if isinstance(item, dict)), None)
    if not selected:
        raise RuntimeError("video API response url_info is empty")

    url = str(selected.get("url") or "").strip()
    if not url:
        raise RuntimeError("video API url_info item has no url")
    return html.unescape(url).replace("\\/", "/")


MAX_VIDEO_BYTES = 500 * 1024 * 1024
MAX_COVER_BYTES = 25 * 1024 * 1024


def sanitize_secret_text(text: str, secret: str = "") -> str:
    cleaned = str(text)
    if secret:
        cleaned = cleaned.replace(secret, "<redacted>")
    return re.sub(r"([?&](?:token|appKey)=)[^&\s'\"]+", r"\1<redacted>", cleaned, flags=re.IGNORECASE)


def cookie_for_url(url: str, cookie: str) -> str:
    if not cookie:
        return ""
    host = (urlparse(url).hostname or "").lower()
    if any(host == dom or host.endswith("." + dom) for dom in ("qq.com", "qpic.cn", "qlogo.cn")):
        return cookie
    return ""


BLOCKED_NETWORKS = (
    ipaddress.ip_network("0.0.0.0/8"),
    ipaddress.ip_network("10.0.0.0/8"),
    ipaddress.ip_network("100.64.0.0/10"),
    ipaddress.ip_network("127.0.0.0/8"),
    ipaddress.ip_network("169.254.0.0/16"),
    ipaddress.ip_network("172.16.0.0/12"),
    ipaddress.ip_network("192.168.0.0/16"),
    ipaddress.ip_network("::1/128"),
    ipaddress.ip_network("fc00::/7"),
    ipaddress.ip_network("fe80::/10"),
)


def is_blocked_ip(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    return ip.is_loopback or ip.is_link_local or ip.is_unspecified or ip.is_multicast or any(ip in net for net in BLOCKED_NETWORKS)


def assert_public_http_url(url: str) -> None:
    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise ValueError(f"unsupported URL scheme or host: {parsed.scheme}")
    host = parsed.hostname.strip().lower()
    if host in {"localhost", "localhost.localdomain"} or host.endswith(".local"):
        raise ValueError(f"blocked local host: {host}")
    try:
        ip = ipaddress.ip_address(host)
        if is_blocked_ip(ip):
            raise ValueError(f"blocked non-public IP: {host}")
        return
    except ValueError as exc:
        if "blocked non-public IP" in str(exc):
            raise
    try:
        for info in socket.getaddrinfo(host, None):
            ip = ipaddress.ip_address(info[4][0])
            if is_blocked_ip(ip):
                raise ValueError(f"blocked non-public resolved IP for host: {host}")
    except socket.gaierror:
        pass


def resolve_video_url_with_api(
    vid: str,
    player_url: str,
    article_url: str,
    token: str,
    cookie: str,
    timeout: int,
    retries: int,
) -> str:
    if not token:
        return resolve_video_url(player_url, article_url, cookie, timeout, retries)
    if not vid:
        raise ValueError("missing vid for video API")

    api_url = "https://mp.weixin.qq.com/cgi-bin/video"
    params = {"action": "get_mp_video_play_url", "vid": vid, "token": token}
    last_error = ""
    for attempt in range(1, max(1, retries) + 1):
        try:
            response = requests.get(
                api_url,
                params=params,
                headers=request_headers(player_url or article_url, cookie_for_url(api_url, cookie)),
                timeout=timeout,
            )
            response.raise_for_status()
            payload = response.json()
            base_resp = payload.get("base_resp") if isinstance(payload, dict) else None
            if isinstance(base_resp, dict) and int(base_resp.get("ret", -1)) != 0:
                raise RuntimeError(f"video API error: {base_resp}")
            if not isinstance(payload, dict):
                raise RuntimeError("video API response is not a JSON object")
            return select_video_url(payload)
        except Exception as exc:
            last_error = sanitize_secret_text(str(exc), token)
            if attempt >= max(1, retries):
                break
            time.sleep(min(2 ** attempt, 8))
    raise RuntimeError(f"video API fetch failed: {last_error}")


def safe_filename(url: str, content_type: str = "", default_suffix: str = ".mp4") -> str:
    parsed = urlparse(url)
    suffix = Path(parsed.path).suffix
    if not suffix:
        suffix = mimetypes.guess_extension(content_type.split(";", 1)[0].strip()) or default_suffix
    if suffix.lower() == ".jpe":
        suffix = ".jpg"
    digest = hashlib.sha256(url.encode("utf-8")).hexdigest()[:24]
    return f"{digest}{suffix}"


def upload_video(client: Any, bucket: str, shid: str, video_url: str, referer: str, cookie: str, timeout: int, retries: int) -> str:
    assert_public_http_url(video_url)
    last_error: Exception | None = None
    for attempt in range(1, max(1, retries) + 1):
        temp_path: Path | None = None
        try:
            with requests.get(
                video_url,
                headers=request_headers(referer, cookie_for_url(video_url, cookie)),
                timeout=timeout,
                stream=True,
            ) as response:
                response.raise_for_status()
                filename = safe_filename(video_url, response.headers.get("content-type", ""))
                suffix = Path(filename).suffix or ".mp4"
                total_bytes = 0
                with tempfile.NamedTemporaryFile(
                    prefix="wechat-video-",
                    suffix=suffix,
                    delete=False,
                ) as temp_file:
                    temp_path = Path(temp_file.name)
                    for chunk in response.iter_content(chunk_size=1024 * 1024):
                        if chunk:
                            total_bytes += len(chunk)
                            if total_bytes > MAX_VIDEO_BYTES:
                                raise RuntimeError(f"video exceeds size limit ({MAX_VIDEO_BYTES} bytes)")
                            temp_file.write(chunk)

            key = f"shy/{shid}/spider/video/{filename}"
            # Use COS multipart upload with server-side resumable recovery. The
            # SDK finds a matching unfinished UploadId for this key and skips
            # parts already verified against the local file on a later retry.
            if plugin_enabled():
                with temp_path.open("rb") as stream:
                    return plugin_upload(filename, stream)
            client.upload_file(
                Bucket=bucket,
                Key=key,
                LocalFilePath=str(temp_path),
                PartSize=8,
                MAXThread=3,
                StorageClass="STANDARD",
            )
            return f"{COS_PREFIX}{key}"
        except Exception as exc:
            last_error = exc
            if attempt >= max(1, retries):
                break
            time.sleep(min(2 ** attempt, 8))
        finally:
            if temp_path is not None:
                try:
                    temp_path.unlink(missing_ok=True)
                except OSError:
                    pass
    raise RuntimeError(f"video upload failed: {sanitize_secret_text(str(last_error))}") from None


def upload_cover(client: Any, bucket: str, shid: str, cover_url: str, referer: str, cookie: str, timeout: int, retries: int) -> str:
    full_url = normalize_cover_url(cover_url, referer)
    if not full_url:
        raise ValueError("missing video cover URL")
    if full_url.startswith((COS_PREFIX, "https://file.xiehuiyi.com/")):
        return full_url
    assert_public_http_url(full_url)

    last_error: Exception | None = None
    for attempt in range(1, max(1, retries) + 1):
        response = None
        try:
            response = requests.get(
                full_url,
                headers=request_headers(referer, cookie_for_url(full_url, cookie)),
                timeout=timeout,
            )
            response.raise_for_status()
            content_type = response.headers.get("content-type", "")
            if content_type and not content_type.lower().startswith("image/"):
                raise RuntimeError(f"video cover response is not an image: {content_type}")
            body = response.content
            if len(body) > MAX_COVER_BYTES:
                raise RuntimeError(f"video cover exceeds size limit ({MAX_COVER_BYTES} bytes)")
            filename = safe_filename(full_url, content_type, ".jpg")
            key = f"shy/{shid}/spider/video-cover/{filename}"
            if plugin_enabled():
                return plugin_upload(filename, body)
            client.put_object(
                Bucket=bucket,
                Body=body,
                Key=key,
                StorageClass="STANDARD",
            )
            return f"{COS_PREFIX}{key}"
        except Exception as exc:
            last_error = exc
            if attempt >= max(1, retries):
                break
            time.sleep(min(2 ** attempt, 8))
        finally:
            if response is not None and hasattr(response, "close"):
                try:
                    response.close()
                except Exception:
                    pass
    raise RuntimeError(f"video cover upload failed: {sanitize_secret_text(str(last_error))}") from None


def ensure_cover_uploaded(
    client: Any,
    bucket: str,
    shid: str,
    cover_url: str,
    referer: str,
    cookie: str,
    timeout: int,
    retries: int,
    cache: dict[str, str],
    error_cache: dict[str, str],
) -> tuple[str, bool, bool]:
    """Return (COS URL, cache hit, transferred) for a normalized cover URL."""
    full_url = normalize_cover_url(cover_url, referer)
    if not full_url:
        raise ValueError("missing video cover URL")
    if full_url in cache:
        return cache[full_url], True, False
    if full_url in error_cache:
        raise RuntimeError(error_cache[full_url])
    if full_url.startswith((COS_PREFIX, "https://file.xiehuiyi.com/")):
        cache[full_url] = full_url
        return full_url, True, False
    if urlparse(full_url).scheme not in {"http", "https"}:
        raise ValueError(f"unsupported video cover URL: {full_url}")
    try:
        cos_url = upload_cover(
            client,
            bucket,
            shid,
            full_url,
            referer,
            cookie,
            timeout,
            retries,
        )
    except Exception as exc:
        error_cache[full_url] = str(exc)
        raise
    cache[full_url] = cos_url
    return cos_url, False, True


def replacement_html(video_url: str, candidate: dict[str, str], poster_url: str | None = None) -> str:
    poster = candidate.get("cover", "") if poster_url is None else poster_url
    ratio = candidate.get("ratio") or "1.7777777777777777"
    try:
        ratio_value = float(ratio)
        if ratio_value <= 0:
            raise ValueError("non-positive ratio")
        padding = 100 / ratio_value
    except (ValueError, ZeroDivisionError):
        padding = 56.25
    poster_attr = f' poster="{html.escape(poster, quote=True)}"' if poster else ""
    return (
        f'<section data-wechat-video-replaced="true" data-mpvid="{html.escape(candidate.get("vid", ""), quote=True)}" '
        f'style="position:relative;width:100%;padding-top:{padding:.4f}%;">'
        f'<video controls preload="metadata"{poster_attr} src="{html.escape(video_url, quote=True)}" '
        'style="position:absolute;left:0;top:0;width:100%;height:100%;background:#000;border-radius:4px;"></video>'
        "</section>"
    )


def main() -> int:
    args = parse_args()
    records = load_json_array(args.content_json)
    cookie = load_cookie(args)
    summary: dict[str, Any] = {
        "schemaVersion": "1.1",
        "stage": "wechat-video-process",
        "generatedAt": utc_now(),
        "status": "success",
        "contentPath": args.content_json,
        "sourceCount": len(records),
        "videoCount": 0,
        "uploadedCount": 0,
        "replacedCount": 0,
        "coverCount": 0,
        "coverUploadedCount": 0,
        "coverCacheHitCount": 0,
        "coverReplacedCount": 0,
        "coverFailedCount": 0,
        "failedCount": 0,
        "skippedCount": 0,
        "videos": [],
        "covers": [],
        "failures": [],
    }

    if args.dry_run:
        for index, record in enumerate(records):
            content = str(record.get("content", ""))
            for candidate in video_poster_candidates(content):
                summary["coverCount"] += 1
                summary["covers"].append(
                    {
                        "recordIndex": index,
                        "title": record.get("title", ""),
                        "source": "existingPoster",
                        "coverUrl": candidate["cover"],
                    }
                )
            for candidate in iframe_candidates(content):
                summary["videoCount"] += 1
                if candidate.get("cover"):
                    summary["coverCount"] += 1
                summary["videos"].append({"recordIndex": index, "title": record.get("title", ""), **candidate})
        atomic_write_json(args.summary_json, summary)
        print(json.dumps(summary, ensure_ascii=False, indent=2))
        return 0

    config = {"prodBucket": "plugin"} if plugin_enabled() else read_cos_config(args.cos_config)
    client = None if plugin_enabled() else build_client(config)
    changed = False
    video_cache: dict[str, str] = {}
    cover_cache: dict[str, str] = {}
    cover_error_cache: dict[str, str] = {}

    for index, record in enumerate(records):
        content = str(record.get("content", ""))
        article_url = str(record.get("url", ""))

        for candidate in video_poster_candidates(content):
            summary["coverCount"] += 1
            cover_source = candidate["cover"]
            try:
                cover_url, cache_hit, transferred = ensure_cover_uploaded(
                    client,
                    config["prodBucket"],
                    args.shid,
                    cover_source,
                    article_url,
                    cookie,
                    args.timeout,
                    args.retries,
                    cover_cache,
                    cover_error_cache,
                )
                if cache_hit:
                    summary["coverCacheHitCount"] += 1
                if transferred:
                    summary["coverUploadedCount"] += 1
                replaced = cover_url != cover_source
                if replaced:
                    replacement = replace_video_poster(candidate, cover_url)
                    updated_content = content.replace(candidate["videoHtml"], replacement, 1)
                    if updated_content == content:
                        raise RuntimeError("could not replace existing video poster HTML")
                    content = updated_content
                    summary["coverReplacedCount"] += 1
                    changed = True
                summary["covers"].append(
                    {
                        "recordIndex": index,
                        "title": record.get("title", ""),
                        "source": "existingPoster",
                        "coverUrl": cover_source,
                        "cosUrl": cover_url,
                        "replaced": replaced,
                    }
                )
            except Exception as exc:
                summary["coverFailedCount"] += 1
                summary["failures"].append(
                    {
                        "recordIndex": index,
                        "title": record.get("title", ""),
                        "stage": "cover-backfill",
                        "coverUrl": normalize_cover_url(cover_source, article_url),
                        "error": str(exc),
                    }
                )

        for candidate in iframe_candidates(content):
            summary["videoCount"] += 1
            vid = candidate.get("vid", "")
            cover_source = candidate.get("cover", "")
            if cover_source:
                summary["coverCount"] += 1
            if 'data-wechat-video-replaced="true"' in candidate.get("iframeHtml", ""):
                summary["skippedCount"] += 1
                continue
            stage = "video-resolve"
            try:
                player_url = candidate.get("playerUrl", "")
                referer = article_url or player_url
                video_url = video_cache.get(vid or player_url)
                direct_url = ""
                if not video_url:
                    direct_url = resolve_video_url_with_api(
                        vid,
                        player_url,
                        article_url,
                        load_mp_token(args),
                        cookie,
                        args.timeout,
                        args.retries,
                    )

                poster_url = ""
                if cover_source:
                    stage = "cover-upload"
                    try:
                        poster_url, cache_hit, transferred = ensure_cover_uploaded(
                            client,
                            config["prodBucket"],
                            args.shid,
                            cover_source,
                            referer,
                            cookie,
                            args.timeout,
                            args.retries,
                            cover_cache,
                            cover_error_cache,
                        )
                        if cache_hit:
                            summary["coverCacheHitCount"] += 1
                        if transferred:
                            summary["coverUploadedCount"] += 1
                    except Exception as exc:
                        poster_url = cover_source
                        summary["coverFailedCount"] += 1
                        summary["failures"].append({
                            "recordIndex": index, "stage": stage, "vid": vid,
                            "error": sanitize_secret_text(str(exc)),
                        })

                if not video_url:
                    stage = "video-upload"
                    video_url = upload_video(
                        client,
                        config["prodBucket"],
                        args.shid,
                        direct_url,
                        article_url or player_url,
                        cookie,
                        args.timeout,
                        args.retries,
                    )
                    video_cache[vid or player_url] = video_url
                    summary["uploadedCount"] += 1
                stage = "html-rewrite"
                updated = content.replace(
                    candidate["iframeHtml"],
                    replacement_html(video_url, candidate, poster_url),
                    1,
                )
                if updated == content:
                    raise RuntimeError("video iframe markup not found in raw HTML")
                content = updated
                summary["replacedCount"] += 1
                if poster_url and poster_url != cover_source:
                    summary["coverReplacedCount"] += 1
                summary["videos"].append(
                    {
                        "recordIndex": index,
                        "title": record.get("title", ""),
                        "vid": vid,
                        "playerUrl": player_url,
                        "cosUrl": video_url,
                        "coverUrl": cover_source,
                        "coverCosUrl": poster_url,
                    }
                )
                changed = True
            except Exception as exc:
                if stage == "cover-upload":
                    summary["coverFailedCount"] += 1
                summary["failures"].append(
                    {
                        "recordIndex": index,
                        "title": record.get("title", ""),
                        "stage": stage,
                        "vid": vid,
                        "playerUrl": candidate.get("playerUrl", ""),
                        "coverUrl": normalize_cover_url(cover_source, article_url or candidate.get("playerUrl", "")),
                        "error": str(exc),
                    }
                )
        record["content"] = content

    summary["failedCount"] = len(summary["failures"])
    if summary["failedCount"]:
        summary["status"] = "partial" if summary["replacedCount"] or summary["coverReplacedCount"] else "failed"
    if changed:
        atomic_write_json(args.content_json, records)
    event_path = Path(args.summary_json).with_suffix(".events.jsonl")
    atomic_write_text(
        event_path,
        "".join(
            json.dumps(item, ensure_ascii=False, separators=(",", ":")) + "\n"
            for item in summary["videos"] + summary["covers"] + summary["failures"]
        ),
    )
    summary["eventsPath"] = str(event_path)
    summary["videoSamples"] = summary["videos"][:20]
    summary["coverSamples"] = summary["covers"][:20]
    summary["failureSamples"] = summary["failures"][:20]
    summary.pop("videos", None)
    summary.pop("covers", None)
    summary.pop("failures", None)
    atomic_write_json(args.summary_json, summary)
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    if summary["status"] == "failed":
        return 1
    if summary["status"] == "partial" and not args.allow_partial_exit_zero:
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
