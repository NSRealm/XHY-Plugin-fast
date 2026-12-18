#!/usr/bin/env python3
import argparse
import json
import os
import re
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from pipeline_common import (  # noqa: E402
    SCHEMA_VERSION,
    append_jsonl,
    atomic_write_text,
    atomic_write_json,
    is_retryable_error,
    load_jsonl,
    retry_delay,
    stable_id,
    utc_now,
)


API_URL = "https://www.shanghuiyi.com/open/ai/article/pushArticle"


def load_json_array(path):
    if not path:
        return []
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    if not isinstance(data, list):
        raise ValueError(f"{path} must contain a JSON array")
    return data


def extract_thumb_img(content):
    if not content:
        return ""
    match = re.search(r'<img[^>]+src=["\']([^"\']+)["\']', content, re.IGNORECASE)
    return match.group(1) if match else ""


def normalize_publish_time(value):
    if not value:
        return ""
    value = str(value).strip()
    if not value:
        return ""
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        return f"{value} 00:00:00"
    return value


def normalize_category_ids(category_ids):
    if category_ids is None:
        return []
    if isinstance(category_ids, list):
        return [str(item) for item in category_ids]
    text = str(category_ids).strip()
    if not text:
        return []
    if text.startswith("["):
        try:
            parsed = json.loads(text)
            if isinstance(parsed, list):
                return [str(item) for item in parsed]
        except json.JSONDecodeError:
            pass
    if "," in text:
        return [item.strip() for item in text.split(",") if item.strip()]
    return [text]


def effective_category_ids(record, override_category_ids):
    values = normalize_category_ids(override_category_ids if override_category_ids else record.get("categoryIds"))
    if not values:
        raise ValueError("categoryIds is required either in the record or via --category-ids")
    return values


def build_content_payload(article, category_ids):
    thumb_img = article.get("thumbImg") or article.get("cover")
    if not thumb_img:
        thumb_img = extract_thumb_img(article.get("content", ""))
    body = {
        "title": article.get("title", ""),
        "content": article.get("content", ""),
        "categoryIds": effective_category_ids(article, category_ids),
        "oldHtmlId": article.get("oldHtmlId") or article.get("id"),
        "publishTime": normalize_publish_time(article.get("publish_date") or article.get("publishTime")),
        "thumbImg": thumb_img,
        "openOuterLink": False,
    }
    return body


def build_outer_link_payload(article, category_ids):
    remote_url = article.get("remoteUrl") or article.get("url") or ""
    normalized_category_ids = effective_category_ids(article, category_ids)
    return {
        "title": article.get("title", ""),
        "categoryIds": normalized_category_ids,
        "publishTime": normalize_publish_time(article.get("publishTime") or article.get("publish_date")),
        "thumbImg": article.get("thumbImg") or article.get("cover", ""),
        "openOuterLink": True,
        "remoteUrl": remote_url,
        "oldHtmlId": article.get("oldHtmlId") or article.get("id"),
    }


def default_post_json(url, params, headers, json, timeout):
    import requests

    response = requests.post(url, params=params, headers=headers, json=json, timeout=timeout)
    response.raise_for_status()
    return response.json()


def record_idempotency_key(record, source, category_ids):
    return stable_id(
        "article-push-v2",
        source,
        ",".join(effective_category_ids(record, category_ids)),
        record.get("oldHtmlId") or record.get("id"),
        record.get("url") or record.get("remoteUrl"),
        record.get("title"),
        record.get("publishTime") or record.get("publish_date"),
    )


