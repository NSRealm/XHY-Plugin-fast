import hashlib
import json
import os
import re
from collections import Counter
from pathlib import Path

from miniapp_review import review_entries
from workflow_review import source_text


# C16: 同一业务的入口页和详情页分别检索。
ALIASES = {
    "pages/start/start": ["启动页"],
    "pages/activity/activity": ["活动列表"],
    "pages/activity/detail/activityDetail": ["活动报名", "活动报名入口"],
    "pages/news/news": ["新闻列表", "动态列表"],
    "pages/news/article/article": ["文章详情", "新闻详情", "动态详情"],
    "pages/question/questStart/questStart": ["问卷详情", "填写问卷", "问卷填写", "问卷调查详情"],
    "package-question/pages/questionList/questionList": ["问卷调查列表", "问卷调查"],
    "package-vote/pages/voteDetail/voteDetail": ["投票评选", "投票详情", "投票评选题目", "投票题目", "投票题目详情", "投票评选题目详情"],
    "package-vote/pages/optionDetail/optionDetail": ["参评选项", "投票选项", "投票选项详情", "投票评选选项", "投票评选选项详情", "投票题目选项", "投票评选题目选项"],
    "package-member/pages/preface/preface": ["申请入会"],
    "package-home/pages/memberDirectory/memberDirectory": ["会员名录"],
    "package-chamber/pages/journal/journal": ["电子会刊列表", "期刊列表"],
    "package-chamber/pages/journalDetail/journalDetail": ["电子会刊详情", "单期会刊", "期刊详情"],
    "package-project/pages/declarationList/declarationList": ["项目申报"],
    "package-project/pages/declarationDetail/declarationDetail": ["项目申报详情"],
    "package-training/pages/content/content": ["培训详情", "培训课程详情"],
}

# C13, C16: 只解析实际的路径字面量，保留模板中的参数名，不带入协会配置或具体参数值。
LINK = re.compile(r"""(?P<quote>['"\x60])/?(?P<route>(?:pages|package-[\w-]+)/[\w/-]+)(?:\?(?P<query>[^\r\n]*?)|\$\{\w+ \? \x60\?(?P<optional>[^\x60]+)\x60 : ''\})?(?P=quote)""")
QUERY_KEY = re.compile(r"(?:^|&)([a-zA-Z]\w*)=")


def add_link(page, fields, source, query="", alias=None):
    # C16: 例如同一个问卷列表地址，type=4 进入信息收集、type=7 进入数据上报。
    fixed = dict(re.findall(r"(?:^|&)(\w+)=(\d+|true|false)(?=&|$)", query))
    signature = (tuple(fields), tuple(fixed.items()))
    link = page["links"].setdefault(signature, {"params": fields, "source": source, **({"fixed": fixed} if fixed else {})})
    if alias and fixed and len(fixed) == len(fields):
        link["alias"] = alias


def add_source(page, key, proof):
    sources = page["params"].setdefault(key, [])
    if not any(ref.startswith(proof.split(":")[0] + ":") for ref in sources):
        sources.append(proof)


def scene_call(before, after):
    if re.search(r'getWxaCodeUnLimit(?:Checked)?\([^;{}]*,\s*$', before[-250:]):
        return True
    variable = re.search(r'(\w+)\s*=\s*$', before)
    if not variable:
        return False
    var = re.escape(variable[1])
    code = after if variable[1].isupper() else after.split("\n    }", 1)[0]
    return re.search(rf'getWxaCodeUnLimit(?:Checked)?\([^;]*,\s*{var}\s*,', code)


