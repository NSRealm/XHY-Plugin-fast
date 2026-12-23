import json
import re
from collections import Counter, defaultdict

# C1, C4, C13: deterministic source-data enrichment — domain cleanup, canonical entity ontology,
# multi-dimensional blast-radius scope, structured machine-usable disambiguation rules,
# concise domain aliases, duplicate tagging, and complete console page-tree index.

DOMAIN_REASSIGN_BY_PREFIX = {
    "expert": "expert",
    "expertExtract": "expert",
    "expertApply": "expert",
    "expertApplyType": "expert",
    "training": "training",
    "continueEducation": "training",
    "onlineClassroom": "training",
    "classHour": "training",
    "skillExam": "exam",
    "examination": "exam",
    "knowledgeRace": "exam",
    "dailyAnswer": "exam",
    "practitioner": "practitioner",
    "practitionerType": "practitioner",
    "actorType": "practitioner",
    "process": "approval",
    "sms": "message",
    "message": "message",
    "receiptMessage": "message",
    "task": "message",
    "exhibition": "exhibition",
    "banquet": "exhibition",
    "stage": "exhibition",
    "supplyDemand": "commerce",
    "adminBenefit": "commerce",
    "companyShow": "commerce",
    "product": "commerce",
    "adSpace": "commerce",
    "forum": "community",
    "honesty": "community",
    "election": "community",
    "specialFile": "community",
    "comment": "article",
}

ENTITY_LABELS = {
    "miniapp_page": "小程序页面路径与二维码",
    "assoc_admin": "协会后台管理员与角色权限",
    "company_admin": "单位/企业管理员",
    "source_pool_field": "源字段池字段",
    "form_field": "表单与字段配置",
    "apply_field": "申请字段配置（专家/任职）",
    "approval_group": "审批流程用户组（审批组）",
    "approval_process": "审批流程模板与节点",
    "miniapp_carousel": "小程序与普通首页轮播图",
    "web_carousel": "官网视图轮播模块",
    "web_site": "协会官网配置与模块",
    "article": "文章与新闻动态",
    "category": "栏目与商会指南分类",
    "comment": "活动/文章/相册评论",
    "member": "会员名单与会籍",
    "member_level": "会员等级与职务定义",
    "member_offer": "会员任职与任职申请",
    "member_fee": "会费缴纳记录",
    "assoc_service_fee": "协会服务费用项",
    "member_apply": "入会申请与申请配置",
    "member_depart": "退会申请与申请配置",
    "member_follow": "会员跟进与回访记录",
    "person": "个人与人员资料",
    "company": "单位与企业资料",
    "branch": "分会、分支机构与届次",
    "activity": "活动基础信息、日程与直播",
    "activity_signup_fee": "活动报名收费票种",
    "activity_billing_ratio": "活动报名费分账比例",
    "activity_signup": "活动报名名单与签到配置",
    "activity_vote": "活动表决任务",
    "declaration_expert": "项目申报评审专家与评审工作组",
    "declaration": "项目申报主题、记录与评审",
    "expert": "专家库、专家入库与抽取",
    "cert_template": "证书模板、审核流程与编号规则",
    "member_cert": "会员持证记录与颁证",
    "questionnaire": "问卷调查与答题统计",
    "invoice_order": "订单、支付、发票与劳务代开",
    "training": "在线培训、继续教育与学时",
    "exam": "技能考试、在线考试与竞赛",
    "practitioner": "从业人员、执业岗位与机构",
    "sms_message": "短信、消息通知与提醒任务",
    "album": "相册、图片与视频",
    "journal": "会刊",
    "document": "电子签章、文档与文件",
    "point": "协会积分规则与明细",
    "exhibition_banquet": "展会、宴会排座与驿站",
    "commerce": "供需、商城、商家权益与广告位",
    "community": "交流论坛、诚信评价与换届选举",
    "system_config": "系统配置、菜单与通用服务",
}

# C4, C13: explicit verified facets, entities, and blast-radius scopes for all 27 built-in workflows.
WORKFLOW_METADATA = {
    "workflow.miniapp.resolve_page": {
        "entity": "miniapp_page",
        "facets": {"actor": "admin", "action": "read", "actions": ["read"], "channel": "miniapp"},
        "scope": {"level": "association", "cardinality": "single"},
    },
    "workflow.miniapp.generate_qrcode": {
        "entity": "miniapp_page",
        "facets": {"actor": "super", "action": "create", "actions": ["create"], "channel": "miniapp"},
        "scope": {"level": "association", "cardinality": "single"},
        "sideEffects": ["file_upload"],
    },
    "workflow.member.stats": {
        "entity": "member",
        "facets": {"actor": "admin", "action": "read", "actions": ["read"]},
        "scope": {"level": "association", "cardinality": "aggregate"},
    },
    "workflow.member.reconcile": {
        "entity": "member",
        "facets": {"actor": "admin", "action": "read", "actions": ["read"]},
        "scope": {"level": "association", "cardinality": "batch"},
    },
    "workflow.ssl.deploy": {
        "entity": "web_site",
        "facets": {"actor": "admin", "action": "update", "actions": ["update"], "channel": "web"},
        "scope": {"level": "site", "cardinality": "single"},
        "sideEffects": ["file_upload"],
    },
    "workflow.article.convert": {
        "entity": "article",
        "facets": {"actor": "admin", "action": "read", "actions": ["read"]},
        "scope": {"level": "local", "cardinality": "batch"},
    },
    "workflow.wechat.crawl": {
        "entity": "article",
        "facets": {"actor": "admin", "action": "read", "actions": ["read"]},
        "scope": {"level": "local", "cardinality": "batch"},
    },
    "workflow.cos.upload": {
        "entity": "document",
        "facets": {"actor": "admin", "action": "create", "actions": ["create"]},
        "scope": {"level": "association", "cardinality": "single"},
        "sideEffects": ["file_upload"],
    },
    "workflow.snapshot.list": {
        "entity": "system_config",
        "facets": {"actor": "admin", "action": "read", "actions": ["read"]},
        "scope": {"level": "local", "cardinality": "batch"},
    },
    "workflow.snapshot.restore": {
        "entity": "system_config",
        "facets": {"actor": "admin", "action": "update", "actions": ["update"]},
        "scope": {"level": "single_record", "cardinality": "single"},
    },
    "workflow.site.inspect": {
        "entity": "web_site",
        "facets": {"actor": "admin", "action": "read", "actions": ["read"], "channel": "web"},
        "scope": {"level": "site", "cardinality": "single"},
    },
    "workflow.site.local_preview": {
        "entity": "web_site",
        "facets": {"actor": "admin", "action": "read", "actions": ["read"], "channel": "web"},
        "scope": {"level": "local", "cardinality": "single"},
    },
    "workflow.site.preview": {
        "entity": "web_site",
        "facets": {"actor": "admin", "action": "read", "actions": ["read"], "channel": "web"},
        "scope": {"level": "site", "cardinality": "single"},
    },
    "workflow.site.public_update": {
        "entity": "web_site",
        "facets": {"actor": "admin", "action": "update", "actions": ["update"], "channel": "web"},
        "scope": {"level": "site", "cardinality": "single"},
    },
    "workflow.site.custom_module_save": {
        "entity": "web_site",
        "facets": {"actor": "admin", "action": "update", "actions": ["create", "update"], "channel": "web"},
        "scope": {"level": "site", "cardinality": "single"},
    },
    "workflow.site.compose_apply": {
        "entity": "web_site",
        "facets": {"actor": "admin", "action": "update", "actions": ["create", "update", "sort", "status", "delete"], "channel": "web"},
        "scope": {"level": "site", "cardinality": "batch"},
    },
    "workflow.approval_group.add_members": {
        "entity": "approval_group",
        "facets": {"actor": "admin", "action": "update", "actions": ["update", "create"]},
        "scope": {"level": "group_member_delta", "cardinality": "batch", "replacesWholeSet": False},
    },
    "workflow.approval_group.remove_members": {
        "entity": "approval_group",
        "facets": {"actor": "admin", "action": "update", "actions": ["update", "delete"]},
        "scope": {"level": "group_member_delta", "cardinality": "batch", "replacesWholeSet": False},
    },
    "workflow.approval_group.create": {
        "entity": "approval_group",
        "facets": {"actor": "admin", "action": "create", "actions": ["create"]},
        "scope": {"level": "whole_group", "cardinality": "single"},
    },
    "workflow.admin.grant_branches": {
        "entity": "assoc_admin",
        "facets": {"actor": "admin", "action": "update", "actions": ["create", "update"]},
        "scope": {"level": "branch", "cardinality": "batch"},
    },
    "workflow.admin.revoke_branches": {
        "entity": "assoc_admin",
        "facets": {"actor": "admin", "action": "update", "actions": ["update", "delete"]},
        "scope": {"level": "branch", "cardinality": "batch"},
    },
    "workflow.admin.revoke_all": {
        "entity": "assoc_admin",
        "facets": {"actor": "admin", "action": "delete", "actions": ["delete", "update"]},
        "scope": {"level": "all_branches", "cardinality": "single"},
    },
    "workflow.company_admin.transfer": {
        "entity": "company_admin",
        "facets": {"actor": "admin", "action": "update", "actions": ["update"]},
        "scope": {"level": "single_record", "cardinality": "single"},
    },
    "workflow.field.remove_from_business_form": {
        "entity": "form_field",
        "facets": {"actor": "admin", "action": "delete", "actions": ["delete"]},
        "scope": {"level": "business_form", "cardinality": "single", "cascade": False},
    },
    "workflow.field.remove_apply_field": {
        "entity": "apply_field",
        "facets": {"actor": "admin", "action": "delete", "actions": ["delete"]},
        "scope": {"level": "apply_config", "cardinality": "single", "cascade": False},
    },
    "workflow.field.delete_from_source_pool": {
        "entity": "source_pool_field",
        "facets": {"actor": "admin", "action": "delete", "actions": ["delete"]},
        "scope": {"level": "global_cascade", "cardinality": "single", "cascade": True},
        "sideEffects": ["cascade_delete"],
    },
    "workflow.carousel.publish": {
        "entity": "miniapp_carousel",
        "entities": ["miniapp_carousel", "web_carousel"],
        "facets": {"actor": "admin", "action": "create", "actions": ["create", "update"], "channels": ["miniapp", "web"]},
        "scope": {"level": "channel", "cardinality": "single"},
    },
    "workflow.carousel.set_status": {
        "entity": "miniapp_carousel",
        "facets": {"actor": "admin", "action": "status", "actions": ["status", "update"], "channels": ["miniapp", "web"]},
        "scope": {"level": "channel", "cardinality": "single"},
    },
    "workflow.carousel.delete": {
        "entity": "miniapp_carousel",
        "facets": {"actor": "admin", "action": "delete", "actions": ["delete"], "channels": ["miniapp", "web"]},
        "scope": {"level": "channel", "cardinality": "single"},
    },
    "workflow.offline_pay.confirm": {
        "entity": "invoice_order",
        "facets": {"actor": "admin", "action": "audit", "actions": ["audit", "update"]},
        "scope": {"level": "record", "cardinality": "single"},
    },
    "workflow.offline_pay.reject_for_edit": {
        "entity": "invoice_order",
        "facets": {"actor": "admin", "action": "audit", "actions": ["audit", "update"]},
        "scope": {"level": "record", "cardinality": "single"},
        "sideEffects": ["external_notify"],
    },
    "workflow.offline_pay.terminate": {
        "entity": "invoice_order",
        "facets": {"actor": "admin", "action": "audit", "actions": ["audit", "update"]},
        "scope": {"level": "record", "cardinality": "single"},
    },
}

