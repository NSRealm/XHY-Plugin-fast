#!/usr/bin/env python3
"""Fetch WeChat Official Account publish-record article links."""

from __future__ import annotations

import argparse
import csv
import json
import os
import random
import sys
import threading
import time
import urllib.parse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from typing import Any

import requests
from requests.adapters import HTTPAdapter


API_URL = "https://mp.weixin.qq.com/cgi-bin/appmsgpublish"
DEFAULT_COUNT = 5
VERIFY_MARKERS = (
    "当前环境异常",
    "完成验证后即可继续访问",
    "访问过于频繁",
    "secitptpage/verify",
)
RISK_MESSAGE_MARKERS = (
    "频繁",
    "too many",
    "frequency",
    "freq control",
    "rate limit",
    "系统繁忙",
)
AUTH_MESSAGE_MARKERS = (
    "登录",
    "login",
    "session",
    "token",
    "cookie",
    "过期",
    "expired",
)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="爬取微信公众号后台“发表记录”文章链接，cookie/token 由你提供。"
    )
    parser.add_argument(
        "--token",
        default=os.environ.get("WECHAT_MP_TOKEN", ""),
        help="本次运行使用的公众号后台 URL token（可通过 --token 或 WECHAT_MP_TOKEN 提供）",
    )
    cookie_group = parser.add_mutually_exclusive_group(required=False)
    cookie_group.add_argument(
        "--cookie",
        default=os.environ.get("WECHAT_MP_COOKIE", ""),
        help="本次运行使用的完整 Cookie 字符串（可通过 --cookie、--cookie-file 或 WECHAT_MP_COOKIE 提供）",
    )
    cookie_group.add_argument(
        "--cookie-file",
        help="保存本次运行 Cookie 字符串的 UTF-8 文本文件",
    )
    parser.add_argument("--output", default="wechat_publish_records.txt", help="输出文件路径")
    parser.add_argument("--format", choices=("txt", "json", "csv"), default="txt", help="输出格式")
    parser.add_argument("--begin", type=int, default=0, help="起始偏移量，默认 0")
    parser.add_argument("--count", type=int, default=DEFAULT_COUNT, help="每页数量，建议 5")
    parser.add_argument("--max-pages", type=int, default=0, help="最多抓取页数；0 表示抓到没有更多数据")
    parser.add_argument(
        "--max-links",
        "--max-articles",
        dest="max_links",
        type=int,
        default=0,
        help="最多输出多少条唯一文章链接；0 表示不限制",
    )
    parser.add_argument("--query", default="", help="按标题关键词搜索，默认空")
    parser.add_argument("--fakeid", default="", help="指定 fakeid；抓取当前账号发表记录通常留空")
    parser.add_argument("--type", default="101_1", help="发表记录类型参数，默认 101_1")
    parser.add_argument(
        "--sleep",
        type=float,
        default=0.8,
        help="全局相邻分页请求启动时间的基础间隔秒数",
    )
    parser.add_argument(
        "--jitter",
        type=float,
        default=0.4,
        help="全局分页请求启动时间的额外随机间隔上限秒数",
    )
    parser.add_argument(
        "--workers",
        type=int,
        default=2,
        help="首屏验证后的最大在途分页请求数，默认 2",
    )
    parser.add_argument("--timeout", type=float, default=30.0, help="请求超时秒数")
    parser.add_argument("--retries", type=int, default=3, help="失败重试次数")
    parser.add_argument(
        "--risk-pause",
        type=float,
        default=60.0,
        help="首次遇到验证页、HTTP 403/429 或频率限制后的暂停秒数",
    )
    parser.add_argument(
        "--risk-stop-after",
        type=int,
        default=2,
        help="间隔出现多少次风控事件后安全停止，默认 2",
    )
    parser.add_argument(
        "--risk-recovery-pages",
        type=int,
        default=10,
        help="降为单并发后连续成功多少页恢复双并发，默认 10",
    )
    parser.add_argument("--raw-dir", help="可选：保存每页接口原始 JSON 的目录")
    return parser.parse_args()


class PublishCrawlStopped(RuntimeError):
    pass


class PublishRiskControlError(RuntimeError):
    pass


class PublishCredentialError(RuntimeError):
    pass


class PublishApiError(RuntimeError):
    pass


