import argparse
import hashlib
import html
import ipaddress
import json
import mimetypes
import os
import re
import socket
import sqlite3
import sys
import threading
import time
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from pathlib import Path
from urllib.parse import parse_qs, unquote, urljoin, urlparse

import requests
from requests.adapters import HTTPAdapter

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from media_upload import plugin_enabled, plugin_upload
from pipeline_common import (  # noqa: E402
    SCHEMA_VERSION,
    atomic_write_text,
    atomic_write_json,
    is_retryable_error,
    retry_delay,
    utc_now,
)


IMAGE_EXTENSIONS = {
    ".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp", ".svg", ".ico", ".tif", ".tiff",
}
FILE_EXTENSIONS = {
    ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".wps", ".et",
    ".csv", ".txt", ".zip", ".rar", ".7z",
}
UPLOAD_EXTENSIONS = IMAGE_EXTENSIONS | FILE_EXTENSIONS | {".avif", ".mp4", ".mp3", ".avi", ".mov", ".webm", ".m4a", ".ogg", ".wav", ".aac", ".flac"}
COS_PREFIX = "https://pcweb.shanghuiyidisk.com/shy/"
HTML_URL_RE = re.compile(
    r"""(?P<attr>\b(?:src|data-src|href|poster|background|data-original|data-lazy-src)\s*=\s*)(?P<quote>["'])(?P<url>[^"']+)(?P=quote)""",
    re.IGNORECASE,
)
CSS_URL_RE = re.compile(
    r"""url\(\s*(?P<quote>["']?)(?P<url>[^"')]+)(?P=quote)\s*\)""",
    re.IGNORECASE,
)


class BufferedPatchrightResponse:
    def __init__(self, response):
        self._response = response
        self.status_code = response.status
        self.headers = response.headers
        self.content = response.body()

    def raise_for_status(self):
        if self.status_code >= 400:
            status_text = getattr(self._response, "status_text", "")
            raise RuntimeError(f"HTTP {self.status_code}: {status_text}")


class PatchrightDownloadSession:
    def __init__(self, storage_state=None, cookie_json=None, user_agent=None):
        try:
            from patchright.sync_api import sync_playwright
        except ImportError as exc:
            raise RuntimeError("Patchright download backend requires the patchright package.") from exc

        self._playwright = sync_playwright().start()
        context_options = {}
        storage_state_value = build_storage_state(storage_state, cookie_json)
        if storage_state_value:
            context_options["storage_state"] = storage_state_value
        if user_agent:
            context_options["user_agent"] = user_agent
        self._request_context = self._playwright.request.new_context(**context_options)

    def get(self, url, timeout=None, headers=None):
        response = self._request_context.get(
            url,
            timeout=timeout * 1000 if timeout else None,
            headers=headers,
        )
        return BufferedPatchrightResponse(response)

    def close(self):
        self._request_context.dispose()
        self._playwright.stop()


def load_cookie_list(cookie_json):
    if not cookie_json:
        return []
    data = json.loads(Path(cookie_json).read_text(encoding="utf-8"))
    if isinstance(data, dict):
        data = data.get("cookies", [])
    if not isinstance(data, list):
        raise ValueError(f"{cookie_json} must contain a cookie list or an object with a cookies array")
    return data


def build_storage_state(storage_state, cookie_json):
    if not cookie_json:
        return storage_state

    cookie_data = load_cookie_list(cookie_json)
    if storage_state:
        state = json.loads(Path(storage_state).read_text(encoding="utf-8"))
    else:
        state = {"cookies": [], "origins": []}
    state.setdefault("cookies", [])
    state.setdefault("origins", [])
    state["cookies"].extend(cookie_data)
    return state


def build_download_session(args):
    if args.download_backend == "patchright":
        return PatchrightDownloadSession(
            storage_state=args.patchright_storage_state,
            cookie_json=args.patchright_cookie_json,
            user_agent=args.patchright_user_agent,
        )
    return requests.Session()


def read_cos_config(config_path):
    config = {}
    env_config = {
        "Region": os.environ.get("COS_REGION"),
        "SecretId": os.environ.get("COS_SECRET_ID"),
        "SecretKey": os.environ.get("COS_SECRET_KEY"),
        "prodBucket": os.environ.get("COS_BUCKET"),
    }
    if all(env_config.values()):
        return env_config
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
            config[key.strip()] = value.strip()
    required = ["Region", "SecretId", "SecretKey", "prodBucket"]
    missing = [key for key in required if not config.get(key)]
    if missing:
        raise ValueError(f"Missing COS config keys: {', '.join(missing)}")
    return config


