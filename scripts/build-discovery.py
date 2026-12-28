import hashlib
import io
import json
import re
import sys
import subprocess
import tempfile
import zipfile
from collections import Counter, defaultdict
from pathlib import Path
import os
from catalog_enrichment import PROCESS_WORKFLOWS, enrich_catalog
from frontend_usage import review_usage
from wave1 import apply_wave1
from source_review import READ_HANDLERS, SIDE_EFFECTS, SourceReview, executable, request_contract, signature
from workflow_review import check_workflows, source_dirs
from miniapp_pages import build_pages, miniapp_operations
from miniapp_lookups import add_lookups

# C13: replace legacy summaries that contradicted executable backend behavior or hid write side effects.
SUMMARY_CORRECTIONS = {
    "exhibition.getExhibitionCompanys": "按名称搜索展会选品用的协会单位候选（最多 100 条，不按展会报名筛选）",
    "exhibition.exhibitionUsers": "分页查询展会报名人员及报名时填写的单位名称",
    "stat.memberFeeResults": "按年份区间查询各等级会员年度人数统计（非会费金额），查缺记录的历史年度时可能重算并保存",
    "activity_user.increase": "查询指定时间后新增的活动报名记录数（非待审核人数）",
    "cert.getMemberCertsByCertId": "查询指定模板下待颁发的会员证书候选列表（非全部已生效证书）",
    "form.answerStat": "查询表单及问卷各题答题量与选项占比统计（问卷传 formId 与 subjectType=7）",
    "chamberConfig.phoneListConfig": "查询当前协会通讯录与名片展示选项配置（非电话明细或照片列表）",
    "memberDepartApplyType.applyTypes": "查询退会申请类型列表（缺失配置时可能写库补建默认类型与表单）",
    "memberNo.getCurrentMemberNo": "按规则自动生成会员编号（会推进编号计数器，非只读预览）",
    "document.seal.authUrl": "获取爱签企业认证链接和认证流程 ID（未认证时会写入认证记录）",
    "periodical.getDetail": "查询指定会刊的完整详情（管理端固定传 userId=-1，不增加浏览量）",
    "activityLive.getDataByType": "按类型获取活动直播的签到增量、弹幕、表决结果或状态（拉取弹幕会消费 Redis 队列）",
    "activityLive.getDataByType_2": "按类型获取活动直播的签到增量、弹幕、表决结果或状态（拉取弹幕会消费 Redis 队列）",
    "activityLive.getDataByType_3": "按类型获取活动直播的签到增量、弹幕、表决结果或状态（拉取弹幕会消费 Redis 队列）",
    "declaration.getApplyDocByDeclarationRecordId": "按申报记录 ID 生成申报表文档并上传文档服务",
    "declaration.getExpertReviewApplyDoc": "按申报记录与模板生成专家评审申报表文档并上传文档服务",
}

