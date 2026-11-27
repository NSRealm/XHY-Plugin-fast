# -*- coding: utf-8 -*-
"""把来源表格转换为协会易「会员导入模板」并输出清单。

用法：
  python scripts/member_import_xlsx.py --source 来源.xlsx --template 模板.xlsx \
      --out 导入.xlsx --manifest 清单.json [--sheet Sheet1] [--limit N]

只做本地转换，不联网。模板第 1 行是提示、第 2 行是表头，数据从第 3 行开始。
来源列按中文表头匹配；会员等级按 --level-map 映射为当前协会的等级名称。
"""
import argparse
import datetime as dt
import json
import re
import sys

import openpyxl

TEMPLATE_COLUMNS = [
    "会员等级", "会员编号", "入会时间", "有效期至", "已缴费至", "会员区域",
    "单位名称", "单位地址", "主营业务", "单位性质", "姓名", "手机号码",
    "单位职务", "联系地址", "联络人姓名", "联络人手机号码", "联络人微信", "联络人Email",
]

SOURCE_ALIASES = {
    "会员等级": ["会员等级"],
    "会员编号": ["会员编号"],
    "入会时间": ["入会时间"],
    "有效期至": ["有效期至"],
    "已缴费至": ["已缴费至"],
    "会员区域": ["会员区域", "省份", "省"],
    "单位名称": ["单位名称"],
    "单位地址": ["单位地址"],
    "主营业务": ["主营业务"],
    "单位性质": ["单位性质", "公司性质"],
    "姓名": ["姓名"],
    "手机号码": ["手机号码"],
    "单位职务": ["单位职务"],
    "联系地址": ["联系地址"],
    "联络人姓名": ["联络人姓名", "联系人姓名"],
    "联络人手机号码": ["联络人手机号码", "联系人手机号"],
    "联络人微信": ["联络人微信", "联系人微信"],
    "联络人Email": ["联络人Email", "联系人邮箱"],
}

PROVINCES = [
    "北京市", "天津市", "上海市", "重庆市", "河北省", "山西省", "辽宁省", "吉林省",
    "黑龙江省", "江苏省", "浙江省", "安徽省", "福建省", "江西省", "山东省", "河南省",
    "湖北省", "湖南省", "广东省", "海南省", "四川省", "贵州省", "云南省", "陕西省",
    "甘肃省", "青海省", "台湾省", "内蒙古自治区", "广西壮族自治区", "西藏自治区",
    "宁夏回族自治区", "新疆维吾尔自治区", "香港特别行政区", "澳门特别行政区",
]
PROVINCE_ALIASES = {
    "北京": "北京市", "天津": "天津市", "上海": "上海市", "重庆": "重庆市",
    "河北": "河北省", "山西": "山西省", "辽宁": "辽宁省", "吉林": "吉林省",
    "黑龙江": "黑龙江省", "江苏": "江苏省", "浙江": "浙江省", "安徽": "安徽省",
    "福建": "福建省", "江西": "江西省", "山东": "山东省", "河南": "河南省",
    "湖北": "湖北省", "湖南": "湖南省", "广东": "广东省", "海南": "海南省",
    "四川": "四川省", "贵州": "贵州省", "云南": "云南省", "陕西": "陕西省",
    "甘肃": "甘肃省", "青海": "青海省", "内蒙古": "内蒙古自治区",
    "广西": "广西壮族自治区", "西藏": "西藏自治区", "宁夏": "宁夏回族自治区",
    "新疆": "新疆维吾尔自治区", "香港": "香港特别行政区", "澳门": "澳门特别行政区",
}
DEFAULT_LEVEL_MAP = {
    "会员": "会员单位", "会员单位": "会员单位",
    "理事": "理事单位", "理事单位": "理事单位",
    "常务理事": "常务理事单位", "常务理事单位": "常务理事单位",
    "副理事长": "副理事长单位", "副理事长单位": "副理事长单位",
    "理事长": "理事长单位", "理事长单位": "理事长单位",
}


def text(value):
    if value is None:
        return ""
    if isinstance(value, dt.datetime):
        return value.strftime("%Y-%m-%d")
    if isinstance(value, dt.date):
        return value.strftime("%Y-%m-%d")
    return str(value)


def clean(value):
    return re.sub(r"\s+", " ", text(value)).strip()


def clean_multiline(value):
    # 地址、主营业务等保留原有内容，只去掉首尾空白与换行
    return text(value).replace("\r", "\n").strip()


def clean_phone(value):
    return re.sub(r"\D", "", text(value))


def normalize_province(value):
    name = clean(value)
    if not name:
        return "", ""
    if name in PROVINCES:
        return name, ""
    if name in PROVINCE_ALIASES:
        return PROVINCE_ALIASES[name], ""
    for province in PROVINCES:
        if province.startswith(name) or name.startswith(province):
            return province, ""
    return "", "无法识别的省份：" + name


