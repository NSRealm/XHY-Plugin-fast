---
name: wechat-mp-article-crawl
description: Fetch WeChat Official Account publish-record links using the latest Cookie and token supplied in the current Codex conversation, reuse those credentials across later crawl and COS video stages in that conversation, and require them again in every new conversation. Crawl article bodies with controlled concurrency and checkpoints, optionally upload deduplicated assets to COS after asking for shid, automatically process WeChat mpvideo files and cover images whenever COS upload is authorized, then optionally resolve categoryIds and publish to Shanghuiyi. Use when the user says “搬运公众号文章”, provides WeChat MP credentials, asks to run wechat_mp_publish_records.py, generate a link file, retry or accelerate article downloads, upload assets or videos to COS, or publish articles.
---

# WeChat MP Article Crawl

## Workflow

Use `scripts/run_wechat_mp_article_crawl.py` to orchestrate the local project scripts.

For a fresh crawl, let the wrapper create a timestamped run directory named `wechat_mp_YYYYMMDD_HHMMSS` under the project directory. All generated outputs for that workflow must stay in that run directory: publish-record links, article JSON/checkpoints/errors/retry inputs, wrapped JSON, COS manifest and summaries, video summaries, matched category files, push-ready JSON, and push summaries. Use `--run-dir <dir>` to continue downstream work into a specific run directory or to choose a custom directory. When `--use-existing-articles --run-dir <dir>` points at an article JSON outside that run directory, the wrapper copies it into the run directory first and uses that copy for COS rewriting and publishing. When recrawling from existing links or existing articles without `--run-dir`, resolve those input files from the project directory and keep the historical behavior.

Use `--use-existing-links` when the current directory already has `wechat_publish_records.txt` and the user asks to recrawl article bodies from that link file without fetching publish records again.

Use `--use-existing-articles` when the current directory already has the article JSON and the user asks to redo downstream processing or republish without crawling WeChat again.

Scope credentials to the current Codex conversation/task:

- If the user supplied a Cookie and token in any earlier turn of the current conversation, reuse the latest pair for later link crawling, body retries, COS video processing, and downstream reruns without asking again.
- If the user supplies newer credentials in the same conversation, replace the session pair immediately and use the newer values for every subsequent stage.
- In a new conversation/task, require both values again. Never import credentials from another task, hardcoded script values, environment-variable defaults, logs, manifests, or persistent credential files.
- Ask again only when the current conversation has no usable pair, the values are no longer reliably available in context, or WeChat reports authentication/session expiry.

Pass the session credentials explicitly to each script invocation. A temporary cookie file may be reused across commands in the active workflow when it was created from the current conversation's latest Cookie. Remove temporary credential files when the workflow finishes; do not treat a leftover file as authorization in a new conversation.

The wrapper performs these steps:

1. Run `wechat_mp_publish_records.py` with the current conversation's latest `--cookie` or `--cookie-file` and `--token`. The script must reject calls that omit either argument, while the agent may satisfy them by reusing the active conversation's credential pair. Keep its controlled defaults: fetch the first page serially to validate credentials and total count, then prefetch later known pages with at most two workers and a global 0.8-second request-start interval plus up to 0.4 seconds jitter.
2. Write article links to a text file, by default `<run-dir>/wechat_publish_records.txt`. When the user requests a fixed article count, pass `--publish-max-links <count>` through the wrapper so pagination stops as soon as that many unique links are collected; do not fetch the whole account and truncate afterward.
3. Run `wechat_article_crawler.py` against that link file and write article JSON, by default `<run-dir>/wechat_articles.json`. Keep the controlled defaults: two in-flight workers, a global 1.2-second request-start interval plus up to 0.8 seconds jitter, and a full JSON snapshot every 25 successes.
4. Inspect `<output-stem>.errors.json`.
5. If any failure has an error containing `IncompleteRead`, `incomplete read`, or `download interrupted`, write those URLs to a retry input file and rerun only those URLs.
6. Repeat interrupted-download retries up to `--retry-interrupted-rounds`.
7. By default, use `wechat_articles.json` directly because `wechat_article_crawler.py` preserves WeChat original style tags and inline styles during body crawling. Run the skill-bundled `scripts/wrap_wechat_135.py` only when the user explicitly passes `--wrap-135`.
8. If the body crawl succeeds and the user requested COS upload, ask the user for `shid` when it was not already supplied.
9. Read `category-content-cos-uploader/SKILL.md`, then call its upload script for the wrapped article JSON.
10. Whenever the user authorizes COS upload, run `scripts/process_wechat_videos.py` by default after COS image/file upload and before publishing. This stage targets WeChat `mpvideo` iframe embeds, resolves direct MP4 URLs when available, decodes and uploads non-empty `data-cover` images, and replaces iframe HTML with COS-backed `<video src>` and `poster` URLs. It also backfills non-COS `poster` URLs in `<video>` tags created by an earlier run without re-uploading their MP4 files. Deduplicate normalized cover URLs within the run. If an iframe has a cover but that cover cannot be uploaded, leave the iframe unchanged and treat the item as failed so publishing remains blocked unless partial video processing was explicitly accepted. A missing cover is allowed and produces a video without `poster`. This stage does not treat `mp-common-videosnap` cards as resolvable `mpvideo` iframes; never substitute `data-headimgurl` as a video cover. Skip the stage only when the user explicitly requests `--no-process-videos` or `--skip-videos`.
11. If the COS/video stages succeed and the user authorized article publishing, ask for `appKey` and the target subcategory name when they were not already supplied.
12. Follow the `category-to-list-pipeline` category-ID contract: call `get-category/scripts/match_categories.py --category-name` with `appKey`, match the supplied target subcategory name only against leaf categories, and use those IDs as `categoryIds`.
13. Assemble `wechat_articles.push_ready.json` records in this shape:

