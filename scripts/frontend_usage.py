import json
import re
from collections import defaultdict, Counter


# C13: reviewed UI entry points in the console snapshot. Line numbers refer to live bindings, not API imports.
ENTRIES = {
    "roleResource.resources": ("adminRole.vue", 60, "getList", "进入管理角色页后并行读取资源和角色。"),
    "roleResource.roleList": ("adminRole.vue", 60, "getList", "管理角色页创建时读取。账号编辑页中的同名方法未被触发。"),
    "roleResource.roleResources": ("adminRole.vue", 72, "getRoleResource", "资源和角色均加载成功后查询授权关系。"),
    "chamber_admin._id_.detail": ("adminChange.vue", 98, "getDetail", "旧账号编辑页带 id 打开时读取。未找到从当前管理员列表跳入的入口。"),
    "chamber_admin.add": ("adminChange.vue", 60, "save", "旧账号编辑页不带 id 时保存。当前列表改为页内操作。"),
    "chamber_admin.update": ("adminChange.vue", 60, "save", "旧账号编辑页带 id 时保存。当前列表改为页内操作。"),
    "cert.updatePlate": ("certList.vue", 84, "setDefaultCertTemp", "从系统证书模板打开底板，切换默认底板时调用。"),
    "file.manage.list": ("fileList.vue", 148, "getList", "进入重要文件页或切换分页时查询。"),
    "file.manage.create": ("fileList.vue", 9, "update()", "添加文件后保存，无 id 时选择创建。"),
    "file.manage.update": ("fileList.vue", 35, "update(scope.row)", "编辑文件后保存，有 id 时选择更新。"),
    "file.manage.delete": ("fileList.vue", 37, "del(", "点击文件行删除并确认。"),
    "changeApply.audit": ("auditMemberChange.vue", 92, "auditClick", "待审变更行的下拉命令触发。未找到直接跳入该页的导航。"),
    "infoApp.article.auditList": ("articleAudit.vue", 131, "getList", "进入文章审核页时查询。未找到直接跳入该页的导航。"),
    "infoApp.article.audit": ("articleAudit.vue", 71, "changeStatus", "审核页通过或驳回。新闻编辑页带审核标记也可提交，未找到审核列表的直接导航。"),
    "practitioner.addRegistrationType": ("regType.vue", 9, '@click="add"', "执业岗位弹窗确认，无 id 时新增。"),
    "practitioner.updateRegistrationType": ("regType.vue", 19, "update(row)", "执业岗位弹窗确认，有 id 时修改。"),
    "practitioner.deleteRegistrationType": ("regType.vue", 20, "del(row)", "删除执业岗位并确认。"),
    "declaration.declarationReview": ("declarationRecord.vue", 191, "declarationVerify", "无 processId 且 stage 为 3 的记录可进入旧评审，非只读状态下提交。"),
    "declaration.reviewRecord": ("declarationRecordAudit.vue", 84, "getList", "无 processId 时从操作记录进入。走流程的记录展示流程日志。"),
    "sms.sendTmpMsg": ("mpFans.vue", 9, "sendAll", "粉丝页打开群发弹窗后确认发送。组件已挂载，授权页的跳转方法未找到按钮绑定。"),
}

