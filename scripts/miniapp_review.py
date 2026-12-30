import hashlib
import json
import re
import subprocess
from collections import Counter

import miniapp_observed as observed
from workflow_review import source_text


# C13, C16: 入口所需的业务对象与页面实际读取的字段分开。字段和行号从当前源码提取。
NO_QUERY = {
    'P290': ('myCertApplies({', '无需路径参数。登录后按当前协会和本人身份查询证书申请记录。通知附带的 id 不用于筛选，修改重提或查看证书需在列表中选择记录。'),
    'P002': ('this.setHomeStyleType()', '首页从当前协会的样式和模块配置加载。'),
    'P006': ('this.setMineStyleType()', '个人中心使用扫码人的登录状态和本协会菜单。'),
    'P037': ('getUserArchivesList(', '读取扫码人自己的档案。'),
    'P055': ('getHelpDoc(', '直接读取帮助内容。'),
    'P060': ('getUserVouchers(', '显示扫码人的代金券。'),
    'P062': ('userId: wx.$userId', '使用扫码人的账号显示设置。'),
    'P063': ('this.getTypeList()', '使用扫码人的会员和单位身份。'),
    'P064': ('this.getMemberNeedImproveInfo()', '使用扫码人的会员身份和协会设置。'),
    'P065': ('myCommitteeFollowList(', '按扫码人读取关注的专委会。'),
    'P067': ('this.getMemberFieldList()', '会员编号和单位编号来自扫码人的登录信息。'),
    'P069': ('if (!companyId) return', '从登录信息取所属或管理的单位，没有单位时不加载。'),
    'P070': ('if (!companyId)', '需要单位身份，没有所属单位时提示并返回。'),
    'P071': ('if (!companyId) return', '使用扫码人的单位编号，没有单位时不加载。'),
    'P074': ('if (!companyId) return', '从当前账号取单位编号，没有单位时不加载员工。'),
    'P075': ('getMyAttends(', '显示当前用户参与的事项。'),
    'P076': ('getMyAttends(', '显示当前用户发布的事项。'),
    'P078': ('this.getDelegateFieldsList()', '代表人字段来自当前单位会员。'),
    'P079': ('this.getContactList()', '根据当前会员和所属单位读取联系人。'),
    'P080': ('getContactDetail(', '根据当前协会读取联系方式。'),
    'P128': ('this.checkUnpaidNode()', '按扫码人的会员状态查询变更待办，入口传来的 applyId 和 title 不参与加载。'),
    'P130': ('this.getUserInfoList()', '展示当前账号资料，提交方法为空。办理分支变更请使用 P129。'),
    'P131': ('sysUserInfo.memberType !== 2', '需要有单位名称的单位会员身份。'),
    'P132': ('sysUserInfo.memberType !== 2', '需要单位会员身份，用当前单位读取代表人。'),
    'P133': ('sysUserInfo.memberType !== 2', '需要单位会员身份，用当前单位读取联络人。'),
    'P136': ('app.userHasLogin(', '已登录时按当前会员读取补录表单。'),
    'P140': ('getMyChangeApplyList(', '按当前会员读取变更记录。'),
    'P154': ('app.globalData.sysUserInfo', '从扫码人的单位信息初始化企业发布表单。'),
    'P189': ('myProductList(', '按扫码人读取我的产品及发布权限。'),
    'P245': ('this.requestList()', '直接加载专家名录，区别于带 memberType 的会员名录。'),
    'P248': ('if (!isExpert)', '只为当前已具备专家身份的扫码人打开个人专家资料。'),
    'P251': ('if (!wx.$userId)', '读取本人的申请记录，未登录时显示空列表。'),
    'P260': ('this.initAiBotConfig()', '从本协会读取已配置的 AI 助手。'),
    'P263': ('this.getChamberSettingMixin(', '从当前协会设置中读取隐私保护指引。'),
    'P275': ('this.fetchList(', '按扫码人的登录身份加载任务。'),
    'P276': ('this.getApprovalList()', '直接加载当前账号可用的审批类型。'),
}