```json
{
  "title": "协会动态标题",
  "content": "<p>正文 HTML</p>",
  "categoryIds": [101, 102],
  "oldHtmlId": "site-123",
  "publishTime": "2026-04-01 10:00:00",
  "thumbImg": "https://example.com/cover.jpg",
  "openOuterLink": false
}
```

14. Call `category-article-pusher/scripts/push_category_articles.py` with `--publish` to push records sequentially.

Do not treat all parse failures as retryable. Errors such as `页面中未找到文章标题和 #js_content` usually indicate a non-article page, deleted content, access abnormality, or another parse-level issue; report them separately instead of retrying in a loop.

The body crawler appends each success to `<output-stem>.checkpoint.jsonl` with `flush` and `fsync`, while only rewriting the full JSON after every 25 successes and at shutdown. It restores output from both files and preserves record order. `--overwrite-articles` clears the matching checkpoint.

Treat a WeChat verification page, HTTP 403, or HTTP 429 as risk control. The crawler pauses for 60 seconds and drops to one worker; after 20 consecutive successes it restores the configured concurrency. A second separated incident exits with code `3` after safely writing the JSON and checkpoint. Do not proceed to COS on code `3`; rerun the same command with the current conversation credentials.

Apply the same conservative rule to publish-record links. The first page is never concurrent. Only when it succeeds and returns a usable total count may later offsets use bounded two-worker prefetch; process responses in `begin` order even when they finish out of order. If total count is unavailable, fall back to sequential pagination. On link-interface risk control, pause for 60 seconds, drop to one worker, restore after 10 successful pages, and stop with code `3` on a later incident. Keep any partial result in `<output-stem>.partial.<ext>` and never continue to body crawling after a nonzero link-stage exit.

COS upload uses eight transfer workers by default, caps source downloads at four per host, deduplicates normalized URLs before network work, and commits SQLite mappings on the main thread. Patchright recovery remains single-worker. Override these limits only after observing source-host or COS throttling.

## Quick Start

From the project directory that contains both crawler scripts:

```bash
python .agents/skills/wechat-mp-article-crawl/scripts/run_wechat_mp_article_crawl.py --token TOKEN --cookie-file cookie.txt
```

Use `--cookie COOKIE_STRING` only with a Cookie supplied in the current conversation. Prefer a temporary `--cookie-file` created from the current conversation's latest value to avoid exposing secrets in shell history. Reuse that temporary file within the same active workflow, but never trust it in a new conversation.

To upload crawled article assets to COS after successful body crawling, including automatic `mpvideo` and video-cover download, COS upload, and HTML replacement:

```bash
python .agents/skills/wechat-mp-article-crawl/scripts/run_wechat_mp_article_crawl.py \
  --token TOKEN \
  --cookie-file cookie.txt \
  --upload-cos
```

If `--shid` is omitted, ask after body crawling succeeds. Non-interactive:

```bash
python .agents/skills/wechat-mp-article-crawl/scripts/run_wechat_mp_article_crawl.py \
  --token TOKEN \
  --cookie-file cookie.txt \
  --upload-cos \
  --shid 929
```

Only upload after article crawling has no remaining errors. Do not upload when the final errors JSON still contains failures unless the user explicitly asks to proceed with partial data.

To upload to COS and then publish:

```bash
python .agents/skills/wechat-mp-article-crawl/scripts/run_wechat_mp_article_crawl.py \
  --token TOKEN \
  --cookie-file cookie.txt \
  --upload-cos \
  --push-articles
```

If `--app-key` or `--target-category` is omitted, ask after COS upload succeeds. Non-interactive:

```bash
python .agents/skills/wechat-mp-article-crawl/scripts/run_wechat_mp_article_crawl.py \
  --token TOKEN \
  --cookie-file cookie.txt \
  --upload-cos \
  --shid 929 \
  --push-articles \
  --app-key APP_KEY \
  --target-category 协会动态
```

Production publishing requires `--push-articles`; never infer publishing authorization from `--upload-cos` alone. `--push-articles` requires `--upload-cos` so assets are COS-rewritten before publishing.

Use `--force-repush` only when the user explicitly says previously pushed online articles were deleted or must be recreated; it passes through to `category-article-pusher` and ignores the local success ledger.

`--upload-cos` enables `mpvideo` iframe and cover processing by default. Keep `--process-videos` as an explicit compatibility switch, and use `--no-process-videos` or `--skip-videos` only when the user asks to omit video processing. Pass `--video-mp-token` or `--token` when resolving WeChat `mpvideo` direct URLs; the public player page usually does not expose MP4 URLs without a valid WeChat MP token. Do not silently disable the default stage when credentials are missing. If video parsing or a required cover upload fails, stop before publishing unless `--allow-partial-video` is also explicitly accepted.

To redo COS upload and production publishing from an existing article JSON:

```bash
python .agents/skills/wechat-mp-article-crawl/scripts/run_wechat_mp_article_crawl.py \
  --use-existing-articles \
  --token TOKEN \
  --cookie-file cookie.txt \
  --articles-output wechat_articles.json \
  --upload-cos \
  --shid 929 \
  --push-articles \
  --app-key APP_KEY \
  --target-category 协会动态
```

Add `--wrap-135` only when the user explicitly wants 135-editor wrapping instead of the WeChat-original styled content.

To recrawl article bodies from an existing link file and then run downstream stages:

```bash
python .agents/skills/wechat-mp-article-crawl/scripts/run_wechat_mp_article_crawl.py \
  --use-existing-links \
  --token TOKEN \
  --cookie-file cookie.txt \
  --links-output wechat_publish_records.txt \
  --overwrite-articles \
  --upload-cos \
  --shid 929 \
  --push-articles \
  --app-key APP_KEY \
  --target-category 协会动态
```

Controlled-concurrency overrides are available as `--publish-max-links`, `--publish-workers`, `--publish-sleep`, `--publish-jitter`, `--article-workers`, `--article-sleep`, `--article-jitter`, `--article-checkpoint-every`, `--cos-workers`, and `--cos-per-host-workers`. Prefer the defaults for a 500-article run and set `--publish-max-links 500`. Do not raise publish-record concurrency above two or `count` above five without explicit evidence that the current account tolerates it.

## Reporting

After running, summarize:

- Run directory, when the wrapper created or used one.
- Link output path and article JSON output path.
- Link-stage effective worker/rate settings and whether a partial link file was produced after safe stop.
- Wrapped article JSON path, only when `--wrap-135` was used.
- Total article records written, if the JSON output exists.
- Remaining errors from the errors JSON, grouped into interrupted downloads, deleted/non-article pages, and other failures.
- Whether interrupted-download retries were exhausted.
- If COS upload ran, report `cos_upload_manifest.json`, upload summary path, status, unique candidate/cache-hit/transferred/replaced/failed counts, and any partial/failure status.
- If video processing ran, report video summary path; video candidate/uploaded/replaced/failed counts; cover candidate/uploaded/cache-hit/replaced/failed counts; and whether any iframes or existing posters were left unchanged.
- If article push ran, report target category name, resolved `categoryIds`, push-ready JSON path, push summary path, success count, and failed count.

Never echo the cookie, token, SecretId, SecretKey, or COS config values in final output.