# C4, C5: single-purpose, incremental, typed-handle safe workflows for high-risk business mutations.
SAFE_WORKFLOWS = [
    dict(
        kind="workflow", pathKind="static", id="workflow.approval_group.add_members", service="admin", method="WORKFLOW",
        encoding="json", path="workflow://approval-group/add-members", domain="system", effect="reversible", verified=True,
        summary="增量向已有审批组添加成员：在跨实例锁内读取最新名单（提交前二次实时防漂移复核）并按个人组/单位组校验句柄类型，保留全部原组员并做 Before->After 确认",
        sig="(p: { chamber?: string, shId?: string, branchId?: string, adminId?: string, groupHandle?: string, groupId?: string, userHandles?: string[], companyHandles?: string[], addUsers?: Array<string | { userId: string, name?: string }>, personReadId?: string, companyReadId?: string, reason?: string, idempotencyKey?: string }) => { ok: boolean, groupId: string, groupType: number, diff: { before: string[], after: string[], added: string[], removed: string[] }, snapshotId?: string, writeId?: string }",
        keywords=["workflow.approval_group.add_members", "审批组增量加人", "安全添加审批组成员"], descriptionReviewed=True,
    ),
    dict(
        kind="workflow", pathKind="static", id="workflow.approval_group.remove_members", service="admin", method="WORKFLOW",
        encoding="json", path="workflow://approval-group/remove-members", domain="system", effect="reversible", verified=True,
        summary="增量从已有审批组移除成员：在跨实例锁内读取最新名单（提交前二次实时防漂移复核）并按个人组/单位组校验句柄类型，默认禁止清空全部组员（清空须显式 allowEmpty:true）",
        sig="(p: { chamber?: string, shId?: string, branchId?: string, adminId?: string, groupHandle?: string, groupId?: string, removeUserHandles?: string[], removeCompanyHandles?: string[], removeUserIds?: Array<string | number>, allowEmpty?: boolean, reason?: string, idempotencyKey?: string }) => { ok: boolean, groupId: string, groupType: number, diff: { before: string[], after: string[], added: string[], removed: string[] }, snapshotId?: string, writeId?: string }",
        keywords=["workflow.approval_group.remove_members", "审批组增量减人", "安全移除审批组成员"], descriptionReviewed=True,
    ),
    dict(
        kind="workflow", pathKind="static", id="workflow.approval_group.create", service="admin", method="WORKFLOW",
        encoding="json", path="workflow://approval-group/create", domain="system", effect="reversible", verified=True,
        summary="新建流程审批组（严格拒绝 groupId/groupHandle，支持 type=0 个人用户组 / type=1 单位审批组并强制匹配句柄类型）",
        sig="(p: { chamber?: string, shId?: string, branchId?: string, adminId?: string, groupName: string, type?: 0 | 1, userHandles?: string[], companyHandles?: string[], users?: Array<string | { userId: string, name?: string }>, personReadId?: string, companyReadId?: string, reason?: string, idempotencyKey?: string }) => { ok: boolean, groupName: string, groupType: number, users: string[], snapshotId?: string, writeId?: string }",
        keywords=["workflow.approval_group.create", "安全新建审批组"], descriptionReviewed=True,
    ),
    dict(
        kind="workflow", pathKind="static", id="workflow.admin.grant_branches", service="admin", method="WORKFLOW",
        encoding="json", path="workflow://admin/grant-branches", domain="system", effect="reversible", verified=True,
        summary="增量授予或更新协会后台管理员分支权限（默认保留原分支，自动基于 adminList 计算 identityList、拦截无变化空提交并展示原分支->变更后差异确认）",
        sig="(p: { chamber?: string, shId?: string, branchId?: string, adminId?: string, userHandle?: string, userId?: string, beforeReadId?: string, grants: Array<{ branchId: number | string, adminRoleIds: Array<number | string> }>, preserveExisting?: boolean, reason?: string, idempotencyKey?: string }) => { ok: boolean, userId: string, diff: object, identityList: Array<{ branchId: string, adminRoleIds: string[] }>, snapshotId?: string, writeId?: string }",
        keywords=["workflow.admin.grant_branches", "安全授予协会管理员分支权限"], descriptionReviewed=True,
    ),
    dict(
        kind="workflow", pathKind="static", id="workflow.admin.revoke_branches", service="admin", method="WORKFLOW",
        encoding="json", path="workflow://admin/revoke-branches", domain="system", effect="reversible", verified=True,
        summary="仅移除协会后台管理员指定分会/分支身份并保留其余权限（自动从 adminList 计算保留后的 identityList，若清空全部分支则拦截并引导改用 revoke_all）",
        sig="(p: { chamber?: string, shId?: string, branchId?: string, adminId?: string, adminHandle?: string, userId?: string, removeBranchIds: Array<number | string>, keepBranchIds?: Array<number | string>, reason?: string, idempotencyKey?: string }) => { ok: boolean, userId: string, diff: object, identityList: Array<{ branchId: string, adminRoleIds: string[] }>, snapshotId?: string, writeId?: string }",
        keywords=["workflow.admin.revoke_branches", "安全移除协会管理员部分分会权限"], descriptionReviewed=True,
    ),
    dict(
        kind="workflow", pathKind="static", id="workflow.admin.revoke_all", service="admin", method="WORKFLOW",
        encoding="json", path="workflow://admin/revoke-all", domain="system", effect="irreversible", verified=True,
        summary="彻底撤销协会后台管理员全部身份（isAdmin=0，严格核实存在于 adminList 防反向授权，禁止附带任何角色或分支参数）",
        sig="(p: { chamber?: string, shId?: string, branchId?: string, adminId?: string, adminHandle?: string, userId?: string, reason?: string, idempotencyKey?: string }) => { ok: boolean, userId: string, diff: object, snapshotId?: string, writeId?: string }",
        keywords=["workflow.admin.revoke_all", "安全彻底撤销协会管理员"], descriptionReviewed=True,
    ),
    dict(
        kind="workflow", pathKind="static", id="workflow.company_admin.transfer", service="admin", method="WORKFLOW",
        encoding="json", path="workflow://company-admin/transfer", domain="person", effect="reversible", verified=True,
        summary="安全更换单位/企业管理员（仅接受 company 句柄与 person_user/assoc_admin 句柄，拒绝 member 句柄与无变化空更换，绝不修改协会后台管理员）",
        sig="(p: { chamber?: string, shId?: string, branchId?: string, adminId?: string, companyHandle?: string, companyId?: string, beforeReadId?: string, newAdminHandle?: string, userId?: string, personReadId?: string, reason?: string, idempotencyKey?: string }) => { ok: boolean, companyId: string, userId: string, previousAdminUserId?: string | null, snapshotId?: string, writeId?: string }",
        keywords=["workflow.company_admin.transfer", "安全更换单位管理员"], descriptionReviewed=True,
    ),
    dict(
        kind="workflow", pathKind="static", id="workflow.field.remove_from_business_form", service="admin", method="WORKFLOW",
        encoding="json", path="workflow://field/remove-from-business-form", domain="questionnaire", effect="irreversible", verified=True,
        summary="仅从单个业务表单移除或按字段名取消勾选字段（物理拒绝源字段池 formId 与 pool_field 句柄，支持 fixed_form / dynamic_form / business_form_field 句柄与来源池 refId 核验）",
        sig="(p: { chamber?: string, shId?: string, branchId?: string, adminId?: string, formHandle?: string, formId?: string, formSourceReadId?: string, configReadId?: string, fieldHandle?: string, fieldId?: string, pageId?: string, fieldName?: string, mode?: 'by_id' | 'by_name', poolProvenanceHandle?: string, poolKey?: 'memberPool' | 'userPool' | 'companyPool', reason?: string, idempotencyKey?: string }) => { ok: boolean, mode: string, formId: string, sourcePoolTouched: false, snapshotId?: string, writeId?: string }",
        keywords=["workflow.field.remove_from_business_form", "安全移除业务表单字段"], descriptionReviewed=True,
    ),
    dict(
        kind="workflow", pathKind="static", id="workflow.field.remove_apply_field", service="admin", method="WORKFLOW",
        encoding="json", path="workflow://field/remove-apply-field", domain="questionnaire", effect="irreversible", verified=True,
        summary="安全移除专家申请或任职申请字段配置（显式枚举 applyType='expert'|'offer'，仅接受对应 expert_apply_field / offer_apply_field 句柄，拒绝跨业务混用或页面 ID）",
        sig="(p: { chamber?: string, shId?: string, branchId?: string, adminId?: string, applyType: 'expert' | 'offer', fieldHandle?: string, fieldId?: string, sourceParams?: object, reason?: string, idempotencyKey?: string }) => { ok: boolean, applyType: string, fieldId: string, snapshotId?: string, writeId?: string }",
        keywords=["workflow.field.remove_apply_field", "安全移除专家或任职申请字段"], descriptionReviewed=True,
    ),
    dict(
        kind="workflow", pathKind="static", id="workflow.field.delete_from_source_pool", service="admin", method="WORKFLOW",
        encoding="json", path="workflow://field/delete-from-source-pool", domain="questionnaire", effect="irreversible", verified=True,
        summary="全局级联删除源字段池字段（强制传 poolKey 与 confirmGlobalCascade:true，删除前扫描受影响的固定业务表单并在确认卡明示全局联带删除范围）",
        sig="(p: { chamber?: string, shId?: string, branchId?: string, adminId?: string, poolKey: 'memberPool' | 'userPool' | 'companyPool', confirmGlobalCascade: true, fieldHandle?: string, fieldId?: string, configReadId?: string, reason?: string, idempotencyKey?: string }) => { ok: boolean, poolKey: string, poolFormId: string, fieldId: string, impactedFixedForms: string[], snapshotId?: string, writeId?: string }",
        keywords=["workflow.field.delete_from_source_pool", "全局级联删除源字段池字段"], descriptionReviewed=True,
    ),
    dict(
        kind="workflow", pathKind="static", id="workflow.carousel.publish", service="admin", method="WORKFLOW",
        encoding="json", path="workflow://carousel/publish", domain="article", effect="reversible", verified=True,
        summary="按明确渠道枚举投放轮播图或同步官网视图轮播（channel=miniapp_home 自动填 slideType=0 并校验 articleId；miniapp_activity=2；web_home=1；web_view_carousel 自动走官网视图轮播接口）",
        sig="(p: { chamber?: string, shId?: string, branchId?: string, adminId?: string, channel: 'miniapp_home' | 'miniapp_activity' | 'web_home' | 'web_view_carousel', articleId?: string | number, slideData?: object, reason?: string, idempotencyKey?: string }) => { ok: boolean, channel: string, snapshotId?: string, writeId?: string }",
        keywords=["workflow.carousel.publish", "安全按渠道投放轮播"], descriptionReviewed=True,
    ),
    dict(
        kind="workflow", pathKind="static", id="workflow.carousel.set_status", service="admin", method="WORKFLOW",
        encoding="json", path="workflow://carousel/set-status", domain="article", effect="reversible", verified=True,
        summary="按明确渠道与目标状态切换轮播上下线（校验对应渠道句柄并对比线上当前 publishStatus，状态无变化时直接拦截防上下线方向写反）",
        sig="(p: { chamber?: string, shId?: string, branchId?: string, adminId?: string, channel: 'miniapp_home' | 'miniapp_activity' | 'web_home', targetStatus: 'offline' | 'online', slideHandle?: string, slideId?: string, beforeReadId?: string, reason?: string, idempotencyKey?: string }) => { ok: boolean, channel: string, slideId: string, beforeStatus: string | null, afterStatus: string, snapshotId?: string, writeId?: string }",
        keywords=["workflow.carousel.set_status", "安全切换轮播上下线"], descriptionReviewed=True,
    ),
    dict(
        kind="workflow", pathKind="static", id="workflow.carousel.delete", service="admin", method="WORKFLOW",
        encoding="json", path="workflow://carousel/delete", domain="article", effect="irreversible", verified=True,
        summary="按明确渠道永久删除轮播图（以单编号自动展开请求路径，彻底杜绝路径与参数编号不一致；仅需撤下请改用 workflow.carousel.set_status）",
        sig="(p: { chamber?: string, shId?: string, branchId?: string, adminId?: string, channel: 'miniapp_home' | 'miniapp_activity' | 'web_home', slideHandle?: string, slideId?: string, beforeReadId?: string, reason?: string, idempotencyKey?: string }) => { ok: boolean, channel: string, slideId: string, snapshotId?: string, writeId?: string }",
        keywords=["workflow.carousel.delete", "安全永久删除轮播图"], descriptionReviewed=True,
    ),
    dict(
        kind="workflow", pathKind="static", id="workflow.offline_pay.confirm", service="admin", method="WORKFLOW",
        encoding="json", path="workflow://offline-pay/confirm", domain="finance", effect="irreversible", verified=True,
        summary="单义确认单笔对公转账或线下支付已到账已支付（固定绑定 payStatus=1 调用 pay_notify.updateOfflinePay）",
        sig="(p: { chamber?: string, shId?: string, branchId?: string, adminId?: string, notifyId: number | string, payTicket?: string, note?: string, tips?: string, totalFee?: number | string, reason?: string, idempotencyKey?: string }) => { ok: boolean, notifyId: string, payStatus: 1, snapshotId?: string, writeId?: string }",
        keywords=["workflow.offline_pay.confirm", "确认对公转账已到账", "单笔线下支付确认到账", "设为已支付"], descriptionReviewed=True,
    ),
    dict(
        kind="workflow", pathKind="static", id="workflow.offline_pay.reject_for_edit", service="admin", method="WORKFLOW",
        encoding="json", path="workflow://offline-pay/reject-for-edit", domain="finance", effect="reversible", verified=True,
        summary="单义驳回打回单笔对公转账或线下支付，退回修改并要求重新上传凭证（固定绑定 payStatus=-4）",
        sig="(p: { chamber?: string, shId?: string, branchId?: string, adminId?: string, notifyId: number | string, tips?: string, note?: string, notifyPayer?: boolean, reason?: string, idempotencyKey?: string }) => { ok: boolean, notifyId: string, payStatus: -4, snapshotId?: string, writeId?: string }",
        keywords=["workflow.offline_pay.reject_for_edit", "驳回对公转账修改", "线下支付打回重填", "重新上传凭证"], descriptionReviewed=True,
    ),
    dict(
        kind="workflow", pathKind="static", id="workflow.offline_pay.terminate", service="admin", method="WORKFLOW",
        encoding="json", path="workflow://offline-pay/terminate", domain="finance", effect="irreversible", verified=True,
        summary="单义终止关闭单笔对公转账或线下支付订单（固定绑定 payStatus=-3）",
        sig="(p: { chamber?: string, shId?: string, branchId?: string, adminId?: string, notifyId: number | string, note?: string, tips?: string, reason?: string, idempotencyKey?: string }) => { ok: boolean, notifyId: string, payStatus: -3, snapshotId?: string, writeId?: string }",
        keywords=["workflow.offline_pay.terminate", "终止对公转账订单", "线下支付标记终止"], descriptionReviewed=True,
    ),
]