# C16: 普通入口允许省略参数。传入特定值可能切换业务，出码时单独核对。
OPTIONAL = {
    'P001': '普通启动无需参数。第三方登录专用的 ticket 和 clientId 不可写入二维码。',
    'P041': '不传 active 显示默认列表，传入时按协会配置筛选职务或角色。',
    'P047': '会费和会员身份来自当前账号，title 仅改变标题。',
    'P120': '使用当前用户积分，title 仅改变标题。',
    'P121': '使用当前会员积分，title 仅改变标题。',
    'P129': 'changeType 为 2 或省略时变更分支机构，为 3 时变更会员等级。当前变更菜单仅绑定了两者中的会员等级，分支变更有独立表单路径。',
    'P143': 'applyId 打开已有申请，省略时查询本人当前申请。新申请提交需要 applyTemplateId。',
    'P144': '说明按协会加载，无说明时转到退会表单。新申请要从有 applyTemplateId 的入口进入。',
    'P190': '不传 id 新建产品，传 id 编辑已有产品。查看产品请选产品详情。',
    'P289': '无参数时显示“扫会议码”。直达会议可传 meetingCode（兼容 meeting_code、code）或 meetingId（兼容 meeting_id、id），二选一。q、scene 仅供扫码解析。具体会议须核实所属协会。',
}

# C4, C16: 按真实跳转用途收录参数。分支条件不列作所有情况的必填项。
PARAMETERIZED = {
    'P027': ('raceId', '竞赛编号用于读取排名，rankRule 取竞赛详情中的排名规则。'),
    'P028': ('id raceId', 'id 是考试编号，raceId 是进入答题时使用的竞赛编号。'),
    'P034': ('id', 'id 为展览编号，用当前单位查询可选和已选产品。'),
    'P035': ('id', 'id 是产品编号，展示时核对产品所属协会、审核和上线状态。'),
    'P038': ('memberType', '从入会前言或类型选择页取得会员类型及对应表单，不能把会员编号当成会员类型。'),
    'P050': ('userId', 'userId 是留言接收人，供求入口另带 supplyDemandId。不要把微信身份写进码中。'),
    'P081': ('id', '普通路径使用活动编号。海报版共用行为还读取签到、签退、出示入场码和单位预报名开关，专用 scene 另解析订单和分享。'),
    'P082': ('id', '日程以活动编号加载。suId 是报名配置编号，主视觉和现场表决分组取自上一页，直达时可能缺失。'),
    'P083': ('id', '按活动编号直接请求活动介绍。'),
    'P092': ('id', 'id 是报名事项编号，type 省略时为活动。培训、考试、展会和继续教育按对应报名入口传参。'),
    'P100': ('id aId tId', '只有资源、活动和表格编号同时存在才加载分组。'),
    'P101': ('formId signUpUserId', '表单组件按表单编号和实际报名人员记录加载，报名状态还会影响能否编辑。'),
    'P104': ('pyId', '从订单或报名记录取支付通知编号。订单入口传 paySettingType，报名入口传 type。'),
    'P106': ('suId', '根据报名配置 suId 查询对阵，活动入口同时传入活动 id。'),
    'P107': ('suId', '根据报名配置 suId 查询分组和成绩，活动入口同时传入活动 id。'),
    'P108': ('id', '此处 id 为扫码人的报名人员记录编号，不能使用活动编号。'),
    'P109': ('id', '此处 id 对应活动的报名配置 suId，不能使用活动编号。'),
    'P110': ('requestId type subjectId', '待支付记录决定费用和倒计时，事项类型和编号决定支付配置。'),
    'P111': ('id suId', '需事项编号 id 和对应的报名配置编号 suId。type 省略或为 1 时是活动，2 为培训，3 为考试。当前账号缺少单位管理权限时会转到报名页。'),
    'P118': ('id subjectType', '页面显示时读取事项编号与类型，以区分问卷、信息收集和投稿记录。'),
    'P123': ('userId type', '从积分榜取得人员、积分类型和查询年份，会员积分还会带会员编号。'),
    'P141': ('applyId', '从变更记录列表按变更申请编号打开。'),
    'P142': ('applyId', '按变更申请编号加载待缴费用。'),
    'P171': ('id', '广告位编号来自首页广告，不能用文章编号替代。'),
    'P200': ('practitionerId', '从业人员登记编号存在时才加载变更记录。'),
    'P211': ('id', 'id 为考试编号。竞赛还带 raceId，模拟和正式考试应从考试入口选择。'),
    'P212': ('', '错题集用 mode=wrong 和 examinationId，普通刷题用 exerciseId，按试卷刷题还会带 paperId。'),
    'P213': ('id', '通过每日答题详情取得本次答题编号。'),
    'P222': ('id sectionId', '课程和章节编号缺一不可。继续教育入口带 hasEduc，报名动作依赖上一页的报名方法。'),
    'P225': ('eduId', '按继续教育项目取课程包，未指定 pkgId 时查询可选课程包。'),
    'P226': ('eduId pkgId feeId', '进入报名页时同时检查项目、课程包和费用编号。'),
    'P228': ('id', '按课程编号加载章节和继续教育课程详情，报名和考试状态从选课入口传入。'),
    'P240': ('executorId', '普通入口取任务执行人编号，专用码也能从 scene 解析，打开后仍需任务本人登录。'),
    'P249': ('expertId', '专家主页按专家编号读取，不能使用会员、用户或专家风采编号。'),
    'P261': ('val', '实际内容来自自定义布局图标，val 和 title 分别编码。只有裸路径会显示暂无内容。'),
    'P270': ('declarationId', '新申报按项目编号打开，修改、补材料和查看记录还要带对应记录及节点信息。'),
    'P273': ('declarationId recordId', '项目和申报记录必须对应，按记录加载缴费信息。'),
    'P277': ('id processTemplateId formId', '从审批类型取得申请类型、流程模板和表单编号。'),
    'P278': ('', '普通申请按 id 查询，文章审批按 articleId 查询并可带 procId。跳转中另传的 formId 不参与此页入口解析。'),
    'P279': ('applyId', '从业申请编号用于加载详情，待办入口还传入流程及节点信息。'),
    'P280': ('applyId applyJoinStatus', '申请编号决定读取哪份资料，申请状态决定补录或补材料等后续操作。'),
    'P284': ('url', '播放器读取上游提供的编码音频地址，缺失时返回。音频地址不作为普通二维码参数。'),
}

