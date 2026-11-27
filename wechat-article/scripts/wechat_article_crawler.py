#!/usr/bin/env python3
"""Read WeChat article URLs and export article details as JSON."""

from __future__ import annotations

import argparse
import html
import json
import os
import random
import re
import sys
import threading
import time
import urllib.parse
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from datetime import datetime, timezone, timedelta
from pathlib import Path
from typing import Any

import requests
from requests.adapters import HTTPAdapter

try:
    from bs4 import BeautifulSoup
except ImportError:
    print(
        "缺少 beautifulsoup4，请先执行：python -m pip install beautifulsoup4",
        file=sys.stderr,
    )
    raise SystemExit(2)


DEFAULT_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/138.0.0.0 Safari/537.36"
)
CHINA_TZ = timezone(timedelta(hours=8))
VERIFY_MARKERS = (
    "当前环境异常",
    "完成验证后即可继续访问",
    "访问过于频繁",
    "secitptpage/verify",
)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="读取微信文章链接，提取标题、发布时间、正文 HTML 和封面图 URL。"
    )
    parser.add_argument(
        "input",
        nargs="?",
        default="wechat_publish_records.txt",
        help="链接文本文件，每行一个 URL",
    )
    parser.add_argument(
        "-o",
        "--output",
        default="wechat_articles.json",
        help="输出 JSON 文件",
    )
    parser.add_argument(
        "--cookie",
        default=os.environ.get("WECHAT_MP_COOKIE", ""),
        help="可选：mp.weixin.qq.com Cookie 字符串；更推荐使用 --cookie-file 或 WECHAT_MP_COOKIE",
    )
    parser.add_argument(
        "--cookie-file",
        help="可选：保存 Cookie 字符串的 UTF-8 文本文件",
    )
    parser.add_argument("--timeout", type=float, default=30.0, help="请求超时秒数")
    parser.add_argument("--retries", type=int, default=3, help="每篇文章最多请求次数")
    parser.add_argument(
        "--sleep",
        type=float,
        default=1.2,
        help="全局相邻请求启动时间的基础间隔秒数",
    )
    parser.add_argument(
        "--jitter",
        type=float,
        default=0.8,
        help="全局请求启动时间的额外随机间隔上限秒数",
    )
    parser.add_argument(
        "--workers",
        type=int,
        default=2,
        help="最大在途文章请求数，默认 2",
    )
    parser.add_argument(
        "--checkpoint-every",
        type=int,
        default=25,
        help="每成功多少篇生成一次完整 JSON 快照，默认 25",
    )
    parser.add_argument(
        "--checkpoint-jsonl",
        help="追加式成功检查点；默认位于输出 JSON 旁",
    )
    parser.add_argument(
        "--risk-pause",
        type=float,
        default=60.0,
        help="首次遇到微信验证页、403 或 429 后的暂停秒数",
    )
    parser.add_argument(
        "--risk-stop-after",
        type=int,
        default=2,
        help="间隔出现多少次风控事件后停止本轮，默认 2",
    )
    parser.add_argument(
        "--risk-recovery-successes",
        type=int,
        default=20,
        help="风控降为单并发后连续成功多少次恢复并发，默认 20",
    )
    parser.add_argument(
        "--overwrite",
        action="store_true",
        help="忽略已有输出，从第一条链接重新抓取",
    )
    return parser.parse_args()


class CrawlStopped(RuntimeError):
    pass


class WechatRiskControlError(RuntimeError):
    pass


