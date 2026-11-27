#!/usr/bin/env python3
"""Inspect and mark up Word tables for the association expert-application template.

Uses only the Python standard library. Markers are placed into table cells by
grid coordinates (table, row, column), preserving the rest of the package.

  python expert_docx.py inspect --input form.docx --out inspect.json
  python expert_docx.py apply --input form.docx --spec spec.json --out marked.docx --report report.json

Spec: {"placements":[{"table":0,"row":1,"col":1,"mode":"replace","text":"{{123}}"},
                     {"table":0,"row":11,"col":0,"mode":"append","paragraph":0,"text":"{{456}}"}]}
"""
import argparse
import copy
import json
import re
import sys
import zipfile
import xml.etree.ElementTree as ET

W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
XML_SPACE = "{http://www.w3.org/XML/1998/namespace}space"
NS = {"w": W}


def q(tag):
    return "{%s}%s" % (W, tag)


def load(source):
    archive = zipfile.ZipFile(source)
    raw = archive.read("word/document.xml").decode("utf-8")
    for prefix, uri in re.findall(r'xmlns:([A-Za-z0-9]+)="([^"]+)"', raw):
        try:
            ET.register_namespace(prefix, uri)
        except ValueError:
            pass
    return archive, ET.fromstring(raw)


def grid_cells(tr):
    column = 0
    trpr = tr.find(q("trPr"))
    if trpr is not None:
        before = trpr.find(q("gridBefore"))
        if before is not None:
            column += int(before.get(q("val")) or 0)
    cells = []
    for tc in tr.findall(q("tc")):
        span = 1
        pr = tc.find(q("tcPr"))
        if pr is not None:
            gs = pr.find(q("gridSpan"))
            if gs is not None:
                span = int(gs.get(q("val")) or 1)
        cells.append((column, span, tc))
        column += span
    return cells


def cell_at(tr, col):
    for start, span, tc in grid_cells(tr):
        if start <= col < start + span:
            return tc
    return None


def cell_text(tc):
    return "".join(t.text or "" for t in tc.iter(q("t")))


def cell_paragraphs(tc):
    return tc.findall(q("p"))


def copy_rpr(tc):
    for run in tc.iter(q("r")):
        rpr = run.find(q("rPr"))
        if rpr is not None:
            return copy.deepcopy(rpr)
    ppr = tc.find(q("p") + "/" + q("pPr"))
    if ppr is not None:
        rpr = ppr.find(q("rPr"))
        if rpr is not None:
            return copy.deepcopy(rpr)
    return None


def replace_text(tc, text):
    paragraphs = cell_paragraphs(tc)
    ppr = paragraphs[0].find(q("pPr")) if paragraphs else None
    rpr = copy_rpr(tc)
    for p in paragraphs:
        tc.remove(p)
    p = ET.SubElement(tc, q("p"))
    if ppr is not None:
        p.append(copy.deepcopy(ppr))
    run = ET.SubElement(p, q("r"))
    if rpr is not None:
        run.append(copy.deepcopy(rpr))
    node = ET.SubElement(run, q("t"))
    node.set(XML_SPACE, "preserve")
    node.text = text


def append_text(tc, text, paragraph_index=-1):
    paragraphs = cell_paragraphs(tc)
    if not paragraphs:
        replace_text(tc, text)
        return
    try:
        p = paragraphs[paragraph_index]
    except IndexError:
        raise SystemExit("paragraph index %s out of range in cell" % paragraph_index)
    rpr = copy_rpr(tc)
    run = ET.SubElement(p, q("r"))
    if rpr is not None:
        run.append(copy.deepcopy(rpr))
    node = ET.SubElement(run, q("t"))
    node.set(XML_SPACE, "preserve")
    node.text = text


