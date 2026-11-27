import argparse
import json
import os
import re
import sys
from pathlib import Path
from typing import Any
from urllib.parse import urlencode
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from pipeline_common import atomic_write_json  # noqa: E402


DEFAULT_BASE_URL = "https://www.shanghuiyi.com"


def normalize_name(value: str) -> str:
    return re.sub(r"\s+", "", value).casefold()


def flatten_leaf_categories(nodes: list[dict[str, Any]]) -> list[dict[str, Any]]:
    leaves: list[dict[str, Any]] = []
    for node in nodes:
        children = node.get("list") or []
        if children:
            leaves.extend(flatten_leaf_categories(children))
            continue

        if "id" in node and node.get("categoryName"):
            leaves.append({"id": node["id"], "categoryName": node["categoryName"]})
    return leaves


def match_categories(
    source_categories: list[dict[str, Any]],
    leaf_categories: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    leaves_by_name = {}
    for leaf in leaf_categories:
        if leaf.get("categoryName"):
            leaves_by_name.setdefault(normalize_name(str(leaf["categoryName"])), []).append(leaf)

    matches: list[dict[str, Any]] = []
    seen_ids: set[tuple[str, Any]] = set()
    for item in source_categories:
        category = str(item.get("category", "")).strip()
        url = str(item.get("url", "")).strip()
        if not category or not url:
            continue

        candidates = leaves_by_name.get(normalize_name(category), [])
        if not candidates:
            continue
        if len(candidates) != 1:
            raise RuntimeError(f"目标子栏目名称不唯一: {category}; 请核对栏目归属")
        leaf = candidates[0]

        key = (category, leaf["id"])
        if key in seen_ids:
            continue
        seen_ids.add(key)
        matches.append(
            {
                "category": category,
                "categoryIds": leaf["id"],
                "url": url,
            }
        )
    return matches


def split_category_names(value: str) -> list[str]:
    normalized = value.replace("，", ",").replace("、", ",")
    return [item.strip() for item in normalized.split(",") if item.strip()]


def resolve_category_names(
    names: list[str],
    leaf_categories: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    leaves_by_name = {}
    for leaf in leaf_categories:
        if leaf.get("categoryName"):
            leaves_by_name.setdefault(normalize_name(str(leaf["categoryName"])), []).append(leaf)
    matches: list[dict[str, Any]] = []
    missing: list[str] = []
    for name in names:
        candidates = leaves_by_name.get(normalize_name(name), [])
        if not candidates:
            missing.append(name)
            continue
        if len(candidates) != 1:
            raise RuntimeError(f"目标子栏目名称不唯一: {name}; 请核对栏目归属")
        leaf = candidates[0]
        matches.append({"category": name, "categoryIds": leaf["id"], "url": ""})
    if missing:
        examples = ", ".join(str(leaf.get("categoryName", "")) for leaf in leaf_categories[:20])
        raise RuntimeError(f"未找到目标子栏目: {', '.join(missing)}. 可用叶子栏目示例: {examples}")
    return matches


def fetch_category_tree(app_key: str, base_url: str = DEFAULT_BASE_URL) -> list[dict[str, Any]]:
    base_url = base_url.rstrip("/")
    query = urlencode({"appKey": app_key})
    url = f"{base_url}/open/ai/article/categories?{query}"
    request = Request(url, headers={"Accept": "application/json"})
    try:
        with urlopen(request, timeout=30) as response:
            payload = json.loads(response.read().decode("utf-8"))
    except Exception as exc:
        status = getattr(exc, "code", None)
        reason = getattr(exc, "reason", None)
        detail = f"HTTP {status}" if status is not None else (str(reason) if reason else type(exc).__name__)
        if app_key:
            detail = detail.replace(app_key, "<redacted>")
        raise RuntimeError(f"获取栏目树失败: {detail}") from None

    if payload.get("errno") != 0:
        message = payload.get("errmsg") or "failed to fetch category tree"
        raise RuntimeError(message)

    data = payload.get("data")
    if not isinstance(data, list):
        raise RuntimeError("category tree response data must be a list")
    return data


def load_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8-sig"))


def save_matches(matches: list[dict[str, Any]], output_path: Path) -> None:
    atomic_write_json(output_path, matches)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Match crawled category links with leaf nodes from the article category tree."
    )
    parser.add_argument(
        "--categories",
        default="categories.json",
        help="Input JSON produced by the get-category workflow",
    )
    parser.add_argument(
        "--output",
        default="matched_categories.json",
        help="Output JSON path for matched categories",
    )
    parser.add_argument(
        "--app-key",
        default=os.environ.get("CATEGORY_PIPELINE_APP_KEY"),
        help="appKey used by GET /open/ai/article/categories",
    )
    parser.add_argument(
        "--base",
        default=DEFAULT_BASE_URL,
        help="API base URL",
    )
    parser.add_argument(
        "--tree-json",
        help="Optional local category tree response or data JSON for offline testing",
    )
    parser.add_argument(
        "--category-name",
        help="Directly resolve one or more target leaf category names. Separate multiple names with comma, Chinese comma, or dunhao.",
    )
    parser.add_argument(
        "--ids-output",
        help="Optional JSON path to write only the resolved categoryIds array.",
    )
    args = parser.parse_args(argv)

    if args.tree_json:
        tree_payload = load_json(Path(args.tree_json))
        tree = tree_payload.get("data", tree_payload) if isinstance(tree_payload, dict) else tree_payload
    else:
        if not args.app_key:
            parser.error("--app-key or CATEGORY_PIPELINE_APP_KEY is required without --tree-json")
        tree = fetch_category_tree(args.app_key, args.base)

    leaves = flatten_leaf_categories(tree)
    if args.category_name:
        names = split_category_names(args.category_name)
        matches = resolve_category_names(names, leaves)
    else:
        source_categories = load_json(Path(args.categories))
        matches = match_categories(source_categories, leaves)
    save_matches(matches, Path(args.output))
    if args.ids_output:
        atomic_write_json(Path(args.ids_output), [item["categoryIds"] for item in matches])
    print(f"Saved {len(matches)} matched categories to {args.output}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