# C13, C16: 有些页面能显示外壳，但完成该步依赖前页数据或返回栈。入口参数无法替代这些数据。
CONTEXT = {
    'P093': ('P092', 'this.data.subjectId', '先由多人报名检查导入权限、代报单位及名单容量，导入后还要返回报名页。'),
    'P094': ('P093', 'this.validatePayload(payload)', '必须由导入页传入解析后的人员名单，临时数据失效时会返回。'),
    'P095': ('P092', "wx.setStorageSync('signAddItem'", '人员数据需由多人报名或单位预报名页传入和接收，单独打开无法把人员加入原名单。'),
    'P125': ('P045', "wx.getStorageSync('multiApplyParams')", '需入会流程缓存的会员类型、职务和申请人列表。当前源码没有找到写入该缓存的入口，建议改查入会申请。'),
    'P227': ('P226', "wx.getStorageSync('signUser')", '支付需要上一页缓存的报名人，只有项目、课程包和报名配置编号无法完成缴费。'),
}


# C13, C16: 只有这些入口辅助函数接收页面的 options，避免把请求配置、题目选项等同名对象当作页面参数。
HELPERS = {'P081': ('parseSeniorOptions',), 'P082': ('centralizedFromPrevPage',), 'P104': ('parseMemberTypeFromOptions',),
           'P289': ('parseIdentifierFromOptions', 'identifierFromQueryObject')}
METHOD = re.compile(r'^(?P<indent>[ \t]*)(?:async\s+)?(?:function\s+)?(?P<name>\w+)\s*(?::\s*(?:async\s+)?function\s*)?\((?P<args>[^()\n]*)\)\s*\{', re.M)


NO_QUERY.update(observed.NO_QUERY)
OPTIONAL.update(observed.OPTIONAL)
PARAMETERIZED.update(observed.REQUIRED)
CONTEXT.update(observed.CONTEXT)
HELPERS.update(observed.HELPERS)