def push_records(
    records,
    source,
    category_ids,
    app_key,
    api_url,
    post_json,
    delay,
    retries=3,
    ledger_path=None,
    completed_keys=None,
    uploader=None,
):
    results = []
    headers = {"Content-Type": "application/json"}
    completed_keys = completed_keys if completed_keys is not None else set()
    for index, record in enumerate(records):
        payload = (
            build_content_payload(record, category_ids)
            if source == "content"
            else build_outer_link_payload(record, category_ids)
        )
        result = {
            "source": source,
            "index": index,
            "title": payload.get("title", ""),
            "success": False,
            "articleId": None,
            "error": None,
            "attempts": 0,
            "retryable": False,
        }
        key = record_idempotency_key(record, source, category_ids)
        result["idempotencyKey"] = key
        if key in completed_keys:
            result.update(success=True, skipped=True)
            results.append(result)
            continue

        if uploader:
            from upload_category_assets import process_content_records, process_outer_links
            media = {"replacedCount": 0, "skippedCount": 0, "mappings": [], "failures": []}
            payload["url"] = record.get("url")
            if source == "content":
                process_content_records([payload], uploader, media)
            else:
                process_outer_links([payload], uploader, media, base_url=payload["url"])
            payload.pop("url")
            result["media"] = {"replaced": media["replacedCount"], "retained": len(media["failures"])}
        request_headers = dict(headers)
        request_headers["Idempotency-Key"] = key
        # A transport failure does not prove the create was rejected. The header
        # above is not evidence that this endpoint implements idempotency.
        if ledger_path:
            append_jsonl(ledger_path, {"time": utc_now(), "idempotencyKey": key,
                                      "source": source, "status": "pending"})
        # Single-attempt write policy: transport exceptions leave server state unknown
        # and are never auto-retried (regardless of --retries) to prevent duplicates.
        _ = retries
        result["attempts"] = 1
        try:
            response = post_json(
                api_url,
                params={"appKey": app_key},
                headers=request_headers,
                json=payload,
                timeout=30,
            )
            if isinstance(response, dict) and response.get("errno") in (0, "0"):
                result["success"] = True
                result["articleId"] = response.get("data")
                completed_keys.add(key)
                if ledger_path:
                    append_jsonl(
                        ledger_path,
                        {
                            "time": utc_now(),
                            "idempotencyKey": key,
                            "source": source,
                            "articleId": result["articleId"],
                            "status": "success",
                        },
                    )
            else:
                result["error"] = response if isinstance(response, dict) else {"invalidResponseType": type(response).__name__}
                if ledger_path:
                    append_jsonl(ledger_path, {"time": utc_now(), "idempotencyKey": key,
                                              "source": source, "status": "rejected"})
        except Exception as exc:
            result["retryable"] = False
            result["unknown"] = True
            # Requests exceptions can embed the appKey query string.
            result["error"] = type(exc).__name__ + ": result unknown; inspect before retrying"
        results.append(result)
        if not result["success"]:
            break
        if delay and index < len(records) - 1:
            time.sleep(delay)
    return results


def slice_records(records, start, count):
    if start < 0:
        raise ValueError("--start must be >= 0")
    if count is None:
        return records[start:]
    if count < 0:
        raise ValueError("--count must be >= 0")
    return records[start : start + count]