def normalize_business(value):
    raw = clean_multiline(value)
    raw = re.sub(r"^[，,、/;；\s]+", "", raw)
    raw = re.sub(r"[，,、;；]+", "/", raw)
    raw = re.sub(r"/{2,}", "/", raw)
    return raw.strip("/ ")


def find_header(headers, target):
    for alias in SOURCE_ALIASES[target]:
        if alias in headers:
            return alias
    return None


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", required=True)
    parser.add_argument("--template", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--sheet", default="")
    parser.add_argument("--limit", type=int, default=0)
    parser.add_argument("--level-map", default="")
    parser.add_argument("--no-dedupe-phones", action="store_true")
    args = parser.parse_args(argv)

    level_map = dict(DEFAULT_LEVEL_MAP)
    if args.level_map:
        with open(args.level_map, encoding="utf-8-sig") as handle:
            level_map.update(json.load(handle))

    source = openpyxl.load_workbook(args.source, data_only=True)
    sheet = source[args.sheet] if args.sheet else source.worksheets[0]
    rows = list(sheet.iter_rows(values_only=True))
    if not rows:
        raise SystemExit("来源表格为空")
    headers = [clean(v) for v in rows[0]]
    required = {"会员等级", "单位名称", "姓名", "手机号码", "联络人姓名", "联络人手机号码"}
    index = {}
    for target in TEMPLATE_COLUMNS:
        header = find_header(headers, target)
        if not header:
            if target in required:
                raise SystemExit("来源表格缺少必需列：" + target + "（可用别名：" + "/".join(SOURCE_ALIASES[target]) + "）")
            index[target] = None
            continue
        index[target] = headers.index(header)

    records, warnings = [], []
    for offset, row in enumerate(rows[1:], start=2):
        values = {}
        for target in TEMPLATE_COLUMNS:
            column = index[target]
            raw = row[column] if column is not None and column < len(row) else None
            if target in ("会员等级", "单位名称", "姓名", "会员编号", "单位职务", "会员区域"):
                values[target] = clean(raw)
            elif target in ("手机号码", "联络人手机号码"):
                values[target] = clean_phone(raw)
            elif target in ("入会时间", "有效期至", "已缴费至"):
                values[target] = text(raw).strip()[:10]
            elif target == "主营业务":
                values[target] = normalize_business(raw)
            else:
                values[target] = clean_multiline(raw)
        if not values["单位名称"] and not values["姓名"]:
            continue
        level_raw = values["会员等级"]
        values["会员等级"] = level_map.get(level_raw, level_raw)
        province, province_warning = normalize_province(values["会员区域"])
        values["会员区域"] = province
        if province_warning:
            warnings.append({"row": offset, "unit": values["单位名称"], "warning": province_warning})
        records.append({"row": offset, "values": values})

    if args.limit:
        records = records[: args.limit]

    adjustments = []
    if not args.no_dedupe_phones:
        canonical = {}
        for record in records:
            values = record["values"]
            for phone_field, name_field in (("手机号码", "姓名"), ("联络人手机号码", "联络人姓名")):
                phone = values[phone_field]
                name = re.sub(r"\s+", "", values[name_field])
                if not phone:
                    continue
                if phone not in canonical:
                    canonical[phone] = name
                    continue
                if canonical[phone] != name:
                    if phone_field == "联络人手机号码":
                        for field in ("联络人姓名", "联络人手机号码", "联络人微信", "联络人Email"):
                            values[field] = ""
                        action = "dropped-contact"
                    else:
                        values[phone_field] = ""
                        action = "blanked-representative-phone"
                    adjustments.append({
                        "row": record["row"], "unit": values["单位名称"], "field": phone_field,
                        "value": phone, "name": name, "keptName": canonical[phone],
                        "action": action,
                    })

    workbook = openpyxl.load_workbook(args.template)
    target_sheet = workbook.worksheets[0]
    for position, record in enumerate(records, start=3):
        for column, name in enumerate(TEMPLATE_COLUMNS, start=1):
            value = record["values"][name]
            target_sheet.cell(row=position, column=column, value=value if value != "" else None)
    workbook.save(args.out)

    manifest = {
        "source": args.source,
        "template": args.template,
        "out": args.out,
        "total": len(records),
        "warnings": warnings,
        "adjustments": adjustments,
        "levelMap": level_map,
        "records": records,
    }
    with open(args.manifest, "w", encoding="utf-8") as handle:
        json.dump(manifest, handle, ensure_ascii=False, indent=1)
    print(json.dumps({"total": len(records), "warnings": len(warnings), "adjustments": len(adjustments)}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
