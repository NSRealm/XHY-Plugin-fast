#!/usr/bin/env python3
"""Run WeChat MP publish-record crawl, article crawl, and interrupted retries."""

from __future__ import annotations

import argparse
import getpass
import json
import os
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime
from pathlib import Path
from typing import Any


MODULE_ROOT = Path(__file__).resolve().parents[1]


INTERRUPTED_MARKERS = (
    "IncompleteRead",
    "incomplete read",
    "download interrupted",
)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Fetch WeChat MP publish-record links, crawl article bodies, and retry "
            "links that failed because the download was interrupted."
        )
    )
    parser.add_argument("--token", default="")
    parser.add_argument("--cookie", default="")
    parser.add_argument("--cookie-file", help="UTF-8 text file containing the cookie")
    parser.add_argument("--project-dir", default=".", help="Base directory for relative input and output paths")
    parser.add_argument(
        "--run-dir",
        default="",
        help=(
            "Directory for this crawl run's generated files. Fresh crawls create "
            "a timestamped directory by default; existing-link/article reruns only "
            "use a run directory when this option is provided."
        ),
    )
    parser.add_argument("--links-output", default="wechat_publish_records.txt")
    parser.add_argument("--articles-output", default="wechat_articles.json")
    parser.add_argument(
        "--use-existing-links",
        action="store_true",
        help="Skip publish-record crawling and crawl article bodies from --links-output.",
    )
    parser.add_argument(
        "--use-existing-articles",
        action="store_true",
        help="Skip WeChat publish-record/body crawling and continue from --articles-output.",
    )
    parser.add_argument("--wrapped-articles-output", default="wechat_articles_135.json")
    parser.add_argument("--wrap-script", default=str(MODULE_ROOT / "scripts/wrap_wechat_135.py"))
    parser.add_argument("--wrap-135", dest="wrap_135", action="store_true", default=False)
    parser.add_argument("--no-wrap-135", dest="wrap_135", action="store_false")
    parser.add_argument("--publish-script", default=str(MODULE_ROOT / "scripts/wechat_mp_publish_records.py"))
    parser.add_argument("--article-script", default=str(MODULE_ROOT / "scripts/wechat_article_crawler.py"))
    parser.add_argument("--publish-begin", type=int, default=0)
    parser.add_argument("--publish-count", type=int, default=5)
    parser.add_argument("--publish-max-pages", type=int, default=0)
    parser.add_argument("--publish-max-links", type=int, default=0)
    parser.add_argument("--publish-query", default="")
    parser.add_argument("--publish-fakeid", default="")
    parser.add_argument("--publish-type", default="101_1")
    parser.add_argument("--publish-sleep", type=float, default=0.8)
    parser.add_argument("--publish-jitter", type=float, default=0.4)
    parser.add_argument("--publish-workers", type=int, default=2)
    parser.add_argument("--publish-timeout", type=float, default=30.0)
    parser.add_argument("--publish-retries", type=int, default=3)
    parser.add_argument("--publish-risk-pause", type=float, default=60.0)
    parser.add_argument("--publish-risk-stop-after", type=int, default=2)
    parser.add_argument("--publish-risk-recovery-pages", type=int, default=10)
    parser.add_argument("--raw-dir", help="Optional directory for raw publish-record JSON pages")
    parser.add_argument("--article-sleep", type=float, default=1.2)
    parser.add_argument("--article-jitter", type=float, default=0.8)
    parser.add_argument("--article-workers", type=int, default=2)
    parser.add_argument("--article-checkpoint-every", type=int, default=25)
    parser.add_argument("--article-checkpoint-jsonl")
    parser.add_argument("--article-risk-pause", type=float, default=60.0)
    parser.add_argument("--article-risk-stop-after", type=int, default=2)
    parser.add_argument("--article-risk-recovery-successes", type=int, default=20)
    parser.add_argument("--article-timeout", type=float, default=30.0)
    parser.add_argument("--article-retries", type=int, default=3)
    parser.add_argument("--overwrite-articles", action="store_true")
    parser.add_argument("--retry-interrupted-rounds", type=int, default=3)
    parser.add_argument("--upload-cos", action="store_true", help="Upload crawled article assets to COS after a clean body crawl.")
    parser.add_argument("--shid", help="商会 ID for COS object keys. If omitted with --upload-cos, prompt after body crawl succeeds.")
    parser.add_argument(
        "--cos-uploader-script",
        default=str(MODULE_ROOT / "helpers/category-content-cos-uploader/scripts/upload_category_assets.py"),
    )
    parser.add_argument("--cos-config", help="Optional COS config path for category-content-cos-uploader.")
    parser.add_argument("--cos-summary-output", help="Optional COS upload summary JSON path.")
    parser.add_argument("--cos-manifest-output", default="cos_upload_manifest.json")
    parser.add_argument("--cos-timeout", type=int, default=30)
    parser.add_argument("--cos-retries", type=int, default=3)
    parser.add_argument("--cos-workers", type=int, default=8)
    parser.add_argument("--cos-per-host-workers", type=int, default=4)
    parser.add_argument("--allow-partial-cos", action="store_true")
    video_mode = parser.add_mutually_exclusive_group()
    video_mode.add_argument(
        "--process-videos",
        dest="process_videos",
        action="store_true",
        help="Explicitly process WeChat mpvideo iframes and covers, including existing poster backfill (enabled by default with --upload-cos).",
    )
    video_mode.add_argument(
        "--no-process-videos",
        "--skip-videos",
        dest="process_videos",
        action="store_false",
        help="Skip WeChat mpvideo and video-cover processing during COS upload.",
    )
    parser.set_defaults(process_videos=None)
    parser.add_argument(
        "--video-processor-script",
        default=str(MODULE_ROOT / "scripts/process_wechat_videos.py"),
    )
    parser.add_argument("--video-summary-output", help="Optional WeChat video processing summary JSON path.")
    parser.add_argument("--video-timeout", type=int, default=60)
    parser.add_argument("--video-retries", type=int, default=3)
    parser.add_argument("--video-mp-token", default="", help="Optional separate WeChat MP token for resolving mpvideo direct URLs; defaults to this run's --token.")
    parser.add_argument(
        "--allow-partial-video",
        action="store_true",
        help="Allow publishing workflow continuation when some mpvideo or cover items remain unchanged.",
    )
    parser.add_argument("--push-articles", action="store_true", help="After successful COS upload, push articles to Shanghuiyi production.")
    parser.add_argument("--app-key", default=os.getenv("CATEGORY_PIPELINE_APP_KEY", ""))
    parser.add_argument("--target-category", help="目标子栏目名称. If omitted with --push-articles, prompt after COS upload succeeds.")
    parser.add_argument("--category-api-base", default="https://www.shanghuiyi.com")
    parser.add_argument("--category-matcher-script", default=str(MODULE_ROOT / "helpers/get-category/scripts/match_categories.py"))
    parser.add_argument("--matched-categories-output", default="wechat_matched_categories.json")
    parser.add_argument("--category-ids-output", default="wechat_category_ids.json")
    parser.add_argument("--push-ready-output", default="wechat_articles.push_ready.json")
    parser.add_argument("--article-pusher-script", default=str(MODULE_ROOT / "helpers/category-article-pusher/scripts/push_category_articles.py"))
    parser.add_argument("--push-summary-output", help="Optional article push summary JSON path.")
    parser.add_argument("--push-delay", type=float, default=1.0)
    parser.add_argument("--push-retries", type=int, default=3)
    parser.add_argument("--force-repush", action="store_true", help="Ignore existing article-push ledger and send every record again.")
    parser.add_argument("--allow-partial-push", action="store_true")
    parser.add_argument("--python", default=sys.executable or "python")
    return parser.parse_args()