def load_json_array(path):
    with open(path, "r", encoding="utf-8-sig") as handle:
        data = json.load(handle)
    if not isinstance(data, list):
        raise ValueError(f"{path} must contain a JSON array")
    return data


def save_json(path, data):
    atomic_write_json(path, data)


def is_skippable_url(url):
    stripped = (url or "").strip()
    lowered = stripped.lower()
    return (
        not stripped
        or stripped.startswith("#")
        or lowered.startswith(("javascript:", "mailto:", "tel:", "data:"))
        or stripped.startswith((COS_PREFIX, "https://file.xiehuiyi.com/"))
    )


def extension_from_url(url):
    parsed = urlparse(url)
    path = unquote(parsed.path)
    suffix = Path(path).suffix.lower()
    if suffix:
        return suffix
    query = parse_qs(parsed.query)
    wx_fmt = (query.get("wx_fmt") or query.get("tp") or [""])[0].lower()
    if wx_fmt in {"jpg", "jpeg", "png", "gif", "webp", "bmp", "svg"}:
        return f".{wx_fmt if wx_fmt != 'jpg' else 'jpeg'}"
    return suffix


def is_known_image_url(url):
    parsed = urlparse(url)
    host = parsed.netloc.lower()
    path = parsed.path.lower()
    return (
        host.endswith("qpic.cn")
        or host.endswith("qlogo.cn")
        or host.endswith("gtimg.cn")
        or "/mmbiz_" in path
        or "/sz_mmbiz_" in path
    )


def is_content_upload_candidate(url):
    return (
        not is_skippable_url(url)
        and (extension_from_url(url) in UPLOAD_EXTENSIONS or is_known_image_url(url))
    )


def is_thumb_upload_candidate(url):
    return not is_skippable_url(url)


def is_outer_file_candidate(url):
    return is_content_upload_candidate(url)


def normalize_url(url, base_url=None):
    url = html.unescape(url)
    if url.startswith("//"):
        return f"https:{url}"
    parsed = urlparse(url)
    if parsed.scheme in {"http", "https"}:
        return url
    if base_url:
        return urljoin(base_url, url)
    return None


def safe_filename(url, content_type=None):
    parsed = urlparse(url)
    filename = os.path.basename(unquote(parsed.path)).strip()
    if not filename:
        guessed = mimetypes.guess_extension((content_type or "").split(";", 1)[0].strip())
        filename = f"download{guessed or '.bin'}"
    filename = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", filename)
    return filename or "download.bin"


def unique_key(shid, filename, used_keys):
    stem = Path(filename).stem or "download"
    suffix = Path(filename).suffix
    key = f"shy/{shid}/spider/upload/{filename}"
    index = 1
    while key in used_keys:
        key = f"shy/{shid}/spider/upload/{stem}_{index}{suffix}"
        index += 1
    used_keys.add(key)
    return key


def stable_asset_key(shid, full_url, filename):
    digest = hashlib.sha256(full_url.encode("utf-8")).hexdigest()[:24]
    return f"shy/{shid}/spider/upload/{digest}/{filename}"