# C4, C13: structured machine-usable disambiguation specifications baked into catalog.json.
# Runtime catalog.mjs uses preferWhen / excludeWhen / conflictsWith directly for deterministic candidate
# ranking & exclusion. requiredParams is NEVER hand-authored here — it is derived strictly from each
# operation's verified backend contract / workflow signature at build time (optional keyParams are
# strictly asserted against the verified contract parameter list).
# C1, C4, C5, C13
PROCESS_WORKFLOWS = []
for name, domain, entity, actions, title, aliases, stages in [
    ("offer.import", "member", "member_offer", ["create", "update"], "从 Excel、CSV 或名单批量导入任职，按手机号匹配个人与会籍，补关联已有任职，回查并导出新增个人名单", ["导入任职名单", "批量新增任职", "任职批量关联会籍", "Excel导入任职", "导入专委会任职名单"], "extract|check|report|reconcile|verify"),
    ("cert.update_images", "cert", "member_cert", ["update"], "按证书编号批量更新证书图片、证书内证件照或关联个人免冠寸照，核对原答案并回查", ["批量更新证书图片", "按证书编号换照片", "批量替换证书图片", "按证书编号批量更新个人免冠寸照"], "extract|report|reconcile|verify"),
    ("declaration.project", "declare", "declaration", ["create", "update"], "按 Word 申报书创建项目申报，配置分页、重复页、子表、字段及模板绑定并回查", ["根据Word创建项目申报", "申报书模板绑定", "搭建项目申报", "创建申报项目并配置模板"], "inspect|preflight|repair-tips|normalize-package|verify-export|verify"),
    ("declaration.test", "declare", "declaration", ["create", "submit"], "申请人 MMS 按实时申报表生成虚构测试答卷、保存草稿或正式提交并核验答案", ["申报测试答卷", "提交虚构测试答卷", "MMS测试申报"], "inspect|scaffold|reconcile|verify"),
    ("declaration.export", "declare", "declaration", ["export"], "按项目、答卷和模板编号生成并下载申报表 Word，核验导出文字", ["导出申报表Word并核验", "导出既有答卷申报书", "下载申报书并验收"], ""),
]:
    is_mms = name == "declaration.test"
    service = "mms" if is_mms else "admin"
    oid = "workflow." + name
    selector = "userId?: string, memberId?: string, offerId?: string, companyId?: string, level?: string" if is_mms else "branchId?: string, adminId?: string"
    roster = name in ("offer.import", "cert.update_images")
    extra = ", rosterPath?: string, sheet?: string, headerRow?: number" if roster else ", recordId?: string" if is_mms else ", spec?: object, repair?: object, retryUploadAuthorization?: boolean" if name == "declaration.project" else ""
    sig = "(p: { stage?: " + "|".join(json.dumps(v) for v in ("help|preview|apply|resume|status|"+stages).strip("|").split("|")) + ", shId?: string, chamber?: string, " + selector + ", plan?: object, inputFile?: string, runId?: string, submit?: boolean" + extra + " })"
    entry = dict(kind="workflow", pathKind="static", id=oid, service=service, method="WORKFLOW", encoding="json",
                 path="workflow://"+name.replace(".", "/"), domain=domain, effect="irreversible", verified=True,
                 summary=title, sig=sig, keywords=aliases, descriptionReviewed=True,
                 tips="stage=help 查看计划格式。先 preview，apply 或 resume 传原 runId 和 submit:true。结果未知先核对原任务。")
    meta = dict(entity=entity, facets=dict(actor=service, action=actions[0], actions=actions),
                scope=dict(level="association", cardinality="batch" if roster else "single"))
    if not roster:
        meta["sideEffects"] = ["file_upload"]
    WORKFLOW_METADATA[oid] = meta
    PROCESS_WORKFLOWS.append({**entry, **meta})