root = Path(__file__).resolve().parents[1]
default_source = root.parent / "CodeToSummary-v2"
if not default_source.exists():
    default_source = root.parent / "CodeToSummary-dot"
source = Path(next((s for s in sys.argv[1:] if not s.startswith("--")), os.environ.get("XHY_SOURCE", default_source)))
review = source / "artifacts/review-fix-20261214"
base = source / "narratives/v2.0.0-rc.1"
patch = review / "v2-backend"
# C1, C14: use the same logical source names for separate checkouts and bundled review inputs.
console_key = Path("console-main (1)/console")
java_key = Path("xhy-main (1)/xhy")
catalog_file = root / "data/catalog.json"


def key(method, path):
    return method, re.sub(r"\{[^/{}]+\}", "{}", path.rstrip("/"))


def emit(catalog_file, text):
    if "--check" in sys.argv:
        if not catalog_file.is_file() or text != catalog_file.read_text("utf8"):
            raise ValueError(f"源码与生成文件不一致 {catalog_file.name}")
        return
    temporary = catalog_file.with_suffix(f".{os.getpid()}.tmp")
    try:
        temporary.write_bytes(text.encode())
        temporary.replace(catalog_file)
    finally:
        temporary.unlink(missing_ok=True)


def imports_records(summary, ev):
    # C13: "导入会员跟进记录" accepts a workbook. "导入记录" alone can mean history.
    return (ev.get("sourceChecked") and "file" in (ev.get("required") or [])
            and re.search(r"导入[^，。；]+记录", summary) and not re.search(r"结果|模板|预检|预览", summary))


def write_catalog(catalog):
    # C13: carry verified summary corrections into incremental builds as well.
    for entry in catalog["entries"]:
        if entry["id"] in SUMMARY_CORRECTIONS:
            entry["summary"] = SUMMARY_CORRECTIONS[entry["id"]]
        ev = catalog["discovery"]["operations"].get(entry["id"], {})
        if imports_records(entry.get("summary", ""), ev):
            ev["facets"] = entry_facets(entry, ev)
    apply_wave1(catalog, source, key)
    emit(catalog_file, json.dumps(catalog, ensure_ascii=False, separators=(",", ":")) + "\n")


def load(path):
    return json.loads(path.read_bytes())


def digest(b):
    return hashlib.sha256(b).hexdigest()


def unique(seq):
    return list(dict.fromkeys(x for x in seq if x))


def clean(s):
    s = (s or "").strip()
    if not re.search("[一-龥]", s) or re.search(r"(?i)https?:|token|密钥|[a-z0-9+/=]{28}", s):
        return None
    return s


def _leaf_segment(path_str):
    segs = [s for s in (path_str or "").split("/") if s and not (s.startswith("{") and s.endswith("}"))]
    return segs[-1] if segs else ""