# C13: trace the entry opening each dialog as well as the final submit handler.
DORMANT = [
    ("roleResource.updateRoleResource", "角色资源页保存按钮已注释，当前表格点击不保存。"),
    ("chamber_admin.routerList chamber_admin.routerSettings chamber_admin.saverRouterSetting",
     "菜单配置组件仍挂载在管理账号页，唯一打开方法 routSet 的按钮已注释。"),
    ("cert.process", "证书页的已处理按钮已注释，到期提醒页也未找到 handled 调用。"),
    ("expertExtract.extract", "继续抽取弹窗有确认按钮，但未找到调用 continueDrawing 打开弹窗的入口。"),
    ("practitioner.batchAuditPractitioner", "批量审核弹窗仍在，打开它的 clickBatchAudit 按钮已注释。"),
    ("declaration.importRecord", "保留上传处理函数，但未找到模板中的文件输入框和 change 绑定。"),
    ("questionnaire.scoreConfig questionnaire.scoreConfig_2 questionnaire.updateScoreConfig questionnaire.updateScoreConfig_2",
     "题库的 scoreSet 按钮已注释，考试题目页也未找到 set 的触发入口。两个模块定义了同一路径。"),
    ("activity.exportActivityVoteResult activity.freshVoteCode", "活动直播组件仍挂载，未找到导出或刷新方法的按钮或外部调用。"),
    ("signUp.createBillingRatio signUp.deleteBillingRatio signUp.updateBillingRatio signUp.getBillingRatios",
     "分账表格通过 showSubAccount 控制挂载。初始值为 false，置为 true 的代码和显示开关均已注释。"),
    ("specialFile.onTop", "专项文件置顶按钮已注释。新闻列表的同名按钮操作其他对象。"),
    ("examination.updateExaminationSetting", "保存按钮位于配置弹窗内，未找到调用 questionSet 打开弹窗的入口。"),
    ("wechatWork.syncExternalUsers", "授权页保留同步方法，无按钮、生命周期或外部触发证据。"),
    ("activity_reply.update activity_reply.update_2", "评论编辑按钮已注释。现有显示或隐藏按钮只更新可见性。"),
    ("infoApp.article.referenceArticles", "保留引用分页及筛选方法，未找到模板事件或打开引用列表的调用。"),
]
DETACHED = [
    ("mallBook.accountInfoList mallBook.withdrawals mallBook.getWithdrawalRecordList",
     "splitWithdrawals 页面仍有完整调用，路由块已注释，未找到其他挂载。"),
    ("chamber.updatePayInfo chamber.addOrUpdateMBPayInfo chamber.saveCorporateAccount",
     "paymentInfo 保留支付设置表单，但无有效路由或组件挂载。"),
    ("user.memberUsers user.createMemberUser user.deleteMemberUser user.updateMemberUser",
     "入驻企业列表仍注册 contactsList，但模板未挂载组件。"),
]

INDIRECT = {
    "import_exl.simple.import_preview": "member2",
    "training.getImportExcel": "traninSign", "training.importUser": "traninSign",
    "examination.getImportExcel": "examSign", "examination.importUser": "examSign",
    "import_exl.preview.employee": "employee", "import_exl.import.employee": "employee",
}