DISTINGUISH_SPECS = {
    "chamber_admin.updateAdmin": {
        "summary": "仅用于协会后台管理员（总会/分会权限与撤销）；更换单位/企业管理员请用 user.manage.changeCompanyAdmin。",
        "preferWhen": [r"(?:协会|商会|学会|本会|总会|分会|后台|系统).{0,4}(?:管理员|管理账号|权限)", r"撤销.{0,8}管理员"],
        "excludeWhen": [r"(?:单位|企业|公司|机构).{0,4}(?:管理员|负责人|后台号)"],
        "conflictsWith": ["user.manage.changeCompanyAdmin"],
        "keyParams": ["userId", "isAdmin", "identityList"],
        "alternatives": [{"op": "user.manage.changeCompanyAdmin", "when": "更换单位/企业管理员"}],
    },
    "user.manage.changeCompanyAdmin": {
        "summary": "仅用于更换单位/企业管理员（不支持单独取消）；管理协会后台管理员请用 chamber_admin.updateAdmin。",
        "preferWhen": [r"(?:单位|企业|公司|机构).{0,6}(?:管理员|负责人|后台号)"],
        "excludeWhen": [r"(?:协会|商会|学会|本会|总会|分会).{0,4}管理员"],
        "conflictsWith": ["chamber_admin.updateAdmin"],
        "alternatives": [{"op": "chamber_admin.updateAdmin", "when": "管理协会后台管理员"}],
    },
    "form.delete": {
        "summary": "按字段 ID 删除：传源字段池 formId 会全局级联删除全协会引用，仅删单个业务表单请传业务表单 ID 或改用 workflow.field.remove_from_business_form。",
        "preferWhen": [r"删除.*字段|移除.*字段|删字段"],
        "excludeWhen": [r"取消勾选", r"(?:专家申请|任职申请).*字段", r"(?:去掉|取消|关闭|移除|解除).{0,16}(?:必填|选填|可见|可编辑|可导出)"],
        "conflictsWith": ["form.deleteByFieldName", "form.deleteApplyField"],
        "alternatives": [
            {"op": "workflow.field.remove_from_business_form", "when": "仅从单个业务表单移除字段"},
            {"op": "form.deleteByFieldName", "when": "按字段名取消勾选业务表单字段"},
            {"op": "form.deleteApplyField", "when": "移除专家申请或任职申请字段"},
            {"op": "form.isRequired", "when": "修改或取消字段必填属性"},
        ],
    },
    "form.deleteByFieldName": {
        "summary": "仅用于业务表单按字段名取消勾选（严禁传源字段池 formId）；删除源池请确认全局影响后走 form.delete。",
        "preferWhen": [r"取消勾选"],
        "excludeWhen": [r"源字段池|字段池.*删除", r"(?:去掉|取消|关闭|移除|解除).{0,16}(?:必填|选填|可见|可编辑|可导出)"],
        "conflictsWith": ["form.delete", "workflow.field.delete_from_source_pool"],
        "alternatives": [{"op": "form.delete", "when": "按字段 ID 删除"}],
    },
    "form.deleteApplyField": {
        "summary": "仅用于专家申请或任职申请字段配置，不删源字段池；常规表单与源池删除请用 form.delete。",
        "preferWhen": [r"(?:专家申请|任职申请|专家入库).*字段"],
        "excludeWhen": [r"字段池|个人会员表单|单位会员表单|活动报名", r"(?:去掉|取消|关闭|移除|解除).{0,16}(?:必填|选填|可见|可编辑|可导出)"],
        "conflictsWith": ["form.delete"],
        "alternatives": [{"op": "form.delete", "when": "常规表单或源字段池删除"}],
    },
    "infoApp.homeSlide.add": {
        "summary": "投放小程序首页（slideType=0 且必传 articleId）、小程序活动（2）或官网普通轮播（1）；同步文章到官网视图轮播模块请用 infoApp.web.addArticleToViewCarousel。",
        "preferWhen": [r"(?:小程序|首屏|焦点图|工作台).{0,6}轮播", r"slideType"],
        "excludeWhen": [r"官网.*(?:视图|轮播区|大轮播|轮播模块)|视图轮播", r"撤下|下线|停用|删除|隐藏|先藏|暂不展示|暂停展示"],
        "conflictsWith": ["infoApp.web.addArticleToViewCarousel", "infoApp.homeSlide.online", "infoApp.homeSlide._id_.delete"],
        "keyParams": ["slideType", "articleId"],
        "alternatives": [
            {"op": "infoApp.web.addArticleToViewCarousel", "when": "同步文章到官网视图轮播模块"},
            {"op": "infoApp.homeSlide.online", "when": "上下线或隐藏已有轮播图"},
        ],
    },
    "infoApp.web.addArticleToViewCarousel": {
        "summary": "同步文章到官网首页视图轮播模块；投放到小程序首页轮播请用 infoApp.homeSlide.add（slideType=0）。",
        "preferWhen": [r"(?:官网|网站|网页).{0,8}(?:轮播|视图轮播)|视图轮播"],
        "excludeWhen": [r"小程序.{0,6}(?:首页|首屏|活动)?轮播"],
        "conflictsWith": ["infoApp.homeSlide.add"],
        "alternatives": [{"op": "infoApp.homeSlide.add", "when": "投放小程序首页轮播（slideType=0）"}],
    },
    "infoApp.homeSlide.online": {
        "summary": "切换轮播图上下线展示状态（0=下线撤回/隐藏，1=上线）；永久删除记录才用 infoApp.homeSlide._id_.delete。",
        "preferWhen": [r"(?:撤下|下线|上线|上架|隐藏|先藏|恢复展示|取消展示|暂不展示|暂停展示).*轮播|轮播.*(?:撤下|下线|上线|上架|隐藏|先藏|取消展示|暂不展示|暂停展示)"],
        "excludeWhen": [r"永久删除|彻底删除"],
        "conflictsWith": ["infoApp.homeSlide._id_.delete", "infoApp.homeSlide.add"],
        "alternatives": [{"op": "infoApp.homeSlide._id_.delete", "when": "永久删除轮播图记录"}],
    },
    "infoApp.homeSlide._id_.delete": {
        "summary": "永久删除轮播图记录；若仅需暂时撤下或隐藏展示请改用 infoApp.homeSlide.online（publishStatus=0）。",
        "preferWhen": [r"(?:永久|彻底)?删除.*轮播"],
        "excludeWhen": [r"撤下|下线|隐藏|先藏|保留记录|记录保留|暂不展示|暂停展示"],
        "conflictsWith": ["infoApp.homeSlide.online"],
        "alternatives": [{"op": "infoApp.homeSlide.online", "when": "下线隐藏轮播展示并保留记录"}],
    },
    "signUp.updateFeeOnline": {
        "summary": "下线或上线活动报名收费票种（活动票种无删除接口）；切勿改用 fee.deleteFee（协会服务费用项）或 signUp.deleteBillingRatio（分账比例）。",
        "preferWhen": [r"(?:活动|年会|会议|报名).{0,10}(?:票种|早鸟票|门票|收费档位|收费项|报名费)", r"早鸟票|票种"],
        "excludeWhen": [r"分账|抽成|分成|协会服务费"],
        "conflictsWith": ["fee.deleteFee", "signUp.deleteBillingRatio"],
        "alternatives": [
            {"op": "fee.deleteFee", "when": "删除协会服务费用项"},
            {"op": "signUp.deleteBillingRatio", "when": "删除活动报名分账比例"},
        ],
    },
    "fee.deleteFee": {
        "summary": "删除协会服务费用项，不是活动报名收费票种（票种下线用 signUp.updateFeeOnline）。",
        "preferWhen": [r"协会服务费|服务费用项"],
        "excludeWhen": [r"活动|报名|票种|早鸟票|分账|抽成"],
        "conflictsWith": ["signUp.updateFeeOnline", "signUp.deleteBillingRatio"],
        "alternatives": [{"op": "signUp.updateFeeOnline", "when": "下线活动报名收费票种"}],
    },
    "signUp.deleteBillingRatio": {
        "summary": "删除活动报名费用的分账比例配置，不是下线报名票种（signUp.updateFeeOnline）。",
        "preferWhen": [r"分账|抽成|分成"],
        "excludeWhen": [r"早鸟票|票种|协会服务费"],
        "conflictsWith": ["signUp.updateFeeOnline", "fee.deleteFee"],
        "alternatives": [{"op": "signUp.updateFeeOnline", "when": "下线活动报名收费票种"}],
    },
    "declaration.removeExpertToRecord": {
        "summary": "移除单条申报记录已分配的评审专家；删除整个专家评审工作组才是 declaration.expert.deleteGroup。",
        "preferWhen": [r"(?:申报|项目).{0,16}(?:专家|评委|老师)|已分配.{0,6}专家|来评"],
        "excludeWhen": [r"(?:删除|删掉|移除)(?:整个)?(?:专家)?(?:评审)?工作组"],
        "conflictsWith": ["declaration.expert.deleteGroup"],
        "alternatives": [{"op": "declaration.expert.deleteGroup", "when": "删除整个专家评审工作组"}],
    },
    "declaration.expert.deleteGroup": {
        "summary": "删除整个专家评审工作组；仅从单条申报记录移除已分配专家请用 declaration.removeExpertToRecord。",
        "preferWhen": [r"(?:删除|删掉|移除).{0,6}(?:专家)?(?:评审)?工作组"],
        "excludeWhen": [r"申报记录|这份.*申报|已分配.{0,6}专家|不需要.{0,6}来评|撤掉.{0,6}专家"],
        "conflictsWith": ["declaration.removeExpertToRecord"],
        "alternatives": [{"op": "declaration.removeExpertToRecord", "when": "仅从申报记录移除某位评审专家"}],
    },
    "declaration.declarationReview": {
        "summary": "后台提交项目申报评审结果与意见；发通知提醒专家用 declaration.noticeExpertComment，导出统计用 declaration.expert.expertStatExport，申请人提交申报用 mms.declaration.commit。",
        "preferWhen": [r"(?:提交|录入|给出).{0,8}(?:评审|审核).{0,6}(?:意见|结果|结论)|通过或淘汰"],
        "excludeWhen": [r"通知|提醒|催办|导出|下载|申请人提交|结束评审"],
        "conflictsWith": ["declaration.noticeExpertComment", "declaration.expert.expertStatExport", "declaration.expert.finishExpertComment", "mms.declaration.commit"],
        "alternatives": [
            {"op": "declaration.noticeExpertComment", "when": "通知提醒专家评审"},
            {"op": "declaration.expert.expertStatExport", "when": "导出专家评审统计"},
        ],
    },
    "declaration.noticeExpertComment": {
        "summary": "向专家发送评审提醒通知，不提交评审意见（提交意见用 declaration.declarationReview）。",
        "preferWhen": [r"(?:通知|提醒|催办).{0,8}专家"],
        "excludeWhen": [r"(?:提交|录入).{0,8}(?:评审|审核).{0,6}(?:意见|结果|结论)"],
        "conflictsWith": ["declaration.declarationReview"],
        "alternatives": [{"op": "declaration.declarationReview", "when": "提交评审意见或结果"}],
    },
    "declaration.expert.expertStatExport": {
        "summary": "异步导出专家评审统计表，不提交评审意见（提交意见用 declaration.declarationReview）。",
        "preferWhen": [r"导出.{0,10}专家.{0,8}统计"],
        "excludeWhen": [r"提交.{0,8}(?:评审|专家).{0,6}(?:意见|结果)"],
        "conflictsWith": ["declaration.declarationReview"],
        "alternatives": [{"op": "declaration.declarationReview", "when": "提交评审意见"}],
    },
    "declaration.expert.getRoundsByRecordId": {
        "summary": "按申报记录 ID 查询各轮次已分配的评审专家名单（从 groupUsers 取专家）；绝不可调用 finishExpertComment（会结束评审并推进流程）。",
        "preferWhen": [r"(?:哪几位|哪些|分了|交给|安排了|已分配).{0,8}专家", r"评审轮次"],
        "excludeWhen": [r"结束评审|移除.*专家|删除.*专家|导出"],
        "conflictsWith": ["declaration.expert.finishExpertComment", "declaration.expertCommentExport"],
        "alternatives": [{"op": "declaration.expert.getDeclareRecordsForAssign", "when": "分页查看哪些申报已分配工作组"}],
    },
    "declaration.expert.finishExpertComment": {
        "summary": "写操作：结束专家评审并流转审批流程；仅查看申报记录分配了哪些专家或评审是否结束请用只读接口 declaration.expert.getRoundsByRecordId。",
        "preferWhen": [r"结束.{0,6}专家评审|完成.{0,6}专家评审|流转.{0,6}审批"],
        "excludeWhen": [r"哪几位|哪些|分了|交给|查|看|导出|结束(?:了)?没|到底.*没"],
        "conflictsWith": ["declaration.expert.getRoundsByRecordId", "declaration.declarationReview"],
        "alternatives": [{"op": "declaration.expert.getRoundsByRecordId", "when": "查询已分配的评审专家与评审进度"}],
    },
    "declaration.expert.getDeclareRecordsForAssign": {
        "summary": "查询项目申报记录及其专家评审工作组分配情况；系统审批流程用户组请查 process.userGroupList / process.groupDetail。",
        "preferWhen": [r"(?:查|看|哪些|哪几|已分配|分页).{0,10}申报.{0,12}(?:工作组|评审小组|评审组)", r"已分配工作组", r"评审组分配情况"],
        "excludeWhen": [r"审批组|初审组|流程用户组", r"为.*分配|指派"],
        "conflictsWith": ["process.userGroupList", "process.groupDetail"],
        "alternatives": [{"op": "process.userGroupList", "when": "查询系统审批流程用户组"}],
    },
    "process.saveGroupUser": {
        "summary": "整组保存系统审批流程用户组（遗漏原组员会移除，优先用 workflow.approval_group.add_members/remove_members）；项目申报专家工作组在 declaration.expert.*。",
        "preferWhen": [r"(?:审批|流程|初审|复审|终审)组"],
        "excludeWhen": [r"申报.*评审组|专家评审组|专家工作组"],
        "conflictsWith": ["declaration.expert.deleteGroup"],
        "keyParams": ["groupId", "users"],
        "alternatives": [
            {"op": "workflow.approval_group.add_members", "when": "增量添加审批组成员"},
            {"op": "workflow.approval_group.remove_members", "when": "增量移除审批组成员"},
        ],
    },
    "process.userGroupList": {
        "summary": "查询系统审批流程用户组列表；项目申报评审工作组分配请查 declaration.expert.getDeclareRecordsForAssign。",
        "preferWhen": [r"(?:审批|流程)(?:用户)?组(?:列表|有哪些)"],
        "excludeWhen": [r"申报.*(?:工作组|评审小组|评审组)"],
        "conflictsWith": ["declaration.expert.getDeclareRecordsForAssign"],
        "alternatives": [{"op": "declaration.expert.getDeclareRecordsForAssign", "when": "查询申报记录的评审工作组分配"}],
    },
    "user.batchTransferMember": {
        "summary": "调整指定会员的分会归属或修改其现有任职；新增任职用 memberOffer.quickAddOffer，修改全协会职务定义才是 job._id_.update。",
        "preferWhen": [r"(?:转到|转去|转入|调到|换到|转分会|换分会).{0,8}(?:分会|分支|专委会)", r"改.{0,6}会员.{0,6}(?:头衔|职务|任职|等级)"],
        "excludeWhen": [r"职务定义|等级定义|全协会.*等级|新增.*任职"],
        "conflictsWith": ["job._id_.update", "memberOffer.quickAddOffer"],
        "keyParams": ["memberIds", "offerIds"],
        "alternatives": [
            {"op": "job._id_.update", "when": "修改全协会职务/等级定义"},
            {"op": "memberOffer.quickAddOffer", "when": "新增一条会员任职记录"},
        ],
    },
    "job._id_.update": {
        "summary": "修改全协会通用的会员等级/职务定义（影响该等级所有会员）；修改单个会员的职务或分会归属请用 user.batchTransferMember。",
        "preferWhen": [r"(?:等级|职务)定义|修改.*(?:会员等级|职务)名称"],
        "excludeWhen": [r"某位会员|这个会员|转到|转去|转分会|换分会"],
        "conflictsWith": ["user.batchTransferMember"],
        "alternatives": [{"op": "user.batchTransferMember", "when": "调整单个会员职务或分会归属"}],
    },
    "memberOffer.quickAddOffer": {
        "summary": "为会员快捷新增一条任职记录；修改现有任职或转分会请用 user.batchTransferMember。",
        "preferWhen": [r"(?:新增|添加|补录).*任职"],
        "excludeWhen": [r"转分会|转到.*分会|转去.*分会"],
        "conflictsWith": ["user.batchTransferMember"],
        "alternatives": [{"op": "user.batchTransferMember", "when": "修改现有任职或转分会"}],
    },
    "cert.deleteMemberCert": {
        "summary": "删除单条已作废（state=2）的会员持证记录；批量删用 cert.deleteMemberCerts，删证书模板用 cert.deleteCert，清证书图片用 cert.batchDeleteMemberCertImg。",
        "preferWhen": [r"(?:已作废|作废).{0,8}(?:持证|证|证书)|持证记录"],
        "excludeWhen": [r"证书模板|证书图片|批量"],
        "conflictsWith": ["cert.deleteCert", "cert.batchDeleteMemberCertImg", "cert.deleteMemberCerts"],
        "alternatives": [
            {"op": "cert.deleteCert", "when": "删除证书模板定义"},
            {"op": "cert.batchDeleteMemberCertImg", "when": "批量清除证书图片"},
        ],
    },
    "cert.deleteCert": {
        "summary": "删除证书模板定义，不是删除单个会员持证记录（cert.deleteMemberCert）。",
        "preferWhen": [r"证书模板"],
        "excludeWhen": [r"持证记录|已作废.*证|这位会员.*证|证书图片"],
        "conflictsWith": ["cert.deleteMemberCert", "cert.batchDeleteMemberCertImg"],
        "alternatives": [{"op": "cert.deleteMemberCert", "when": "删除单条已作废会员持证记录"}],
    },
    "cert.batchDeleteMemberCertImg": {
        "summary": "批量清除会员证书图片文件，不删除证书模板或持证记录。",
        "preferWhen": [r"证书图片|证书底图"],
        "excludeWhen": [r"证书模板|持证记录"],
        "conflictsWith": ["cert.deleteCert", "cert.deleteMemberCert"],
        "alternatives": [{"op": "cert.deleteMemberCert", "when": "删除持证记录"}],
    },
    "workflow.cert.update_images": {
        "summary": "仅用于按证书编号批量更新证书图片、证书内证件照或证书关联个人免冠寸照；修改单个专家资料字段请用 expert.updateSingleFieldAns，清除证书图片请用 cert.batchDeleteMemberCertImg。",
        "preferWhen": [r"证书.{0,8}(?:图片|照片|证件照|寸照)", r"证书编号.{0,12}(?:更新|替换|换)", r"(?:批量|按证书编号).{0,8}(?:证书图片|证件照|免冠寸照)"],
        "excludeWhen": [r"(?:单个|这个|该|某位|这位)?专家(?:的)?(?:证件照|照片|头像|寸照)(?!.*证书)"],
        "conflictsWith": ["expert.updateSingleFieldAns", "cert.batchDeleteMemberCertImg"],
        "alternatives": [
            {"op": "expert.updateSingleFieldAns", "when": "修改单个专家资料字段（含证件照）"},
            {"op": "cert.batchDeleteMemberCertImg", "when": "批量清除证书图片"},
        ],
    },
    "cert.issueMemberCert": {
        "summary": "单条颁发待颁发（state=0）会员证书；批量颁发请用 cert.batchIssueMemberCert。",
        "preferWhen": [r"(?:颁发|签发|发证)(?!.*批量)"],
        "excludeWhen": [r"批量"],
        "conflictsWith": ["cert.batchIssueMemberCert"],
        "alternatives": [{"op": "cert.batchIssueMemberCert", "when": "批量颁发多条证书"}],
    },
    "cert.batchIssueMemberCert": {
        "summary": "批量颁发多条待颁发（state=0）会员证书；单条颁发请用 cert.issueMemberCert。",
        "preferWhen": [r"批量.*(?:颁发|签发|发证)"],
        "excludeWhen": [r"单条|一张"],
        "conflictsWith": ["cert.issueMemberCert"],
        "alternatives": [{"op": "cert.issueMemberCert", "when": "单条颁发证书"}],
    },
    "infoApp.category.delete": {
        "summary": "删除文章/新闻栏目分类，不是删除单篇文章（infoApp.article._id_.delete）。",
        "preferWhen": [r"(?:文章|新闻|官网)?(?:栏目|分类)"],
        "excludeWhen": [r"某篇文章|单篇文章|这篇.*文章"],
        "conflictsWith": ["infoApp.article._id_.delete"],
        "alternatives": [{"op": "infoApp.article._id_.delete", "when": "删除单篇文章"}],
    },
    "infoApp.article._id_.delete": {
        "summary": "删除单篇文章，不是删除文章栏目（infoApp.category.delete）。",
        "preferWhen": [r"(?:删除|删掉).*文章"],
        "excludeWhen": [r"栏目|分类|评论|批量"],
        "conflictsWith": ["infoApp.category.delete", "comment.delete"],
        "alternatives": [{"op": "infoApp.category.delete", "when": "删除文章栏目"}],
    },
    "infoApp.category.move": {
        "summary": "调整文章栏目或商会指南排序（传 categoryId 与 sortOrder，不要传文章 ID）。",
        "preferWhen": [r"(?:商会指南|栏目|分类).{0,10}(?:排序|顺序|挪|上移|下移|往前|往后)"],
        "excludeWhen": [r"表单字段|官网模块"],
        "conflictsWith": ["form.move", "infoApp.web.move"],
        "alternatives": [{"op": "form.move", "when": "表单字段排序"}],
    },
    "activity._id_.delete": {
        "summary": "删除整个活动，不是移除活动报名人员（activity_user.delete）或删除评论（comment.delete）。",
        "preferWhen": [r"(?:删除|删掉)(?:整个|这个|该|一场)?活动(?=$|[，。！])"],
        "excludeWhen": [r"报名人员|参会者|评论|票种|早鸟票|分账|自主报名|关闭报名"],
        "conflictsWith": ["activity_user.delete", "comment.delete", "signUp.updateSignInfo"],
        "alternatives": [
            {"op": "activity_user.delete", "when": "移除单个活动报名人员"},
            {"op": "signUp.updateSignInfo", "when": "关闭活动自主报名"},
        ],
    },
    "activity_user.delete": {
        "summary": "移除单条活动报名人员记录（批量用 activity_user.batchDelete），不删除活动本身。",
        "preferWhen": [r"(?:报名人员|参会者|报名记录)"],
        "excludeWhen": [r"删除整个活动|批量"],
        "conflictsWith": ["activity._id_.delete", "activity_user.batchDelete"],
        "alternatives": [{"op": "activity_user.batchDelete", "when": "批量移除报名人员"}],
    },
    "comment.delete": {
        "summary": "删除单条活动/相册/文章评论，不删除活动或文章本身。",
        "preferWhen": [r"评论"],
        "excludeWhen": [r"删除整个活动|删除文章"],
        "conflictsWith": ["activity._id_.delete", "infoApp.article._id_.delete"],
        "alternatives": [],
    },
    "activity.online": {
        "summary": "将整个活动上线或下线；仅关闭/调整自主报名开关或报名截止时间请用 signUp.updateSignInfo。",
        "preferWhen": [r"(?:整个)?活动(?:上线|下线|上架|下架)"],
        "excludeWhen": [r"自主报名|自己报名|报名开关|报名通道|截止报名"],
        "conflictsWith": ["signUp.updateSignInfo"],
        "keyParams": ["publishStatus"],
        "alternatives": [{"op": "signUp.updateSignInfo", "when": "关闭或调整活动自主报名"}],
    },
    "signUp.updateSignInfo": {
        "summary": "调整活动自主报名开关、报名截止时间或报名配置，不直接下线整个活动或修改照片墙时段。",
        "preferWhen": [r"自主报名|自己报名|线上报名|报名(?:开关|通道|入口|截止)|提前结束.*报名|停止.*报名|关(?:闭|掉).*报名"],
        "excludeWhen": [r"下线整个活动|删除整个活动|照片墙"],
        "conflictsWith": ["activity.online", "activity._id_.delete", "activity.live.updatePhotoTime"],
        "keyParams": ["id"],
        "alternatives": [{"op": "activity.online", "when": "下线整个活动"}],
    },
    "activity.live.updatePhotoTime": {
        "summary": "设置活动照片墙筛选时段和直播图片；关闭活动线上报名或自主报名开关请用 signUp.updateSignInfo。",
        "preferWhen": [r"照片墙|直播图片|筛选时段"],
        "excludeWhen": [r"报名入口|自主报名|自己报名|线上报名|停止报名|关闭报名"],
        "conflictsWith": ["signUp.updateSignInfo"],
        "alternatives": [{"op": "signUp.updateSignInfo", "when": "关闭或调整活动报名配置"}],
    },
    "pay_notify.updateOfflinePay": {
        "summary": "审核单笔对公转账/线下支付（payStatus=1 确认到账、-4 驳回修改、-3 终止；也可使用单义工作流 workflow.offline_pay.confirm / reject_for_edit / terminate，批量审核用 pay_notify.batchAuditOfflinePay）。",
        "preferWhen": [r"(?:确认|核准|通过|审核).{0,12}(?:线下|对公).{0,8}(?:到账|支付|汇款|转账|缴费)", r"(?:单笔|一条|这笔).{0,10}(?:线下|对公)"],
        "excludeWhen": [r"驳回(?!的)|拒绝|未到账|没收到钱|批量"],
        "conflictsWith": ["pay_notify.reject", "pay_notify.batchAuditOfflinePay"],
        "alternatives": [
            {"op": "workflow.offline_pay.confirm", "when": "确认单笔线下支付已到账（固定 payStatus=1）"},
            {"op": "workflow.offline_pay.reject_for_edit", "when": "驳回线下支付要求修改（固定 payStatus=-4）"},
            {"op": "workflow.offline_pay.terminate", "when": "终止线下支付订单（固定 payStatus=-3）"},
            {"op": "pay_notify.reject", "when": "驳回未到账线下支付订单并通知付款人"},
            {"op": "pay_notify.batchAuditOfflinePay", "when": "批量复核多笔线下支付"},
        ],
    },
    "pay_notify.reject": {
        "summary": "驳回未到账的单笔线下支付订单并通知付款人。",
        "preferWhen": [r"(?:驳回(?!的)|拒绝|打回|未到账).{0,10}(?:线下|对公|支付|订单)"],
        "excludeWhen": [r"已到账|已支付|确认.*到账|核准|审核通过|批量"],
        "conflictsWith": ["pay_notify.updateOfflinePay", "pay_notify.batchAuditOfflinePay", "workflow.offline_pay.confirm"],
        "alternatives": [
            {"op": "workflow.offline_pay.confirm", "when": "确认单笔线下支付已到账"},
            {"op": "pay_notify.batchAuditOfflinePay", "when": "批量驳回多笔对公转账（payStatus=-4）"},
        ],
    },
    "pay_notify.batchAuditOfflinePay": {
        "summary": "批量复核多笔对公转账或现场支付记录（支持 payStatus=1 批量确认到账、-4 批量驳回修改、-3 批量终止）。",
        "preferWhen": [r"批量.{0,8}(?:审核|复核|核准|确认|驳回|打回|终止).{0,10}(?:线下|对公|支付|转账|订单)?"],
        "excludeWhen": [r"这笔|一条|单笔"],
        "conflictsWith": ["pay_notify.updateOfflinePay", "pay_notify.reject", "workflow.offline_pay.confirm", "workflow.offline_pay.reject_for_edit", "workflow.offline_pay.terminate"],
        "alternatives": [{"op": "pay_notify.updateOfflinePay", "when": "审核单笔线下支付"}],
    },
    "workflow.offline_pay.confirm": {
        "summary": "单义确认单笔对公转账或线下支付已到账已支付（固定 payStatus=1）。",
        "preferWhen": [r"(?:确认|核准|设为|标为|标记为).{0,10}(?:已到账|到账|已支付|已付款|已收款)|(?:单笔|这笔).{0,8}(?:对公|线下).{0,10}(?:已支付|已到账|确认到账|审核通过)"],
        "excludeWhen": [r"驳回(?!的)|拒绝|打回|退回|终止|未到账|没收到钱|未收到|重新上传|补传|批量"],
        "conflictsWith": ["workflow.offline_pay.reject_for_edit", "workflow.offline_pay.terminate", "pay_notify.reject"],
        "alternatives": [
            {"op": "workflow.offline_pay.reject_for_edit", "when": "驳回修改（payStatus=-4）"},
            {"op": "workflow.offline_pay.terminate", "when": "终止订单（payStatus=-3）"},
        ],
    },
    "workflow.offline_pay.reject_for_edit": {
        "summary": "单义驳回打回单笔对公转账或线下支付，要求对方重新上传凭证（固定 payStatus=-4）。",
        "preferWhen": [r"(?:驳回(?!的)|打回|退回修改|退回重填|没收到钱|未收到.{0,8}重新上传|重新上传凭证|重传凭证).{0,12}(?:线下|对公|支付|转账|订单)?"],
        "excludeWhen": [r"已到账|已支付|确认.*到账|核准|审核通过|终止|批量"],
        "conflictsWith": ["workflow.offline_pay.confirm", "workflow.offline_pay.terminate"],
        "alternatives": [
            {"op": "workflow.offline_pay.confirm", "when": "确认已到账（payStatus=1）"},
            {"op": "pay_notify.batchAuditOfflinePay", "when": "批量驳回多笔对公转账（payStatus=-4）"},
        ],
    },
    "workflow.offline_pay.terminate": {
        "summary": "单义终止关闭单笔对公转账或线下支付订单（固定 payStatus=-3）。",
        "preferWhen": [r"终止.{0,10}(?:线下|对公|支付|转账|订单)"],
        "excludeWhen": [r"已到账|已支付|确认.*到账|核准|审核通过|驳回|打回|没收到钱|重新上传|批量"],
        "conflictsWith": ["workflow.offline_pay.confirm", "workflow.offline_pay.reject_for_edit"],
        "alternatives": [{"op": "workflow.offline_pay.confirm", "when": "确认已到账（payStatus=1）"}],
    },
    "expertExtract.saveAndExtract": {
        "summary": "保存专家抽签事项或沿用上次抽签记录继续抽签；标记专家抽签回避请用 expertExtract.markAvoided。",
        "preferWhen": [r"(?:继续|接着|沿用|再).{0,12}(?:抽签|抽取|抽一轮)|执行专家(?:抽签|抽取)"],
        "excludeWhen": [r"回避|标记回避|取消回避|清空抽签"],
        "conflictsWith": ["expertExtract.markAvoided", "expertExtract.updateStatus"],
        "alternatives": [{"op": "expertExtract.markAvoided", "when": "标记或取消专家抽签回避"}],
    },
    "expertExtract.markAvoided": {
        "summary": "标记或取消专家抽签回避；执行或继续专家抽签请用 expertExtract.saveAndExtract。",
        "preferWhen": [r"回避"],
        "excludeWhen": [r"(?:继续|接着|沿用|再).{0,12}(?:抽签|抽取|抽一轮)"],
        "conflictsWith": ["expertExtract.saveAndExtract"],
        "alternatives": [{"op": "expertExtract.saveAndExtract", "when": "保存并继续执行专家抽签"}],
    },
    "user.memberList": {
        "summary": "查询在册会员名单（行内 id 为 memberId，真实人员编号看 userId）；查待选接任人员优先用 user.findMemberUsers(type=0) 或 user.manage.getPersonList。",
        "preferWhen": [r"会员名单|在册会员|会员列表"],
        "excludeWhen": [],
        "conflictsWith": [],
        "alternatives": [{"op": "user.findMemberUsers", "when": "搜索单位管理员接任人员（type=0）"}],
    },
    "user.findMemberUsers": {
        "summary": "按 type 搜索成员/人员（type=0 查个人人员返回 userId，type=2 查单位不可当人员用）。",
        "preferWhen": [r"接任人员|搜索人员"],
        "excludeWhen": [],
        "conflictsWith": [],
        "alternatives": [{"op": "user.manage.getPersonList", "when": "分页查个人列表"}],
    },
    "questionnaire.scoreConfig": {
        "summary": "查询问卷题目分值配置（后端未匹配）；切勿改用协会积分设置（point.*）。",
        "preferWhen": [r"(?:问卷)?题目.*(?:分值|计分)"],
        "excludeWhen": [r"协会积分|会员积分"],
        "conflictsWith": [],
        "alternatives": [],
    },
    "questionnaire.updateScoreConfig": {
        "summary": "修改问卷题目分值配置（后端未匹配）；切勿改用协会积分设置（point.*）。",
        "preferWhen": [r"(?:修改|设置).*(?:问卷)?题目.*(?:分值|计分)"],
        "excludeWhen": [r"协会积分|会员积分"],
        "conflictsWith": [],
        "alternatives": [],
    },
    "pay_notify.orderList": {
        "summary": "按开票状态或支付条件查询订单列表；查询发票操作流水请用 pay_notify.invoice.operateLogList。",
        "preferWhen": [r"订单列表|开票订单|未开票订单|已开票"],
        "excludeWhen": [r"操作流水|操作日志|红冲.*日志|开具.*流水"],
        "conflictsWith": ["pay_notify.invoice.operateLogList"],
        "alternatives": [{"op": "pay_notify.invoice.operateLogList", "when": "查询发票操作日志/流水"}],
    },
    "pay_notify.invoice.operateLogList": {
        "summary": "查询发票开具与作废操作流水；按状态筛选订单列表请用 pay_notify.orderList。",
        "preferWhen": [r"发票.*(?:流水|日志|红冲|开具记录|操作记录)"],
        "excludeWhen": [r"订单列表|按开票状态"],
        "conflictsWith": ["pay_notify.orderList"],
        "alternatives": [{"op": "pay_notify.orderList", "when": "按开票状态查订单列表"}],
    },
    "examination.importUser": {
        "summary": "导入在线考试报名人员（写入数据）；导出报名人员请用 examination.exportUsers。",
        "preferWhen": [r"导入.*考试"],
        "excludeWhen": [r"导出.*考试"],
        "conflictsWith": ["examination.exportUsers"],
        "alternatives": [{"op": "examination.exportUsers", "when": "导出考试报名人员"}],
    },
    "import_exl.import": {
        "summary": "批量导入会员名单（写入数据）；核查导入结果请用 user.memberList 或 workflow.member.reconcile，不要重复导入。",
        "preferWhen": [r"(?:批量)?导入.*会员(?!.*(?:结果|成功|核对|比对))"],
        "excludeWhen": [r"导入.*(?:结果|成功|失败)|核对|比对|对账|差异"],
        "conflictsWith": ["workflow.member.reconcile"],
        "alternatives": [{"op": "workflow.member.reconcile", "when": "用本地表格比对在册会员名单差异"}],
    },
    "expert.save": {
        "summary": "新增或修改整页专家资料（需组装 formPages）；仅修改专家单个字段答案（如手机号）请用 expert.updateSingleFieldAns。",
        "preferWhen": [r"(?:新增|新录|录入|建档|保存).*专家"],
        "excludeWhen": [r"(?:只改|单独改|改一下).{0,8}(?:手机号|电话|邮箱|职称|单个字段)"],
        "conflictsWith": ["expert.updateSingleFieldAns"],
        "alternatives": [{"op": "expert.updateSingleFieldAns", "when": "仅修改专家单个字段（如手机号/邮箱）"}],
    },
    "expert.updateSingleFieldAns": {
        "summary": "仅修改专家单个字段答案（如手机号/职称/邮箱）；新增专家或改整页资料请用 expert.save。",
        "preferWhen": [r"专家.{0,10}(?:手机号|电话|邮箱|职称|单个字段|字段答案)"],
        "excludeWhen": [r"新增专家|新录.*专家|入库建档"],
        "conflictsWith": ["expert.save"],
        "alternatives": [{"op": "expert.save", "when": "新增专家或修改整页资料"}],
    },
    "activity_user.exportCompanySignStat": {
        "summary": "导出按单位/企业汇总的活动报名人数统计表（Excel）；仅在线查看统计不导出请用 activity_user.companySignStat。",
        "preferWhen": [r"(?:导出|导成|下载).{0,14}(?:excel|表|汇总表|统计表)"],
        "excludeWhen": [],
        "conflictsWith": ["activity_user.companySignStat"],
        "alternatives": [{"op": "activity_user.companySignStat", "when": "仅查询各单位报名人数统计"}],
    },
    "activity_user.companySignStat": {
        "summary": "在线查询各单位/企业活动报名人数统计；需要导出 Excel 表格请用 activity_user.exportCompanySignStat。",
        "preferWhen": [r"(?:查|看|统计).{0,10}(?:单位|企业).{0,8}报名"],
        "excludeWhen": [r"导出|导成|下载.*(?:excel|表)"],
        "conflictsWith": ["activity_user.exportCompanySignStat"],
        "alternatives": [{"op": "activity_user.exportCompanySignStat", "when": "导出 Excel 汇总表"}],
    },
    "workflow.admin.grant_branches": {
        "summary": "增量授予或更新协会后台管理员分支权限（保留原有分支）；撤销部分分会用 workflow.admin.revoke_branches，彻底撤销用 workflow.admin.revoke_all。",
        "preferWhen": [r"(?:设为|设成|设置为|授予|新增|添加|分配).{0,10}(?:总会|分会|协会).{0,6}管理员"],
        "excludeWhen": [r"撤销|取消|移除|解除|收回"],
        "conflictsWith": ["workflow.admin.revoke_branches", "workflow.admin.revoke_all"],
        "keyParams": ["userHandle", "grants"],
        "alternatives": [{"op": "workflow.admin.revoke_branches", "when": "移除指定分会权限"}],
    },
    "workflow.admin.revoke_branches": {
        "summary": "仅移除协会后台管理员指定分会身份并保留其余权限；授予权限用 workflow.admin.grant_branches，彻底撤销全部身份用 workflow.admin.revoke_all。",
        "preferWhen": [r"(?:只|仅)?(?:撤销|取消|移除|解除).{0,10}(?:分会|分支).{0,6}管理员"],
        "excludeWhen": [r"设为|设成|设置为|授予|新增|添加"],
        "conflictsWith": ["workflow.admin.grant_branches", "workflow.admin.revoke_all"],
        "keyParams": ["adminHandle", "removeBranchIds"],
        "alternatives": [{"op": "workflow.admin.grant_branches", "when": "授予或新增管理员分会权限"}],
    },
    "workflow.admin.revoke_all": {
        "summary": "彻底撤销协会后台管理员全部身份（isAdmin=0）；仅移除部分分会请用 workflow.admin.revoke_branches，授予权限请用 workflow.admin.grant_branches。",
        "preferWhen": [r"(?:彻底|全部)?(?:撤销|取消|收回).{0,10}协会.{0,6}管理员"],
        "excludeWhen": [r"设为|设成|设置为|授予|新增|添加|保留"],
        "conflictsWith": ["workflow.admin.grant_branches", "workflow.admin.revoke_branches"],
        "keyParams": ["adminHandle"],
        "alternatives": [{"op": "workflow.admin.revoke_branches", "when": "仅移除部分分会并保留总会"}],
    },
    "workflow.approval_group.add_members": {
        "summary": "增量向审批组添加成员（自动保留全部原组员，并校验个人组/单位组句柄类型）；移除成员用 workflow.approval_group.remove_members。",
        "preferWhen": [r"(?:加进|加入|添加|拉进|移入).{0,8}(?:审批|流程|初审|复审|终审)组"],
        "excludeWhen": [r"移除|移出|踢出|删掉|删除"],
        "conflictsWith": ["workflow.approval_group.remove_members"],
        "keyParams": ["groupHandle", "userHandles"],
        "alternatives": [{"op": "workflow.approval_group.remove_members", "when": "从审批组移除成员"}],
    },
    "workflow.approval_group.remove_members": {
        "summary": "增量从审批组移除成员（默认禁止清空全部成员，并校验个人组/单位组句柄类型）；添加成员用 workflow.approval_group.add_members。",
        "preferWhen": [r"(?:移除|移出|踢出|删掉|删除).{0,10}(?:审批|流程|初审|复审|终审)组|(?:审批|流程|初审|复审|终审)组.{0,12}(?:移除|移出|踢出)"],
        "excludeWhen": [r"加进|加入|添加|拉进|移入|新建"],
        "conflictsWith": ["workflow.approval_group.add_members"],
        "keyParams": ["groupHandle", "removeUserHandles"],
        "alternatives": [{"op": "workflow.approval_group.add_members", "when": "向审批组新增成员"}],
    },
}