class ControlledPageRequestGate:
    def __init__(
        self,
        workers: int,
        base_interval: float,
        jitter: float,
        risk_pause: float,
        risk_stop_after: int,
        recovery_pages: int,
    ) -> None:
        self.max_concurrency = max(1, workers)
        self.current_limit = self.max_concurrency
        self.base_interval = max(0.0, base_interval)
        self.jitter = max(0.0, jitter)
        self.risk_pause = max(0.0, risk_pause)
        self.risk_stop_after = max(1, risk_stop_after)
        self.recovery_pages = max(1, recovery_pages)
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
                    raise PublishCrawlStopped(self.stop_reason)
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
            if self.successes_since_risk >= self.recovery_pages:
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
                    f"微信发表记录接口风控连续出现 {self.risk_incidents} 次，"
                    f"已停止本轮：{message}"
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


def load_cookie(args: argparse.Namespace) -> str:
    if args.cookie:
        return args.cookie.strip()
    if args.cookie_file:
        return Path(args.cookie_file).read_text(encoding="utf-8-sig").strip()
    return ""


def timestamp_to_text(value: Any) -> str:
    try:
        number = int(value)
    except (TypeError, ValueError):
        return ""
    if number <= 0:
        return ""
    return datetime.fromtimestamp(number).strftime("%Y-%m-%d %H:%M:%S")