class ControlledRequestGate:
    def __init__(
        self,
        workers: int,
        base_interval: float,
        jitter: float,
        risk_pause: float,
        risk_stop_after: int,
        recovery_successes: int,
    ) -> None:
        self.max_concurrency = max(1, workers)
        self.current_limit = self.max_concurrency
        self.base_interval = max(0.0, base_interval)
        self.jitter = max(0.0, jitter)
        self.risk_pause = max(0.0, risk_pause)
        self.risk_stop_after = max(1, risk_stop_after)
        self.recovery_successes = max(1, recovery_successes)
        self.condition = threading.Condition()
        self.active = 0
        self.next_start = time.monotonic()
        self.pause_until = 0.0
        self.risk_incidents = 0
        self.successes_since_risk = 0
        self.stop_reason = ""

    def acquire(self) -> None:
        with self.condition:
            while True:
                if self.stop_reason:
                    raise CrawlStopped(self.stop_reason)

                now = time.monotonic()
                eligible_at = max(self.next_start, self.pause_until)
                if self.active < self.current_limit and now >= eligible_at:
                    self.active += 1
                    self.next_start = now + self.base_interval + random.uniform(
                        0.0,
                        self.jitter,
                    )
                    return

                delay = max(0.05, eligible_at - now)
                if self.active >= self.current_limit:
                    delay = min(delay, 0.25)
                self.condition.wait(timeout=min(delay, 1.0))

    def release(self) -> None:
        with self.condition:
            self.active = max(0, self.active - 1)
            self.condition.notify_all()

    def report_success(self) -> None:
        with self.condition:
            if self.current_limit >= self.max_concurrency:
                return
            self.successes_since_risk += 1
            if self.successes_since_risk >= self.recovery_successes:
                self.current_limit = self.max_concurrency
                self.risk_incidents = 0
                self.successes_since_risk = 0
                self.condition.notify_all()

    def report_risk(self, message: str) -> str:
        with self.condition:
            now = time.monotonic()
            if self.risk_incidents == 0 or now >= self.pause_until:
                self.risk_incidents += 1
            self.current_limit = 1
            self.successes_since_risk = 0
            pause_multiplier = min(4, 2 ** max(0, self.risk_incidents - 1))
            self.pause_until = max(
                self.pause_until,
                now + self.risk_pause * pause_multiplier,
            )
            if self.risk_incidents >= self.risk_stop_after:
                self.stop_reason = (
                    f"微信风控连续出现 {self.risk_incidents} 次，已停止本轮：{message}"
                )
            self.condition.notify_all()
            return self.stop_reason

    def stop(self, reason: str) -> None:
        with self.condition:
            self.stop_reason = self.stop_reason or reason
            self.condition.notify_all()


class ThreadLocalSessionPool:
    def __init__(self, workers: int) -> None:
        self.workers = max(1, workers)
        self.local = threading.local()
        self.sessions: list[requests.Session] = []
        self.lock = threading.Lock()

    def get(self) -> requests.Session:
        session = getattr(self.local, "session", None)
        if session is not None:
            return session

        session = requests.Session()
        adapter = HTTPAdapter(
            pool_connections=self.workers,
            pool_maxsize=self.workers,
            max_retries=0,
        )
        session.mount("http://", adapter)
        session.mount("https://", adapter)
        self.local.session = session
        with self.lock:
            self.sessions.append(session)
        return session

    def close(self) -> None:
        with self.lock:
            sessions = list(self.sessions)
            self.sessions.clear()
        for session in sessions:
            session.close()


def read_urls(path: Path) -> list[str]:
    urls: list[str] = []
    seen: set[str] = set()
    for raw_line in path.read_text(encoding="utf-8-sig").splitlines():
        url = raw_line.strip()
        if not url or url.startswith("#"):
            continue
        parsed = urllib.parse.urlsplit(url)
        if parsed.scheme not in {"http", "https"} or not parsed.netloc:
            print(f"跳过无效链接：{url}", file=sys.stderr)
            continue
        if url not in seen:
            seen.add(url)
            urls.append(url)
    return urls


def article_id(url: str) -> str:
    path = urllib.parse.urlsplit(url).path.rstrip("/")
    return urllib.parse.unquote(path.rsplit("/", 1)[-1]) if path else ""


def load_cookie(args: argparse.Namespace) -> str:
    if args.cookie_file:
        return Path(args.cookie_file).read_text(encoding="utf-8-sig").strip()
    return args.cookie.strip()