# C1, C4: concise domain-standard colloquial aliases (short canonical phrases ONLY — never copy eval sentences here).
COLLOQUIAL_ALIASES = {
    "user.manage.changeCompanyAdmin": ["换单位管理员", "企业后台号换人", "企业负责人换人", "指定公司管理员", "单位管理员换人"],
    "chamber_admin.updateAdmin": ["协会后台权限", "撤销协会管理员", "分会管理员权限", "管理账号权限"],
    "process.saveGroupUser": ["审批组加人", "审批组删人", "调整审批组成员", "初审组人员维护", "流程用户组人员维护"],
    "process.groupDetail": ["审批组成员名单", "流程组详情", "初审组成员"],
    "signUp.updateFeeOnline": ["下线报名票种", "停用报名收费项", "关闭早鸟票", "活动收费档位上下线"],
    "signUp.deleteBillingRatio": ["报名抽成比例", "报名费分账比例", "报名分账设置"],
    "signUp.updateSignInfo": ["关闭活动自主报名", "活动报名开关", "截止活动报名", "停止自主报名"],
    "activity.online": ["下线整个活动", "上架发布活动", "活动上下线"],
    "infoApp.homeSlide.add": ["小程序首屏轮播", "小程序首页焦点图", "投放小程序轮播"],
    "infoApp.homeSlide.online": ["撤下小程序首屏轮播", "下线小程序焦点图", "小程序轮播上下线"],
    "infoApp.web.addArticleToViewCarousel": ["官网首页轮播区", "官网视图轮播", "同步官网轮播"],
    "addrelease": ["新增编辑首页轮播", "首页轮播保存"],
    "cert.auditList": ["待批领证申请", "待审核领证申请", "领证审批队列"],
    "cert.searchMemberCerts": ["待颁发证书名单", "未发电子证书", "已作废持证记录"],
    "cert.issueMemberCert": ["签发单张电子证书", "颁发单个会员证书"],
    "cert.batchIssueMemberCert": ["批量签发电子证书", "批量颁证"],
    "cert.deleteMemberCert": ["清理作废持证记录", "删除单条作废证书"],
    "activity_user.exportCompanySignStat": ["按企业导出报名汇总", "导出单位参会统计表", "下载企业报名Excel"],
    "activity_user.companySignStat": ["按企业统计报名人数", "各单位参会人数统计"],
    "activity_user.number": ["活动报名总人数", "活动签到总人数"],
    "activity_user.check_list": ["活动已签到名单", "参会签到人员清单"],
    "user.batchTransferMember": ["调整会员头衔", "修改会员分会归属", "会员转分会", "会员换分会"],
    "memberShip.list": ["会员历年会费记录", "会员缴费次数明细", "会费缴费清单"],
    "memberShip.getRecordByMemberId": ["单个会员历史缴费记录"],
    "memberShip.add": ["补录会员年费", "手工补登会费"],
    "sms.record_list": ["短信发送记录", "短信内容与状态", "验证码发送流水"],
    "declaration.declarationReview": ["提交申报评审意见", "录入评审通过淘汰", "提交专家评审结论"],
    "declaration.removeExpertToRecord": ["撤掉申报已分配评审专家", "移除申报记录评审专家"],
    "declaration.expert.getRoundsByRecordId": ["申报记录已分配专家", "申报交给哪些专家评", "申报评审轮次专家"],
    "declaration.expert.getDeclareRecordsForAssign": ["申报记录评审工作组分配", "已安排评审小组的申报"],
    "declaration.expertCommentExport": ["导出项目专家评审评语", "下载专家评审记录"],
    "expert.save": ["新录专家入库", "专家资料建档", "保存编辑专家信息"],
    "expert.updateSingleFieldAns": ["单独修改专家手机号", "更新专家单项资料"],
    "expertExtract.saveAndExtract": ["继续上次专家抽签", "续抽专家"],
    "infoApp.category.move": ["调整商会指南顺序", "栏目上下挪位", "移动栏目排序"],
    "form.answerStat": ["问卷选项占比统计", "问卷每题作答分布"],
    "pay_notify.updateOfflinePay": ["审核对公转账", "核准线下汇款"],
    "pay_notify.batchAuditOfflinePay": ["批量复核对公转账", "批量审核线下支付"],
    "pay_notify.orderList": ["按开票状态查订单", "已开票未开票订单"],
    "pay_notify.invoice.operateLogList": ["发票开具红冲流水", "发票操作日志"],
    "user_apply_config.getAnswerDetail": ["入会申请填报详情", "查看入会申请表内容"],
    "infoApp.article.list_2": ["已发布文章清单", "协会新闻动态列表"],
    "workflow.site.inspect": ["盘点官网栏目模块", "查看官网当前配置导航"],
    "workflow.site.local_preview": ["官网页头Logo本地预览", "本地预览官网配色布局"],
    "workflow.snapshot.restore": ["还原改坏的配置", "按快照回滚操作"],
    "workflow.member.stats": ["统计在册会员总数", "按等级统计会员人数"],
    "workflow.member.reconcile": ["本地表格核对在册会员", "比对名单找差异"],
}


