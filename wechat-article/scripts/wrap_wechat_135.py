#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import re
from pathlib import Path
from typing import Any

from bs4 import BeautifulSoup


HIDDEN_STYLE_RE = re.compile(
    r"\s*(?:visibility\s*:\s*hidden|opacity\s*:\s*0)\s*;?",
    re.IGNORECASE,
)


def clean_style(style: str) -> str:
    style = HIDDEN_STYLE_RE.sub("", style or "")
    style = re.sub(r"\s*;\s*;", ";", style).strip()
    return style


def normalize_images(soup: BeautifulSoup) -> None:
    for img in soup.find_all("img"):
        data_src = img.get("data-src")
        src = img.get("src")
        if data_src and (not src or str(src).startswith("data:")):
            img["src"] = data_src
        style = clean_style(str(img.get("style", "")))
        additions = [
            "max-width:100%",
            "height:auto",
            "vertical-align:bottom",
        ]
        style_text = ";".join(part for part in [style, *additions] if part)
        img["style"] = style_text


def unwrap_js_content(content: str) -> str:
    soup = BeautifulSoup(content or "", "html.parser")
    js_content = soup.find(id="js_content")
    if js_content:
        js_content["style"] = clean_style(str(js_content.get("style", "")))
        normalize_images(js_content)
        return "".join(str(child) for child in js_content.contents)
    normalize_images(soup)
    return str(soup)


def wrap_content(content: str) -> str:
    if 'data-wechat-135-wrapper="true"' in (content or ""):
        return content
    inner = unwrap_js_content(content)
    return (
        '<section data-role="outer" label="edit by 135editor" '
        'data-wechat-135-wrapper="true" style="background-color:#ffffff;">'
        '<section class="_135editor" data-tools="135编辑器" data-id="wechat-mp-body" '
        'style="box-sizing:border-box;margin:0 auto;padding:16px 12px;'
        'max-width:677px;color:#333333;font-size:16px;line-height:1.85;'
        'letter-spacing:0.5px;font-family:-apple-system,BlinkMacSystemFont,'
        '\'Segoe UI\',Arial,\'Microsoft YaHei\',sans-serif;">'
        '<section style="box-sizing:border-box;padding:14px 12px;'
        'border:1px solid #e6e6e6;background-color:#ffffff;">'
        f"{inner}"
        "</section></section></section>"
    )


def main() -> int:
    parser = argparse.ArgumentParser(description="Wrap WeChat article content with a 135-editor style shell.")
    parser.add_argument("--input", default="wechat_articles.json")
    parser.add_argument("--output", default="wechat_articles_135.json")
    args = parser.parse_args()

    input_path = Path(args.input)
    output_path = Path(args.output)
    records: list[dict[str, Any]] = json.loads(input_path.read_text(encoding="utf-8"))
    changed = 0
    for record in records:
        content = record.get("content", "")
        wrapped = wrap_content(str(content))
        if wrapped != content:
            record["content"] = wrapped
            changed += 1

    output_path.write_text(
        json.dumps(records, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(f"records={len(records)} changed={changed} output={output_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