def collect_links(java, console, pages):
    inputs = [(console / "src", ("*.js", "*.vue", "*.ts")), (java, ("*.java",))]
    for root, patterns in inputs:
        for f in sorted((f for pattern in patterns for f in root.rglob(pattern)), key=lambda x: x.as_posix()):
            rel = f.relative_to(root).as_posix()
            if (root == java and "/src/main/java/" not in rel) or rel.endswith("/preview/mock.js"):
                continue
            if "pages/" not in f.read_text("utf-8-sig", errors="ignore"):
                continue
            text = source_text(f)
            for m in LINK.finditer(text):
                page = pages.get(m["route"])
                if not page:
                    continue
                proof = f"{f.name}:{text.count(chr(10), 0, m.start()) + 1}"
                fields = QUERY_KEY.findall(m["query"] or "")
                if m["optional"]:
                    optional = QUERY_KEY.findall(m["optional"])
                    add_link(page, optional, proof)
                    for key in optional:
                        add_source(page, key, proof)
                kind = None
                alias = None
                before = text[:m.start()]
                after = text[m.end():]
                # C13, C16: 区分带 scene 的专用码和 pagePath + query 的普通跳转。
                scene = re.match(r'\s*,?\s*scene\s*[:=]', after)
                if scene or (f.suffix == ".java" and f.name != "ChamberServiceImpl.java" and scene_call(before, after)):
                    add_source(page, "scene", proof)
                separate = re.match(r'\s*,?\s*query\s*[:=]\s*\x60([^\x60]+)\x60', after)
                if separate:
                    for key in QUERY_KEY.findall(separate[1]):
                        add_source(page, key, proof)
                if f.name == "MemberCardServiceImpl.java":
                    key = "userId" if m["route"].endswith("/myCard") else "companyId"
                    if f"?{key}=" in after:
                        add_source(page, key, proof)
                if f.name == "chamberActivity.vue" and "id=${this.shortLinkObj.id}&showSignCode=true" in after:
                    add_link(page, ["id", "showSignCode"], proof, "showSignCode=true")
                if f.name == "ActivityWxacodeServiceImpl.java" and fields == ["id"]:
                    flag = re.match(r'\s*\+\s*activityId\s*\+\s*"&(\w+)=1"', after)
                    if flag:
                        fields.append(flag[1])
                        add_link(page, fields, proof, flag[1] + "=1")
                        add_source(page, flag[1], proof)
                        continue
                if f.name == "homeIconOtherParams.js":
                    cases = re.findall(r"""case\s+['"](\w+)['"]\s*:""", before)
                    kind = cases[-1] if cases else None
                    if kind == "columnArticleList3" and m["route"].endswith("/categoryList"):
                        kind = "columnArticleList2"
                    if kind == "memberDirectory":
                        for extra in re.findall(r"""pagePath\s*\+=\s*['"\x60]&(\w+)=""", after.split("break;")[0]):
                            add_link(page, fields, proof)
                            fields = [*fields, extra]
                    if m["route"].endswith("/questionList") and kind in ("collectInfo", "dataReport", "works"):
                        alias = {"collectInfo": "信息收集列表", "dataReport": "数据上报列表", "works": "作品投稿列表"}[kind]
                elif f.name == "homeIconLinkTypes.js":
                    entry = re.search(r"""iconName:\s*['"]([^'"]+)['"],\s*typeName:\s*['"](\w+)['"],\s*path:\s*$""", before)
                    if entry:
                        kind = entry[2]
                        if not m["query"] or re.fullmatch(r"\w+=\d+", m["query"]):
                            alias = entry[1]
                elif f.name == "gzhSet.vue" and not m["query"]:
                    entry = re.search(r"""name:\s*['"]([^'"]+)['"],\s*url:\s*$""", before)
                    if entry:
                        alias = entry[1]
                elif f.name == "HomeIconEnum.java":
                    entry = re.match(r',\s*"(\w+)"', text[m.end():])
                    if entry:
                        kind = entry[1]
                if kind and kind not in page["iconTypes"]:
                    page["iconTypes"].append(kind)
                if alias and alias != page["label"] and alias not in page["aliases"]:
                    page["aliases"].append(alias)
                if f.name in ("homeIconOtherParams.js", "homeIconLinkTypes.js", "minaSettings.vue", "gzhSet.vue",
                              "internalJumpUrl.vue", "ActivityWxacodeServiceImpl.java", "ChamberServiceImpl.java",
                              "MinaBottomTypeEnum.java", "HomeIconEnum.java", "SystemMessageTypeEnum.java"):
                    if f.name != "ActivityWxacodeServiceImpl.java" or fields:
                        add_link(page, fields, proof, m["query"] or "", alias)
                for key in fields:
                    add_source(page, key, proof)