def reclassify_domain(op):
    if op.get("kind") == "workflow":
        if op["id"].startswith("workflow.approval_group."):
            return "approval"
        return op["domain"]
    prefix = op["id"].split(".")[0]
    if prefix in DOMAIN_REASSIGN_BY_PREFIX:
        return DOMAIN_REASSIGN_BY_PREFIX[prefix]
    return op["domain"]


def infer_entity(op, ev):
    op_id = op.get("id", "")
    if op_id == "super.chamber.getWxCode":
        return "miniapp_page"
    if op_id in WORKFLOW_METADATA:
        return WORKFLOW_METADATA[op_id]["entity"]

    path = (op.get("path") or "").lower()
    vpaths = " ".join((v.get("path") or "").lower() for v in (op.get("frontendRequest", {}).get("pathVariants") or []))
    summary = op.get("summary") or ""
    low = f"{op_id} {path} {vpaths}".lower()

    if op_id in ("user.manage.changeCompanyAdmin", "workflow.company_admin.transfer"):
        return "company_admin"
    if op_id.startswith(("chamber_admin.", "adminRole.", "workflow.admin.", "role.", "roleResource.", "permission.", "admin.")):
        return "assoc_admin"
    if op_id in ("form.deleteApplyField", "workflow.field.remove_apply_field"):
        return "apply_field"
    if op_id in ("workflow.field.delete_from_source_pool",) or op_id.startswith("super.field."):
        return "source_pool_field"
    if op_id.startswith(("form.", "workflow.field.", "mms.form.", "member_field.", "dynamicFieldShow.", "fieldSearch.")) or op_id == "chamberConfig.formConfig":
        if op_id == "form.answerStat":
            return "questionnaire"
        return "form_field"
    if op_id.startswith(("workflow.approval_group.",)) or op_id in (
        "process.saveGroupUser", "process.groupDetail", "process.userGroupList", "process.groupUsers",
    ) or ("group" in low and op_id.startswith("process.")):
        return "approval_group"
    if op_id.startswith(("process.", "mms.process.")):
        return "approval_process"
    if op_id in ("infoApp.web.addArticleToViewCarousel", "infoApp.web.viewCarouselSyncEligible"):
        return "web_carousel"
    if op_id in ("addrelease",) or op_id.startswith(("infoApp.homeSlide.", "workflow.carousel.", "banner.")) or "/homeslide/" in low:
        return "miniapp_carousel"
    if op_id.startswith(("infoApp.web.", "infoApp.infoQuery.", "workflow.site.", "super.website.", "workflow.ssl.")):
        return "web_site"
    if op_id.startswith(("infoApp.category.", "infoApp.chamber_guide.")):
        return "category"
    if op_id.startswith(("infoApp.article.", "infoApp.wxMaterial.", "infoApp.wechatNews.", "infoApp.newsTemplate.", "infoApp.headline.", "workflow.article.", "workflow.wechat.")):
        return "article"
    if op_id.startswith("comment."):
        return "comment"
    if op_id.startswith("job."):
        return "member_level"
    if op_id.startswith("memberOffer."):
        return "member_offer"
    if op_id.startswith("memberShip."):
        return "member_fee"
    if op_id.startswith("fee."):
        return "assoc_service_fee"
    if op_id.startswith(("apply_user.", "user_apply_config.", "apply.")):
        return "member_apply"
    if op_id.startswith(("memberDepartApplyType.", "memberDepart", "departUser.")):
        return "member_depart"
    if op_id.startswith("memberFollow."):
        return "member_follow"
    if op_id.startswith(("user.manage.getCompany", "companyShow.", "company.")):
        return "company"
    if op_id.startswith(("user.manage.getPerson", "user.findMemberUsers", "user.getMemberUsers", "mms.my.")):
        return "person"
    if op_id.startswith(("user.", "member.", "memberNo.", "import_exl.", "workflow.member.", "member_guide.", "memberSupplement.", "changeApply.", "modifyLog.")):
        return "member"
    if op_id.startswith(("chamber_branch.", "organization.", "chamberSession.", "committeeActivityTopic.", "chamber_audit.", "secretariatDept.", "worksCommission.")):
        return "branch"
    if op_id in ("signUp.feeList", "signUp.updateFeeOnline") or (op_id.startswith("signUp.") and "fee" in low and "billing" not in low):
        return "activity_signup_fee"
    if op_id.startswith("signUp.") and ("billing" in low or "分账" in summary):
        return "activity_billing_ratio"
    if op_id.startswith(("activityVote.", "activity.live.vote", "vote.")):
        return "activity_vote"
    if op_id.startswith(("activity_user.", "signUp.")):
        return "activity_signup"
    if op_id.startswith(("activity.", "activity_prize.", "activity_prize_red.", "activityLive.", "activityTag.", "activitySettingTemplate.", "activity_donate.", "activity_checkImg.", "activity_reply.", "committeeActivity.", "prize_user.", "tencentMeeting.")):
        return "activity"
    if op_id.startswith("declaration.expert.") or (op_id.startswith("declaration.") and ("expert" in low or "专家" in summary)):
        return "declaration_expert"
    if op_id.startswith(("declaration.", "mms.declaration.")):
        return "declaration"
    if op_id.startswith(("expert.", "expertApply.", "expertExtract.", "expertApplyType.", "classification.")):
        return "expert"
    if op_id.startswith(("certAudit.", "noRule.", "cert-auto-node.")) or op_id in ("cert.certList", "cert.deleteCert") or (op_id.startswith("cert.") and ("模板" in summary or "level" in low)):
        return "cert_template"
    if op_id.startswith(("cert.", "inner-admin.cert.")):
        return "member_cert"
    if op_id.startswith("questionnaire."):
        return "questionnaire"
    if op_id.startswith(("pay_notify.", "invoiceAgency.", "eleInvoice.", "mallBook.", "pay.", "paySetting.", "voucher.")):
        return "invoice_order"
    if op_id.startswith(("training.", "continueEducation.", "onlineClassroom.", "classHour.")):
        return "training"
    if op_id.startswith(("examination.", "skillExam.", "knowledgeRace.", "dailyAnswer.", "examPaper.")):
        return "exam"
    if op_id.startswith(("practitioner.", "practitionerType.", "actorType.", "practitionerEvaluation.")):
        return "practitioner"
    if op_id.startswith(("sms.", "message.", "receiptMessage.", "task.")):
        return "sms_message"
    if op_id.startswith(("album.", "album_photo.")):
        return "album"
    if op_id.startswith(("periodical.", "periodicalList.")):
        return "journal"
    if op_id.startswith(("document.", "file.", "specialFile.", "officialLetter.", "mms.cos.")):
        return "document"
    if op_id.startswith("point."):
        return "point"
    if op_id.startswith(("exhibition.", "banquet.", "stage.", "meetingSeat.")):
        return "exhibition_banquet"
    if op_id.startswith(("supplyDemand.", "adminBenefit.", "product.", "adSpace.", "productLib.", "supplyTag.")):
        return "commerce"
    if op_id.startswith(("forum.", "honesty.", "election.", "partyMember.", "companyParty.")):
        return "community"
    return "system_config"