def fetch_html(
    url: str,
    cookie: str,
    timeout: float,
    retries: int,
    session: requests.Session | None = None,
    request_gate: ControlledRequestGate | None = None,
) -> str:
    headers = {
        "Accept": (
            "text/html,application/xhtml+xml,application/xml;q=0.9,"
            "image/avif,image/webp,*/*;q=0.8"
        ),
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.7",
        "Referer": "https://mp.weixin.qq.com/",
        "User-Agent": DEFAULT_USER_AGENT,
    }
    if cookie:
        headers["Cookie"] = cookie

    active_session = session or requests.Session()
    owns_session = session is None
    last_error: BaseException | None = None
    attempts = max(1, retries)

    try:
        for attempt in range(1, attempts + 1):
            acquired = False
            risk_failure = False
            try:
                if request_gate is not None:
                    request_gate.acquire()
                    acquired = True

                with active_session.get(
                    url,
                    headers=headers,
                    timeout=timeout,
                ) as response:
                    if response.status_code in {403, 429}:
                        raise WechatRiskControlError(
                            f"微信返回 HTTP {response.status_code}"
                        )
                    response.raise_for_status()
                    raw = response.content
                    charset = response.encoding or "utf-8"
                    if charset.lower().replace("_", "-") in {
                        "iso-8859-1",
                        "latin-1",
                    }:
                        charset = "utf-8"

                try:
                    text = raw.decode(charset, errors="replace")
                except LookupError:
                    text = raw.decode("utf-8", errors="replace")

                if any(marker in text for marker in VERIFY_MARKERS):
                    raise WechatRiskControlError("微信返回了风控验证页")

                if request_gate is not None:
                    request_gate.report_success()
                return text
            except CrawlStopped:
                raise
            except WechatRiskControlError as exc:
                last_error = exc
                risk_failure = True
                if request_gate is not None:
                    stop_reason = request_gate.report_risk(str(exc))
                    if stop_reason:
                        raise CrawlStopped(stop_reason) from exc
            except (requests.RequestException, TimeoutError) as exc:
                last_error = exc
            finally:
                if acquired and request_gate is not None:
                    request_gate.release()

            if attempt < attempts and (not risk_failure or request_gate is None):
                time.sleep(min(2**attempt, 8))
    finally:
        if owns_session:
            active_session.close()

    if isinstance(last_error, WechatRiskControlError):
        raise RuntimeError(
            f"请求失败：{last_error}；请确认当前会话提供的 Cookie 仍然有效"
        ) from last_error
    raise RuntimeError(f"请求失败：{last_error}") from last_error


def meta_content(soup: BeautifulSoup, *selectors: tuple[str, str]) -> str:
    for attribute, value in selectors:
        tag = soup.find("meta", attrs={attribute: value})
        if tag:
            content = tag.get("content")
            if isinstance(content, str) and content.strip():
                return html.unescape(content.strip())
    return ""


def clean_inline_style(style: str) -> str:
    style = re.sub(
        r"\s*(?:visibility\s*:\s*hidden|opacity\s*:\s*0)\s*;?",
        "",
        style or "",
        flags=re.IGNORECASE,
    )
    style = re.sub(r"\s*;\s*;", ";", style).strip()
    return style


def normalize_content_assets(content_node: Any) -> None:
    for node in content_node.find_all(True):
        style = node.get("style")
        if isinstance(style, str):
            cleaned = clean_inline_style(style)
            if cleaned:
                node["style"] = cleaned
            else:
                del node["style"]

    for img in content_node.find_all("img"):
        data_src = img.get("data-src")
        src = img.get("src")
        if data_src and (not src or str(src).startswith("data:")):
            img["src"] = data_src
        if data_src and not img.get("data-original-src"):
            img["data-original-src"] = data_src


def extract_wechat_style_tags(soup: BeautifulSoup) -> str:
    style_fragments: list[str] = []
    seen: set[str] = set()
    for style_node in soup.find_all("style"):
        text = style_node.get_text("\n", strip=True)
        if not text:
            continue
        if text in seen:
            continue
        seen.add(text)
        style_fragments.append(f"<style>{text}</style>")
    return "\n".join(style_fragments)


def build_wechat_styled_content(soup: BeautifulSoup) -> str:
    content_node = soup.select_one("#js_content")
    if not content_node:
        return ""

    normalize_content_assets(content_node)
    container_style = clean_inline_style(str(content_node.get("style", "")))
    if container_style:
        content_node["style"] = container_style
    elif content_node.has_attr("style"):
        del content_node["style"]

    style_tags = extract_wechat_style_tags(soup)
    content_html = str(content_node)
    if not style_tags:
        return content_html
    return (
        '<section data-wechat-original-style="true">'
        f"{style_tags}\n{content_html}"
        "</section>"
    )