def require_credentials(args: argparse.Namespace) -> None:
    if not args.token:
        raise SystemExit("Missing token: pass the latest value explicitly with --token.")
    if not args.cookie and not args.cookie_file:
        raise SystemExit("Missing cookie: pass the latest value explicitly with --cookie or --cookie-file.")


def resolve_project_path(project_dir: Path, value: str) -> Path:
    path = Path(value)
    return path if path.is_absolute() else project_dir / path


def timestamp_run_dir_name(now: datetime | None = None) -> str:
    current = now or datetime.now()
    return current.strftime("wechat_mp_%Y%m%d_%H%M%S")


def default_run_dir(args: argparse.Namespace, project_dir: Path) -> Path | None:
    if args.run_dir:
        return resolve_project_path(project_dir, args.run_dir)
    if args.use_existing_articles or args.use_existing_links:
        return None
    return project_dir / "outputs" / timestamp_run_dir_name()


def resolve_output_path(project_dir: Path, run_dir: Path | None, value: str) -> Path:
    path = Path(value)
    if path.is_absolute():
        return path
    base_dir = run_dir if run_dir is not None else project_dir
    return base_dir / path


def resolve_input_path(project_dir: Path, run_dir: Path | None, value: str) -> Path:
    path = Path(value)
    if path.is_absolute():
        return path
    if run_dir is not None:
        run_path = run_dir / path
        if run_path.exists():
            return run_path
    return project_dir / path