def infer_scope(op, ev=None):
    op_id = op.get("id", "")
    if op_id in WORKFLOW_METADATA:
        return dict(WORKFLOW_METADATA[op_id]["scope"])

    summary = op.get("summary") or ""
    path = op.get("path") or ""
    effect = op.get("effect") or "unknown"
    entity = (ev or {}).get("entity") or infer_entity(op, ev or {})
    combined = f"{summary} {op_id} {path}"
    scope_text = re.sub(r"(?:导入|导出)模板", "", combined)
    is_batch = bool(re.search(r"批量|batch|导入|导出|群发|全量|多条|全部", scope_text, re.I))
    is_agg = bool(effect == "read" and re.search(r"统计|概览|总数|占比|汇总|分布|stat|count|overview|number|percentage", combined, re.I))

    if op_id == "form.delete":
        return {
            "level": "global_cascade",
            "cardinality": "single",
            "cascade": True,
            "note": "传源字段池 formId 会级联逻辑删除全协会直接引用；传业务表单 formId 仅删本表单行",
        }
    if op_id.startswith("super.field."):
        return {"level": "global_cascade", "cardinality": "single", "cascade": True}
    if op_id in ("job.delete", "job._id_.update", "cert.deleteCert"):
        return {"level": "global_cascade", "cardinality": "single", "cascade": True}
    if op_id in ("form.deleteByFieldName", "form.isRequired", "form.onShow", "form.editable", "form.canExport", "form.move"):
        return {"level": "business_form", "cardinality": "single", "cascade": False}
    if op_id in ("form.deleteApplyField", "expertApply.getExpertApplyFields", "memberOffer.getApplyFields"):
        return {"level": "apply_config", "cardinality": "single", "cascade": False}
    if op_id == "process.saveGroupUser":
        return {"level": "whole_group", "cardinality": "whole_set", "replacesWholeSet": True}
    if op_id == "declaration.expert.deleteGroup":
        return {"level": "whole_group", "cardinality": "whole_set"}
    if op_id in ("declaration.removeExpertToRecord", "declaration.addExpertToRecord"):
        return {"level": "group_member_delta", "cardinality": "single"}
    if op_id == "chamber_admin.updateAdmin":
        return {
            "level": "branch_or_all",
            "cardinality": "single",
            "note": "isAdmin=0 撤销全协会及所有分会管理员身份；isAdmin>=1 按 identityList 更新指定分支",
        }
    if op_id in ("infoApp.web.saveNavBars", "cert.classificationFields.post", "fieldSearch.save"):
        return {"level": "site" if entity == "web_site" else "association", "cardinality": "whole_set", "replacesWholeSet": True}
    if entity in ("miniapp_carousel", "web_carousel"):
        return {"level": "channel", "cardinality": "batch" if is_batch else "single"}
    if entity == "web_site":
        return {"level": "site", "cardinality": "batch" if is_batch else "single"}
    if entity == "branch":
        return {"level": "branch", "cardinality": "batch" if is_batch else "single"}
    if op_id.startswith(("chamber.", "chamberConfig.", "backup.", "import_exl.", "stat.", "dashboard.")):
        return {"level": "association", "cardinality": "aggregate" if is_agg else ("batch" if is_batch else "single")}
    if is_agg:
        return {"level": "association", "cardinality": "aggregate"}
    return {"level": "batch" if is_batch else "single_record", "cardinality": "batch" if is_batch else "single"}