class AssetMappingStore:
    """SQLite mapping shared safely by concurrent category upload workers."""

    def __init__(self, path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.connection = sqlite3.connect(self.path, timeout=30)
        self.connection.execute("PRAGMA busy_timeout=30000")
        self.connection.execute("PRAGMA journal_mode=WAL")
        self.connection.execute(
            "CREATE TABLE IF NOT EXISTS asset_mapping_v2 "
            "(shid TEXT NOT NULL, bucket TEXT NOT NULL, source_url TEXT NOT NULL, "
            "cos_url TEXT NOT NULL, updated_at TEXT NOT NULL, "
            "PRIMARY KEY (shid, bucket, source_url))"
        )
        self.connection.commit()

    def get(self, source_url, shid="", bucket=""):
        row = self.connection.execute(
            "SELECT cos_url FROM asset_mapping_v2 WHERE shid = ? AND bucket = ? AND source_url = ?",
            (str(shid), str(bucket), source_url),
        ).fetchone()
        return row[0] if row else None

    def put(self, source_url, cos_url, shid="", bucket=""):
        try:
            self.connection.execute(
                "INSERT INTO asset_mapping_v2(shid, bucket, source_url, cos_url, updated_at) VALUES (?, ?, ?, ?, ?) "
                "ON CONFLICT(shid, bucket, source_url) DO UPDATE SET cos_url=excluded.cos_url, updated_at=excluded.updated_at",
                (str(shid), str(bucket), source_url, cos_url, utc_now()),
            )
            self.connection.commit()
        except sqlite3.Error:
            pass

    def close(self):
        self.connection.close()


MAX_ASSET_BYTES = 50 * 1024 * 1024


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


def is_blocked_ip(ip):
    return ip.is_loopback or ip.is_link_local or ip.is_unspecified or ip.is_multicast or any(ip in net for net in BLOCKED_NETWORKS)


def assert_safe_download_url(full_url):
    parsed = urlparse(full_url)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise ValueError(f"unsupported download URL: {parsed.scheme}")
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


class AssetUploader:
    def __init__(self, client, bucket, shid, timeout, download_session=None, mapping_store=None, retries=3):
        self.client = client
        self.bucket = bucket
        self.shid = shid
        self.timeout = timeout
        self.download_session = download_session or requests.Session()
        self.cache = {}
        self.errors = {}
        self.used_keys = set()
        self.mapping_store = mapping_store
        self.retries = max(1, int(retries))

    def download(self, full_url, base_url=None, download_session=None):
        headers = {
            "Accept": "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
        }
        if base_url:
            headers["Referer"] = base_url
        active_session = download_session or self.download_session
        return active_session.get(full_url, timeout=self.timeout, headers=headers)

    def get_cached(self, full_url):
        if full_url in self.cache:
            return self.cache[full_url]
        if self.mapping_store:
            cached = self.mapping_store.get(full_url, shid=self.shid, bucket=self.bucket)
            if cached:
                self.cache[full_url] = cached
                return cached
        return None

    def remember_success(self, full_url, cos_url):
        self.cache[full_url] = cos_url
        self.errors.pop(full_url, None)
        if self.mapping_store:
            self.mapping_store.put(full_url, cos_url, shid=self.shid, bucket=self.bucket)

    def remember_failure(self, full_url, error):
        self.errors[full_url] = str(error)

    def transfer(
        self,
        full_url,
        base_url=None,
        client=None,
        download_session=None,
        download_guard=None,
    ):
        active_client = client or self.client
        assert_safe_download_url(full_url)
        last_error = None
        for attempt in range(1, self.retries + 1):
            response = None
            try:
                if download_guard is None:
                    response = self.download(full_url, base_url, download_session)
                else:
                    with download_guard:
                        response = self.download(full_url, base_url, download_session)
                response.raise_for_status()
                body = response.content
                if not body or response.headers.get("content-type", "").lower().startswith(("text/html", "application/json")):
                    raise ValueError("C12: invalid media response")
                if len(body) > MAX_ASSET_BYTES:
                    raise RuntimeError(f"asset exceeds size limit ({MAX_ASSET_BYTES} bytes)")
                filename = safe_filename(
                    full_url,
                    response.headers.get("content-type"),
                )
                key = stable_asset_key(self.shid, full_url, filename)
                if plugin_enabled():
                    return plugin_upload(filename, body)
                active_client.put_object(
                    Bucket=self.bucket,
                    Body=body,
                    Key=key,
                    StorageClass="STANDARD",
                )
                return f"https://pcweb.shanghuiyidisk.com/{key}"
            except Exception as exc:
                last_error = exc
                if not is_retryable_error(exc) or attempt >= self.retries:
                    raise
                time.sleep(retry_delay(attempt))
            finally:
                if response is not None and hasattr(response, "close"):
                    response.close()
        raise last_error  # pragma: no cover

    def upload(self, original_url, base_url=None):
        full_url = normalize_url(original_url, base_url)
        if not full_url:
            raise ValueError(f"Cannot normalize relative URL without base: {original_url}")
        cached = self.get_cached(full_url)
        if cached:
            return cached
        if full_url in self.errors:
            raise RuntimeError(self.errors[full_url])

        cos_url = self.transfer(full_url, base_url)
        self.remember_success(full_url, cos_url)
        return cos_url


class ThreadLocalTransferResources:
    def __init__(self, config, workers):
        self.config = config
        self.workers = max(1, int(workers))
        self.local = threading.local()
        self.sessions = []
        self.lock = threading.Lock()

    def get(self):
        resources = getattr(self.local, "resources", None)
        if resources is not None:
            return resources

        session = requests.Session()
        adapter = HTTPAdapter(
            pool_connections=self.workers,
            pool_maxsize=self.workers,
            max_retries=0,
        )
        session.mount("http://", adapter)
        session.mount("https://", adapter)
        resources = (session, build_client(self.config))
        self.local.resources = resources
        with self.lock:
            self.sessions.append(session)
        return resources

    def close(self):
        with self.lock:
            sessions = list(self.sessions)
            self.sessions.clear()
        for session in sessions:
            session.close()


def add_asset_candidate(candidates, original_url, base_url, predicate):
    if not isinstance(original_url, str) or not predicate(original_url):
        return
    full_url = normalize_url(original_url, base_url)
    if full_url:
        candidates.setdefault(full_url, base_url)


SRCSET_RE = re.compile(r"""\b(?:data-)?srcset\s*=\s*(["'])(?P<value>.*?)\1""", re.I | re.S)
SRCSET_URL_RE = re.compile(r"\s*(?P<url>data:\S+|[^,\s]+)[^,]*(?:,|$)", re.I)


def media_matches(content):
    for tag in re.finditer(r"<(img|video|audio|source|track|embed|a|iframe|image|input|table|td|body|div)\b[^>]*>", content, re.I):
        for srcset in SRCSET_RE.finditer(content, tag.start(), tag.end()):
            for match in SRCSET_URL_RE.finditer(content, *srcset.span("value")):
                if not is_skippable_url(match["url"]):
                    yield "content", match
        for match in HTML_URL_RE.finditer(content, tag.start(), tag.end()):
            url = match["url"]
            if is_skippable_url(url):
                continue
            if tag[1].lower() in ("a", "iframe") and not is_content_upload_candidate(url) and not re.search(r"\sdownload\b", tag[0], re.I):
                continue
            yield "content", match
    for match in CSS_URL_RE.finditer(content):
        if not is_skippable_url(match["url"]):
            yield "contentCss", match


def collect_asset_candidates(
    content_records,
    outer_records,
    outer_base_url=None,
):
    candidates = {}
    for record in content_records or []:
        base_url = record.get("url") if isinstance(record.get("url"), str) else None
        add_asset_candidate(
            candidates,
            (record.get("thumbImg") or record.get("cover")),
            base_url,
            is_thumb_upload_candidate,
        )
        content = record.get("content")
        if not isinstance(content, str):
            continue
        for _, match in media_matches(content):
            add_asset_candidate(candidates, match["url"], base_url, lambda url: True)

    for record in outer_records or []:
        add_asset_candidate(
            candidates,
            (record.get("thumbImg") or record.get("cover")),
            outer_base_url,
            is_thumb_upload_candidate,
        )
        add_asset_candidate(
            candidates,
            record.get("remoteUrl"),
            outer_base_url,
            is_outer_file_candidate,
        )
    return candidates


def preload_assets(
    candidates,
    uploader,
    summary,
    config,
    workers=8,
    per_host_workers=4,
    use_patchright=False,
):
    effective_workers = 1 if use_patchright else max(1, int(workers))
    if use_patchright and int(workers) != 1:
        print("Patchright backend selected; forcing COS transfer workers to 1.")
    per_host_limit = max(1, min(int(per_host_workers), effective_workers))
    summary["uniqueCandidateCount"] = len(candidates)
    summary["assetWorkers"] = effective_workers
    summary["perHostWorkers"] = per_host_limit

    pending = []
    for full_url, base_url in candidates.items():
        if uploader.get_cached(full_url):
            summary["cacheHitCount"] += 1
        else:
            pending.append((full_url, base_url))

    total = len(pending)
    if not total:
        return

    host_guards = {
        urlparse(full_url).netloc.lower(): threading.BoundedSemaphore(
            per_host_limit
        )
        for full_url, _ in pending
    }

    def remember_result(full_url, cos_url=None, error=None):
        if error is None:
            uploader.remember_success(full_url, cos_url)
            summary["transferredCount"] += 1
        else:
            uploader.remember_failure(full_url, error)
            summary["transferFailedCount"] += 1

        finished = summary["transferredCount"] + summary["transferFailedCount"]
        if finished % 25 == 0 or finished == total:
            print(
                f"COS transfer progress: {finished}/{total} "
                f"failed={summary['transferFailedCount']}"
            )

    if use_patchright:
        for full_url, base_url in pending:
            try:
                cos_url = uploader.transfer(
                    full_url,
                    base_url,
                    download_guard=host_guards[urlparse(full_url).netloc.lower()],
                )
            except Exception as exc:
                remember_result(full_url, error=exc)
            else:
                remember_result(full_url, cos_url=cos_url)
        return

    resources = ThreadLocalTransferResources(config, effective_workers)

    def transfer_one(full_url, base_url):
        session, client = resources.get()
        host = urlparse(full_url).netloc.lower()
        return uploader.transfer(
            full_url,
            base_url,
            client=client,
            download_session=session,
            download_guard=host_guards[host],
        )

    pending_index = 0
    futures = {}
    try:
        with ThreadPoolExecutor(
            max_workers=effective_workers,
            thread_name_prefix="cos-asset",
        ) as executor:
            while pending_index < total and len(futures) < effective_workers:
                full_url, base_url = pending[pending_index]
                future = executor.submit(transfer_one, full_url, base_url)
                futures[future] = full_url
                pending_index += 1

            while futures:
                done, _ = wait(futures, return_when=FIRST_COMPLETED)
                for future in done:
                    full_url = futures.pop(future)
                    try:
                        cos_url = future.result()
                    except Exception as exc:
                        remember_result(full_url, error=exc)
                    else:
                        remember_result(full_url, cos_url=cos_url)

                while (
                    pending_index < total
                    and len(futures) < effective_workers
                ):
                    full_url, base_url = pending[pending_index]
                    future = executor.submit(transfer_one, full_url, base_url)
                    futures[future] = full_url
                    pending_index += 1
    finally:
        resources.close()


def process_content_records(records, uploader, summary):
    changed = False
    for index, record in enumerate(records):
        base_url = record.get("url") if isinstance(record.get("url"), str) else None
        thumb_img = record.get("thumbImg") or record.get("cover")
        if isinstance(thumb_img, str) and is_thumb_upload_candidate(thumb_img):
            try:
                cos_url = uploader.upload(thumb_img, base_url)
                if record.get("cover") == thumb_img:
                    record["cover"] = cos_url
                record["thumbImg"] = cos_url
                summary["replacedCount"] += 1
                summary["mappings"].append({
                    "source": "thumbImg",
                    "recordIndex": index,
                    "originalUrl": thumb_img,
                    "cosUrl": cos_url,
                })
                changed = True
            except Exception as exc:
                summary["failures"].append({
                    "source": "thumbImg",
                    "recordIndex": index,
                    "originalUrl": thumb_img,
                    "error": str(exc),
                })

        content = record.get("content")
        if not isinstance(content, str):
            continue
        replacements = []
        for source, match in media_matches(content):
            original_url = match["url"]
            try:
                cos_url = uploader.upload(original_url, base_url)
                replacements.append((*match.span("url"), cos_url))
                summary["mappings"].append({
                    "source": source,
                    "recordIndex": index,
                    "originalUrl": original_url,
                    "cosUrl": cos_url,
                })
            except Exception as exc:
                summary["failures"].append({
                    "source": "content",
                    "recordIndex": index,
                    "originalUrl": original_url,
                    "error": str(exc),
                })

        if replacements:
            for start, end, cos_url in sorted(replacements, reverse=True):
                content = content[:start] + cos_url + content[end:]
            record["content"] = content
            summary["replacedCount"] += len(replacements)
            changed = True

    return changed


def process_outer_links(records, uploader, summary, base_url=None):
    changed = False
    for index, record in enumerate(records):
        thumb_img = record.get("thumbImg") or record.get("cover")
        if isinstance(thumb_img, str) and is_thumb_upload_candidate(thumb_img):
            try:
                cos_url = uploader.upload(thumb_img, base_url)
                if record.get("cover") == thumb_img:
                    record["cover"] = cos_url
                record["thumbImg"] = cos_url
                summary["replacedCount"] += 1
                summary["mappings"].append({
                    "source": "outerThumbImg",
                    "recordIndex": index,
                    "originalUrl": thumb_img,
                    "cosUrl": cos_url,
                })
                changed = True
            except Exception as exc:
                summary["failures"].append({
                    "source": "outerThumbImg",
                    "recordIndex": index,
                    "originalUrl": thumb_img,
                    "error": str(exc),
                })

        remote_url = record.get("remoteUrl")
        if not isinstance(remote_url, str) or not is_outer_file_candidate(remote_url):
            summary["skippedCount"] += 1
            continue
        try:
            cos_url = uploader.upload(remote_url, base_url)
            record["remoteUrl"] = cos_url
            summary["replacedCount"] += 1
            summary["mappings"].append({
                "source": "outerLink",
                "recordIndex": index,
                "originalUrl": remote_url,
                "cosUrl": cos_url,
            })
            changed = True
        except Exception as exc:
            summary["failures"].append({
                "source": "outerLink",
                "recordIndex": index,
                "originalUrl": remote_url,
                "error": str(exc),
            })
    return changed


def build_client(config):
    if plugin_enabled():
        return None
    from qcloud_cos import CosConfig, CosS3Client

    cos_config = CosConfig(
        Region=config["Region"],
        SecretId=config["SecretId"],
        SecretKey=config["SecretKey"],
    )
    return CosS3Client(cos_config)


def parse_args():
    parser = argparse.ArgumentParser(description="Upload category content and outer-link assets to Tencent COS.")
    parser.add_argument("--content-json", help="Per-category content JSON file to update in place.")
    parser.add_argument("--outer-link-json", help="Per-category outer-link JSON file to update in place.")
    parser.add_argument(
        "--cos-config",
        default=str(Path(__file__).with_name("cosConfig.config")),
        help="COS config file containing Region, SecretId, SecretKey, prodBucket. Defaults to cosConfig.config beside this script.",
    )
    parser.add_argument("--shid", required=True, help="商会 ID used in COS object keys.")
    parser.add_argument("--summary-json", required=True, help="Path to write upload summary JSON.")
    parser.add_argument("--outer-base-url", help="Optional base URL for root-relative outer links.")
    parser.add_argument("--timeout", type=int, default=30, help="Download timeout in seconds.")
    parser.add_argument(
        "--workers",
        type=int,
        default=8,
        help="Maximum concurrent request/COS transfer workers. Patchright is forced to 1.",
    )
    parser.add_argument(
        "--per-host-workers",
        type=int,
        default=4,
        help="Maximum concurrent source downloads per host.",
    )
    parser.add_argument("--download-backend", choices=["requests", "patchright"], default="requests", help="Downloader to use for source assets.")
    parser.add_argument("--patchright-storage-state", help="Patchright/Playwright storage_state JSON path for authenticated downloads.")
    parser.add_argument("--patchright-cookie-json", help="Cookie JSON path. Accepts a cookie list or {'cookies': [...]} storage-state shape.")
    parser.add_argument("--patchright-user-agent", help="Optional user agent for Patchright request downloads.")
    parser.add_argument("--dry-run", action="store_true", help="Detect candidates without downloading, uploading, or writing input JSON.")
    parser.add_argument("--retries", type=int, default=3)
    parser.add_argument("--mapping-db", help="Shared SQLite URL-to-COS mapping used for idempotent resume.")
    parser.add_argument("--events-jsonl", help="Full mapping/failure event stream; keeps summary JSON compact.")
    parser.add_argument("--allow-partial-exit-zero", action="store_true")
    return parser.parse_args()


def main():
    args = parse_args()
    if not args.content_json and not args.outer_link_json:
        raise SystemExit("At least one of --content-json or --outer-link-json is required.")

    summary = {
        "schemaVersion": SCHEMA_VERSION,
        "stage": "cos-upload",
        "generatedAt": utc_now(),
        "status": "success",
        "contentPath": args.content_json,
        "outerLinkPath": args.outer_link_json,
        "uploadedCount": 0,
        "transferredCount": 0,
        "cacheHitCount": 0,
        "transferFailedCount": 0,
        "uniqueCandidateCount": 0,
        "assetWorkers": (
            1
            if args.download_backend == "patchright"
            else max(1, args.workers)
        ),
        "perHostWorkers": max(
            1,
            min(
                args.per_host_workers,
                1
                if args.download_backend == "patchright"
                else max(1, args.workers),
            ),
        ),
        "replacedCount": 0,
        "dryRunCandidateCount": 0,
        "skippedCount": 0,
        "failedCount": 0,
        "mappings": [],
        "failures": [],
        "error": None,
    }

    try:
        content_records = load_json_array(args.content_json) if args.content_json and Path(args.content_json).exists() else None
        outer_records = load_json_array(args.outer_link_json) if args.outer_link_json and Path(args.outer_link_json).exists() else None
        candidates = collect_asset_candidates(
            content_records,
            outer_records,
            args.outer_base_url,
        )
        summary["uniqueCandidateCount"] = len(candidates)

        if args.dry_run:
            uploader = None
        else:
            config = {"prodBucket": "plugin"} if plugin_enabled() else read_cos_config(args.cos_config)
            client = build_client(config)
            download_session = build_download_session(args)
            mapping_path = args.mapping_db or str(Path(args.summary_json).resolve().parent / "cos_asset_cache.sqlite3")
            mapping_store = AssetMappingStore(mapping_path)
            uploader = AssetUploader(
                client,
                config["prodBucket"],
                args.shid,
                args.timeout,
                download_session=download_session,
                mapping_store=mapping_store,
                retries=args.retries,
            )
            summary["mappingDb"] = mapping_path
            preload_assets(
                candidates,
                uploader,
                summary,
                config,
                workers=args.workers,
                per_host_workers=args.per_host_workers,
                use_patchright=args.download_backend == "patchright",
            )

        content_changed = False
        outer_changed = False
        if content_records is not None:
            if args.dry_run:
                summary["dryRunCandidateCount"] += count_content_candidates(content_records)
            else:
                content_changed = process_content_records(content_records, uploader, summary)
        if outer_records is not None:
            if args.dry_run:
                summary["dryRunCandidateCount"] += count_outer_candidates(outer_records)
            else:
                outer_changed = process_outer_links(outer_records, uploader, summary, args.outer_base_url)

        summary["uploadedCount"] = len({item["cosUrl"] for item in summary["mappings"]})
        summary["failedCount"] = len(summary["failures"])
        if summary["failedCount"]:
            summary["status"] = "partial"

        if content_changed and content_records is not None:
            save_json(args.content_json, content_records)
            load_json_array(args.content_json)
        if outer_changed and outer_records is not None:
            save_json(args.outer_link_json, outer_records)
            load_json_array(args.outer_link_json)
    except Exception as exc:
        summary["status"] = "failed"
        summary["error"] = str(exc)
    finally:
        if "download_session" in locals() and hasattr(download_session, "close"):
            download_session.close()
        if "mapping_store" in locals():
            mapping_store.close()
        event_path = Path(args.events_jsonl) if args.events_jsonl else Path(args.summary_json).with_suffix(".events.jsonl")
        events = [dict(eventType="mapping", **item) for item in summary.get("mappings", [])]
        events.extend(dict(eventType="failure", **item) for item in summary.get("failures", []))
        event_path.parent.mkdir(parents=True, exist_ok=True)
        atomic_write_text(
            event_path,
            "".join(json.dumps(item, ensure_ascii=False, separators=(",", ":")) + "\n" for item in events),
        )
        summary["eventsPath"] = str(event_path)
        summary["mappingSamples"] = summary.get("mappings", [])[:10]
        summary["failureSamples"] = summary.get("failures", [])[:20]
        summary.pop("mappings", None)
        summary.pop("failures", None)
        summary_path = Path(args.summary_json)
        summary_path.parent.mkdir(parents=True, exist_ok=True)
        save_json(summary_path, summary)

    print(json.dumps(summary, ensure_ascii=False, indent=2))
    if summary["status"] == "failed":
        raise SystemExit(1)
    if summary["status"] == "partial" and not args.allow_partial_exit_zero:
        raise SystemExit(2)


def count_content_candidates(records):
    count = 0
    for record in records:
        thumb_img = record.get("thumbImg") or record.get("cover")
        if isinstance(thumb_img, str) and is_thumb_upload_candidate(thumb_img):
            count += 1
        content = record.get("content")
        if not isinstance(content, str):
            continue
        count += sum(1 for _ in media_matches(content))
    return count


def count_outer_candidates(records):
    return sum(
        (1 if is_outer_file_candidate(record.get("remoteUrl", "")) else 0)
        + (1 if isinstance((record.get("thumbImg") or record.get("cover")), str) and is_thumb_upload_candidate((record.get("thumbImg") or record.get("cover"))) else 0)
        for record in records
    )


if __name__ == "__main__":
    main()