# C4, C13: navigation guidance only. The current operation may have different identifiers or scope.
ALTERNATIVES = [
    ("infoApp.chamber_guide.updateSort", "current", "infoApp.category.move",
     "商会指南排序和拖拽都取行内 categoryId 作为 id，传入 sortOrder。不要传文章 id。"),
    ("classification.list", "current", "classification.getList",
     "专家列表在 expertList.vue 第 717 行查询专家分类，传 type=1 及分页参数。"),
    ("questionnaire.questionAndAnswerPercentage", "current", "form.answerStat",
     "答题统计页面传 formId 和 subjectType=7，不要把问卷 id 直接当作表单 id。"),
    ("expert.create expert.update", "current", "expert.save",
     "专家编辑页统一保存，编辑传 expertId，两种操作都要组装 formPages。"),
    ("process.addOrUpdateGroup process.addGroupUser process.removeGroupUser", "current", "process.saveGroupUser",
     "审批组以整组保存。先读 process.groupDetail，保留全部应留成员，遗漏成员会被移除，空名单会清空成员。"),
    ("expertExtract.extract", "current", "expertExtract.saveAndExtract",
     "专家列表可选已有抽签事项再抽取。先核对事项与缺额，保存并抽取可能产生新记录。"),
    ("chamber_admin.add chamber_admin.update", "current", "chamber_admin.updateAdmin",
     "管理账号页按 userId 管理已有人员的管理员身份，携带分支和角色，不沿用旧账号密码表单。"),
    ("chamber_admin._id_.detail", "related", "chamber_admin.adminList",
     "当前管理账号页以列表行回填编辑框。列表不能按旧管理员 id 直接替代详情。"),
    ("roleResource.resources roleResource.roleList roleResource.roleResources roleResource.updateRoleResource",
     "related", "role.resourceList role.list role.getResourceSettings role.updateResourceSetting",
     "会员角色的资源设置在角色列表页。后台管理角色使用 adminRole.listRoleWithRoutes，两个权限范围不能混用。"),
    ("chamber_admin.routerList chamber_admin.routerSettings chamber_admin.saverRouterSetting",
     "related", "adminRole.allRoutes adminRole.listRoleWithRoutes adminRole.updateAdminRole",
     "管理角色页按角色授权路由，旧菜单配置按人员设置。请先明确授权范围。"),
    ("user.list_like_name", "related", "user.manage.getPersonList", "可查个人档案，包含非会员。仅查在册会员要用 user.memberList。"),
    ("user._userId_.detail", "related", "user.manage.getUserInfo", "按 userId 取个人资料。会籍详情另按 memberId 查询。"),
    ("user.add user.update user.updateMember", "related", "user.manage.updatePersonInfo user.createMember",
     "个人档案保存与新增会员是两件事，不使用新增会员接口更新档案。"),
    ("import_exl.simple.import_preview", "related", "import_exl.import_preview", "在册会员导入有预检步骤，需按当前模板传参。"),
    ("member_field.updateMemberField_url_ member_field.updateExtendMemberField_url_", "related", "user.updateBizFieldAnswer",
     "只在修改会员业务字段答案时适用，不能用于修改字段池定义或审批配置。"),
    ("practitioner.batchAuditPractitioner", "related", "practitioner.auditPractitioner", "当前从业人员页面支持单条审核，无批量等价证据。"),
    ("declaration.exportDeclaration", "related", "declaration.exportRecordFormAnswer declaration.exportDeclareProcessRecords",
     "按导出表单答案或流程记录选择，不覆盖全部申报材料。"),
    ("declaration.exportRecordExpertAudit", "current", "declaration.expertCommentExport", "申报记录页导出详情与专家评审记录会提交异步任务，按筛选范围或所选记录导出。"),
    ("declaration.getExpertsByRecordId", "current", "declaration.expert.getRoundsByRecordId",
     "专家分配页 AssignExpertTab.vue 通过 declaration.expert.getRoundsByRecordId 按 recordId 拉取全部评审轮次，再按 nodeId 从匹配轮次的 groupUsers 回显已分配专家。"),
    ("activity.vote.add activity.vote.delete activity.vote.move activity.vote.move_2", "related",
     "vote.add vote._id_.delete vote.move", "当前表决项按分组管理，活动发起任务另用 activityVote.launch。不能把活动 id 当作分组或表决项 id。"),
    ("activity.exportActivityVoteResult", "related", "vote.export vote.exportSummary", "单项数据与分组汇总范围不同，先查明表决项和分组。"),
    ("activity.freshVoteCode", "related", "vote.freshVoteCode", "现有表决码按 groupId 生成，旧页面传 activityId。"),
    ("user.memberUsers", "related", "user.getMemberUsers", "只查代表人和联络人，不能当成单位全部员工名单。"),
]