def _summary_overlap(a, b):
    sa = set(re.findall(r"[\u4e00-\u9fa5]{2}|[a-z0-9]{2,}", (a or "").lower()))
    sb = set(re.findall(r"[\u4e00-\u9fa5]{2}|[a-z0-9]{2,}", (b or "").lower()))
    if not sa or not sb:
        return 0.0
    return len(sa & sb) / max(len(sa), len(sb))


def mark_duplicates(entries, evidence, norm_wire_key):
    """Identify true secondary duplicate aliases pointing to the exact same wire endpoint (never hiding verified or semantically distinct entries)."""
    groups = defaultdict(list)
    for op in entries:
        if op.get("kind") != "endpoint" or op.get("supersededBy") or op.get("authOnly"):
            continue
        p = op.get("path") or ""
        if not p or not p.startswith("/"):
            continue
        svc = op.get("executionService") or op.get("service") or "admin"
        method, wpath = norm_wire_key(op["method"], p)
        canonical_svc = "admin" if svc == "inner-admin" else svc
        groups[(canonical_svc, method, wpath, op.get("encoding") or "")].append(op)

    duplicates = {}
    for _, members in groups.items():
        if len(members) < 2:
            continue

        def rank(op):
            oid = op["id"]
            ev = evidence.get(oid, {})
            is_inner = 1 if op.get("service") == "inner-admin" else 0
            is_disc_only = 1 if op.get("discoveryOnly") else 0
            not_verified = 0 if op.get("verified") else 1
            has_num_suffix = 1 if re.search(r"_\d+$", oid) else 0
            no_menus = 0 if ev.get("menus") else 1
            return (is_inner, is_disc_only, not_verified, has_num_suffix, no_menus, len(oid), oid)

        ordered = sorted(members, key=rank)
        primary = ordered[0]
        p_sum = (primary.get("summary") or "").strip()
        p_kw = [k for k in (primary.get("keywords") or []) if k]
        for clone in ordered[1:]:
            if clone.get("verified") and not primary.get("verified"):
                continue
            c_sum = (clone.get("summary") or "").strip()
            same_meaning = c_sum == p_sum or _summary_overlap(c_sum, p_sum) >= 0.72
            if not same_meaning:
                continue
            c_kw = [k for k in (clone.get("keywords") or []) if k]
            # Preserve polymorphic mode-split entries whose curated keywords are completely disjoint (e.g. activityLive type=1/2/3).
            if c_kw and p_kw and not (set(c_kw) & set(p_kw)) and _summary_overlap(" ".join(c_kw), " ".join(p_kw)) < 0.25:
                continue
            if clone.get("effect") == primary.get("effect") or clone.get("service") == "inner-admin":
                duplicates[clone["id"]] = primary["id"]
    return duplicates