def default_state_path(
    run_dir: Path | None,
    articles_path: Path,
    state_dir_name: str,
    suffix: str,
) -> Path:
    base_dir = run_dir if run_dir is not None else articles_path.parent
    return base_dir / state_dir_name / f"{articles_path.stem}{suffix}"


def printable_command(command: list[str]) -> str:
    redacted_after = {"--token", "--mp-token", "--video-mp-token", "--cookie", "--app-key"}
    parts: list[str] = []
    redact_next = False
    for part in command:
        if redact_next:
            parts.append("<redacted>")
            redact_next = False
            continue
        matched_eq = next((flag for flag in redacted_after if part.startswith(flag + "=")), None)
        if matched_eq:
            parts.append(f"{matched_eq}=<redacted>")
            continue
        parts.append(part)
        if part in redacted_after:
            redact_next = True
    return " ".join(parts)


def run_command(
    command: list[str],
    cwd: Path,
    env_overrides: dict[str, str] | None = None,
) -> int:
    print(f"$ {printable_command(command)}")
    env = None
    if env_overrides:
        env = os.environ.copy()
        env.update(env_overrides)
    completed = subprocess.run(command, cwd=str(cwd), env=env, check=False)
    return completed.returncode


def run_stage_command(
    command: list[str],
    cwd: Path,
    env_overrides: dict[str, str] | None = None,
) -> int:
    if env_overrides:
        return run_command(command, cwd, env_overrides=env_overrides)
    return run_command(command, cwd)


def secret_env_for_publish(args: argparse.Namespace) -> dict[str, str]:
    env: dict[str, str] = {}
    if args.token:
        env["WECHAT_MP_TOKEN"] = args.token
    if not args.cookie_file and args.cookie:
        env["WECHAT_MP_COOKIE"] = args.cookie
    return env


def secret_env_for_article(args: argparse.Namespace) -> dict[str, str]:
    if not args.cookie_file and args.cookie:
        return {"WECHAT_MP_COOKIE": args.cookie}
    return {}


def secret_env_for_video(args: argparse.Namespace) -> dict[str, str]:
    if not args.cookie_file and args.cookie:
        return {"WECHAT_MP_COOKIE": args.cookie}
    return {}


def error_path_for(output_path: Path) -> Path:
    return output_path.with_name(f"{output_path.stem}.errors.json")


def load_errors(path: Path) -> list[dict[str, Any]]:
    if not path.exists():
        return []
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        return [{"url": "", "error": f"Could not parse errors JSON: {path}"}]
    if not isinstance(payload, list):
        return [{"url": "", "error": f"Errors JSON is not a list: {path}"}]
    return [item for item in payload if isinstance(item, dict)]


def is_interrupted_error(error: str) -> bool:
    lowered = error.lower()
    return any(marker.lower() in lowered for marker in INTERRUPTED_MARKERS)