def build_pages(source, java, console):
    folder = source / "artifacts/channels/native-mini-programs/mina/pages"
    sums = dict(line.split(None, 1)[::-1] for line in (folder.parents[1] / "CHECKSUMS.sha256").read_text("utf8").splitlines() if line.strip())

    def load_page_data(name):
        text = (folder / name).read_text("utf-8-sig")
        if hashlib.sha256(text.encode()).hexdigest() != sums["mina/pages/" + name]:
            raise ValueError(f"C16: 小程序页面分析包校验失败 {name}")
        return json.loads(text)

    doc, index, check = map(load_page_data, ("pages.json", "index.json", "verification.json"))
    pages = {}
    for item in doc["pages"]:
        route = item["route"]
        row = {k: item[k] for k in ("id", "route", "kind", "label", "title", "domain", "summary")}
        row.update(aliases=ALIASES.get(route, []).copy(), iconTypes=[], params={}, links={},
                   appLine=item["source"]["appLine"])
        for field in item["entryFields"]:
            if field["name"] != "hasOwnProperty":
                refs = row["params"].setdefault(field["name"], [])
                if f"onLoad:{field['line']}" not in refs:
                    refs.append(f"onLoad:{field['line']}")
        if item["relay"]:
            row["target"] = item["relay"]["target"]
        pages[route] = row

    # C16: 逐条对照注册顺序，保留中转和占位标记。提取版本或来源不匹配时禁止发布。
    if (doc["app"] != "mina" or check["status"] != "PASS" or doc["sourceRevision"] != check["sourceRevision"]
            or len(pages) != 288 or len(doc["pages"]) != 288 or len({p["id"] for p in pages.values()}) != 288
            or [(v["id"], v["route"]) for v in pages.values()] != [(v["id"], v["route"]) for v in index["pages"]]
            or Counter(v["kind"] for v in pages.values()) != {"page": 272, "relay": 14, "placeholder": 2}):
        raise ValueError("C16: 请复核小程序注册页面及来源")
    # C16: 固定分析包仍为 288 页。新页面按核实顺序追加编号，实际注册顺序由 review_entries 核对。
    meeting = "package-meeting/pages/entry/entry"
    pages[meeting] = dict(id="P289", route=meeting, kind="page", label="会议议事", title="会议议事",
                          domain="会议议事", summary="现场扫码进入会议，按当前阶段办理报名、签到、表决、查看结果或签署会议纪要。",
                          aliases=["会议议事入口", "会议扫码入口", "扫会议码"], iconTypes=[], params={}, links={})
    applies = "package-home/pages/certApplyList/certApplyList"
    pages[applies] = dict(id="P290", route=applies, kind="page", label="证书申请记录", title="申请记录",
                          domain="栏目、证书、查询与服务", summary="查看本人在当前协会的证书申请和审核进度。按记录状态修改重提或查看证书。",
                          aliases=["我的证书申请记录", "证书申请列表", "证书申请进度"], iconTypes=[], params={}, links={})
    collect_links(java, console, pages)
    pages["package-member/pages/preface/preface"]["iconTypes"].append("memberApply")
    pages["package-member/pages/callbook/callbook"]["iconTypes"].append("callBook")
    # C16: 会员名录的分组参数仅适用于单位会员。问卷、收集和上报共用路由。
    directory = pages["package-home/pages/memberDirectory/memberDirectory"]
    view = source_text(console / "src/views/set/homeIcon/homeIcon.vue")
    for value, name in (("1", "个人会员"), ("2", "单位会员"), ("3", "专家")):
        option = re.search(rf'<el-radio [^>]*label="{value}">{name}</el-radio>', view)
        if not option:
            raise ValueError("C16: 请复核会员名录类型")
        alias = name + "名录"
        directory["aliases"].append(alias)
        add_link(directory, ["memberType"], f"homeIcon.vue:{view.count(chr(10), 0, option.start()) + 1}",
                 "memberType=" + value, alias)
    # C14, C16: 与后台选择分类时传入的类型一致。
    form = source_text(console / "src/views/set/homeIcon/homeIconFormSelect.js")
    for name in ("journal", "training", "expertShow"):
        match = re.search(rf"\b{name}:\s*\{{.*?load:\s*\(vm\) => vm.getTagList\((\d+)\)", form, re.S)
        if not match:
            raise ValueError(f"C16: 无法确认分类来源 {name}")
        page, = (p for p in pages.values() if name in p["iconTypes"])
        page["tagType"] = int(match[1])
    for page in pages.values():
        page["links"] = list(page["links"].values())
        if page["kind"] == "relay":
            target = pages[page["target"]]
            for k in page["params"]:
                target["params"].setdefault(k, []).append("relay:" + page["id"])
            for k in target["params"]:
                page["params"].setdefault(k, ["target:" + target["id"]])
    native = review_entries(Path(os.environ.get("XHY_MINA", java.parent / "mina")), pages)
    print("C16 小程序页面", len(pages), "含已观察参数", sum(bool(p["params"]) for p in pages.values()))
    print("C16 全部页面核对", native["groups"])
    return dict(sourceRevision=doc["sourceRevision"], nativeReview=native, pages=list(pages.values()))