def _parse_workflow_sig_params(sig):
    # Extract top-level parameter names and required (non-optional) names from "(p: { a: ..., b?: ... }) => ..."
    m = re.match(r"^\(\s*p\s*:\s*\{(.*)\}\s*\)", str(sig or "").strip())
    if not m:
        return [], []
    body = m.group(1)
    # Strip nested {...} / <...> blocks so only top-level param keys remain.
    depth_curly = depth_angle = 0
    buf = []
    for ch in body:
        if ch == "{":
            depth_curly += 1
        elif ch == "}":
            depth_curly = max(0, depth_curly - 1)
        elif ch == "<":
            depth_angle += 1
        elif ch == ">":
            depth_angle = max(0, depth_angle - 1)
        elif depth_curly == 0 and depth_angle == 0:
            buf.append(ch)
    top = "".join(buf)
    all_params, req_params = [], []
    for part in top.split(","):
        pm = re.match(r"^\s*([A-Za-z_]\w*)(\?)?\s*:", part)
        if not pm:
            continue
        pname, opt = pm.group(1), bool(pm.group(2))
        all_params.append(pname)
        if not opt:
            req_params.append(pname)
    return all_params, req_params


# C13: single source of truth — requiredParams holds ONLY unconditionally required contract/sig params;
# conditional or branch-specific key parameters stay strictly separate in optionalKeyParams.
def derive_contract_params(op_entry, ev, key_params=None):
    oid = op_entry["id"]
    key_params = list(key_params or [])
    if op_entry.get("kind") == "workflow":
        all_wf, req_wf = _parse_workflow_sig_params(op_entry.get("sig"))
        valid_wf = set(all_wf)
        for kp in key_params:
            if kp not in valid_wf:
                raise ValueError(f"C13 violation: workflow {oid} distinguish keyParam '{kp}' not in sig params {sorted(valid_wf)}")
        req_set = set(req_wf)
        opt_keys = [kp for kp in dict.fromkeys(key_params) if kp not in req_set]
        return list(dict.fromkeys(req_wf)), opt_keys
    ev = ev or {}
    path_vars = [v for v in re.findall(r"\{(\w+)\}", op_entry.get("path") or "") if v != "shId"]
    ev_params = [p for p in (ev.get("params") or []) if p != "shId"]
    ev_req = [p for p in (ev.get("required") or []) if p != "shId"]
    if not ev_params and not ev_req and not path_vars:
        if key_params:
            raise ValueError(f"C13 violation: unverified endpoint {oid} must not declare keyParams={key_params}")
        return [], [p for p in (ev.get("passed") or []) if p != "shId"]
    valid_contract = set(ev_params) | set(ev_req) | set(path_vars)
    for kp in key_params:
        if kp not in valid_contract:
            raise ValueError(f"C13 violation: endpoint {oid} distinguish keyParam '{kp}' not in verified contract {sorted(valid_contract)}")
    req_list = list(dict.fromkeys([*ev_req, *path_vars]))
    req_set = set(req_list)
    opt_keys = [kp for kp in dict.fromkeys(key_params) if kp not in req_set]
    return req_list, opt_keys


def enrich_catalog(entries, evidence, norm_wire_key, all_op_pages=None):
    # 1. Reclassify misfiled & mega-domain entries deterministically.
    for op in entries:
        op["domain"] = reclassify_domain(op)

    by_id = {op["id"]: op for op in entries}

    # C1, C4, C13: validate every structured distinguish target exists and forbids hand-authored requiredParams.
    for src_id, spec in DISTINGUISH_SPECS.items():
        if src_id not in by_id:
            raise ValueError(f"DISTINGUISH_SPECS source op missing: {src_id}")
        if "requiredParams" in spec:
            raise ValueError(f"C13 violation: DISTINGUISH_SPECS[{src_id}] must not hand-author requiredParams; derive from verified contract")
        for cid in spec.get("conflictsWith") or []:
            if cid not in by_id:
                raise ValueError(f"DISTINGUISH_SPECS[{src_id}] conflictsWith missing: {cid}")
        for alt in spec.get("alternatives") or []:
            if alt["op"] not in by_id:
                raise ValueError(f"DISTINGUISH_SPECS[{src_id}] alternative missing: {alt['op']}")

    # 2. Mark redundant _2/_3 and inner-admin duplicate aliases without removing IDs, merging any clone keywords onto canonical entry.
    duplicates = mark_duplicates(entries, evidence, norm_wire_key)
    inherited_aliases = defaultdict(list)
    for clone_id, prim_id in duplicates.items():
        for kw in by_id[clone_id].get("keywords") or []:
            if kw and kw not in (by_id[prim_id].get("keywords") or []):
                inherited_aliases[prim_id].append(kw)

    # 3. Enrich every workflow and endpoint operation with canonical entity, facets, scope, menus backfill, aliases, and structured distinguish rules.
    entity_counts = Counter()
    for op in entries:
        oid = op["id"]
        if op.get("kind") != "endpoint":
            wf_meta = WORKFLOW_METADATA.get(oid)
            if not wf_meta:
                raise ValueError(f"Workflow missing WORKFLOW_METADATA: {oid}")
            ent = wf_meta["entity"]
            op["entity"] = ent
            if wf_meta.get("entities"):
                op["entities"] = list(wf_meta["entities"])
            op["facets"] = dict(wf_meta["facets"])
            op["scope"] = dict(wf_meta["scope"])
            if wf_meta.get("sideEffects"):
                op["sideEffects"] = list(wf_meta["sideEffects"])
            if oid in DISTINGUISH_SPECS:
                spec = DISTINGUISH_SPECS[oid]
                req_p, opt_p = derive_contract_params(op, None, spec.get("keyParams"))
                op["distinguishFrom"] = spec["summary"]
                op["distinguish"] = {
                    "preferWhen": list(spec.get("preferWhen") or []),
                    "excludeWhen": list(spec.get("excludeWhen") or []),
                    "conflictsWith": list(spec.get("conflictsWith") or []),
                    "requiredParams": req_p,
                    **({"optionalKeyParams": opt_p} if opt_p else {}),
                    "alternatives": [dict(a) for a in (spec.get("alternatives") or [])],
                }
            entity_counts[ent] += 1
            if oid in COLLOQUIAL_ALIASES:
                op["keywords"] = list(dict.fromkeys([*(op.get("keywords") or []), *COLLOQUIAL_ALIASES[oid]]))
            continue

        ev = evidence.setdefault(oid, {})
        ent = infer_entity(op, ev)
        ev["entity"] = ent
        # C4: form field configuration endpoints legitimately operate on both business forms and source field pools.
        if oid in (
            "form.save", "form.isRequired", "form.onShow", "form.editable",
            "form.canExport", "form.move", "chamberConfig.formConfig", "form.pageWithAnswer",
        ):
            ev["entities"] = ["form_field", "source_pool_field"]
        entity_counts[ent] += 1
        ev["scope"] = infer_scope(op, ev)
        if oid in duplicates:
            ev["duplicateOf"] = duplicates[oid]
        if oid in DISTINGUISH_SPECS:
            spec = DISTINGUISH_SPECS[oid]
            req_p, opt_p = derive_contract_params(op, ev, spec.get("keyParams"))
            ev["distinguishFrom"] = spec["summary"]
            ev["distinguish"] = {
                "preferWhen": list(spec.get("preferWhen") or []),
                "excludeWhen": list(spec.get("excludeWhen") or []),
                "conflictsWith": list(spec.get("conflictsWith") or []),
                "requiredParams": req_p,
                **({"optionalKeyParams": opt_p} if opt_p else {}),
                "alternatives": [dict(a) for a in (spec.get("alternatives") or [])],
            }
        merged_aliases = list(dict.fromkeys([*(COLLOQUIAL_ALIASES.get(oid) or []), *inherited_aliases.get(oid, [])]))
        if merged_aliases:
            ev["aliases"] = merged_aliases
        # Backfill missing console menus from audited frontendUsage.pages when available.
        if not ev.get("menus") and ev.get("frontendUsage", {}).get("pages"):
            backfilled = []
            for p in ev["frontendUsage"]["pages"]:
                trail = "/".join(p.get("menu") or [])
                if trail and trail not in backfilled:
                    backfilled.append(trail)
            if backfilled:
                ev["menus"] = backfilled[:6]

    # 4. Build complete console menu/page tree index (canonical non-duplicate operations per page, splitting read / write / unknown honestly).
    pages_raw = defaultdict(list)
    for op in entries:
        oid = op["id"]
        if op.get("kind") != "endpoint" or op.get("supersededBy") or op.get("authOnly"):
            continue
        ev = evidence.get(oid, {})
        if ev.get("duplicateOf"):
            continue
        menus = list(dict.fromkeys([*((all_op_pages or {}).get(oid) or []), *(ev.get("menus") or [])]))
        for menu in menus:
            if menu:
                pages_raw[menu].append(oid)

    pages = {}
    for menu in sorted(pages_raw.keys()):
        ops = list(dict.fromkeys(pages_raw[menu]))
        read_n = sum(1 for oid in ops if by_id[oid].get("effect") == "read")
        unknown_n = sum(1 for oid in ops if by_id[oid].get("effect") == "unknown")
        write_n = sum(1 for oid in ops if by_id[oid].get("effect") not in ("read", "unknown"))
        pages[menu] = {"ops": ops, "read": read_n, "write": write_n, "unknown": unknown_n}

    return {
        "pages": pages,
        "entities": {k: ENTITY_LABELS.get(k, k) for k in sorted(entity_counts.keys())},
        "stats": {
            "pages": len(pages),
            "entities": len(entity_counts),
            "duplicatesTagged": len(duplicates),
            "distinguishCards": sum(1 for ev in evidence.values() if ev.get("distinguish")),
            "aliasEntries": sum(1 for ev in evidence.values() if ev.get("aliases")),
        },
    }