def read_options(page, code):
    fields = {}
    entry_lines = []
    helpers = HELPERS.get(page['id'], ())
    for m in METHOD.finditer(code):
        name = m['name']
        if name not in ('onLoad', 'onShow', *helpers):
            continue
        end = re.search(r'^' + m['indent'] + r'\}\s*,?\s*$', code[m.end():], re.M)
        if not end:
            raise ValueError('C16: 无法确定入口方法范围 ' + page['route'] + ' ' + name)
        body = code[m.end():m.end() + end.start()]
        line = code.count('\n', 0, m.end()) + 1
        if name in ('onShow', 'onLoad'):
            entry_lines.append(line)
        if name == 'onShow' and 'wx.$getOptions()' not in body:
            continue
        keys = ['options']
        if re.search(r'\boption\b', m['args']):
            keys = ['option']
        if name == 'parseMemberTypeFromOptions':
            keys = ['opt']
        if name == 'parseSuIdFromOptions':
            keys.append('opt')
        if name in ('parseIdentifierFromOptions', 'identifierFromQueryObject'):
            keys.append('query')
        if page['id'] == 'P238':
            keys.append('params')
        if name == 'onLoad' and '{' in m['args']:
            head = m['args'].split('{', 1)[1].split('}')[0]
            for field in re.finditer(r'(?:^|,)\s*([\w$]+)', head):
                fields[field[1]] = [f"mina/{page['route']}.js:{line}"]
        if name != 'onShow' and not any(key in m['args'] for key in keys):
            continue
        hits = []
        for key in keys:
            for match in re.finditer(r'\b(?:const|let|var)\s*\{([^{}]+)\}\s*=\s*' + key + r'\b', body):
                for field in re.finditer(r'(?:^|,)\s*([\w$]+)', match[1]):
                    hits.append((match.start(1) + field.start(1), field[1]))
            hits.extend((hit.start(), hit[1]) for hit in re.finditer(r'\b' + key + r'\??\.([\w$]+)', body))
        if page['id'] == 'P167' and 'options[key]' in body:
            for match in re.finditer(r"\[([^\]]+)\]\.forEach\(key =>", body):
                hits.extend((match.start(), field) for field in re.findall(r"'(\w+)'", match[1]))
        if page['id'] == 'P077' and '...options' in body:
            for key in ('refForm', 'recordId'):
                fields[key] = [location(code, 'let {refForm, recordId, hasMult}', page['route'] + '.js')]
        for offset, field in sorted(hits):
            if field not in ('$pageData', 'hasOwnProperty'):
                fields.setdefault(field, [f"mina/{page['route']}.js:{line + body.count(chr(10), 0, offset)}"])
    return fields, entry_lines


def location(code, marker, source):
    offset = code.find(marker)
    if offset < 0:
        raise ValueError(f'C13, C16: 请复核 {source} 的 {marker}')
    return f"mina/{source}:{code.count(chr(10), 0, offset) + 1}"