def inspect(source):
    archive, root = load(source)
    tables = []
    for ti, tbl in enumerate(root.iter(q("tbl"))):
        rows = []
        for ri, tr in enumerate(tbl.findall(q("tr"))):
            cells = []
            for start, span, tc in grid_cells(tr):
                pr = tc.find(q("tcPr"))
                vmerge = None
                if pr is not None:
                    v = pr.find(q("vMerge"))
                    if v is not None:
                        vmerge = v.get(q("val")) or "continue"
                cells.append({
                    "col": start,
                    "span": span,
                    "vmerge": vmerge,
                    "text": cell_text(tc),
                    "paragraphs": [p_text for p_text in ("".join(t.text or "" for t in p.iter(q("t"))) for p in cell_paragraphs(tc))],
                })
            rows.append({"index": ri, "cells": cells})
        tables.append({"index": ti, "rows": rows})
    archive.close()
    return {"source": source, "tables": tables}


def strip_before(root, marker):
    body = root.find(q("body"))
    if body is None:
        raise SystemExit("document body missing")
    for child in list(body):
        if child.tag == q("p"):
            text = "".join(t.text or "" for t in child.iter(q("t"))).strip()
            if text == marker:
                return
            body.remove(child)
        else:
            break
    raise SystemExit("strip marker not found: " + marker)


def apply(source, out, spec, validate_only=False):
    archive, root = load(source)
    if spec.get("stripBefore"):
        strip_before(root, str(spec["stripBefore"]))
    tables = list(root.iter(q("tbl")))
    placements = spec.get("placements")
    if not isinstance(placements, list) or not placements:
        raise SystemExit("spec.placements must be a non-empty array")
    applied = []
    for item in placements:
        for key in ("table", "row", "col", "mode", "text"):
            if key not in item:
                raise SystemExit("placement missing %s" % key)
        mode = item["mode"]
        if mode not in ("replace", "append"):
            raise SystemExit("mode must be replace or append")
        text = str(item["text"])
        if not text:
            raise SystemExit("empty marker text")
        table = tables[item["table"]]
        rows = table.findall(q("tr"))
        tr = rows[item["row"]]
        tc = cell_at(tr, item["col"])
        if tc is None:
            raise SystemExit("no cell at table %s row %s col %s" % (item["table"], item["row"], item["col"]))
        if mode == "replace":
            replace_text(tc, text)
        else:
            append_text(tc, text, int(item.get("paragraph", -1)))
        applied.append({"table": item["table"], "row": item["row"], "col": item["col"], "mode": mode, "text": text})
    if validate_only:
        archive.close()
        return {"source": source, "validated": True, "placements": len(applied)}
    data = ET.tostring(root, encoding="utf-8", xml_declaration=True)
    with zipfile.ZipFile(out, "x") as target:
        for info in archive.infolist():
            target.writestr(info, data if info.filename == "word/document.xml" else archive.read(info.filename))
    archive.close()
    return {"source": source, "output": out, "applied": applied}


def parse_placements(path):
    with open(path, "r", encoding="utf-8-sig") as handle:
        return json.load(handle)


def main(argv=None):
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="command", required=True)
    one = sub.add_parser("inspect")
    one.add_argument("--input", required=True)
    one.add_argument("--out", required=True)
    two = sub.add_parser("apply")
    two.add_argument("--input", required=True)
    two.add_argument("--spec", required=True)
    two.add_argument("--out", required=True)
    two.add_argument("--report")
    two.add_argument("--validate-only", action="store_true")
    args = parser.parse_args(argv)
    if args.command == "inspect":
        report = inspect(args.input)
        with open(args.out, "w", encoding="utf-8") as handle:
            json.dump(report, handle, ensure_ascii=False, indent=2)
    else:
        report = apply(args.input, args.out, parse_placements(args.spec), args.validate_only)
        if args.report:
            with open(args.report, "w", encoding="utf-8") as handle:
                json.dump(report, handle, ensure_ascii=False, indent=2)
    print(json.dumps(report, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