def entry_facets(op, ev=None):
    name = op.get("id", "")
    service = op.get("service", "admin")
    summary = op.get("summary", "") or ""
    path = op.get("path", "") or ""
    variant_paths = [v.get("path") or "" for v in (op.get("frontendRequest", {}).get("pathVariants") or []) if v.get("path")]
    all_paths = " ".join([path, *variant_paths]).strip()
    # C13: match path/ID action verbs ONLY against leaf method/path segments, never controller prefixes like pay_notify/sms/group.
    leaf_id = name.split(".")[-1]
    leaf_paths = " ".join(_leaf_segment(p) for p in [path, *variant_paths] if p)
    leaf_text = f"{leaf_id} {leaf_paths}".strip()
    effect = op.get("effect", "unknown")
    search_action = op.get("searchAction") or ""
    side_effects = set((ev or {}).get("sideEffects") or [])

    if service == "mms":
        actor = "mms"
    elif service == "super" or name.startswith("super."):
        actor = "super"
    else:
        actor = "admin"

    channels = []
    if name.startswith(("infoApp.web.", "workflow.site.", "super.website.")):
        channel = "web"
    elif name == "addrelease" or name.startswith("infoApp.homeSlide.") or "/homeSlide/" in all_paths:
        channel = "miniapp"
        channels = ["miniapp", "web"]
    elif "小程序" in summary:
        channel = "miniapp"
    else:
        channel = None

    # C13: read-only endpoints MUST never be misclassified as write/export/submit/create/delete/sort.
    if effect == "read":
        if re.search(r"导入模板|下载.*模板|空白.*模板|Excel.*模板|getImportExcel|excelTemplate", f"{summary} {leaf_text}", re.I):
            action = "template"
            actions = ["template", "read"]
        else:
            action = "read"
            actions = ["read"]
    elif effect == "unknown" and op.get("method") == "GET" and re.search(r"^(?:分页|按[^，。]{1,14})?(?:查询|查看|获取|统计|搜索)", summary) and not re.search(r"删除|移除|生成|保存|导出|清空", summary):
        action = "read"
        actions = ["read"]
    else:
        # C13: orthogonal action classification grounded in leaf verbs, summary, and verified sideEffects (never prefix misfires).
        actions = []
        if re.search(r"导入模板|下载.*模板|空白.*模板|Excel.*模板|getImportExcel|excelTemplate", f"{summary} {leaf_text}", re.I):
            actions.append("template")
        if re.search(r"导出|export", f"{summary} {search_action} {leaf_text}", re.I) and not re.search(r"导出任务.*(?:列表|记录|状态|进度)|导出模板", summary):
            actions.append("export")
        if imports_records(summary, ev or {}) or (re.search(r"导入|预检.*导入|import", f"{summary} {leaf_text}", re.I)
                and not re.search(r"导入.*(?:结果|记录|历史|模板)", summary)):
            actions.append("import")
        if (
            re.search(r"审核|评审|审批|复核|终评|会审|通过或淘汰|驳回|拒绝.*退款|audit|review|approve|reject|refuse", f"{summary} {leaf_text}", re.I)
            and not re.search(
                r"^(?:分页|按.*)?(?:查询|查看|获取|统计)|审批组|流程组|用户组|工作组|(?:审核|审批|评审)(?:列表|记录|详情|状态)|流程|模板|配置|类别|分类|角色|权限|分配|删除|移除",
                summary,
            )
        ):
            actions.append("audit")
        if actor == "mms" and re.search(r"提交|申报|commit|submit", f"{summary} {leaf_text}", re.I):
            actions.append("submit")
        if (
            search_action == "delete"
            or re.search(r"(?:^|[/._-])(?:batch)?(?:delete|remove|del|clear|clean|revoke)(?=$|[A-Z0-9_./-])", leaf_text)
            or (
                re.search(r"^(?:批量|逻辑|彻底|永久|软)?(?:删除|移除|淘汰|作废|清空|清除|注销|撤销|解绑|退回)|删除|移除|清空|清除|作废|淘汰|取消(?:排座|关联|绑定|分配|换届|任务|报名|置顶)", summary)
                and not re.search(r"恢复|重新入库|标记或取消", summary)
            )
        ):
            actions.append("delete")
        if re.search(r"排序|上移|下移|重排|拖拽|置顶", summary) or re.search(r"(?:moveUp|moveDown|sortOrder|orderNum|^move$|sort)", leaf_text, re.I):
            actions.append("sort")
        if re.search(r"上线|下线|上架|下架|启用|停用|禁用|开启|关闭|切换.*状态|设为.*状态|标记|离库|恢复入库|公开|隐藏", summary) or re.search(
            r"(?:^|[/._-])(?:online|downLine|offline|enable|disable|depart|departRecover|markNotRequire)(?=$|[A-Z0-9_./-])",
            leaf_text,
        ):
            actions.append("status")
        if (
            search_action == "create"
            or re.search(r"(?:^|[/._-])(?:batch)?(?:add|create|insert|new|copy|clone|gen|generate|issue|apply|register|upload|backup|init|extract|seat|payByAdmin|settleIn|publish)(?=$|[A-Z0-9_./-])", leaf_text)
            or re.search(r"新增|新建|创建|添加(?!字段弹窗)|补录|发起|生成|签发|颁发|发证|复制|克隆|登记|入驻|取号|抽签|抽取|排座|自动开票|提交.*开票|注册|代付|搬运|备份|初始化|发布", summary)
        ):
            actions.append("create")
        if (
            search_action == "update"
            or re.search(r"(?:^|[/._-])(?:batch)?(?:update|edit|save|set|sync|bind|assign|transfer|switch|check|scan|confirm|refresh|reset|logout|login|mark|consume|process|recalc|rerun)(?=$|[A-Z0-9_./-])", leaf_text)
            or re.search(r"修改|更新|编辑(?!弹窗)|调整|更换|设置|保存|刷新|重发|同步|绑定|分配|转会|转移|切换|核销|签到|签退|打印|确认|回写|推进|退出|登出|登录|扫码|补查|补存|补齐|累加|消费|重算|覆盖|配置", summary)
        ):
            actions.append("update")
        # C13: only classify action="notify" when backend source proves external_notify (or frontend-only explicitly sends notifications) AND it's primarily a notification dispatch.
        is_notify_dispatch = (
            ("external_notify" in side_effects or effect == "unknown")
            and re.search(r"(?:发送|重发|推送|一键|单独|批量)?(?:通知|提醒|催办|群发|发短信|发送.*(?:短信|消息|提醒|通知|邮件|投票))|^(?:notify|sendMessage|sendSms|notice\w*|pushMessage|foreach_notice|sendPassword|batch_resend|noPayOrderInform)$", f"{summary} {leaf_id}", re.I)
            and not re.search(r"通知用户组|提醒处理状态|提醒内容|短信通知$|订单通知\s*ID|列表|配置|详情|模板", summary)
        )
        if is_notify_dispatch:
            # Pure notification dispatches make notify primary; compound audit/update ops (e.g. reject/updateExpressNo) keep audit/update primary.
            if not any(a in ("audit", "update", "create", "delete", "status") for a in actions) or re.search(r"^(?:批量|一键|单独|向.*)?(?:通知|发送|重发|推送|催办)", summary):
                actions = ["notify", *actions]
            else:
                actions.append("notify")

        # Polymorphic endpoints verified to perform multiple business actions, plus strict single-action overrides.
        if name in ("form.delete", "form.deleteByFieldName", "form.deleteApplyField"):
            actions = ["delete"]
        elif name == "addrelease":
            actions = ["create", "update"]
        elif name == "infoApp.web.addArticleToViewCarousel":
            actions = ["create", "update"]
        elif name == "pay_notify.updateOfflinePay":
            actions = ["audit", "update"]
        elif name in ("expert.save", "form.save"):
            actions = unique(["update", "create", *actions])
        elif name in ("chamber_admin.updateAdmin", "process.saveGroupUser"):
            actions = unique(["update", "create", "delete", *actions])
        elif name in ("signUp.updateFeeOnline", "infoApp.homeSlide.online", "activity.online", "infoApp.category._path_", "infoApp.category._path__2"):
            actions = unique(["status", "update", *actions])
        elif name == "activity.agenda_move_type_":
            actions = ["sort", "update"]

        actions = unique(actions)
        if not actions:
            if effect == "unknown":
                if op.get("method") == "GET" and re.search(r"^(?:分页|按.*)?(?:查询|查看|获取|统计|检查|校验|预览|搜索)", summary):
                    actions = ["read"]
                else:
                    actions = ["update"]
            else:
                beh = (ev or {}).get("behavior") or ""
                if re.search(r"创建|新增|插入|生成|发起|写入.*记录|初始化", f"{summary} {beh}"):
                    actions = ["create"]
                else:
                    actions = ["update"]
        action = actions[0]

    out = {"actor": actor, "action": action, "actions": actions}
    if channel:
        out["channel"] = channel
    if channels:
        out["channels"] = channels
    return out


