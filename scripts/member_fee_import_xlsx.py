# -*- coding: utf-8 -*-
"""把会员缴费台账转换为协会易「会员缴费导入模板」。

用法：
  python scripts/member_fee_import_xlsx.py --source 台账.xlsx --template 缴费模板.xlsx \
      --members members.json --out 导入.xlsx --manifest 清单.json \
      [--sheet Sheet1] [--pay-type 其他] [--joins joins.json] [--limit N]

members.json 是 /user/memberList 的 data.list（至少含 companyName、jobName）。
每行对应一个「单位 + 年度 + 金额」。提供 --joins（单位名称→入会时间）时，
缴费起始日取该年度内的入会月日、续至取次年同月同日；否则取自然年 01-01 至 12-31。
只做本地转换，不联网；导入接口是一次性写入，须由调用者在核对清单后另行提交。
"""
import argparse
import calendar
import datetime as dt
import json
import re
import sys

import openpyxl

COLUMNS = ["缴费时间", "缴费主体", "缴费职务", "缴费金额", "缴费起始日", "缴费至", "支付方式"]


def text(value):
    if value is None:
        return ""
    if isinstance(value, dt.datetime):
        return value.strftime("%Y-%m-%d")
    if isinstance(value, dt.date):
        return value.strftime("%Y-%m-%d")
    return str(value).strip()


def anniversary(year, month, day):
    last_day = calendar.monthrange(year, month)[1]
    return f"{year:04d}-{month:02d}-{min(day, last_day):02d}"


def parse_date(value):
    raw = text(value)
    match = re.search(r"(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})", raw)
    if not match:
        return ""
    year, month, day = (int(part) for part in match.groups())
    try:
        return dt.date(year, month, day).isoformat()
    except ValueError:
        return ""


def parse_amount(value):
    raw = text(value)
    if not raw:
        return None, raw
    normalized = raw.replace("（", "(").replace("）", ")")
    normalized = re.sub(r"\([^)]*\)?", "", normalized)
    core = re.match(r"^[\s0-9+.,]*", normalized).group(0)
    if not re.search(r"\d", core):
        found = re.search(r"\d+(?:\.\d+)?", normalized)
        core = found.group(0) if found else ""
    parts = [part.strip().replace(",", "") for part in core.split("+") if part.strip()]
    numbers = []
    for part in parts:
        if not re.fullmatch(r"\d+(?:\.\d+)?", part):
            return None, raw
        numbers.append(float(part))
    if not numbers:
        return None, raw
    return round(sum(numbers), 2), raw


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", required=True)
    parser.add_argument("--template", required=True)
    parser.add_argument("--members", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--sheet", default="")
    parser.add_argument("--pay-type", default="其他")
    parser.add_argument("--joins", default="")
    parser.add_argument("--start-year", type=int, default=2012)
    parser.add_argument("--end-year", type=int, default=2026)
    parser.add_argument("--limit", type=int, default=0)
    args = parser.parse_args(argv)

    members = json.load(open(args.members, encoding="utf-8-sig"))
    if isinstance(members, dict):
        members = members.get("data", {}).get("list", members.get("list", []))
    by_name = {str(row.get("companyName") or "").strip(): row for row in members}
    joins = {}
    if args.joins:
        raw_joins = json.load(open(args.joins, encoding="utf-8-sig"))
        if isinstance(raw_joins, list):
            joins = {str(row.get("companyName") or "").strip(): parse_date(row.get("joinTime") or row.get("入会时间")) for row in raw_joins}
        else:
            joins = {str(name).strip(): parse_date(value) for name, value in raw_joins.items()}

    source = openpyxl.load_workbook(args.source, data_only=True)
    sheet = source[args.sheet] if args.sheet else source.worksheets[0]
    rows = list(sheet.iter_rows(values_only=True))
    if not rows:
        raise SystemExit("来源表格为空")
    headers = [str(value).strip() if value is not None else "" for value in rows[0]]
    if "单位名称" not in headers:
        raise SystemExit("来源表格缺少列：单位名称")
    unit_index = headers.index("单位名称")

    records, warnings = [], []
    for offset, row in enumerate(rows[1:], start=2):
        unit = str(row[unit_index] or "").strip()
        if not unit:
            continue
        member = by_name.get(unit)
        if not member:
            warnings.append({"row": offset, "unit": unit, "warning": "未找到同名会员，整行跳过"})
            continue
        for year in range(int(args.end_year), int(args.start_year) - 1, -1):
            amount_header = f"{year}年缴费"
            date_header = f"{year}年缴费时间"
            if amount_header not in headers:
                continue
            amount, raw = parse_amount(row[headers.index(amount_header)] if headers.index(amount_header) < len(row) else None)
            if amount is None or amount <= 0:
                continue
            date_value = ""
            if date_header in headers:
                date_value = parse_date(row[headers.index(date_header)] if headers.index(date_header) < len(row) else None)
            if not date_value:
                warnings.append({"row": offset, "unit": unit, "year": year, "warning": "有金额但缴费时间无效，已跳过"})
                continue
            join_date = joins.get(unit, "")
            if join_date:
                month, day = (int(part) for part in join_date[5:].split("-"))
                period_start = anniversary(year, month, day)
                period_end = anniversary(year + 1, month, day)
            else:
                period_start = f"{year}-01-01"
                period_end = f"{year}-12-31"
            records.append({
                "sourceRow": offset,
                "year": year,
                "joinTime": join_date,
                "values": {
                    "缴费时间": date_value,
                    "缴费主体": unit,
                    "缴费职务": str(member.get("jobName") or "").strip(),
                    "缴费金额": amount,
                    "缴费起始日": period_start,
                    "缴费至": period_end,
                    "支付方式": args.pay_type,
                },
                "rawAmount": raw,
                "composite": "+" in raw or bool(re.search(r"[（(]", raw)),
                "memberId": member.get("memberId"),
            })

    if args.limit:
        records = records[: args.limit]

    workbook = openpyxl.load_workbook(args.template)
    target = workbook.worksheets[0]
    for position, record in enumerate(records, start=2):
        for column, name in enumerate(COLUMNS, start=1):
            target.cell(row=position, column=column, value=record["values"][name])
    workbook.save(args.out)

    manifest = {
        "source": args.source,
        "out": args.out,
        "total": len(records),
        "totalAmount": round(sum(r["values"]["缴费金额"] for r in records), 2),
        "payType": args.pay_type,
        "warnings": warnings,
        "records": records,
    }
    with open(args.manifest, "w", encoding="utf-8") as handle:
        json.dump(manifest, handle, ensure_ascii=False, indent=1)
    print(json.dumps({"total": len(records), "totalAmount": manifest["totalAmount"], "warnings": len(warnings)}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