def request_json(
    args: argparse.Namespace,
    cookie: str,
    begin: int,
    session: requests.Session | None = None,
    request_gate: ControlledPageRequestGate | None = None,
) -> dict[str, Any]:
    params = {
        "sub": "list",
        "search_field": "null",
        "begin": begin,
        "count": args.count,
        "query": args.query,
        "fakeid": args.fakeid,
        "type": args.type,
        "free_publish_type": "1",
        "sub_action": "list_ex",
        "token": args.token,
        "lang": "zh_CN",
        "f": "json",
        "ajax": "1",
    }
    url = f"{API_URL}?{urllib.parse.urlencode(params)}"
    headers = {
        "Accept": "application/json, text/javascript, */*; q=0.01",
        "Cookie": cookie,
        "Referer": "https://mp.weixin.qq.com/cgi-bin/appmsgpublish?lang=zh_CN",
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36"
        ),
        "X-Requested-With": "XMLHttpRequest",
    }
    def sanitize_error_text(exc: BaseException) -> str:
        text = str(exc)
        if args.token:
            text = text.replace(args.token, "<redacted>")
        return re.sub(r"([?&](?:token|appKey)=)[^&\s'\"]+", r"\1<redacted>", text, flags=re.IGNORECASE)
    active_session = session or requests.Session()
    owns_session = session is None
    last_error: BaseException | None = None
    attempts = max(1, args.retries)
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
                    timeout=max(1.0, args.timeout),
                ) as response:
                    if response.status_code in {403, 429}:
                        raise PublishRiskControlError(
                            f"微信返回 HTTP {response.status_code}"
                        )
                    if response.status_code in {401}:
                        raise PublishCredentialError(
                            "微信返回 HTTP 401，请更新 Cookie 和 token"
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
                    raise PublishRiskControlError("微信返回了风控验证页")
                if text.lstrip().startswith("<") and any(
                    marker in text.lower()
                    for marker in AUTH_MESSAGE_MARKERS
                ):
                    raise PublishCredentialError(
                        "微信返回了登录页面，请更新 Cookie 和 token"
                    )

                payload = json.loads(text)
                if not isinstance(payload, dict):
                    raise json.JSONDecodeError(
                        "response is not a JSON object",
                        text,
                        0,
                    )
                check_response(payload)
                if request_gate is not None:
                    request_gate.report_success()
                return payload
            except PublishCrawlStopped:
                raise
            except PublishCredentialError:
                raise
            except PublishApiError:
                raise
            except PublishRiskControlError as exc:
                last_error = exc
                risk_failure = True
                if request_gate is not None:
                    stop_reason = request_gate.report_risk(str(exc))
                    if stop_reason:
                        raise PublishCrawlStopped(stop_reason) from exc
            except (
                requests.RequestException,
                TimeoutError,
                json.JSONDecodeError,
            ) as exc:
                last_error = exc
            finally:
                if acquired and request_gate is not None:
                    request_gate.release()

            if attempt < attempts and (not risk_failure or request_gate is None):
                time.sleep(min(2**attempt, 10))
    finally:
        if owns_session:
            active_session.close()

    if isinstance(last_error, PublishRiskControlError):
        if request_gate is not None:
            reason = (
                request_gate.stop_reason
                or f"微信发表记录接口触发风控，已停止本轮：{last_error}"
            )
            request_gate.stop(reason)
            raise PublishCrawlStopped(reason) from last_error
        raise RuntimeError(
            f"请求 begin={begin} 失败：{sanitize_error_text(last_error)}；"
            "请确认当前会话提供的 Cookie 和 token 仍然有效"
        ) from None
    raise RuntimeError(f"请求 begin={begin} 失败: {sanitize_error_text(last_error)}") from None


def maybe_json(value: Any) -> Any:
    if not isinstance(value, str):
        return value
    text = value.strip()
    if not text:
        return value
    if text[0] not in "[{":
        return value
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        return value


def extract_publish_items(payload: dict[str, Any]) -> tuple[list[dict[str, Any]], int | None]:
    publish_page = maybe_json(payload.get("publish_page") or {})
    if not isinstance(publish_page, dict):
        publish_page = {}

    total_count = publish_page.get("total_count") or publish_page.get("totalCount")
    try:
        total = int(total_count)
    except (TypeError, ValueError):
        total = None

    publish_list = maybe_json(publish_page.get("publish_list") or payload.get("publish_list") or [])
    if isinstance(publish_list, dict):
        publish_list = publish_list.get("list", [])
    if not isinstance(publish_list, list):
        publish_list = []
    return [item for item in publish_list if isinstance(item, dict)], total


def first_present(mapping: dict[str, Any], *keys: str) -> Any:
    for key in keys:
        value = mapping.get(key)
        if value not in (None, ""):
            return value
    return ""


def normalize_records(items: list[dict[str, Any]], begin: int, count: int) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for publish_index, item in enumerate(items):
        publish_info = maybe_json(item.get("publish_info") or item)
        if not isinstance(publish_info, dict):
            publish_info = item

        sent_info = maybe_json(publish_info.get("sent_info") or item.get("sent_info") or {})
        if not isinstance(sent_info, dict):
            sent_info = {}

        appmsgs = (
            publish_info.get("appmsgex")
            or publish_info.get("appmsgex_list")
            or publish_info.get("appmsg_list")
            or publish_info.get("appmsgs")
            or item.get("appmsgex")
            or []
        )
        appmsgs = maybe_json(appmsgs)
        if isinstance(appmsgs, dict):
            appmsgs = appmsgs.get("list", [])
        if not isinstance(appmsgs, list):
            appmsgs = []

        publish_time = first_present(
            sent_info,
            "publish_time",
            "sent_time",
            "time",
            "create_time",
        ) or first_present(publish_info, "publish_time", "sent_time", "create_time", "update_time")
        msgid = first_present(sent_info, "msgid", "msg_id") or first_present(publish_info, "msgid", "msg_id")

        for article_index, article in enumerate(appmsgs):
            if not isinstance(article, dict):
                continue
            link = first_present(article, "link", "content_url", "source_url", "url")
            rows.append(
                {
                    "offset": begin + publish_index,
                    "page": begin // count + 1,
                    "article_index": article_index,
                    "msgid": msgid,
                    "aid": first_present(article, "aid", "appmsgid", "appmsg_id"),
                    "title": first_present(article, "title"),
                    "link": link,
                    "digest": first_present(article, "digest"),
                    "cover": first_present(article, "cover", "cover_url", "cdn_url"),
                    "author": first_present(article, "author"),
                    "publish_time": publish_time,
                    "publish_time_text": timestamp_to_text(publish_time),
                }
            )
    return rows


def check_response(payload: dict[str, Any]) -> None:
    base_resp = payload.get("base_resp") if isinstance(payload.get("base_resp"), dict) else {}
    ret = base_resp.get("ret", payload.get("ret", 0))
    try:
        ret_number = int(ret)
    except (TypeError, ValueError):
        ret_number = 0
    if ret_number == 0:
        return
    message = base_resp.get("err_msg") or payload.get("errmsg") or payload.get("err_msg") or "unknown error"
    detail = f"接口返回错误 ret={ret_number}: {message}"
    lowered = str(message).lower()
    if ret_number == 200013 or any(marker in lowered for marker in RISK_MESSAGE_MARKERS):
        raise PublishRiskControlError(detail)
    if any(marker in lowered for marker in AUTH_MESSAGE_MARKERS):
        raise PublishCredentialError(
            f"{detail}；请更新当前会话的 Cookie 和 token"
        )
    raise PublishApiError(detail)


def write_output(path: Path, rows: list[dict[str, Any]], output_format: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f".{path.name}.tmp")
    if output_format == "txt":
        links: list[str] = []
        seen: set[str] = set()
        for row in rows:
            link = str(row.get("link") or "").strip()
            if link and link not in seen:
                seen.add(link)
                links.append(link)
        temporary.write_text(
            "\n".join(links) + ("\n" if links else ""),
            encoding="utf-8",
        )
        temporary.replace(path)
        return

    if output_format == "json":
        temporary.write_text(
            json.dumps(rows, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        temporary.replace(path)
        return

    fields = [
        "offset",
        "page",
        "article_index",
        "msgid",
        "aid",
        "title",
        "link",
        "digest",
        "cover",
        "author",
        "publish_time",
        "publish_time_text",
    ]
    with temporary.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fields)
        writer.writeheader()
        writer.writerows(rows)
    temporary.replace(path)


def enforce_unique_link_limit(
    rows: list[dict[str, Any]],
    max_links: int,
) -> bool:
    if max_links <= 0:
        return False
    seen: set[str] = set()
    for index, row in enumerate(rows):
        link = str(row.get("link") or "").strip()
        if not link or link in seen:
            continue
        seen.add(link)
        if len(seen) >= max_links:
            del rows[index + 1 :]
            return True
    return False


def unique_link_count(rows: list[dict[str, Any]]) -> int:
    return len(
        {
            str(row.get("link") or "").strip()
            for row in rows
            if str(row.get("link") or "").strip()
        }
    )


def partial_output_path(path: Path) -> Path:
    return path.with_name(f"{path.stem}.partial{path.suffix}")


def save_raw_page(
    raw_dir: Path | None,
    begin: int,
    payload: dict[str, Any],
) -> None:
    if raw_dir is None:
        return
    target = raw_dir / f"publish_begin_{begin}.json"
    temporary = target.with_name(f".{target.name}.tmp")
    temporary.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    temporary.replace(target)


def consume_page(
    args: argparse.Namespace,
    payload: dict[str, Any],
    begin: int,
    page_number: int,
    raw_dir: Path | None,
    rows: list[dict[str, Any]],
) -> tuple[bool, int | None]:
    save_raw_page(raw_dir, begin, payload)
    items, page_total = extract_publish_items(payload)
    page_rows = normalize_records(items, begin, args.count)
    rows.extend(page_rows)
    print(
        f"page={page_number} begin={begin} "
        f"publish_items={len(items)} articles={len(page_rows)}"
    )
    return bool(items), page_total


def request_page_with_pool(
    args: argparse.Namespace,
    cookie: str,
    begin: int,
    session_pool: ThreadLocalSessionPool,
    request_gate: ControlledPageRequestGate,
) -> dict[str, Any]:
    return request_json(
        args,
        cookie,
        begin,
        session_pool.get(),
        request_gate,
    )


def crawl_known_pages(
    args: argparse.Namespace,
    cookie: str,
    offsets: list[int],
    first_page_number: int,
    raw_dir: Path | None,
    rows: list[dict[str, Any]],
    session_pool: ThreadLocalSessionPool,
    request_gate: ControlledPageRequestGate,
) -> None:
    if not offsets:
        return

    workers = max(1, args.workers)
    next_submit = 0
    futures: dict[int, Any] = {}
    with ThreadPoolExecutor(
        max_workers=workers,
        thread_name_prefix="wechat-publish-page",
    ) as executor:
        while next_submit < len(offsets) and len(futures) < workers:
            begin = offsets[next_submit]
            futures[begin] = executor.submit(
                request_page_with_pool,
                args,
                cookie,
                begin,
                session_pool,
                request_gate,
            )
            next_submit += 1

        for offset_index, begin in enumerate(offsets, start=1):
            future = futures.pop(begin)
            try:
                payload = future.result()
            except Exception as exc:
                request_gate.stop(f"分页 begin={begin} 请求失败：{exc}")
                for pending in futures.values():
                    pending.cancel()
                raise

            has_items, _ = consume_page(
                args,
                payload,
                begin,
                first_page_number + offset_index,
                raw_dir,
                rows,
            )
            if enforce_unique_link_limit(rows, args.max_links):
                for pending in futures.values():
                    pending.cancel()
                return
            if not has_items:
                for pending in futures.values():
                    pending.cancel()
                return

            if next_submit < len(offsets):
                next_begin = offsets[next_submit]
                futures[next_begin] = executor.submit(
                    request_page_with_pool,
                    args,
                    cookie,
                    next_begin,
                    session_pool,
                    request_gate,
                )
                next_submit += 1


def main() -> int:
    args = parse_args()
    args.token = args.token.strip()
    args.count = max(1, args.count)
    args.retries = max(1, args.retries)
    args.workers = max(1, args.workers)
    args.max_links = max(0, args.max_links)
    cookie = load_cookie(args)
    if not args.token:
        print("token 不能为空：请通过 --token 提供本次运行使用的最新 token。", file=sys.stderr)
        return 2
    if not cookie:
        print("Cookie 不能为空：请通过 --cookie 或 --cookie-file 提供本次运行使用的最新 Cookie。", file=sys.stderr)
        return 2

    raw_dir = Path(args.raw_dir) if args.raw_dir else None
    if raw_dir:
        raw_dir.mkdir(parents=True, exist_ok=True)

    output_path = Path(args.output)
    partial_path = partial_output_path(output_path)
    if partial_path.exists():
        partial_path.unlink()
    rows: list[dict[str, Any]] = []
    begin = args.begin
    request_gate = ControlledPageRequestGate(
        workers=args.workers,
        base_interval=args.sleep,
        jitter=args.jitter,
        risk_pause=args.risk_pause,
        risk_stop_after=args.risk_stop_after,
        recovery_pages=args.risk_recovery_pages,
    )
    session_pool = ThreadLocalSessionPool(args.workers)
    print(
        "发表记录抓取：首屏串行校验，"
        f"后续最大并发={args.workers}，"
        f"请求启动间隔={max(0.0, args.sleep):.2f}"
        f"+0~{max(0.0, args.jitter):.2f} 秒"
    )

    try:
        first_payload = request_json(
            args,
            cookie,
            begin,
            session_pool.get(),
            request_gate,
        )
        has_items, total = consume_page(
            args,
            first_payload,
            begin,
            1,
            raw_dir,
            rows,
        )
        limit_reached = enforce_unique_link_limit(rows, args.max_links)

        if (
            has_items
            and not limit_reached
            and (not args.max_pages or args.max_pages > 1)
        ):
            next_begin = begin + args.count
            if total is not None:
                offsets = list(range(next_begin, max(next_begin, total), args.count))
                if args.max_pages:
                    offsets = offsets[: max(0, args.max_pages - 1)]
                crawl_known_pages(
                    args,
                    cookie,
                    offsets,
                    1,
                    raw_dir,
                    rows,
                    session_pool,
                    request_gate,
                )
            else:
                page_number = 1
                while True:
                    if args.max_pages and page_number >= args.max_pages:
                        break
                    payload = request_json(
                        args,
                        cookie,
                        next_begin,
                        session_pool.get(),
                        request_gate,
                    )
                    page_number += 1
                    page_has_items, _ = consume_page(
                        args,
                        payload,
                        next_begin,
                        page_number,
                        raw_dir,
                        rows,
                    )
                    if enforce_unique_link_limit(rows, args.max_links):
                        break
                    if not page_has_items:
                        break
                    next_begin += args.count
    except PublishCrawlStopped as exc:
        if rows:
            write_output(partial_path, rows, args.format)
            print(f"已保存部分结果：{partial_path}")
        print(f"已安全停机：{exc}", file=sys.stderr)
        return 3
    except PublishCredentialError as exc:
        if rows:
            write_output(partial_path, rows, args.format)
            print(f"已保存部分结果：{partial_path}")
        print(f"凭据不可用：{exc}", file=sys.stderr)
        return 2
    except (PublishApiError, RuntimeError, requests.RequestException) as exc:
        if rows:
            write_output(partial_path, rows, args.format)
            print(f"已保存部分结果：{partial_path}")
        print(f"抓取失败：{exc}", file=sys.stderr)
        return 1
    finally:
        session_pool.close()

    write_output(output_path, rows, args.format)
    if partial_path.exists():
        partial_path.unlink()
    print(f"完成：{unique_link_count(rows)} 篇文章链接 -> {args.output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