def review_usage(archive, console, lines, unresolved, evidence):
    def ir(file):
        return json.loads(archive.read("frontend/out/ir/"+file+".json"))

    routes = {r["componentFile"]: r for r in ir("router")["routes"] if r["componentFile"]}
    vue = ir("sfc-facts")["files"]
    modules = ir("js-modules")["files"]
    exports = defaultdict(set)
    for api in ir("api-modules")["exports"]:
        for request in api["httpCalls"]:
            exports[request["effectiveRequest"]["httpMethod"], request["normalizedPath"]].add(api["apiExportRef"])
    calls = defaultdict(list)
    imports = defaultdict(list)
    for file, obj in [*vue.items(), *modules.items()]:
        for call in obj["apiCallSites"]:
            http = call.get("directHttp")
            target = call.get("apiExportRef")
            if not target and http:
                target = (http["effectiveRequest"]["httpMethod"], http["normalizedPath"])
            if target:
                calls[target].append((file, call))
        for dep in obj.get("imports", []):
            if dep.get("resolved") and dep.get("imported"):
                imports[dep["resolved"]+"#"+dep["imported"]].append(dep["evidence"])

    notes = {name: (status, text) for status, groups in [("untriggered",DORMANT),("detached",DETACHED)]
             for names, text in groups for name in names.split()}
    # C13, C14: name the missing page calls when the console differs from the review archive.
    missing = sorted({target for _, _, targets, _ in ALTERNATIVES for target in targets.split()
                      if target != "classification.getList" and not evidence.get(target, {}).get("sites")})
    if missing:
        raise ValueError("C13: 前端源码与审查包不一致，找不到页面调用 " + ", ".join(missing))
    alternatives = {}
    for names, relation, targets, reason in ALTERNATIVES:
        refs = []
        for target in targets.split():
            info = evidence[target]
            site = "src/views/expert/expertList.vue#L717" if target == "classification.getList" else info["sites"][0]
            refs.append(dict(id=target, site=site, handler=info["handler"]))
        for name in names.split():
            alternatives[name] = dict(relation=relation, reason=reason, operations=refs)

    stats = Counter()
    seen = set()
    for item in unresolved:
        if not item["frontend"]:
            continue
        name = item["id"]
        wire = item["method"], item["path"]
        symbols = exports[wire] | ({item["apiExport"]} if item["apiExport"] else set())
        sites, sources, pages = [], set(), {}
        for key in [wire, *sorted(symbols)]:
            for file, call in calls[key]:
                loc = call["evidence"][0]
                sources.add(file)
                sites.append(dict(at=loc, method=call["methodOrHook"]))
        imported = sorted({ref for sym in symbols for ref in imports[sym]})

        if name in ENTRIES:
            component, no, token, note = ENTRIES[name]
            page = next(f for f in routes if f.endswith("/"+component))
            # C13: require an active page and call chain. Do not treat a stale call-site label as a UI event.
            if name == "sms.sendTmpMsg":
                if not any(f.endswith("/tmpMsg.vue") for f in sources) or "<tmpMsg " not in lines(console/page)[37]:
                    raise ValueError("C13: 群发组件挂载有变化")
            elif page not in sources:
                raise ValueError("C13: 当前页面调用缺失 "+name)
            binding = lines(console/page)[no-1]
            if token not in binding or binding.lstrip().startswith(("<!--","//","/*")):
                raise ValueError("C13: 页面触发位置有变化 "+name)
            sources.add(page)
            status = "conditional" if routes[page]["hiddenInMenu"] else "reachable"
        elif name in INDIRECT:
            status = "untriggered"
            value = INDIRECT[name]
            file = "src/components/memberImport/memberImport.vue"
            note = ("导入组件保留 "+value+" 分支。" +
                    ("展会页面注册了该类型，但打开导入的按钮已注释。" if value == "examSign" else "未找到页面传入该类型。"))
            symbol = item["apiExport"].split("#")[1]
            refs = [n for n,line in enumerate(lines(console/file),1) if value in line and
                    (symbol in line or "clickFn" in line and "ImportExcel" in symbol)]
            if not refs:
                raise ValueError("C13: 导入映射有变化 "+name)
            sites.extend(dict(at=file+"#L"+str(n),method=value) for n in refs)
        elif name in notes:
            status, note = notes[name]
            if not sites:
                raise ValueError("C13: 预期的旧调用已变化 "+name)
        elif sites:
            raise ValueError("C13: 新调用需要核实入口 "+name)
        elif imported:
            status, note = "import-only", "仅导入符号，未找到实际调用或分派。"
        else:
            status, note = "definition-only", "未找到页面、组件或业务脚本导入和调用。"

        for source in sorted(sources):
            route = routes.get(source)
            if route:
                pages[route["fullPath"]] = dict(page=route["fullPath"], menu=route["menuTrail"],
                                                 hidden=route["hiddenInMenu"], at=route["evidence"][0])
        usage = dict(status=status, reason=note, pages=list(pages.values()), calls=sites)
        if status in ("reachable","conditional"):
            usage["trigger"] = page+"#L"+str(no)
        if imported and not sites:
            usage["imports"] = imported
        if len(symbols) > 1:
            usage["exports"] = sorted(symbols)
        if name in alternatives:
            usage["alternative"] = alternatives[name]
        item["usage"] = usage
        evidence[name]["frontendUsage"] = usage
        stats[status] += 1
        seen.add(wire)
    return dict(status=dict(stats), requests=len(seen),
                alternatives=Counter(e["usage"]["alternative"]["relation"] for e in unresolved
                                     if e.get("usage",{}).get("alternative")))