if "--wave1-only" in sys.argv:
    write_catalog(json.loads(catalog_file.read_bytes()))
    sys.exit(0)

java, console = source_dirs(source)
miniapp_pages = build_pages(source, java, console)
miniapp_ops = miniapp_operations(java)
check_workflows(java, console)

# C1: bind the generated index to the matched console and server review.
raw = b"".join(p.read_bytes() for p in sorted((review / "v2-console").glob("*.zip.part-*")))
snapshot = load(patch / "PACKAGE.json")
if digest(raw) != load(review / "v2-console/VERIFY.json")["artifacts"]["sha256"]:
    raise ValueError("控制台审查包摘要不一致")
archive = zipfile.ZipFile(io.BytesIO(raw))
index_bytes = archive.read("frontend/out/api-index/endpoint-search.json")
index = json.loads(index_bytes)
if index["sourceSnapshot"]["backendSnapshot"] != snapshot["snapshot"]:
    raise ValueError("前后端修订不匹配")

# C13, C14: 目录的行号与源码摘要属于审查包指定的提交。仅从本地历史读取，不切换工作区。
profile_file = source / "frontend-analyzer/profiles/20261211.json"
if profile_file.is_file() and ((java / ".git").exists() or (console / ".git").exists()):
    profile = load(profile_file)
    if profile["source"]["sourceHash"] != index["sourceSnapshot"]["frontendCommitOrHash"]:
        raise ValueError("C13: 目录审查包的前端版本与源码清单不一致")
    if profile["backend"]["revision"] != load(source / "contract-analyzer/config/release-v2.json")["source"]["revision"]:
        raise ValueError("C13: 目录审查包的后端版本与源码清单不一致")
    checkout = tempfile.TemporaryDirectory(prefix="xhy-catalog-")

    def reviewed_files(repo, section, pattern):
        if not (repo / ".git").exists():
            return repo
        revision = profile[section]["revision"]
        if not re.fullmatch("[a-f0-9]{40}", revision):
            raise ValueError("C13: 目录审查版本号无效")
        print(f"C13 复核历史接口目录 {repo} @ {revision[:10]}")
        files = subprocess.check_output(["git", "-C", str(repo), "archive", "--format=zip", revision, "--", pattern])
        dest = Path(checkout.name) / section
        with zipfile.ZipFile(io.BytesIO(files)) as contents:
            contents.extractall(dest)
        return dest

    java = reviewed_files(java, "backend", "*/src/main/java/*.java")
    console = reviewed_files(console, "source", "src")
responses = json.loads(archive.read("frontend/out/consumer-fields/consumer-response-fields.json"))["byBackendRouteId"]
router_data = json.loads(archive.read("frontend/out/ir/router.json"))
component_menus = defaultdict(list)
for r in router_data.get("routes", []):
    cf = r.get("componentFile")
    trail = clean("/".join(r.get("menuTrail") or []))
    if cf and trail and trail not in component_menus[cf]:
        component_menus[cf].append(trail)
front = defaultdict(list)
flows = defaultdict(list)
for row in index["entries"]:
    front[key(row["method"], row["path"])].append(row)
    for act in row["actions"]:
        if act.get("flowId"):
            flows[act["ownerId"], act["flowId"]].append((act["step"], row["routeId"]))

cache = {}
checked_files = {}

def lines(path):
    if path not in cache:
        cache[path] = path.read_text("utf-8-sig").splitlines() if path.is_file() else []
        if cache[path]:
            logical = java_key / path.relative_to(java) if path.is_relative_to(java) else console_key / path.relative_to(console)
            checked_files[logical.as_posix()] = digest("\n".join(cache[path]).encode())
    return cache[path]


def site_ok(site, route_path=""):
    ref = site.get("apiExportRef") or ""
    if ref:
        file, _, symbol = ref.partition("#")
        if not symbol or not any(symbol in s for s in lines(console / file)):
            return False
        for loc in site.get("evidence", []):
            path, _, num = loc.partition("#L")
            if num and len(lines(console / path)) >= int(num.split("-")[0]):
                return True
        return False
    # C1, C13: verify inline $http/axios callSites (apiExportRef=None) directly against the Vue/JS source lines.
    tail = re.sub(r"^/admin", "", route_path or "").split("{")[0].rstrip("/")
    for loc in site.get("evidence", []):
        path, _, num = loc.partition("#L")
        if not num:
            continue
        file_lines = lines(console / path)
        start = int(num.split("-")[0])
        if len(file_lines) < start:
            continue
        end = int(num.split("-")[-1].lstrip("L")) if "-" in num else start
        window = "\n".join(file_lines[max(0, start - 5):min(len(file_lines), end + 5)])
        if (tail and tail in window) or re.search(r"\$http|axios|request\(", window):
            return True
    return False


def contract(row):
    h = row["handler"]
    code = lines(java / h["file"])
    body = executable("\n".join(code[h["startLine"] - 1:h["endLine"]]))
    b = row["behaviorClosure"]
    args, required, fields = [], [], []
    for p in row["request"]["parameters"]:
        name = p["wireName"]
        if p["in"] in ("context","framework") or not name:
            continue
        schema = p.get("schema") or {}
        props = schema.get("fields") or []
        if props:
            fields.extend(x["name"] for x in props)
            required.extend(x["name"] for x in props if x.get("required"))
        elif p["in"] != "body":
            args.append(name)
            if p["clientRequired"]:
                required.append(name)
    return dict(route=row["routeId"], handler=h["file"] + "#L" + str(h["nameLine"]),
                sourceChecked=bool(re.search(r"\b"+re.escape(h["methodName"])+r"\s*\(", body)),
                title=clean(h.get("summary")), auth=row["authLevel"], required=unique(required),
                params=unique(args + fields), reads=sorted(set(b["tablesRead"])),
                writes=sorted(set(b["tablesWritten"])), partial=b["truncated"])


routes = defaultdict(list)
paths = {}
for directory in [base, patch]:
    for f in sorted(directory.glob("backend/out/contracts/*/routes/*.json")):
        paths[f.name] = f
for f in paths.values():
    row = load(f)
    path = row["route"]["resolvedPath"] or row["route"]["pathTemplate"]
    for method in row["route"]["methods"]:
        routes[key(method, path)].append((f, contract(row)))

prefix = {"admin": "/admin", "super-admin-path": "/admin", "resource": "/resource",
          "inner-admin": "/inner-admin", "cert-auto-node": "/cert-auto-node", "external": "/external"}