def push_files(
    content_path=None,
    outer_link_path=None,
    category_ids=None,
    app_key=None,
    summary_json=None,
    api_url=API_URL,
    post_json=default_post_json,
    delay=1.0,
    start=0,
    count=None,
    retries=3,
    ledger_path=None,
    results_jsonl=None,
    force_repush=False,
    shid=None, cos_config=None, media_prepared=False,
):
    if not app_key:
        raise ValueError("app_key is required")

    content_records = slice_records(load_json_array(content_path), start, count)
    outer_records = slice_records(load_json_array(outer_link_path), start, count)
    ledger_rows = load_jsonl(ledger_path) if ledger_path else []
    latest = {}
    for row in ledger_rows:
        if row.get("idempotencyKey"):
            latest[row["idempotencyKey"]] = row.get("status")
    if any(status in ("pending", "rejected") for status in latest.values()):
        raise ValueError("Ledger contains unresolved or rejected writes; verify before resuming, even with --force-repush")
    if force_repush:
        ledger_rows = []
    completed_keys = {
        row.get("idempotencyKey")
        for row in ledger_rows
        if row.get("status") == "success" and row.get("idempotencyKey")
    }
    uploader = None
    if not media_prepared:
        if not str(shid or "").isdigit():
            raise ValueError("C4: 请指定目标协会编号 --shid")
        scripts = ROOT / "category-content-cos-uploader/scripts"
        sys.path.insert(0, str(scripts))
        from upload_category_assets import AssetUploader, build_client, read_cos_config
        try:
            config = read_cos_config(cos_config or scripts / "cosConfig.config")
            uploader = AssetUploader(build_client(config), config["prodBucket"], shid, 30)
        except (OSError, ValueError, ImportError):
            print("COS 配置不可用，资源保留原链接。", file=sys.stderr)
    results = []
    results.extend(push_records(content_records, "content", category_ids, app_key, api_url, post_json, delay, retries, ledger_path, completed_keys, uploader))
    if all(item["success"] for item in results):
        results.extend(push_records(outer_records, "outerLink", category_ids, app_key, api_url, post_json, delay, retries, ledger_path, completed_keys, uploader))

    success_count = sum(1 for item in results if item["success"])
    failed_count = len(results) - success_count
    status = "success" if failed_count == 0 else ("failed" if success_count == 0 and results else "partial")
    summary = {
        "schemaVersion": SCHEMA_VERSION,
        "stage": "article-push",
        "generatedAt": utc_now(),
        "status": status,
        "categoryIds": str(category_ids),
        "contentPath": str(content_path) if content_path else None,
        "outerLinkPath": str(outer_link_path) if outer_link_path else None,
        "sourceCount": len(content_records) + len(outer_records),
        "notAttemptedCount": len(content_records) + len(outer_records) - len(results),
        "successCount": success_count,
        "failedCount": failed_count,
        "skippedCount": sum(1 for item in results if item.get("skipped")),
        "retryableFailureCount": sum(1 for item in results if not item["success"] and item.get("retryable")),
        "ledgerPath": str(ledger_path) if ledger_path else None,
        "results": results,
    }

    if results_jsonl:
        rows = "".join(json.dumps(item, ensure_ascii=False, separators=(",", ":")) + "\n" for item in results)
        atomic_write_text(results_jsonl, rows)
        summary["resultsPath"] = str(results_jsonl)
        summary["resultSamples"] = results[:20]
        summary.pop("results", None)

    if summary_json:
        summary_path = Path(summary_json)
        summary_path.parent.mkdir(parents=True, exist_ok=True)
        atomic_write_json(summary_path, summary)
    return summary


def parse_args():
    parser = argparse.ArgumentParser(description="Push category content and outer-link articles to Shanghuiyi")
    parser.add_argument("--content-json", default=None)
    parser.add_argument("--outer-link-json", default=None)
    parser.add_argument("--category-ids", default=None)
    parser.add_argument("--app-key", default=os.environ.get("CATEGORY_PIPELINE_APP_KEY"))
    parser.add_argument("--summary-json", required=True)
    parser.add_argument("--api-url", default=API_URL)
    parser.add_argument("--delay", type=float, default=1.0)
    parser.add_argument("--start", type=int, default=0)
    parser.add_argument("--count", type=int, default=None)
    parser.add_argument("--retries", type=int, default=3)
    parser.add_argument("--ledger-jsonl", help="Durable per-record success ledger used to make resume idempotent.")
    parser.add_argument("--results-jsonl", help="Full per-record result stream; keeps the summary manifest compact.")
    parser.add_argument("--force-repush", action="store_true", help="Ignore any existing success ledger and send every selected record again.")
    parser.add_argument("--allow-partial-exit-zero", action="store_true")
    parser.add_argument("--shid")
    parser.add_argument("--cos-config")
    parser.add_argument("--media-prepared", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--publish", action="store_true", help="Required confirmation gate for real production pushes.")
    return parser.parse_args()


def main():
    args = parse_args()
    if not args.publish:
        raise SystemExit("Refusing production push without explicit --publish authorization.")
    ledger_path = args.ledger_jsonl or str(Path(args.summary_json).with_suffix(".ledger.jsonl"))
    results_path = args.results_jsonl or str(Path(args.summary_json).with_suffix(".results.jsonl"))
    summary = push_files(
        content_path=args.content_json,
        outer_link_path=args.outer_link_json,
        category_ids=args.category_ids,
        app_key=args.app_key,
        summary_json=args.summary_json,
        api_url=args.api_url,
        delay=args.delay,
        start=args.start,
        count=args.count,
        retries=args.retries,
        ledger_path=ledger_path,
        results_jsonl=results_path,
        force_repush=args.force_repush,
        shid=args.shid, cos_config=args.cos_config, media_prepared=args.media_prepared,
    )
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    if summary["status"] == "success":
        return 0
    if summary["status"] == "partial":
        return 0 if args.allow_partial_exit_zero else 2
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
