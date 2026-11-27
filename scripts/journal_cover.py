"""Render the first page of a PDF into a JPEG cover.

Usage: python journal_cover.py <input.pdf> <output.jpg> [scale]
Prints a one-line JSON summary to stdout.
"""
import json
import sys


def main() -> int:
    if len(sys.argv) < 3:
        print(json.dumps({"ok": False, "error": "usage: journal_cover.py <input.pdf> <output.jpg> [scale]"}))
        return 2
    src, dst = sys.argv[1], sys.argv[2]
    scale = float(sys.argv[3]) if len(sys.argv) > 3 else 3.0
    try:
        import pymupdf
    except ImportError:  # pragma: no cover - fallback for older installs
        import fitz as pymupdf
    doc = pymupdf.open(src)
    try:
        if doc.page_count < 1:
            print(json.dumps({"ok": False, "error": "PDF 没有页面"}))
            return 3
        page = doc[0]
        pix = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), alpha=False)
        pix.save(dst, jpg_quality=95)
        print(json.dumps({
            "ok": True,
            "pages": doc.page_count,
            "width": pix.width,
            "height": pix.height,
            "title": (doc.metadata or {}).get("title") or "",
        }, ensure_ascii=False))
        return 0
    finally:
        doc.close()


if __name__ == "__main__":
    sys.exit(main())