reviewer = SourceReview(java, lines, load, routes, key)
catalog = load(catalog_file)
entries = catalog["entries"]
# C1, C6: include newly linked console routes and keep login operations auth-only.
existing = {key(e["method"], e.get("path") or "") for e in entries if e["service"] == "admin"}
domains = {e["path"].split("/")[1]:e["domain"] for e in entries if e.get("path") and e["service"] == "admin"}
for e in index["entries"]:
    path = e["path"]
    if not path.startswith("/admin/") or key(e["method"], path[6:]) in existing:
        continue
    if path.startswith("/admin/activity/agenda_move"):
        continue
    if key(e["method"], path) not in routes or not any(map(site_ok, e["callSites"])):
        continue
    url = path[6:]
    op = re.sub(r"\{(\w+)\}", r"_\1_", url[1:].replace("/", "."))
    if any(x["id"] == op for x in entries):
        continue
    encoding = {"query":"query", "application/json":"json", "application/x-www-form-urlencoded":"form"}[e["contentType"]]
    readonly = op in {"cert.printData","memberOffer.offerJobCount","process.oaBranchFields","infoApp.article.otherChamber._id_.detail"}
    entries.append(dict(id=op, kind="endpoint", service="admin", path=url, method=e["method"], encoding=encoding,
                        pathKind="template" if "{" in url else "static", domain=domains.get(url.split("/")[1],"system"),
                        summary=e["name"], name=op, verified=False, effect="read" if readonly else "unknown",
                        sig="(p?: Record<string, any>)", descriptionReviewed=True))
for e in index["entries"]:
    if not e["path"].startswith("/qr/"):
        continue
    if any(key(op["method"], op.get("frontendRequest",{}).get("path") or op.get("path") or "") == key(e["method"],e["path"]) for op in entries):
        continue
    entries.append(dict(id="external."+e["path"][4:].replace("/",".").replace("{ticket}","_ticket_"),
        kind="endpoint", service="external", domain="system", effect="unknown", authOnly=True,
        summary="登录专用 "+e["path"], path=e["path"], pathKind="template" if "{" in e["path"] else "static",
        method=e["method"], encoding="form", verified=False, sig="(p?: Record<string, any>)", descriptionReviewed=True))
entry_by_id = {x["id"]: i for i, x in enumerate(entries)}
for op in SAFE_WORKFLOWS + PROCESS_WORKFLOWS + miniapp_ops:
    if op["id"] in entry_by_id:
        entries[entry_by_id[op["id"]]] = op
    else:
        entries.append(op)
catalog["total"] = len(entries)
api = defaultdict(list)
for f in sorted((console/"src/api").rglob("*.js")):
    for no, line in enumerate(lines(f),1):
        for verb, url in re.findall(r"""\.(get|post|json)\(['"`](/[\w./-]+)['"`]""", line):
            api[key("GET" if verb=="get" else "POST", "/admin"+url)].append(str(f.relative_to(console).as_posix())+"#L"+str(no))
