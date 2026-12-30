from collections import Counter


# C4, C13, C16: only audited admin reads can supply a page parameter. The key is the native destination field.
def add_lookups(data, entries, evidence, java, console):
    pages = {int(p['id'][1:]): p for p in data['pages']}
    operations = {e['id']: e for e in entries}
    sources = {}

    def source(op):
        if op not in sources:
            item, ev = operations[op], evidence[op]
            if item['effect'] != 'read' or item['service'] != 'admin' or not ev.get('sourceChecked'):
                raise ValueError('C13: 需重新核对页面查询来源 ' + op)
            handler = ev['handler'].split('#')[0]
            if not (java / handler).is_file():
                raise ValueError('C14: 找不到页面查询接口 ' + handler)
            sites = [s for s in ev.get('sites', []) if (console / s.split('#')[0]).is_file()]
            sources[op] = dict(handler=handler, console=list(dict.fromkeys(s.split('#')[0] for s in sites))[:3])
        return op

    def register(numbers, op, name='title', key='id', **opts):
        for num in numbers:
            p = pages[num]
            if 'lookup' in p or key not in p['params']:
                raise ValueError(f'C16: 核对 {num} 的页面参数 {key}')
            p['lookup'] = dict(mode='name', op=source(op), name=name, key=key, **opts)

    def alias(num, *names):
        p = pages[num]
        p['aliases'] = list(dict.fromkeys(p['aliases'] + list(names)))

    def variant(num, key, value, *names):
        alias(num, *names)
        pages[num].setdefault('selectors', []).append(dict(names=list(names), fields={key: str(value)}))

    # C13, C16: questionnaire.type and the form subjectType use different enumerations.
    qop = 'questionnaire.questionnaireList'
    source('questionnaire.questionnaireDetail')
    pages[17]['aliases'] = ['问卷详情', '问卷调查详情', '问卷调查前言', '问卷前言']
    register([17, 117, 118], qop, resolver='questionnaire', sizeParam='limit')
    variant(17, 'type', 9, '信息收集前言', '信息搜集前言', '信息收集详情', '信息搜集详情')
    variant(117, 'type', 7, '问卷调查填写', '问卷填写', '填写问卷', '填写问卷调查', '调查问卷填写', '问卷答题')
    variant(117, 'type', 9, '信息收集填写', '信息搜集填写', '信息采集填写', '填写信息收集', '填写信息搜集', '信息收集表单', '信息搜集表单')
    variant(117, 'type', 13, '作品投稿填写', '投稿填写', '投稿表单', '提交作品')
    variant(118, 'subjectType', 7, '问卷提交记录', '问卷调查提交记录', '我的问卷记录')
    variant(118, 'subjectType', 9, '信息收集提交记录', '信息搜集提交记录')
    variant(118, 'subjectType', 13, '作品投稿记录', '投稿记录')
    register([235, 236], qop, args=dict(type=6, publishStatus=1), search='title', sizeParam='limit')
    register([237], 'worksCommission.list', parent=236, parentKey='questionnaireId', business='征集活动', check='work')
    alias(235, '投稿作品列表', '征集作品列表')
    alias(236, '投稿说明', '作品征集详情')
    alias(237, '投稿作品详情', '征集作品详情')
    register([230, 232], qop, resolver='vote')
    register([231], 'questionnaire.questionsWithOptions', resolver='vote')
    alias(232, '投票评选排行', '投票排行榜', '投票评选排行榜')
    register([238], 'vote.groupList', 'groupName', search='keyword')
    alias(238, '表决分组', '表决组', '议事表决分组')
    register([233], 'vote.list', parent=238, parentKey='groupId', business='表决分组', check='vote')
    register([239], 'election.list')
    alias(239, '选举详情', '选举投票')
    register([277], 'process.form.list', sizeParam='limit', check='application')
    alias(277, '审批申请', '提交审批申请', '审批表单填写')

    # C4, C16: an activity, a sign-up configuration and an attendee are different objects.
    activity = [5, 81, 82, 83, 84, 85, 86, 87, 92, 98, 102, 106, 107, 109, 111, 234]
    for n in activity + [113, 116]:
        register([n], 'activity.list', key='subjectId' if n == 102 else 'suId' if n in (86, 113) else 'id', resolver='activity')
    for op in ['homeIcon.activityList', 'activity._id_.detailV3', 'signUp.signUpInfoBySuId', 'signUp.signInfo']:
        source(op)
    register([88], 'banquet.tableList', 'tableName', key='banquetId', resolver='table', parent=5, parentKey='activityId', business='活动')
    register([100], 'banquet.tableList', 'tableName', key='tId', resolver='table', parent=5, parentKey='activityId', parentField='aId', business='活动')
    source('banquet.resourceList')
    alias(88, '宴会同桌人员')
    alias(100, '活动资源分组', '活动分组人员')
    alias(82, '活动日程')
    alias(84, '活动本人报名', '活动报名填写')
    alias(85, '活动报名人员')
    alias(102, '报名信息查询', '活动报名信息查询')
    alias(103, '活动照片直播', '直播相册')
    alias(106, '活动比赛对阵')
    alias(107, '活动成绩排名')
    alias(113, '活动专家提交信息')
    alias(116, '活动现场收款')
    for code, group in [(2, '培训'), (3, '考试'), (4, '展会')]:
        variant(84, 'type', code, group + '本人报名', group + '报名填写')
        variant(92, 'type', code, group + '多人报名')
        variant(98, 'type', code, '我的' + group + '报名')
    variant(98, 'type', 5, '我的继续教育报名')
    for code, group in [(1, '活动'), (2, '培训'), (3, '考试')]:
        variant(111, 'type', code, group + '单位报名')
    for op in ['training.courseDetail', 'exhibition.detail', 'continueEducation.detail', 'adSpace.detail']:
        source(op)
    variant(152, 'type', 1, '活动评论', '活动评论列表')
    register([152], 'activity.list', resolver='activity')
    register([26], 'knowledgeRace.getKnowledgeRaceList', args=dict(publishStatus=1))
    register([27], 'knowledgeRace.getKnowledgeRaceList', key='raceId', args=dict(publishStatus=1), check='rank')
    source('knowledgeRace.getKnowledgeRaceDetail')
    alias(26, '知识竞赛详情')
    alias(27, '知识竞赛排行榜', '知识竞赛排行')
    register([28], 'knowledgeRace.getRaceExamList', parent=26, business='竞赛', parentKey='raceId',
             value='examinationId', parentField='raceId')
    alias(28, '竞赛轮次', '竞赛试卷')
    register([29, 30, 31, 213], 'dailyAnswer.list')
    alias(29, '每日答题详情')
    alias(30, '每日答题排行榜')
    alias(31, '每日答题历史得分')
    register([33, 34], 'exhibition.list', args=dict(publishStatus=1))
    alias(33, '展会详情', '展览详情', '展会报名')
    register([35], 'product.list', 'productName', search='productName', args=dict(audit=1, online=True), check='product')
    register([215], 'training.courseList', args=dict(publishStatus=1), search='title')
    alias(215, '在线培训课程详情')
    register([222], 'training.sections', key='sectionId', shape='array', parent=215,
             parentKey='courseId', parentField='id', business='培训课程')
    alias(222, '培训课程章节', '课程章节详情')
    register([216], 'onlineClassroom.list', parent=215, parentKey='courseId', parentField='courseId',
             business='培训课程', args=dict(publishStatus=1), check='lesson')
    alias(216, '培训课时', '课程视频', '视频课时')
    register([214, 218, 219, 221], 'examination.list', args=dict(publishStatus=1, type=1), search='title')
    register([212], 'examination.list', key='examinationId', args=dict(publishStatus=1, type=1), search='title', check='exercise')
    source('examination.detail')
    alias(212, '考试刷题', '在线刷题')
    variant(212, 'mode', 'wrong', '考试错题集', '错题集')
    alias(214, '考前说明', '考试说明')
    register([224], 'continueEducation.list', search='title')
    register([225], 'continueEducation.list', key='eduId', search='title')
    register([226], 'continueEducation.packageList', shape='array', key='pkgId', parent=224,
             parentKey='educationId', parentField='eduId', business='继续教育项目', check='package')
    register([228], 'continueEducation.courseList', search='title')
    alias(224, '继续教育项目详情')
    alias(225, '继续教育选课', '继续教育课程包列表')
    alias(226, '继续教育套餐报名', '继续教育课程包报名')
    register([247, 269, 271, 272], 'declaration.list', args=dict(publishStatus=1), search='title')
    register([270], 'declaration.list', key='declarationId', args=dict(publishStatus=1), search='title')
    alias(247, '项目专家评审列表')
    alias(270, '项目申报填写', '申报填写', '申报表填写')
    alias(271, '项目申报记录', '我的申报记录')
    alias(272, '项目互评', '项目互评列表')

    # C4, C13, C16: collections and list filters use different identifiers than articles and individual records.
    register([9, 256], 'infoApp.article.getDistinctList', args=dict(publishStatus=1), search='title', size=10)
    alias(256, '文章海报')
    register([36], 'member_guide.list', 'userName', key='articleId', args=dict(online=1),
             sizeParam='limit', search='name', branch=True)
    alias(36, '会员风采文章')
    register([155], 'companyShow.list', 'companyName', args=dict(type=1, status=2))
    register([156], 'companyShow.list', args=dict(type=3, status=2))
    alias(156, '招商项目详情', '项目招商详情')
    register([167], 'member.service.list', 'serviceTitle', shape='array', args=dict(publishStatus=True))
    register([204], 'member.service.list', 'serviceTitle', key='serviceId', shape='array', args=dict(publishStatus=True))
    alias(167, '服务窗口详情', '服务详情')
    alias(204, '服务申请表单', '服务咨询填写')
    register([169], 'member.service.type.list', 'name', shape='array', args=dict(publishStatus=True, type=1), category=True)
    register([170], 'partyMember.list', 'username', shape='array')
    alias(170, '党组成员详情')
    register([171], 'adSpace.list', shape='array', check='advert')
    alias(171, '广告位详情')
    register([172, 177, 183, 208], 'cert.certList', 'certName', key='certId', shape='array')
    alias(177, '证书查询', '证书模板查询')
    alias(183, '人员证书查询')
    variant(183, 'searchType', 2, '人员证书查询', '个人证书查询')
    variant(183, 'searchType', 1, '企业证书查询', '单位证书查询')
    register([175], 'onlineClassroom.list', args=dict(publishStatus=1, courseId=0), search='title')
    alias(175, '在线课堂视频详情', '在线课堂详情')
    register([179, 187, 197, 255], 'infoApp.category.categoryList', 'categoryName', key='categorySn',
             value='categorySn', shape='tree', category=True, args=dict(type=1, online=True))
    register([188], 'infoApp.category.categoryList', 'categoryName', key='parentSn',
             value='categorySn', shape='tree', category=True, args=dict(type=1, online=True))
    register([174], 'infoApp.category.categoryList', 'categoryName', key='categorySn',
             value='categorySn', shape='tree', category=True, args=dict(type=2, online=True))
    alias(197, '栏目文章列表', '分类文章列表')
    register([191], 'infoApp.infoQuery.list', key='infoId')
    alias(191, '信息查询入口', '信息查询表')
    register([103], 'album.list', key='albumId', args=dict(online=True, type=1), search='keyword', sizeParam='limit', branch=True, check='album')
    register([283, 286], 'album.list', args=dict(online=True), search='keyword', sizeParam='limit', branch=True, check='album')
    alias(283, '音频播放')
    alias(286, '相册详情', '照片相册详情')
    alias(286, '视频相册详情', '视频详情')
    register([243], 'expert.guideList', 'username', args=dict(publishStatus=True), search='keyword')
    register([244], 'expert.list', 'username', args=dict(status=0), search='keyword')
    register([249], 'expert.list', 'username', key='expertId', args=dict(status=0), search='keyword')
    register([138], 'point.ruleList', key='ruleId', check='point')
    variant(138, 'pointType', 2, '会员积分规则')
    variant(138, 'pointType', 3, '专家积分规则')
    register([135, 176, 185, 267], 'chamber_branch.list', 'branchName', key='branchId', shape='list', check='branch')
    register([266], 'chamber_branch.settleList', 'branchName', search='branchName')
    alias(185, '分支机构详情', '分会详情', '专委会详情', '分支详情')
    alias(266, '入驻协会详情')
    register([72, 193, 195, 196], 'practitionerType.typeList', 'typeName', key='typeId', shape='array', check='practitionerType', category=True)
    register([194], 'practitionerType.typeList', 'typeName', key='practitionerType', shape='array', check='practitionerType', category=True)
    alias(72, '从业登记')
    register([73, 198, 199, 200], 'practitioner.userList', 'username', key='practitionerId', search='keyword', check='practitioner')
    alias(73, '从业人员评价记录')
    alias(199, '从业人员名片')
    register([38], 'user_apply_config.applyTypes', 'typeName', key='memberType', shape='array', check='membership', value='memberType')
    alias(38, '入会申请填写', '入会申请表填写')
    register([49, 50], 'user.manage.getPersonList', 'username', key='userId', value='userId', search='keyword')
    alias(49, '个人名片')
    register([56], 'user.manage.getCompanyList', 'companyName', key='companyId', value='companyId', search='keyword')
    alias(56, '单位名片', '企业主页')
    register([44], 'memberOffer.offerList', 'username', key='offerId', search='keyword')
    register([57], 'receiptMessage.list', search='title', args=dict(sendStatus=1), check='receipt')
    alias(57, '回执消息详情')
    register([143, 144], 'apply.template.list', key='applyTemplateId', sizeParam='limit', check='departure')
    alias(144, '退会申请前言')
    register([153], 'infoApp.chamber_guide.list', 'categoryName', key='sn', value='categorySn', shape='list', category=True, branch=True)
    alias(153, '协会介绍栏目', '商会介绍栏目')
    register([123], 'point.pointList', 'username', key='userId', value='userId', search='username', sizeParam='limit', check='points')
    variant(123, 'type', 1, '用户积分明细')
    variant(123, 'type', 2, '会员积分明细')
    register([190], 'product.list', 'productName', search='productName', args=dict(audit=1, online=True), check='product')
    alias(190, '编辑产品')
    for num, kind in {149: 4, 163: 22, 181: 5, 184: 13, 210: 6, 242: 1, 282: 3, 285: 3}.items():
        register([num], 'classification.tagTree', 'tagName', key='tagId', shape='tags', args=dict(type=kind), category=True)
    alias(163, '产品分类列表', '产品标签列表')
    alias(181, '文件分类列表')
    alias(184, '证书分类')
    alias(282, '音频分类')
    alias(285, '相册列表', '视频相册列表')
    register([148], 'classification.tagTree', 'tagName', key='tagName', shape='tags', category=True, check='supplyTag')
    variant(148, 'type', 1, '供求标签', '供求分类')
    variant(148, 'type', 3, '项目合作标签', '项目合作分类')
    register([186], 'tag.groupList', 'groupName', key='tagGroupIds', category=True, check='directory')
    # C4, C13, C16: only the generation workflow can request an approved list call with side effects.
    for num, op, detail, reason in [
        (150, 'periodical.getList', 'periodical.getDetail', '会刊列表可能初始化协会角色。'),
        (146, 'supplyDemand.list', 'supplyDemand.detail._id_', '供求列表可能回填展示浏览量。'),
        (182, 'specialFile.list', None, '文件列表可能初始化协会角色。'),
    ]:
        if operations[op]['effect'] != 'write' or operations[op]['service'] != 'admin':
            raise ValueError('C13: 重新核对此列表的副作用 ' + op)
        pages[num]['lookup'] = dict(mode='approval', listOp=op, reason=reason, key='id')
        if detail:
            pages[num]['lookup']['op'] = source(detail)
    alias(182, '专项文件详情', '专项文件查看')
    alias(146, '供求信息详情')
    variant(146, 'type', 2, '项目合作详情')
    for num in [165, 180, 261, 262]:
        pages[num]['lookup'] = dict(mode='configured', reason='按当前协会的首页入口名称读取配置。', op=source('homeIcon.list'))
    for num in [127, 129, 119, 274]:
        pages[num]['lookup'] = dict(mode='variant', reason=pages[num]['entryReview']['reason'])
    variant(127, 'activeScoreboardVis', 'true', '用户积分排行榜')
    pages[127]['selectors'][-1]['fields']['contributionScoreboardVis'] = 'false'
    variant(127, 'activeScoreboardVis', 'false', '会员积分排行榜')
    pages[127]['selectors'][-1]['fields']['contributionScoreboardVis'] = 'true'

    for p in pages.values():
        review = p['entryReview']
        if 'lookup' not in p:
            mode = review['mode']
            if mode == 'required':
                mode = 'record'
            elif mode in ('optional', 'no_params'):
                mode = 'direct'
            p['lookup'] = dict(mode=mode)
            if mode == 'record':
                p['lookup']['reason'] = review['reason'] + '仅凭名称无法核实该入口，请从对应业务流程进入。'
        for sel in p.get('selectors', []):
            if set(sel['fields']) - set(p['params']) - set(review.get('callerOnly', [])):
                raise ValueError('C16: 入口类型与小程序读取字段不一致 ' + p['id'])
        p['aliases'] = list(dict.fromkeys(x for x in p['aliases'] if x != p['label']))
    data['lookupSources'] = sources
    data['lookupCounts'] = dict(Counter(p['lookup']['mode'] for p in pages.values()))
    print('C16 页面定位', data['lookupCounts'])