def decode_js_string(value: str) -> str:
    value = re.sub(
        r"\\x([0-9a-fA-F]{2})",
        lambda match: chr(int(match.group(1), 16)),
        value,
    )
    value = re.sub(
        r"\\u([0-9a-fA-F]{4})",
        lambda match: chr(int(match.group(1), 16)),
        value,
    )
    replacements = {
        r"\/": "/",
        r"\'": "'",
        r"\"": '"',
        r"\n": "\n",
        r"\r": "\r",
        r"\t": "\t",
        r"\\": "\\",
    }
    for escaped, plain in replacements.items():
        value = value.replace(escaped, plain)
    return html.unescape(value.strip())


def js_variable(source: str, *names: str) -> str:
    for name in names:
        pattern = re.compile(
            rf"(?:window\.)?{re.escape(name)}\s*=\s*(['\"])(.*?)\1",
            re.DOTALL,
        )
        match = pattern.search(source)
        if match:
            return decode_js_string(match.group(2))
    return ""


def normalize_publish_date(value: str) -> str:
    value = html.unescape(value).strip()
    if not value:
        return ""

    if re.fullmatch(r"\d{10,13}", value):
        timestamp = int(value)
        if len(value) == 13:
            timestamp /= 1000
        return datetime.fromtimestamp(timestamp, CHINA_TZ).strftime(
            "%Y-%m-%d %H:%M:%S"
        )

    chinese_match = re.search(
        r"(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日"
        r"(?:\s*(\d{1,2})\s*[:：]\s*(\d{1,2}))?",
        value,
    )
    if chinese_match:
        year, month, day, hour, minute = chinese_match.groups()
        return (
            f"{int(year):04d}-{int(month):02d}-{int(day):02d} "
            f"{int(hour or 0):02d}:{int(minute or 0):02d}:00"
        )

    iso_value = value.replace("Z", "+00:00")
    try:
        parsed = datetime.fromisoformat(iso_value)
        if parsed.tzinfo is not None:
            parsed = parsed.astimezone(CHINA_TZ)
        return parsed.strftime("%Y-%m-%d %H:%M:%S")
    except ValueError:
        pass

    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d"):
        try:
            return datetime.strptime(value, fmt).strftime("%Y-%m-%d %H:%M:%S")
        except ValueError:
            continue
    return value


def parse_article(source: str, url: str) -> dict[str, str]:
    soup = BeautifulSoup(source, "html.parser")

    title = meta_content(
        soup,
        ("property", "og:title"),
        ("name", "twitter:title"),
    )
    if not title:
        title_node = soup.select_one("#activity-name, h1.rich_media_title")
        if title_node:
            title = title_node.get_text(" ", strip=True)
    if not title:
        title = js_variable(source, "msg_title")

    publish_date = meta_content(
        soup,
        ("property", "article:published_time"),
        ("name", "publishdate"),
    )
    if not publish_date:
        date_node = soup.select_one("#publish_time, em.rich_media_meta_text")
        if date_node:
            publish_date = date_node.get_text(" ", strip=True)
    if not publish_date:
        publish_date = js_variable(
            source,
            "publish_time",
            "create_time",
            "ct",
        )

    content = build_wechat_styled_content(soup)

    thumb_img = meta_content(
        soup,
        ("property", "og:image"),
        ("name", "twitter:image"),
    )
    if not thumb_img:
        thumb_img = js_variable(source, "msg_cdn_url", "cdn_url")

    if not title and not content:
        raise RuntimeError("页面中未找到文章标题和 #js_content，可能不是有效文章页")

    return {
        "oldHtmlId": article_id(url),
        "url": url,
        "title": title.strip(),
        "publishTime": normalize_publish_date(publish_date),
        "content": content,
        "thumbImg": thumb_img,
    }