seed = {}
route_ops = defaultdict(list)
all_op_pages = defaultdict(list)
evidence = {}
unresolved = []
for op in entries:
    if op["kind"] != "endpoint":
        continue
    name = op["id"]
    service = op.get("executionService", op["service"])
    p = prefix.get(service, "")
    url = op.get("path") or ""
    if url and p and not url.startswith(p + "/"):
        url = p + url
    request = op.get("frontendRequest", {})
    if op.get("authOnly") and service == "external":
        url = request.get("path") or op["path"]
    k = key(op["method"], url)
    data = {}
    if op.get("sourceEffect") or name in READ_HANDLERS or name in SIDE_EFFECTS:
        op["effect"] = "unknown"
    if name in SUMMARY_CORRECTIONS:
        op["summary"] = SUMMARY_CORRECTIONS[name]
    if name in ("cert.issueMemberCert", "cert.batchIssueMemberCert"):
        op["effect"] = "irreversible"
    if name == "memberDepartApplyType.updateDocTemplate":
        op["sig"] = "(p: { id: string, docTemplate?: string })"
    if name == "cert.deleteMemberCerts":
        op["sig"] = "(p: { ids: string })"
    if name == "cert.deleteCert":
        op["sig"] = "(p: { certId: string })"
    if name in ("activity._id_.delete", "infoApp.article._id_.delete"):
        op["sig"] = "(path: { id: string })"
    if name in ("user.deleteMember", "user.deleteMember_2"):
        op["sig"] = "(p: { memberId: string })"
    if name in ("infoApp.category.delete", "job.delete"):
        op["sig"] = "(p: { id: string })"
    if name == "import_exl.import":
        op["sig"] = "(p: { filePath: string, branchId?: string })"
    if name in ("operationRecord.page","operationRecord.detail","sms.schedule_list"):
        op["effect"] = "read"
    issues = []
    matches = routes.get(k) or routes.get(("ANY", k[1]), [])
    if name == "super.chamber.getWxCode":
        if len(matches) != 1 or set(matches[0][1]["params"]) != {"shId", "path", "codeType"}:
            raise ValueError("C13: 超管小程序码接口契约与当前源码不一致")
        data["effectProof"] = {"kind": "file", "source": "SuperChamberService.createWxCode → WxQrCodeUtil → COS"}
        data["sideEffects"] = ["file_upload"]
    if len(matches) == 1:
        f, meta = matches[0]
        data.update(meta)
        row_obj = load(f)
        if op["effect"] == "unknown":
            op["effect"], data["effectProof"] = reviewer.effect(name, row_obj)
            op["sourceEffect"] = True
        if op["effect"] != "read":
            se = reviewer.detect_side_effects(name, row_obj, data.get("effectProof"))
            if se:
                data["sideEffects"] = unique([*data.get("sideEffects", []), *se])
        if not meta["sourceChecked"]:
            issues.append("handler-drift")
        if op["effect"] == "read" and meta["writes"]:
            if data.get("effectProof", {}).get("deadWriteProof"):
                data["deadWrites"] = meta["writes"]
                data["writes"] = []
            else:
                issues.append("write-evidence")
        if op.get("generatedSignature"):
            op["sig"] = "(p?: Record<string, any>)"
        if not op.get("discoveryOnly") and op["sig"] == "(p?: Record<string, any>)" and meta["params"] and meta["sourceChecked"]:
            params = [a for a in meta["params"] if a not in ("shId", "branchId") and re.fullmatch("[a-zA-Z_]\\w*",a)]
            if params:
                op["generatedSignature"] = True
                op["sig"] = "(p: { " + ", ".join(a + ("" if a in meta["required"] else "?") + ": any" for a in params) + " })"
        if meta["required"] and not op.get("backendRequest") and any(
            not re.search(r"\b"+re.escape(a)+r"\b", op["sig"]+url) for a in meta["required"] if a != "shId"):
            op["sourceSignature"] = True
        if op.get("sourceSignature"):
            row = load(f)
            data["bindingSources"] = reviewer.bindings(row)
            fields = request_contract(row)
            extra = ["id"] if name == "activity.update" else []
            op["sig"] = signature(op, row, extra)
            data["declaredConstraints"] = meta["required"]
            data["required"] = unique(extra + [n for (_, n), (place, _, required) in fields.items()
                                                if required and place != "body"])
            data["bindings"] = {place: [n for (_, n), (dest, _, _) in fields.items() if dest == place]
                                for place in ["params","files","path","body"] if any(t[0] == place for t in fields.values())}
            # C13: keep URL and file inputs distinct from JSON and form values.
            if op.get("queryFields"):
                data["bindings"]["query"] = op["queryFields"]
                data["bindings"].pop("params", None)
            if any(not re.search(r"\b"+re.escape(a)+r"\b", op["sig"]+url) for a in meta["required"] if a != "shId"):
                issues.append("signature-gap")
        rel = "backend/out/contracts/" + f.parent.parent.name + "/narratives/" + f.name
        for folder in (patch, base):
            if (folder / rel).is_file():
                data["behavior"] = clean(load(folder / rel)["summary"])
                break
    elif request.get("pathVariants"):
        variants = []
        v_side_effects = []
        for variant in request["pathVariants"]:
            path = variant["path"]
            (f, meta), = routes[key(op["method"],path)]
            v_row = load(f)
            effect, proof = reviewer.effect(name, v_row)
            if effect != "read":
                v_side_effects.extend(reviewer.detect_side_effects(name, v_row, proof))
            variant = dict(path=path, effect=effect, effectProof=proof, **meta)
            if name == "activity.agenda_move_type_":
                variant["required"] = ["id"]
            variants.append(variant)
        if not all(v["sourceChecked"] for v in variants):
            issues.append("handler-drift")
        data["variants"] = variants
        if v_side_effects:
            data["sideEffects"] = unique(v_side_effects)
        data["writes"] = unique(t for v in variants for t in v["writes"])
        data["params"] = unique(t for v in variants for t in v["params"])
        data["required"] = [a for a in variants[0]["required"] if all(a in v["required"] for v in variants)]
        op["effect"] = "write" if any(v["effect"] == "write" for v in variants) else "read"
        op["sourceEffect"] = True
    elif op.get("supersededBy"):
        data["replacement"] = op["supersededBy"]
    elif name == "requestOptionUrl":
        data["runtimePath"] = True
    else:
        issues.append("multiple-routes" if matches else "no-static-route")
        # C13: a previous frontend snapshot is a lead, not proof of a current request.
        export_file = (request.get("apiExport") or "").split("#")[0]
        frontend_files = unique([export_file, *[s["source"].split("#")[0] for s in request.get("observedCalls", [])]])
        needle = (op.get("path") or "").split("{")[0]
        definitions = [file+"#L"+str(no) for file in frontend_files for no, line in enumerate(lines(console / file),1)
                       if needle and needle in line and not line.lstrip().startswith(("//","/*","*"))]
        sources = unique([request.get("definitionSource"), *[x["source"] for x in request.get("observedCalls", [])],
                          *api.get(k, [])])
        data["frontendLocations"] = definitions
        unresolved.append(dict(id=name, method=op["method"], path=url, frontend=definitions, previousLocations=sources,
                               apiExport=request.get("apiExport"), evidence=request.get("evidence","catalogOnly")))
        data["routeStatus"] = "frontend-only" if definitions else "catalog-only"
    candidates = list(front.get(k, []))
    observed = op.get("frontendRequest", {}).get("path") or (url if op.get("authOnly") else None)
    if op.get("authOnly") and op["path"].startswith("/qr/"):
        observed = op["path"]
    if observed and (not candidates or observed.startswith("/server/")):
        candidates = list(front.get(key(op["method"], observed), []))
    # C1, C13: link ALL pathVariants (e.g. addrelease, infoApp.category._path_, agenda_move) into console callSites and page index.
    variant_paths = [v["path"] for v in (request.get("pathVariants") or []) if v.get("path")]
    if variant_paths:
        seen_rids = {e["routeId"] for e in candidates}
        for vp in variant_paths:
            for e in front.get(key(op["method"], vp), []):
                if e["routeId"] not in seen_rids:
                    seen_rids.add(e["routeId"])
                    candidates.append(e)
    if api.get(k):
        data["api"] = api[k][:2]
    if candidates:
        pages, actions, passed, sites, returned = [], [], [], [], []
        seed[name] = candidates
        for e in candidates:
            route_ops[e["routeId"]].append(op)
            actions.extend([clean(e["name"]), *map(clean, e["aliases"])])
            actions.extend(clean(a["name"]) for a in e["actions"] if a["role"] == "primary")
            returned.extend(x["rawResponsePath"] for x in responses.get(e["routeId"], {}).get("fields", []))
            for s in e["callSites"]:
                if not site_ok(s, e.get("path", "")):
                    continue
                sites.extend(s["evidence"])
                pages.append(clean("/".join(s["menuTrail"])))
                passed.extend(s["requestFieldsPassed"])
        # C1, C13: also link verified observedCalls (e.g. inline dynamic-URL calls like homeSlideEdit.vue -> addrelease) via router.json.
        for call in request.get("observedCalls") or []:
            src_loc = call.get("source") or ""
            cfile, _, cnum = src_loc.partition("#L")
            if cfile and cnum and cfile in component_menus:
                c_lines = lines(console / cfile)
                lno = int(cnum.split("-")[0])
                if len(c_lines) >= lno:
                    window = "\n".join(c_lines[max(0, lno - 6):min(len(c_lines), lno + 6)])
                    if re.search(r"\$http|axios|request\(|homeSlide|category", window):
                        sites.append(src_loc)
                        pages.extend(component_menus[cfile])
        if not sites and not data.get("api"):
            issues.append("no-checked-call")
        uniq_pages = unique(pages)
        all_op_pages[name] = uniq_pages
        data.update(actions=unique(actions)[:8], menus=uniq_pages[:6], sites=unique(sites)[:3],
                    passed=unique(passed), returned=unique(returned)[:45])
    else:
        if not data.get("api"):
            issues.append("no-console-link")
    if op["effect"] == "unknown":
        issues.append("effect-unknown")
    if op.get("supersededBy") or op.get("discoveryOnly") or op.get("authOnly"):
        issues.append("restricted")
    # C13: flag any GET write endpoint whose narrative claims strictly no side-effect without describing a conditional write.
    beh = data.get("behavior") or ""
    if op.get("method") == "GET" and op["effect"] == "write" and re.search(r"不为本次查看增加|不保存或提交|纯只读", beh):
        issues.append("effect-narrative-conflict")
    data["facets"] = entry_facets(op, data)
    data["issues"] = issues
    evidence[name] = data

for op in entries:
    if op.get("supersededBy"):
        target = evidence[op["supersededBy"]]
        evidence[op["id"]]["replacementRoute"] = target["route"]
        evidence[op["id"]]["replacementEffect"] = next(e["effect"] for e in entries if e["id"] == op["supersededBy"])

for name, rows in seed.items():
    earlier = []
    for row in rows:
        for a in row["actions"]:
            if a.get("flowId") and a["role"] == "primary":
                for step, route in flows[a["ownerId"], a["flowId"]]:
                    if step < a["step"] and route != row["routeId"]:
                        earlier.extend(e["id"] for e in route_ops[route] if e["effect"] == "read")
    evidence[name]["earlierReads"] = unique(earlier)[:6]

# C1: distinguish observed ordering from possible related reads on the same page.
by_page = defaultdict(list)
by_table = defaultdict(list)
for e in entries:
    d = evidence.get(e["id"], {})
    if e["effect"] == "read" and not e.get("authOnly") and not e.get("discoveryOnly"):
        for title in d.get("menus", []):
            by_page[title].append(e["id"])
        for table in d.get("reads", []):
            by_table[table].append(e["id"])