def miniapp_operations(java):
    # C13, C14: GET 调用微信并写 COS。与短信 scene 码和协会首页码分开。
    root = java / "xhy-super-admin/src/main/java/com/shy/superAdmin"
    controller = source_text(root / "controller/SuperChamberController.java")
    service = source_text(root / "service/SuperChamberService.java")
    util = source_text(java / "xhy-common/src/main/java/com/shy/common/util/WxQrCodeUtil.java")
    if ('@RequestMapping("/superAdmin/chamber")' not in controller
            or not re.search(r'@GetMapping\("/getWxCode"\)[^{}]*\{\s*return ResponseUtil.ok\(superChamberService.createWxCode\(shId, path, codeType\)\)', controller)
            or not all(call in service for call in ("getWxaQrCode(", "getWxaCodeChecked(", "WXA_QR_PATH_MAX_BYTES"))
            or not all(t in util for t in ('CODE_TYPE_WXACODE = "wxacode"', 'CODE_TYPE_QRCODE = "qrcode"',
                                            'WXA_QR_PATH_MAX_BYTES = 128', 'cosClientUtils.uploadFile(bytes, shId, CosFilePathEnum.QR_CODE'))):
        raise ValueError("C13: 请重新核对小程序码生成及上传行为")
    # C4, C13, C16: 题目按评选取，选项必须属于该题。
    vote = source_text(java / "xhy-api/src/main/java/com/shy/admin/controller/AdminQuestionnaireController.java")
    questions = source_text(java / "xhy-biz/xhy-biz-questionnaire/src/main/java/com/shy/db/service/impl/QuestionnaireServiceImpl.java")
    if (not all(s in vote for s in ('@GetMapping("/questionsWithOptions")',
                                    'assertQuestionnaireTenant(questionnaireId, shId)',
                                    'getQuestionList(shId, questionnaireId, true, sortType)'))
            or not all(s in questions for s in ('getOptionsByQuestionIds(questionIds, shId)',
                                                 'groupingBy(TkQuestionnaireOptions::getQuestionId)',
                                                 'e.setList(listMap.getOrDefault(e.getId()'))):
        raise ValueError("C13: 请重新核对投票评选题目和选项的归属及返回结构")
    query = ("chamber?: string, shId?: string, branchId?: string, adminId?: string, query?: string, "
             "pageId?: string, path?: string, pageParams?: object, itemName?: string, categoryName?: string, "
             "parentName?: string, voteName?: string, questionName?: string, optionName?: string, "
             "questionnaireId?: string, questionId?: string, optionId?: string")
    common = dict(verified=True, descriptionReviewed=True, pathKind="static", domain="miniapp")
    workflow = dict(common, kind="workflow", method="WORKFLOW", encoding="json",
                    tips="query 传目标页面名，itemName 传后台业务名，分类用 categoryName，章节、课时、套餐、作品等用 parentName 指定所属业务。问卷调查填写页和信息收集填写页可直接按名定位。投票评选名称 voteName、题目名称 questionName、选项名称 optionName 可单传或组合。重名按候选编号确认。")
    return [
        dict(common, id="super.chamber.getWxCode", kind="endpoint", service="super", method="GET", encoding="query",
             name="getWxCode", path="/superAdmin/chamber/getWxCode", effect="write",
             summary="超管按协会编号和完整小程序页面路径生成圆形小程序码或方形二维码并上传 COS",
             sig='(p: { shId: string, path: string, codeType?: "wxacode" | "qrcode" })',
             keywords=["getWxCode", "超管二维码", "超管小程序码", "wxacode", "qrcode"],
             tips="业务名出码用 workflow.miniapp.generate_qrcode。方形码完整路径最多 128 字节。"),
        dict(workflow, id="workflow.miniapp.resolve_page", service="admin", name="查询小程序页面",
             path="workflow://miniapp/resolve-page", effect="read",
             summary="查询小程序页面路径和参数，按业务名、页面编号或路径匹配，可核对协会入口和具体内容",
             sig="(p: { " + query + ", offline?: boolean })",
             keywords=["小程序页面查询", "小程序入口路径", "查小程序路径", "页面参数", "电子会刊列表页", "投票评选路径", "投票题目页路径", "参评选项路径"]),
        dict(workflow, id="workflow.miniapp.generate_qrcode", service="super", name="生成小程序页面二维码",
             path="workflow://miniapp/generate-qrcode", effect="write",
             summary="定位目标协会的小程序页面，调用超管接口生成小程序码或方形二维码并下载图片",
             sig="(p: { " + query + ', codeType?: "wxacode" | "qrcode", task?: string })',
             keywords=["生成小程序二维码", "生成小程序码", "超管生成二维码", "页面出码", "电子会刊二维码", "投票评选二维码", "投票题目二维码", "参评选项二维码"]),
    ]