# C16: 固定入口、组装链接和前页缓存分别留证，避免仅因出现路径字面量就认定可出码。
RELATED = {
    'P008': [('utils/subpackageRelay.js', 'const query = buildPageQuery(options)')],
    'P013': [('utils/subpackageRelay.js', 'const query = buildPageQuery(options)')],
    'P038': [('P045', 'let urlParams = '), ('P040', 'let urlParams = ')],
    'P005': [('P005', 'if (data.signupSeniorModeEnable)'), ('P005', 'Object.keys(seniorOptions)')],
    'P081': [('utils/activity.js', 'const SENIOR_DETAIL_ROUTE ='), ('utils/activityEntry.js', 'const base = (isSeniorMode('),
             ('P081', 'behaviors: [wx.$behaviors, activityCore]'), ('behaviors/activityCore.js', 'this.handleCompanyPreResubmit()'),
             ('behaviors/activityCore.js', 'this.handleEntryEdgeCases(res)')],
    'P093': [('P092', '!this.data.canImportRegister'), ('P094', 'await wx.$navigateBack({delta: 1})')],
    'P094': [('P093', 'wx.$navigateWithData('), ('utils/intercept.js', 'enhancedOptions.$pageData = pageData')],
    'P095': [('P092', "wx.getStorageSync('signAddItem')"), ('P111', "wx.setStorageSync('signUser'")],
    'P101': [('P101.wxml', 'recordId="{{signUpUserId}}"')],
    'P104': [('P058', 'let qs = '), ('P098', 'invoiceInfo/invoiceInfo?pyId=')],
    'P111': [('P111', '[1, 2, 3].includes(Number(type)) ? Number(type) : 1'), ('P111', 'if (!id || !suId) return'),
             ('P215', 'companyPendingPool/companyPendingPool?id=${id}&suId=${suId}&type=2'),
             ('P221', 'companyPendingPool/companyPendingPool?id=${id}&suId=${suId}&type=3')],
    'P125': [('P125', 'if (!memberType || !jobId || !applyUsers')],
    'P128': [('P274', 'applyChangeInfo/applyChangeInfo'), ('components/my-apply/my-apply.js', 'applyChangeInfo/applyChangeInfo')],
    'P129': [('P128.wxml', 'bindtap="changeJob"'), ('P129.wxml', 'changeType === 2'), ('P129', 'changeType === 2 ? changeApplyBranch : changeApplyChangeJob')],
    'P130': [('P130.json', '变更分支机构'), ('P130.wxml', 'bind:click="saveChange"'), ('P130', 'async saveChange() {\n  }')],
    'P143': [('P143', 'if (!applyTemplateId)')],
    'P144': [('P144', 'this.gotoApplyPath(true)')],
    'P212': [('P212', "mode === 'wrong'")],
    'P218': [('P218', 'params.signUserId = signUserId'), ('P218', 'params.examinationType = examinationType'),
             ('package-training/pages/examBefore/examBefore.js', 'examinationType=1${signUserFilter}'),
             ('components/activity/activity-btn/activity-btn.js', 'examinationType=1${signUserFilter}')],
    'P225': [('P224', 'packageDetail/packageDetail')],
    'P226': [('P225', 'educationSignUp/educationSignUp')],
    'P227': [('P226', "wx.setStorageSync('signUser'"), ('P227', 'params.signUpUsers = [signUserInfo]')],
    'P261': [('components/icon-item/icon-item.js', 'richTextDisplay/richTextDisplay?val=')],
    'P278': [('P278', 'if (!articleId && !id)')],
    'P284': [('behaviors/download.js', 'audioPreview/audioPreview?url=')],
    'P290': [('P290.json', '申请记录'), ('P290', 'onLoad()'), ('P290', 'userId: wx.$userId'),
             ('P290', 'if (!this.data.userId) return'), ('P290', 'shId: wx.$shId'),
             ('api/cert.js', "url: '/wx/cert/myCertApplies'"), ('P172.wxml', 'bindtap="goApplyList" wx:if="{{ !certId }}"'),
             ('P172', "url: '/package-home/pages/certApplyList/certApplyList'"), ('P290', 'item.canResubmit === false'),
             ('P290', 'certAdd/certAdd?certId=${item.certId}&changeId=${item.id}'), ('P290', 'certDetail/certDetail?id=${item.mcId}&self=1')],
    'P289': [('P289.json', '会议议事'), ('P289.wxml', 'bindtap="handleScan"'),
             ('P289', 'const identifier = parseIdentifierFromOptions(options)'),
             ('P289', 'const direct = identifierFromQueryObject(query)'), ('P289', 'await getMeetingEntry(params)'),
             ('api/committeeMeeting.js', "postMeetingForm('entry', buildMeetingKeyParams(identifier))")],
}


RELATED.update(observed.RELATED)


def literal_links(page, incoming, source):
    # C13, C16: 拼接对象、动态后缀或条件表达式保留调用位置，不推测完整参数组合。
    for ref in incoming:
        file, n = ref[5:].rsplit(':', 1)
        suffix = source(file).splitlines()[int(n) - 1].split(page['route'], 1)[1]
        if not suffix.startswith('?') or suffix.startswith('?${') or '}${' in suffix:
            continue
        text = re.sub(r'\$\{[^{}]*\}', '*', suffix[1:])
        query = re.match(r"""([\w=*&%.-]+)['"\x60]""", text)
        if not query or (text[query.end():].strip().startswith('+') and not query[1].endswith('=')):
            continue
        pairs = [pair.partition('=') for pair in query[1].split('&')]
        keys = [name for name, eq, _ in pairs if eq]
        if not keys or not set(keys) <= page['params'].keys() or not set(page.get('required', [])) <= set(keys):
            continue
        fixed = {k: v for k, _, v in pairs if v and '*' not in v}
        if not any(link['params'] == keys and (link['source'] == ref or link.get('fixed', {}) == fixed)
                   for link in page['links']):
            page['links'].append(dict(params=keys, source=ref, **({'fixed': fixed} if fixed else {})))