for e in entries:
    d = evidence.get(e["id"])
    if not d or e["effect"] == "read":
        continue
    related = Counter(op for title in d.get("menus", []) for op in by_page[title])
    for table in d.get("writes", []):
        for op in by_table[table]:
            if op in related or op.split(".")[0] == e["id"].split(".")[0]:
                related[op] += 2
    d["relatedReads"] = [op for op, _ in related.most_common(4)]

usage = review_usage(archive, console, lines, unresolved, evidence)
enriched = enrich_catalog(entries, evidence, key, all_op_pages=all_op_pages)
# C13: enforce strict build-time invariants on action/effect/sideEffects/distinguish.requiredParams consistency and workflow metadata.
for op in entries:
    oid = op["id"]
    eff = op.get("effect")
    if op.get("kind") == "workflow":
        if not op.get("scope") or not op.get("facets", {}).get("action"):
            raise ValueError(f"Workflow missing scope or action facet: {oid}")
        wdist = op.get("distinguish") or {}
        if wdist.get("requiredParams"):
            sig_str = str(op.get("sig") or "")
            for rp in wdist["requiredParams"]:
                if not re.search(r"\b" + re.escape(rp) + r"\b", sig_str):
                    raise ValueError(f"C13 violation: workflow {oid} distinguish requiredParam '{rp}' absent from sig")
        continue
    ev_i = evidence.get(oid, {})
    fac = ev_i.get("facets") or {}
    act = fac.get("action")
    if eff == "read" and act not in ("read", "template"):
        raise ValueError(f"C13 violation: read endpoint {oid} misclassified as action={act}")
    if eff in ("write", "reversible", "irreversible") and (not act or act == "read"):
        raise ValueError(f"C13 violation: write endpoint {oid} ({eff}) has invalid action={act}")
    dist_i = ev_i.get("distinguish")
    if dist_i:
        req_p = dist_i.get("requiredParams") or []
        opt_p = dist_i.get("optionalKeyParams") or []
        pvars = [v for v in re.findall(r"\{(\w+)\}", op.get("path") or "") if v != "shId"]
        ev_params = [p for p in (ev_i.get("params") or []) if p != "shId"]
        ev_req = [p for p in (ev_i.get("required") or []) if p != "shId"]
        if ev_params or ev_req or pvars:
            valid_contract = set(ev_params) | set(ev_req) | set(pvars)
            expected_req = list(dict.fromkeys([*ev_req, *pvars]))
            if req_p != expected_req:
                raise ValueError(f"C13 violation: {oid} distinguish requiredParams {req_p} != exact unconditional required {expected_req}")
            unknown_opt = [p for p in opt_p if p not in valid_contract]
            if unknown_opt:
                raise ValueError(f"C13 violation: {oid} distinguish optionalKeyParams {unknown_opt} not in verified contract {sorted(valid_contract)}")
        elif req_p:
            raise ValueError(f"C13 violation: unverified {oid} must not claim requiredParams={req_p}")
for non_notify_id in (
    "group.create", "group.update", "home.process_user_birthday",
    "activity_user.updateReminder", "sms.updateSmsCloseById",
    "message._id_.read", "sms.schedule_cancel", "sms.dhNotify",
    "receiptMessage.create", "receiptMessage.update", "receiptMessage.delete",
    "infoApp.article.syncCancel", "expert.save", "activity.add_v3",
    "activity.update", "form.saveAnswers", "user.manage.updateCompanyInfo",
):
    ev_nn = evidence.get(non_notify_id, {})
    if "external_notify" in (ev_nn.get("sideEffects") or []) or ev_nn.get("facets", {}).get("action") == "notify":
        raise ValueError(f"C13 violation: ordinary write {non_notify_id} falsely flagged as external_notify/notify")
if "audit" not in (evidence.get("pay_notify.updateOfflinePay", {}).get("facets", {}).get("actions") or []):
    raise ValueError("C13 violation: pay_notify.updateOfflinePay missing audit action")
if "create" in (evidence.get("pay_notify.updateOfflinePay", {}).get("facets", {}).get("actions") or []):
    raise ValueError("C13 violation: pay_notify.updateOfflinePay polluted with create action from pay_notify prefix")
for must_notify_id in (
    "declaration.noticeExpertComment", "sms.foreach_notice", "sms.schedule_create", "sms.schedule_rearm",
    "cert.batchNoticeRecipients", "receiptMessage.send", "receiptMessage.notifyAgain",
    "infoApp.article.sendWxSub", "infoApp.wxMaterial.publishDraft",
):
    if "external_notify" not in (evidence.get(must_notify_id, {}).get("sideEffects") or []):
        raise ValueError(f"C13 violation: real external notification {must_notify_id} missing external_notify sideEffect")
evidence = {k: {a:b for a,b in d.items() if b or b is False} for k,d in evidence.items()}
audit = dict(frontendUsage=usage, enrichment=enriched["stats"], endpoints=len(evidence), contracts=len(paths), console=len(index["entries"]),
             linked=len(seed), backend=sum("route" in d or "variants" in d for d in evidence.values()),
             variants=sum("variants" in d for d in evidence.values()), migrated=sum("replacement" in d for d in evidence.values()),
             dynamic=sum("runtimePath" in d for d in evidence.values()),
             reviewedEffects=Counter(e["effect"] for e in entries if e.get("sourceEffect")),
             reviewedSignatures=sum(bool(e.get("sourceSignature")) for e in entries),
             unmatched=Counter(d["routeStatus"] for d in evidence.values() if "routeStatus" in d),
             issues=Counter(i for d in evidence.values() for i in d.get("issues", [])),
             unlinked=[e["method"]+" "+e["path"] for e in index["entries"] if e["routeId"] not in route_ops])
print(json.dumps(audit, ensure_ascii=False)[:900])
# C1: source changes and missing links must be reviewed before publishing.
if not checked_files or not routes or audit["unlinked"] or any(audit["issues"][k] for k in ("handler-drift","write-evidence","multiple-routes","signature-gap","effect-narrative-conflict")):
    raise ValueError("请核对源码目录、未匹配调用及读写冲突")
catalog.setdefault("baseInterfaceSource", catalog["interfaceSource"])
catalog["interfaceSource"] = dict(release=review.name, frozenAt="2026-12-14", status="CANDIDATE",
                                  indexSha256=digest(index_bytes), **index["sourceSnapshot"])
catalog["discovery"] = dict(source=index["sourceSnapshot"], actionCoverage=index["actionCoverage"]["status"],
                            entriesWithPageActions=index["counts"]["entriesWithPageActions"], sourceDigest=digest(json.dumps(checked_files, sort_keys=True).encode()),
                            audit=audit, pages=enriched["pages"], entities=enriched["entities"], operations=evidence)
add_lookups(miniapp_pages, entries, evidence, java, console)
write_catalog(catalog)
emit(catalog_file.with_name("miniapp-pages.json"), json.dumps(miniapp_pages, ensure_ascii=False, indent=2) + "\n")
emit(catalog_file.with_name("unmatched-routes.json"), json.dumps(unresolved, ensure_ascii=False, indent=2) + "\n")