def interrupted_errors(errors: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [
        item
        for item in errors
        if is_interrupted_error(str(item.get("error", ""))) and str(item.get("url", "")).strip()
    ]


def non_interrupted_errors(errors: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [
        item
        for item in errors
        if not is_interrupted_error(str(item.get("error", "")))
    ]


def merge_errors(*groups: list[dict[str, Any]]) -> list[dict[str, Any]]:
    merged: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    for group in groups:
        for item in group:
            key = (str(item.get("url", "")), str(item.get("error", "")))
            if key not in seen:
                seen.add(key)
                merged.append(item)
    return merged


def write_errors(path: Path, errors: list[dict[str, Any]]) -> None:
    if errors:
        path.write_text(json.dumps(errors, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    elif path.exists():
        path.unlink()


def prompt_shid(existing: str | None) -> str:
    shid = (existing or "").strip()
    if shid:
        return shid
    shid = input("正文爬取成功，请输入 shid 后继续上传 COS: ").strip()
    if not shid:
        raise SystemExit("Missing shid: COS upload requires a non-empty shid.")
    return shid


def prompt_secret(label: str, existing: str | None) -> str:
    value = (existing or "").strip()
    if value:
        return value
    if sys.stdin.isatty():
        value = getpass.getpass(f"请输入 {label}: ").strip()
    else:
        value = input(f"请输入 {label}: ").strip()
    if not value:
        raise SystemExit(f"Missing {label}.")
    return value


def prompt_text(label: str, existing: str | None) -> str:
    value = (existing or "").strip()
    if value:
        return value
    value = input(f"请输入 {label}: ").strip()
    if not value:
        raise SystemExit(f"Missing {label}.")
    return value


def write_retry_input(path: Path, errors: list[dict[str, Any]]) -> None:
    urls: list[str] = []
    seen: set[str] = set()
    for item in errors:
        url = str(item.get("url", "")).strip()
        if url and url not in seen:
            seen.add(url)
            urls.append(url)
    path.write_text("\n".join(urls) + ("\n" if urls else ""), encoding="utf-8")


def count_records(path: Path) -> int | None:
    if not path.exists():
        return None
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        return None
    return len(payload) if isinstance(payload, list) else None


def build_publish_command(args: argparse.Namespace, project_dir: Path, run_dir: Path | None) -> list[str]:
    command = [
        args.python,
        str(resolve_project_path(project_dir, args.publish_script)),
        "--output",
        str(resolve_output_path(project_dir, run_dir, args.links_output)),
        "--format",
        "txt",
        "--begin",
        str(args.publish_begin),
        "--count",
        str(args.publish_count),
        "--max-pages",
        str(args.publish_max_pages),
        "--max-links",
        str(args.publish_max_links),
        "--query",
        args.publish_query,
        "--fakeid",
        args.publish_fakeid,
        "--type",
        args.publish_type,
        "--sleep",
        str(args.publish_sleep),
        "--jitter",
        str(args.publish_jitter),
        "--workers",
        str(args.publish_workers),
        "--timeout",
        str(args.publish_timeout),
        "--retries",
        str(args.publish_retries),
        "--risk-pause",
        str(args.publish_risk_pause),
        "--risk-stop-after",
        str(args.publish_risk_stop_after),
        "--risk-recovery-pages",
        str(args.publish_risk_recovery_pages),
    ]
    if args.cookie_file:
        command.extend(["--cookie-file", str(resolve_project_path(project_dir, args.cookie_file))])
    if args.raw_dir:
        command.extend(["--raw-dir", str(resolve_output_path(project_dir, run_dir, args.raw_dir))])
    return command


def build_article_command(
    args: argparse.Namespace,
    project_dir: Path,
    run_dir: Path | None,
    input_path: Path,
    overwrite: bool,
) -> list[str]:
    command = [
        args.python,
        str(resolve_project_path(project_dir, args.article_script)),
        str(input_path),
        "--output",
        str(resolve_output_path(project_dir, run_dir, args.articles_output)),
        "--sleep",
        str(args.article_sleep),
        "--jitter",
        str(args.article_jitter),
        "--workers",
        str(args.article_workers),
        "--checkpoint-every",
        str(args.article_checkpoint_every),
        "--risk-pause",
        str(args.article_risk_pause),
        "--risk-stop-after",
        str(args.article_risk_stop_after),
        "--risk-recovery-successes",
        str(args.article_risk_recovery_successes),
        "--timeout",
        str(args.article_timeout),
        "--retries",
        str(args.article_retries),
    ]
    if args.cookie_file:
        command.extend(["--cookie-file", str(resolve_project_path(project_dir, args.cookie_file))])
    if args.article_checkpoint_jsonl:
        command.extend(
            [
                "--checkpoint-jsonl",
                str(
                    resolve_project_path(
                        run_dir if run_dir is not None else project_dir,
                        args.article_checkpoint_jsonl,
                    )
                ),
            ]
        )
    if overwrite:
        command.append("--overwrite")
    return command


def build_wrap_command(
    args: argparse.Namespace,
    project_dir: Path,
    input_path: Path,
    output_path: Path,
) -> list[str]:
    return [
        args.python,
        str(resolve_project_path(project_dir, args.wrap_script)),
        "--input",
        str(input_path),
        "--output",
        str(output_path),
    ]


def build_cos_command(
    args: argparse.Namespace,
    project_dir: Path,
    articles_path: Path,
    shid: str,
    summary_path: Path,
) -> list[str]:
    command = [
        args.python,
        str(resolve_project_path(project_dir, args.cos_uploader_script)),
        "--content-json",
        str(articles_path),
        "--shid",
        shid,
        "--summary-json",
        str(summary_path),
        "--timeout",
        str(args.cos_timeout),
        "--retries",
        str(args.cos_retries),
        "--workers",
        str(args.cos_workers),
        "--per-host-workers",
        str(args.cos_per_host_workers),
    ]
    if args.cos_config:
        command.extend(["--cos-config", str(resolve_project_path(project_dir, args.cos_config))])
    if args.allow_partial_cos or args.push_articles:
        command.append("--allow-partial-exit-zero")
    return command


def build_video_command(
    args: argparse.Namespace,
    project_dir: Path,
    articles_path: Path,
    shid: str,
    summary_path: Path,
) -> list[str]:
    command = [
        args.python,
        str(resolve_project_path(project_dir, args.video_processor_script)),
        "--content-json",
        str(articles_path),
        "--shid",
        shid,
        "--summary-json",
        str(summary_path),
        "--timeout",
        str(args.video_timeout),
        "--retries",
        str(args.video_retries),
    ]
    if args.cos_config:
        command.extend(["--cos-config", str(resolve_project_path(project_dir, args.cos_config))])
    if args.cookie_file:
        command.extend(["--cookie-file", str(resolve_project_path(project_dir, args.cookie_file))])
    if args.allow_partial_video or args.push_articles:
        command.append("--allow-partial-exit-zero")
    return command


def load_json_object(path: Path) -> dict[str, Any]:
    if not path.exists():
        return {}
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        return {}
    return payload if isinstance(payload, dict) else {}


def load_json_array(path: Path) -> list[dict[str, Any]]:
    payload = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(payload, list):
        raise ValueError(f"{path} must contain a JSON array")
    return [item for item in payload if isinstance(item, dict)]


def write_cos_manifest(
    manifest_path: Path,
    articles_path: Path,
    summary_path: Path,
    shid: str,
    summary: dict[str, Any],
) -> None:
    manifest = {
        "schema": "wechat-mp-article-crawl-cos-upload",
        "shid": shid,
        "contentManifestPath": str(articles_path),
        "cosSummaryPath": str(summary_path),
        "status": summary.get("status", "unknown"),
        "uniqueCandidateCount": summary.get("uniqueCandidateCount", 0),
        "cacheHitCount": summary.get("cacheHitCount", 0),
        "transferredCount": summary.get("transferredCount", 0),
        "assetWorkers": summary.get("assetWorkers", 0),
        "perHostWorkers": summary.get("perHostWorkers", 0),
        "uploadedCount": summary.get("uploadedCount", 0),
        "replacedCount": summary.get("replacedCount", 0),
        "failedCount": summary.get("failedCount", 0),
        "eventsPath": summary.get("eventsPath"),
    }
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def resolve_category_ids_with_script(
    args: argparse.Namespace,
    project_dir: Path,
    run_dir: Path | None,
    app_key: str,
    target_category: str,
) -> list[Any]:
    matched_path = resolve_output_path(project_dir, run_dir, args.matched_categories_output)
    ids_path = resolve_output_path(project_dir, run_dir, args.category_ids_output)
    command = [
        args.python,
        str(resolve_project_path(project_dir, args.category_matcher_script)),
        "--category-name",
        target_category,
        "--base",
        args.category_api_base,
        "--output",
        str(matched_path),
        "--ids-output",
        str(ids_path),
    ]
    rc = run_stage_command(command, project_dir, {"CATEGORY_PIPELINE_APP_KEY": app_key} if app_key else None)
    if rc != 0:
        raise RuntimeError(f"category ID resolution failed with exit code {rc}")
    payload = json.loads(ids_path.read_text(encoding="utf-8"))
    if not isinstance(payload, list) or not payload:
        raise RuntimeError(f"category ID resolution produced no IDs: {ids_path}")
    return payload


def normalize_publish_time(value: Any) -> str:
    text = str(value or "").strip()
    if not text:
        return ""
    if len(text) == 10 and text[4] == "-" and text[7] == "-":
        return f"{text} 00:00:00"
    return text


def build_push_ready_articles(
    articles_path: Path,
    output_path: Path,
    category_ids: list[Any],
) -> int:
    rows = []
    for record in load_json_array(articles_path):
        rows.append(
            {
                "title": record.get("title", ""),
                "content": record.get("content", ""),
                "categoryIds": category_ids,
                "oldHtmlId": record.get("oldHtmlId") or record.get("id") or "",
                "publishTime": normalize_publish_time(
                    record.get("publishTime") or record.get("publish_date")
                ),
                "thumbImg": record.get("thumbImg") or record.get("cover", ""),
                "openOuterLink": False,
            }
        )
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(json.dumps(rows, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return len(rows)


def build_push_command(
    args: argparse.Namespace,
    project_dir: Path,
    push_ready_path: Path,
    category_ids: list[Any],
    app_key: str,
    summary_path: Path,
) -> list[str]:
    del app_key  # Passed via CATEGORY_PIPELINE_APP_KEY environment variable, never argv.
    command = [
        args.python,
        str(resolve_project_path(project_dir, args.article_pusher_script)),
        "--content-json",
        str(push_ready_path),
        "--category-ids",
        json.dumps(category_ids, ensure_ascii=False, separators=(",", ":")),
        "--summary-json",
        str(summary_path),
        "--publish",
        "--media-prepared",
        "--delay",
        str(args.push_delay),
        "--retries",
        str(args.push_retries),
    ]
    if args.allow_partial_push:
        command.append("--allow-partial-exit-zero")
    if args.force_repush:
        command.append("--force-repush")
    return command


def main() -> int:
    args = parse_args()
    args.upload_cos = args.upload_cos or args.push_articles
    process_videos = args.upload_cos if args.process_videos is None else args.process_videos
    if not args.use_existing_articles and not args.use_existing_links:
        require_credentials(args)
    if args.process_videos is True and not args.upload_cos:
        raise SystemExit("--process-videos requires --upload-cos so videos can be uploaded to COS before publishing.")
    if args.use_existing_articles and args.use_existing_links:
        raise SystemExit("Use only one of --use-existing-articles or --use-existing-links.")

    project_dir = Path(args.project_dir).resolve()
    run_dir = default_run_dir(args, project_dir)
    if run_dir is not None:
        run_dir.mkdir(parents=True, exist_ok=True)
        print(f"Run directory: {run_dir}")
    links_path = (
        resolve_input_path(project_dir, run_dir, args.links_output)
        if args.use_existing_links
        else resolve_output_path(project_dir, run_dir, args.links_output)
    )
    if args.use_existing_articles:
        source_articles_path = resolve_input_path(project_dir, run_dir, args.articles_output)
        if not source_articles_path.exists():
            raise SystemExit(f"--use-existing-articles requires an existing article JSON: {source_articles_path}")
        if run_dir is not None:
            articles_path = resolve_output_path(project_dir, run_dir, args.articles_output)
            if source_articles_path.resolve() != articles_path.resolve():
                articles_path.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(source_articles_path, articles_path)
                print(f"Copied existing articles into run directory: {articles_path}")
        else:
            articles_path = source_articles_path
    else:
        articles_path = resolve_output_path(project_dir, run_dir, args.articles_output)
    effective_articles_path = articles_path
    errors_path = error_path_for(articles_path)

    article_rc = 0
    if args.use_existing_articles:
        final_errors = []
    else:
        if args.use_existing_links:
            if not links_path.exists():
                raise SystemExit(f"--use-existing-links requires an existing link file: {links_path}")
        else:
            publish_rc = run_stage_command(
                build_publish_command(args, project_dir, run_dir),
                project_dir,
                secret_env_for_publish(args),
            )
            if publish_rc != 0:
                return publish_rc

        article_rc = run_stage_command(
            build_article_command(args, project_dir, run_dir, links_path, args.overwrite_articles),
            project_dir,
            secret_env_for_article(args),
        )

        initial_errors = load_errors(errors_path)
        permanent_errors = non_interrupted_errors(initial_errors)
        latest_retry_errors = interrupted_errors(initial_errors)
        retry_rounds = (
            max(0, args.retry_interrupted_rounds)
            if article_rc in (0, 1)
            else 0
        )
        for round_number in range(1, retry_rounds + 1):
            retryable = latest_retry_errors
            if not retryable:
                break

            retry_input = articles_path.with_name(
                f"{articles_path.stem}.interrupted_retry_round_{round_number}.txt"
            )
            write_retry_input(retry_input, retryable)
            print(f"Retrying interrupted downloads round={round_number} urls={len(retryable)}")

            retry_rc = run_stage_command(
                build_article_command(args, project_dir, run_dir, retry_input, False),
                project_dir,
                secret_env_for_article(args),
            )
            if retry_rc not in (0, 1):
                article_rc = retry_rc
                break
            article_rc = retry_rc
            latest_retry_errors = interrupted_errors(load_errors(errors_path))

        final_errors = merge_errors(permanent_errors, latest_retry_errors)
        write_errors(errors_path, final_errors)
    final_retryable = interrupted_errors(final_errors)
    record_count = count_records(articles_path)

    print("Summary:")
    if run_dir is not None:
        print(f"  run_dir: {run_dir}")
    print(f"  links: {links_path}")
    print(f"  articles: {articles_path}")
    if record_count is not None:
        print(f"  article_records: {record_count}")
    print(f"  remaining_errors: {len(final_errors)}")
    print(f"  remaining_interrupted_errors: {len(final_retryable)}")

    if article_rc not in (0, 1):
        print(
            "Article crawl stopped before completion; saved output/checkpoint "
            "will be reused on the next run."
        )
        return article_rc

    if args.wrap_135 and record_count is not None:
        wrapped_articles_path = resolve_output_path(project_dir, run_dir, args.wrapped_articles_output)
        wrap_rc = run_command(
            build_wrap_command(args, project_dir, articles_path, wrapped_articles_path),
            project_dir,
        )
        if wrap_rc != 0:
            return wrap_rc
        effective_articles_path = wrapped_articles_path
        record_count = count_records(effective_articles_path)
        print(f"  wrapped_articles: {effective_articles_path}")

    if args.upload_cos:
        if final_errors:
            print("Skipping COS upload because article crawl still has remaining errors.")
            return 1
        if record_count is None:
            print("Skipping COS upload because article JSON is missing or invalid.")
            return 1

        shid = prompt_shid(args.shid)
        summary_path = (
            resolve_output_path(project_dir, run_dir, args.cos_summary_output)
            if args.cos_summary_output
            else default_state_path(
                run_dir,
                effective_articles_path,
                "cos-upload-state",
                "_summary.json",
            )
        )
        manifest_path = resolve_output_path(project_dir, run_dir, args.cos_manifest_output)

        cos_rc = run_command(
            build_cos_command(args, project_dir, effective_articles_path, shid, summary_path),
            project_dir,
        )
        summary = load_json_object(summary_path)
        write_cos_manifest(manifest_path, effective_articles_path, summary_path, shid, summary)
        print("COS upload:")
        print(f"  manifest: {manifest_path}")
        print(f"  summary: {summary_path}")
        print(f"  status: {summary.get('status', 'unknown')}")
        print(f"  unique_candidates: {summary.get('uniqueCandidateCount', 0)}")
        print(f"  cache_hits: {summary.get('cacheHitCount', 0)}")
        print(f"  transferred: {summary.get('transferredCount', 0)}")
        print(f"  uploaded: {summary.get('uploadedCount', 0)}")
        print(f"  replaced: {summary.get('replacedCount', 0)}")
        print(f"  failed: {summary.get('failedCount', 0)}")
        if cos_rc != 0:
            if not args.push_articles:
                return cos_rc
            print("COS 转存失败，未转存的资源将保留原链接。")

        if process_videos:
            video_summary_path = (
                resolve_output_path(project_dir, run_dir, args.video_summary_output)
                if args.video_summary_output
                else default_state_path(
                    run_dir,
                    effective_articles_path,
                    "video-process-state",
                    "_summary.json",
                )
            )
            video_cmd = build_video_command(args, project_dir, effective_articles_path, shid, video_summary_path)
            video_token = args.video_mp_token or args.token
            if video_token:
                with tempfile.TemporaryDirectory(prefix="wechat-video-token-") as token_dir:
                    token_file = Path(token_dir) / "mp_token.txt"
                    token_file.write_text(video_token, encoding="utf-8")
                    video_rc = run_stage_command(
                        [*video_cmd, "--mp-token-file", str(token_file)],
                        project_dir,
                        secret_env_for_video(args),
                    )
            else:
                video_rc = run_stage_command(
                    video_cmd,
                    project_dir,
                    secret_env_for_video(args),
                )
            video_summary = load_json_object(video_summary_path)
            print("Video process:")
            print(f"  summary: {video_summary_path}")
            print(f"  status: {video_summary.get('status', 'unknown')}")
            print(f"  videos: {video_summary.get('videoCount', 0)}")
            print(f"  uploaded: {video_summary.get('uploadedCount', 0)}")
            print(f"  replaced: {video_summary.get('replacedCount', 0)}")
            print(f"  cover_candidates: {video_summary.get('coverCount', 0)}")
            print(f"  cover_uploaded: {video_summary.get('coverUploadedCount', 0)}")
            print(f"  cover_cache_hits: {video_summary.get('coverCacheHitCount', 0)}")
            print(f"  cover_replaced: {video_summary.get('coverReplacedCount', 0)}")
            print(f"  cover_failed: {video_summary.get('coverFailedCount', 0)}")
            print(f"  failed: {video_summary.get('failedCount', 0)}")
            if video_rc != 0:
                if not args.push_articles:
                    return video_rc
                print("视频转存失败，未转存的资源将保留原链接。")

        if args.push_articles:
            app_key = prompt_secret("appKey", args.app_key)
            target_category = prompt_text("目标子栏目名称", args.target_category)
            category_ids = resolve_category_ids_with_script(
                args,
                project_dir,
                run_dir,
                app_key,
                target_category,
            )
            push_ready_path = resolve_output_path(project_dir, run_dir, args.push_ready_output)
            push_count = build_push_ready_articles(effective_articles_path, push_ready_path, category_ids)
            push_summary_path = (
                resolve_output_path(project_dir, run_dir, args.push_summary_output)
                if args.push_summary_output
                else default_state_path(
                    run_dir,
                    effective_articles_path,
                    "article-push-state",
                    "_summary.json",
                )
            )
            push_rc = run_stage_command(
                build_push_command(
                    args,
                    project_dir,
                    push_ready_path,
                    category_ids,
                    app_key,
                    push_summary_path,
                ),
                project_dir,
                {"CATEGORY_PIPELINE_APP_KEY": app_key} if app_key else None,
            )
            push_summary = load_json_object(push_summary_path)
            print("Article push:")
            print(f"  targetCategory: {target_category}")
            print(f"  categoryIds: {json.dumps(category_ids, ensure_ascii=False)}")
            print(f"  pushReady: {push_ready_path}")
            print(f"  summary: {push_summary_path}")
            print(f"  sourceCount: {push_summary.get('sourceCount', push_count)}")
            print(f"  success: {push_summary.get('successCount', 0)}")
            print(f"  failed: {push_summary.get('failedCount', 0)}")
            if push_rc != 0:
                return push_rc

    if final_errors and article_rc == 0:
        return 1
    if not final_errors and article_rc == 1:
        return 0
    return article_rc


if __name__ == "__main__":
    raise SystemExit(main())