def normalize_record_keys(record: dict[str, Any]) -> dict[str, Any]:
    if "oldHtmlId" not in record and "id" in record:
        record["oldHtmlId"] = record.pop("id")
    if "publishTime" not in record:
        for old_key in ("publish_time", "publish_date"):
            if old_key in record:
                record["publishTime"] = normalize_publish_date(str(record.pop(old_key)))
                break
    elif isinstance(record["publishTime"], str):
        record["publishTime"] = normalize_publish_date(record["publishTime"])
    return record


def load_existing(path: Path, overwrite: bool) -> list[dict[str, Any]]:
    if overwrite or not path.exists():
        return []
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise RuntimeError(f"无法读取已有输出 {path}：{exc}") from exc
    if not isinstance(payload, list):
        raise RuntimeError(f"已有输出 {path} 不是 JSON 数组")
    return [normalize_record_keys(item) for item in payload if isinstance(item, dict)]


def write_json(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(
        json.dumps(value, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    temporary.replace(path)


def default_checkpoint_path(output_path: Path) -> Path:
    return output_path.with_name(f"{output_path.stem}.checkpoint.jsonl")


def load_checkpoint(path: Path) -> list[dict[str, Any]]:
    if not path.exists():
        return []

    records: list[dict[str, Any]] = []
    with path.open("r", encoding="utf-8") as checkpoint_file:
        for line_number, raw_line in enumerate(checkpoint_file, start=1):
            line = raw_line.strip()
            if not line:
                continue
            try:
                payload = json.loads(line)
            except json.JSONDecodeError:
                print(
                    f"警告：忽略检查点中的损坏行 {path}:{line_number}",
                    file=sys.stderr,
                )
                continue

            record = payload.get("record") if isinstance(payload, dict) else None
            if not isinstance(record, dict):
                record = payload if isinstance(payload, dict) else None
            if isinstance(record, dict) and record.get("url"):
                records.append(normalize_record_keys(record))
    return records


def append_checkpoint(
    path: Path,
    source_index: int,
    record: dict[str, Any],
) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "sourceIndex": source_index,
        "savedAt": datetime.now(timezone.utc).isoformat(),
        "record": record,
    }
    with path.open("a", encoding="utf-8", newline="\n") as checkpoint_file:
        checkpoint_file.write(json.dumps(payload, ensure_ascii=False) + "\n")
        checkpoint_file.flush()
        os.fsync(checkpoint_file.fileno())


def build_ordered_records(
    urls: list[str],
    record_by_url: dict[str, dict[str, Any]],
    extra_records: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    ordered: list[dict[str, Any]] = []
    seen: set[str] = set()
    for record in extra_records:
        url = str(record.get("url", "")).strip()
        if url and url in record_by_url and url not in seen:
            ordered.append(record_by_url[url])
            seen.add(url)
        elif not url:
            ordered.append(record)

    for url in urls:
        if url in record_by_url and url not in seen:
            ordered.append(record_by_url[url])
            seen.add(url)

    for url, record in record_by_url.items():
        if url not in seen:
            ordered.append(record)
            seen.add(url)
    return ordered


def crawl_one(
    source_index: int,
    url: str,
    cookie: str,
    timeout: float,
    retries: int,
    session_pool: ThreadLocalSessionPool,
    request_gate: ControlledRequestGate,
) -> tuple[int, dict[str, str]]:
    source = fetch_html(
        url=url,
        cookie=cookie,
        timeout=timeout,
        retries=retries,
        session=session_pool.get(),
        request_gate=request_gate,
    )
    return source_index, parse_article(source, url)


def main() -> int:
    args = parse_args()
    input_path = Path(args.input)
    output_path = Path(args.output)
    error_path = output_path.with_name(f"{output_path.stem}.errors.json")
    checkpoint_path = (
        Path(args.checkpoint_jsonl)
        if args.checkpoint_jsonl
        else default_checkpoint_path(output_path)
    )

    try:
        urls = read_urls(input_path)
        existing_records = load_existing(output_path, args.overwrite)
        if args.overwrite and checkpoint_path.exists():
            checkpoint_path.unlink()
        checkpoint_records = load_checkpoint(checkpoint_path)
        cookie = load_cookie(args)
    except (OSError, RuntimeError) as exc:
        print(f"错误：{exc}", file=sys.stderr)
        return 2

    record_by_url: dict[str, dict[str, Any]] = {}
    for item in [*existing_records, *checkpoint_records]:
        url = str(item.get("url", "")).strip()
        if url:
            record_by_url[url] = item
    pending_items = [
        (source_index, url)
        for source_index, url in enumerate(urls)
        if url not in record_by_url
    ]
    errors: list[dict[str, str]] = []
    workers = max(1, args.workers)
    checkpoint_every = max(1, args.checkpoint_every)

    print(
        f"链接总数={len(urls)}，已有结果={len(record_by_url)}，"
        f"本次待抓取={len(pending_items)}，最大并发={workers}"
    )

    gate = ControlledRequestGate(
        workers=workers,
        base_interval=args.sleep,
        jitter=args.jitter,
        risk_pause=args.risk_pause,
        risk_stop_after=args.risk_stop_after,
        recovery_successes=args.risk_recovery_successes,
    )
    session_pool = ThreadLocalSessionPool(workers)
    successful_this_run = 0
    next_pending = 0
    stop_reason = ""
    futures: dict[Any, tuple[int, str]] = {}

    try:
        with ThreadPoolExecutor(
            max_workers=workers,
            thread_name_prefix="wechat-article",
        ) as executor:
            while next_pending < len(pending_items) and len(futures) < workers:
                source_index, url = pending_items[next_pending]
                future = executor.submit(
                    crawl_one,
                    source_index,
                    url,
                    cookie,
                    max(1.0, args.timeout),
                    max(1, args.retries),
                    session_pool,
                    gate,
                )
                futures[future] = (source_index, url)
                next_pending += 1

            while futures:
                done, _ = wait(futures, return_when=FIRST_COMPLETED)
                for future in done:
                    source_index, url = futures.pop(future)
                    if future.cancelled():
                        continue
                    try:
                        _, record = future.result()
                    except CrawlStopped as exc:
                        stop_reason = stop_reason or str(exc)
                        gate.stop(stop_reason)
                    except Exception as exc:
                        message = str(exc)
                        errors.append(
                            {
                                "oldHtmlId": article_id(url),
                                "url": url,
                                "error": message,
                            }
                        )
                        write_json(error_path, errors)
                        print(
                            f"[{source_index + 1}/{len(urls)}] 失败：{message}",
                            file=sys.stderr,
                        )
                    else:
                        record_by_url[url] = record
                        successful_this_run += 1
                        append_checkpoint(checkpoint_path, source_index, record)
                        print(
                            f"[{source_index + 1}/{len(urls)}] 成功："
                            f"{record['title'] or '(无标题)'}"
                        )
                        if successful_this_run % checkpoint_every == 0:
                            write_json(
                                output_path,
                                build_ordered_records(
                                    urls,
                                    record_by_url,
                                    existing_records,
                                ),
                            )

                if stop_reason:
                    for future in futures:
                        future.cancel()
                    continue

                while (
                    next_pending < len(pending_items)
                    and len(futures) < workers
                ):
                    source_index, url = pending_items[next_pending]
                    future = executor.submit(
                        crawl_one,
                        source_index,
                        url,
                        cookie,
                        max(1.0, args.timeout),
                        max(1, args.retries),
                        session_pool,
                        gate,
                    )
                    futures[future] = (source_index, url)
                    next_pending += 1
    finally:
        session_pool.close()

    records = build_ordered_records(urls, record_by_url, existing_records)
    write_json(output_path, records)
    target_success_count = sum(url in record_by_url for url in urls)

    if not errors and error_path.exists():
        error_path.unlink()
    if (
        not stop_reason
        and not errors
        and all(url in record_by_url for url in urls)
        and checkpoint_path.exists()
    ):
        checkpoint_path.unlink()

    print(
        f"完成：输入链接成功 {target_success_count}/{len(urls)}，"
        f"输出记录 {len(records)}，本次失败 {len(errors)}；输出 {output_path}"
    )
    if stop_reason:
        print(f"已安全停机：{stop_reason}", file=sys.stderr)
        print(f"检查点：{checkpoint_path}")
        return 3
    if errors:
        print(f"失败记录：{error_path}")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