def review_entries(root, pages):
    by_id = {p['id']: p for p in pages.values()}
    reviewed = set(by_id)
    baseline = {k: set(p['params']) for k, p in by_id.items()}
    added_pages = {'P289', 'P290'}
    previous = {k for k, fields in baseline.items() if not fields} - added_pages
    current = set(observed.OPTIONAL) | set(observed.NO_QUERY) | set(observed.REQUIRED) | set(observed.CONTEXT) | set(observed.SPECIAL)
    expected = {k for k in reviewed - previous - added_pages if by_id[k]['kind'] != 'relay'}
    if len(previous) != 95 or len(reviewed) != 290 or current != expected:
        raise ValueError(f'C16: 请复核两批页面的原始参数范围 {sorted(current ^ expected)}')
    cfg = root / 'app.json'
    if not cfg.is_file():
        raise ValueError(f'C14: 未找到小程序注册表 {cfg}，请检查 XHY_MINA')
    manifest = cfg.read_text('utf-8-sig')
    app = json.loads(manifest)
    registered = [(name, name) for name in app['pages']]
    registered.extend((pkg['root'].rstrip('/') + '/' + name, name) for pkg in app['subpackages'] for name in pkg['pages'])
    # C16: 校验完整注册顺序，编号与实际行号分开，避免新增分包导致后续页面错位。
    expected_routes = list(pages)
    for added, following in [('P289', 'P241'), ('P290', 'P203')]:
        route = by_id[added]['route']
        expected_routes.remove(route)
        expected_routes.insert(expected_routes.index(by_id[following]['route']), route)
    if [route for route, _ in registered] != expected_routes:
        raise ValueError('C16: 小程序注册路径或顺序有变，请核对用户端源码和页面分析包')
    offset = 0
    for route, name in registered:
        token = json.dumps(name, ensure_ascii=False)
        offset = manifest.index(token, offset) + len(token)
        pages[route]['appLine'] = manifest.count('\n', 0, offset) + 1

    cache = {}

    def source(file):
        if file not in cache:
            cache[file] = source_text(root / file) if file.endswith('.js') else (root / file).read_text('utf-8-sig')
            if file.endswith('.wxml'):
                cache[file] = re.sub('<!--.*?-->', lambda m: '\n' * m[0].count('\n'), cache[file], flags=re.S)
        return cache[file]

    def ref(file, marker):
        ident, _, suffix = file.partition('.')
        if ident in by_id:
            file = by_id[ident]['route'] + '.' + (suffix or 'js')
        return location(source(file), marker, file)

    # C13: 仅收录实际 URL、分享路径与入口常量。认证映射和路由比较本身不构成跳转。
    incoming = {}
    routes = '|'.join(re.escape(by_id[k]['route']) for k in sorted(reviewed))
    pattern = re.compile(r"""(?:\b(?:url|path|pagePath)\s*[:=]|\bconst\s+\w+(?:Url|URL)\s*=|\breturn\s+)\s*['"\x60]/?(""" + routes + r""")(?=['"\x60?$])""")
    for file in sorted(root.rglob('*.js'), key=lambda p: p.as_posix()):
        key = file.relative_to(root).as_posix()
        if any(part in key.split('/') for part in ('.git', 'node_modules', 'lib', 'package-lib', 'miniprogram_npm', 'tests', '__tests__')):
            continue
        if file.name.endswith(('.test.js', '.spec.js')):
            continue
        if 'pages/' not in file.read_text('utf-8-sig'):
            continue
        text = source(key)
        for hit in pattern.finditer(text):
            incoming.setdefault(hit[1], []).append(f"mina/{key}:{text.count(chr(10), 0, hit.start()) + 1}")

    counts = Counter()
    for ident in sorted(reviewed):
        page = by_id[ident]
        file = page['route'] + '.js'
        code = source(file)
        fields, starts = read_options(page, code)
        page.pop('required', None)
        proof = [f'mina/{file}:{i}' for i in starts]
        if 'wx.$getOptions()' in code:
            proof.append(ref('utils/wxPrototype.js', 'return currentPage?.options'))
        proof.extend(ref(f, marker) for f, marker in RELATED.get(ident, []))
        if ident == 'P081':
            # C13, C16: 海报版的入口行为在公共 behavior 中读取当前页参数。
            behavior = 'behaviors/activityCore.js'
            for field in ['companyPreResubmit', 'checkOut', 'checkIn', 'showSignCode', 'isLive']:
                fields.setdefault(field, []).append(ref(behavior, 'options.' + field))
        mode, via = '', None
        if ident in NO_QUERY:
            marker, reason = NO_QUERY[ident]
            mode = 'no_params'
            proof.append(ref(ident, marker))
        elif ident in OPTIONAL:
            mode, reason = 'optional', OPTIONAL[ident]
        elif ident in PARAMETERIZED:
            mode = 'required'
            required, reason = PARAMETERIZED[ident]
            if required:
                page['required'] = required.split()
        elif ident in CONTEXT:
            mode = 'context'
            via, marker, reason = CONTEXT[ident]
            proof.append(ref(ident, marker))
        elif ident in observed.SPECIAL:
            mode = 'special'
            marker, reason = observed.SPECIAL[ident]
            proof.append(ref(ident, marker))
        elif page['kind'] == 'relay':
            mode, reason = 'relay', '旧路径只透传参数并跳转，请使用目标分包页。'
            via = pages[page['target']]['id']
            proof.append(ref(ident, "createSubpackageRelayPage('/" + page['target'] + "')"))
        elif page['kind'] == 'placeholder':
            mode, reason = 'placeholder', '只有分包注册或占位文字，没有业务页面。'
            proof.append(ref(ident, 'Page('))
        if (not mode or not proof or (mode == 'no_params' and fields)
                or (mode in ('optional', 'required') and not fields) or not set(page.get('required', [])) <= fields.keys()):
            raise ValueError(f'C16: 请重新核实 {ident} 的页面入口 {list(fields)}')
        if ident == 'P289' and set(fields) != {'meetingCode', 'meeting_code', 'code', 'meetingId', 'meeting_id', 'id', 'q', 'scene'}:
            raise ValueError('C16: 请重新核实会议议事直达与扫码参数')
        group = 'added' if ident in added_pages else 'unobserved' if ident in previous else 'observed'
        entry = page['entryReview'] = dict(mode=mode, group=group,
                                          reason=reason, evidence=list(dict.fromkeys(proof)))
        if ident in observed.CONTEXT_REQUIRED:
            page['required'] = observed.CONTEXT_REQUIRED[ident].split()
        if ident in observed.ALTERNATIVES:
            entry['alternatives'] = observed.ALTERNATIVES[ident]
        if ident in observed.CONDITIONS:
            entry['conditions'] = observed.CONDITIONS[ident]
        if ident == 'P259':
            entry['via'] = dict(label='原表单的文件上传组件')
        if ident == 'P238':
            page['oneOf'] = ['id', 'ids']
        if page['kind'] == 'page':
            caller = {k: refs for k, refs in page['params'].items() if k not in fields}
            for origin in incoming.get(page['route'], []) if ident not in previous else []:
                filename, n = origin[5:].rsplit(':', 1)
                line = source(filename).splitlines()[int(n) - 1].split(page['route'], 1)[-1]
                for name in re.findall(r'[?&]([a-zA-Z]\w*)=', line):
                    if name not in fields and origin not in caller.setdefault(name, []):
                        caller[name].append(origin)
            if caller:
                entry['callerOnly'] = sorted(caller)
                entry['callerSources'] = caller
            for name, refs in page['params'].items():
                if name in fields:
                    fields[name].extend(item for item in refs if not item.startswith('onLoad:'))
        page['params'] = fields
        if incoming.get(page['route']):
            entry['incoming'] = incoming[page['route']]
        if via:
            entry['via'] = dict(id=via, label=by_id[via]['label'], route=by_id[via]['route'])
        if ident in ('P093', 'P094'):
            entry['alternatives'] = [['id'], ['subjectId']]
        if ident == 'P212':
            entry['alternatives'] = [['exerciseId'], ['mode=wrong', 'examinationId']]
        if ident == 'P278':
            entry['alternatives'] = [['id'], ['articleId']]
        if ident == 'P005':
            entry['redirect'] = dict(when='signupSeniorModeEnable', target='P081', forwards='all')
        if ident == 'P094':
            entry['runtimeOnly'] = ['$dataKey', '$pageData']
        if ident in ('P128', 'P143', 'P270', 'P278'):
            entry['callerOnly'] = {'P128': ['title', 'applyId'], 'P143': ['title'], 'P270': ['formId', 'processId'], 'P278': ['formId']}[ident]
        if ident in ('P034', 'P130', 'P144', 'P219', 'P228', 'P290'):
            entry['displayTitleOnly'] = True
        if ident == 'P104':
            entry['alternatives'] = [['type'], ['paySettingType']]
        if ident in ('P095', 'P227'):
            page['required'] = ['id'] if ident == 'P095' else ['eduId', 'pkgId', 'suId']
        if mode in ('no_params', 'optional') and not any(not link['params'] for link in page['links']):
            page['links'].append(dict(params=[], source=proof[0]))
        if ident == 'P129':
            menu = source(by_id['P128']['route'] + '.wxml')
            for value, alias, handler in [('2', '变更分支机构', 'changeBranch'), ('3', '变更会员等级', 'changeJob')]:
                page['aliases'].append(alias)
                page['links'].append(dict(params=['changeType'], fixed={'changeType': value}, alias=alias,
                                          menuBound=f'bindtap="{handler}"' in menu,
                                          source=ref('P128', 'changeBranch/changeBranch?changeType=' + value)))
        if ident == 'P081':
            page['aliases'].extend(['海报版活动详情', '活动海报详情'])
            page['links'].append(dict(params=['id'], source=ref('P081', 'SENIOR_DETAIL_ROUTE}?id=')))
        if ident == 'P082':
            page['aliases'].append('活动日程')
        if ident == 'P212':
            page['aliases'].extend(['刷题', '错题集'])
        if ident == 'P218':
            # C13, C16: 正式卷固定为 1，报名人来自可选拼接的查询片段。
            for file in ('package-training/pages/examBefore/examBefore.js', 'components/activity/activity-btn/activity-btn.js'):
                ref(file, "const signUserFilter = signUserId ? `&signUserId=${signUserId}` : ''")
                origin = ref(file, page['route'] + '?id=${examinationId}&examinationType=1${signUserFilter}')
                for fields_used in (['id', 'examinationType'], ['id', 'examinationType', 'signUserId']):
                    page['links'].append(dict(params=fields_used, fixed={'examinationType': '1'}, source=origin))
        if ident == 'P261':
            page['links'] = [dict(params=['val', 'title'], source=ref('components/icon-item/icon-item.js', 'richTextDisplay/richTextDisplay?val='))]
        if ident == 'P192':
            entry['incoming'] = [ref('P191', './detail/detail?detail=')]
        for link in page['links']:
            ignored = [name for name in link['params'] if name not in fields]
            if ignored:
                link['callerOnly'] = ignored
        if mode in ('optional', 'required', 'context'):
            literal_links(page, incoming.get(page['route'], []), source)
        counts[mode] += 1

    groups = {}
    for ident, page in by_id.items():
        entry = page['entryReview']
        if page['kind'] == 'relay':
            target = pages[page['target']]
            page['params'] = {k: ['target:' + target['id']] for k in target['params']}
            for key in ('required', 'oneOf'):
                if key in target:
                    page[key] = target[key]
            if 'alternatives' in target['entryReview']:
                entry['alternatives'] = target['entryReview']['alternatives']
        fields = page['params'].keys()
        conditional = {field.split('=')[0] for row in entry.get('alternatives', []) for field in row}
        for rule in entry.get('conditions', []):
            conditional.add(rule['when'].split('=')[0])
            conditional.update(rule.get('need', []))
        if not conditional <= fields or not set(page.get('required', [])) <= fields:
            raise ValueError(f'C16: 参数组合与页面读取不一致 {ident}')
        if entry['mode'] == 'required' and not (page.get('required') or conditional):
            raise ValueError(f'C16: 缺少最小入口参数 {ident}')
        if conditional:
            entry['conditional'] = sorted(conditional - set(page.get('required', [])) - {'scene'})
        scan_only = ['q', 'scene'] if ident == 'P289' else ['scene'] if 'scene' in fields else []
        if scan_only:
            entry['scanOnly'] = scan_only
        page['optional'] = [name for name in fields if name not in page.get('required', [])
                            and name not in conditional and name not in scan_only]
        added = [name for name in fields if name not in baseline[ident]]
        if added:
            entry['added'] = added
        group = groups.setdefault(entry['group'], dict(counts=Counter(), addedPages=0, addedFields=0, forwardedPages=0, forwardedFields=0))
        group['counts'][entry['mode']] += 1
        if added:
            prefix = 'forwarded' if page['kind'] == 'relay' else 'added'
            group[prefix + 'Pages'] += 1
            group[prefix + 'Fields'] += len(added)
    digest = hashlib.sha256()
    for file in sorted(cache):
        digest.update((file + '\0' + cache[file] + '\0').encode())
    review = dict(count=len(reviewed), counts=dict(counts), groups=groups, sourceHash=digest.hexdigest())
    if (root / '.git').exists():
        review['sourceRevision'] = subprocess.check_output(['git', '-C', str(root), 'rev-parse', 'HEAD'], text=True).strip()
    return review
