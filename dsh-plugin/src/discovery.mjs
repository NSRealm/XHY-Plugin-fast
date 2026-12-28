import { analyzeIntent, BATCH_RE, FUTURE_DEFERRED_RE, GROUP_EXCLUDE_RE, GROUP_MUTATION_RE, GROUP_NOUN_RE, PAGE_CODE_RE, VOTE_PAGE_RE } from './intent.mjs';

// C10: direct writes to website public settings or modules (including order/visibility) must go through local-preview workflows.
export const SITE_PREVIEW_OPS = new Set([
  'infoApp.web.saveNavBars',
  'infoApp.web.updateGlobalSetting',
  'infoApp.web.updateHeadSetting',
  'infoApp.web.updateFootSetting',
  'infoApp.web.addModule',
  'infoApp.web.updateModule',
  'infoApp.web.deleteModule',
  'infoApp.web.move',
  'infoApp.web.updateModuleStatus',
]);

export const SITE_PREVIEW_PATHS = new Set([
  '/infoApp/web/saveNavBars',
  '/infoApp/web/updateGlobalSetting',
  '/infoApp/web/updateHeadSetting',
  '/infoApp/web/updateFootSetting',
  '/infoApp/web/addModule',
  '/infoApp/web/updateModule',
  '/infoApp/web/deleteModule',
  '/infoApp/web/move',
  '/infoApp/web/updateModuleStatus',
]);

// C4, C5: bind destructive operations to the object returned by their own read operation.
export const mutations = {
  'declaration.update': ['declaration.list', 'id', 'id', '项目申报主题'],
  'memberShip.delete': ['memberShip.list', 'membershipId', 'membershipId', '会费缴纳记录'],
  'comment.delete': ['comment.list', 'id', 'id', '评论'],
  'activity._id_.delete': ['activity.list', 'path', 'id', '活动'],
  'cert.deleteCert': ['cert.certList', 'certId', 'id', '证书模板'],
  'cert.deleteMemberCert': ['cert.searchMemberCerts', 'id', 'id', '已作废会员证书'],
  'cert.deleteMemberCerts': ['cert.searchMemberCerts', 'ids', 'id', '已作废会员证书', true],
  'cert.batchDeleteMemberCertImg': ['cert.searchMemberCerts', 'ids', 'id', '证书图片', true],
  'cert.issueMemberCert': ['cert.searchMemberCerts', 'memberCertId', 'id', '待颁发证书'],
  'cert.batchIssueMemberCert': ['cert.searchMemberCerts', 'ids', 'id', '待颁发证书', true],
  'form.delete': ['form.pageWithAnswer', 'id', 'id', '表单字段'],
  'job.delete': ['job.listV2', 'id', 'id', '会员等级或职务'],
  'user.deleteMember': ['user.memberList', 'memberId', 'memberId', '会员资格'],
  'user.deleteMember_2': ['user.memberList', 'memberId', 'memberId', '会员资格'],
  'activity_user.delete': ['activity_user.list', 'id', 'id', '报名人员'],
  'activity_user.batchDelete': ['activity_user.list', 'ids', 'id', '报名人员', true],
  'infoApp.category.delete': ['infoApp.category.categoryList', 'id', 'id', '栏目'],
  'infoApp.article._id_.delete': ['infoApp.article.list_2', 'path', 'id', '文章'],
  'infoApp.article.batchDelete': ['infoApp.article.list_2', 'articleIds', 'id', '文章', true],
};

const categories = [
  [/项目申报(?:主题|$|的?影响|会影响)/, 'declaration.update', ['declaration.list','declaration.detail']],
  [/(?:会费|缴费)(?:缴纳|缴费|支付)?(?:记录|明细)/, 'memberShip.delete', ['memberShip.list','memberShip.getRecordByMemberId']],
  [/(?:活动|相册)(?:的)?评论/, 'comment.delete', ['comment.list']],
  [/证书模板/, 'cert.deleteCert', ['cert.certList','cert.searchMemberCerts']],
  [/(?:会员证书|持证记录)(?!的?(?:图片|模板|分类|申请|审核|表单|附件|文件))/, 'cert.deleteMemberCert', ['cert.searchMemberCerts'], 'cert.deleteMemberCerts'],
  [/活动(?:$|[，。！？?]|的?影响|后|前|会影响|有何)/, 'activity._id_.delete', ['activity._id_.detailV3','activity_user.list','activity.list']],
  [/文章(?:的)?(?:栏目|分类)|新闻栏目|官网栏目|自定义栏目/, 'infoApp.category.delete', ['infoApp.category.categoryList','infoApp.article.list_2']],
  [/会员等级|会员职务/, 'job.delete', ['job.listV2','user.memberList','memberOffer.offerList']],
  [/活动报名(?:人员|记录|名单|用户|删了|删掉)|参会者|报名人/, 'activity_user.delete', ['activity_user.list','activity._id_.detailV3'], 'activity_user.batchDelete'],
  [/(?:文章|新闻动态|新闻稿|稿子)(?!的?(?:评论|模板|封面|附件|作者|图片|标签|推荐|轮播|关联|栏目|分类))/, 'infoApp.article._id_.delete', ['infoApp.article.list_2','infoApp.article._id_.detail'], 'infoApp.article.batchDelete'],
  [/会员(?:资格|记录|账号|会籍)?(?:$|[，。！？?]|的?影响|后|前|会(?!费|员)|有何影响)|从会员名单/, 'user.deleteMember', ['user.memberList']],
];

export function isImpact(q) {
  return /影响|后果|波及|风险|连带|依赖关系|被哪些.*使用|删除前|删掉后|能否删除|删除后|删除会(?!员)|删了会/.test(q);
}

// C4, C5: resolve only a single retired object followed by an affirmative command.
// An explicit prohibition, multiple objects or a question must not yield a write suggestion.
function retiredObject(intent, readOnly) {
  const [state, command] = intent.clauses;
  if (readOnly || intent.clauses.length !== 2 || !state.negated || command.negated
      || intent.forbiddenActions.size || /[不要请勿别禁删或和及、]/.test(state.compact.split('不用')[0])) return null;
  const match = state.compact.match(/^(?:[这那该][次份条个场项张])?([一-龥]{2,12}?)(?:里有一[个份条张]([一-龥]{2,8}?))?(?:确定)?不用(?:在前台展示|再展示)?了$/);
  if (!match) return null;
  const [, noun, item] = match;
  if (item && !noun.endsWith(item.replace(/^(?:老|旧)/, ''))) return null;
  if (/^(?:请|先|直接)*下线$/.test(command.compact)) return { noun, verb: '下线' };
  if (/^(?:请|先|直接)*(?:把|将)?(?:这[份条张个]|它)(?:删掉|删除)$/.test(command.compact)) return { noun, verb: '删除' };
  return null;
}

export function taskRoute(query, readIntent) {
  const intent = analyzeIntent(query);
  const q = intent.compact;
  // C4, C5: never fall back to raw text when positive clauses are empty (fully negated instruction).
  const pos = intent.positiveText;
  const effectiveRead = Boolean(readIntent || intent.fullyNegated);
  const impact = isImpact(q);
  const removing = intent.spokenVerb === '删除' || /删除|移除|移出(?:去)?|踢出|撤掉|撤出|拿掉|删掉|删去|清除|清掉|去掉/.test(pos);
  const batch = BATCH_RE.test(pos || q);
  const read = (ids, note) => ({ ids, readOnly: true, note });
  const clarify = note => ({ ...read([], note), referent: retiredObject(intent, effectiveRead || impact) });
  // C4, C5: a pronoun left after negation filtering does not identify a record or authorize a bulk change.
  const unresolved = pos.replace(/(?:[这那该](?:一|几)?[份条张个项篇位名场笔组]|这些|那些|它们?)/g, '');
  if (/^(?:麻烦|请|帮我|帮忙|直接|先|把|将|给我|都|一起|全部)*(?:下线|上线|停用|启用)(?:一下|吧|了)*$/.test(unresolved))
    return clarify('请明确要调整状态的业务对象。');
  // C4, C13: the product chooser searches association companies without filtering by registration.
  if (!removing && !impact && (!intent.hasPositiveWriteAction || intent.action === 'export') && /展会|展览会/.test(pos)
      && /单位|公司|企业/.test(pos) && /报(?:了|过|上)?名|参展单位/.test(pos)
      && !/产品|选品|企业展示|发布单位|候选|搜索框|小程序|二维码/.test(pos)) {
    return read(['exhibition.exhibitionUsers'],
      '未找到直接返回展会报名单位的接口。用 exhibitionId 逐页读取 data.list，按 data.total 核对总数，核对协会与展会后按 companyName 汇总报名时填写的名称。空名称单列，同名不代表同一单位。选品搜索不按报名筛选。');
  }
  // C4, C13: only carry a discarded noun into an explicit follow-up removal with a known scope.
  if (removing) {
    const bareRemoval = /^(?:麻烦|请|帮我|帮忙|给我|劳烦|一块|一并|一起|全部|统统|直接|先|把|将)*(?:删除|删掉|移除|清掉|去掉|清除|拿掉|移出|撤掉)(?:一下|吧|了)*$/.test(unresolved);
    const previous = intent.clauses.at(-2)?.compact || '';
    const subject = previous.match(/^(.+?)都?不要(?:留)?了$/)?.[1];
    const object = bareRemoval && intent.clauses.length === 2 && intent.clauses.at(-1).compact === pos
      && subject && !/不|别|勿|禁止|保留|删|移除|去掉|以及|和|或|、/.test(subject) ? subject : pos;
    // C4, C13: keep a scoped deletion paired only with the relevant lookup.
    if (/继续教育/.test(object) && /套餐/.test(object) && !/课程|考试|报名|费用项|字段|表单/.test(object)
        && (!bareRemoval || /套餐$/.test(object))) {
      const checks = ['continueEducation.packageList', 'continueEducation.packageDetail'];
      if (effectiveRead || impact || batch || BATCH_RE.test(object) || /这些|那些|所有/.test(object)) return read(checks);
      return { ids: ['continueEducation.package.delete', ...checks], readOnly: false };
    }
    if (/申报|专家评审/.test(pos) && /(?:打分|评分)类别/.test(pos) && !/评分项|分值|成员|字段/.test(pos)) {
      const checks = ['declaration.expert.score.category.allCategory', 'declaration.expert.score.category.list'];
      if (effectiveRead || impact || batch) return read(checks);
      return { ids: ['declaration.expert.score.category.delete', ...checks], readOnly: false };
    }
    if (bareRemoval && (object === pos || !/问卷.*(?:题目|道题|问题)$/.test(object))) return clarify('请明确要移除的业务对象。');
    if (/问卷/.test(object) && /题目|道题|问题/.test(object) && !/选项|分值|字段|得分/.test(object)) {
      const checks = ['questionnaire.questionsList'];
      if (/答案|答卷|提交记录/.test(object)) return read(checks, '删除答案和删除题目影响范围不同，请先明确目标用户和提交记录。');
      if (effectiveRead || impact) return read(checks);
      return { ids: [BATCH_RE.test(object) ? 'questionnaire.batchDeleteQuestion' : 'questionnaire.deleteQuestion', ...checks] };
    }
    if (/专家/.test(pos) && !/评审|申报|项目|组|分配|申请|分类|抽取|抽签|标签|风采|字段|证书|打分|评分|模板|活动|报名|表单/.test(pos)) {
      if (/手机|号码|电话|邮箱|照片|职称|职位|职务|任职|头像|地址|单位|附件/.test(pos)
          || !/专家(?:资料|信息|档案|记录|库)?(?:$|[，。！？?]|一次性|一并|批量|全部|一起|删|移除|清掉|去掉)/.test(pos))
        return read(['expert.list', 'expert.formPages'], '核对专家的具体字段，不能删除整条专家记录。');
      if (effectiveRead || impact) return read(['expert.list']);
      return { ids: [batch ? 'expert.batchDelete' : 'expert.delete', 'expert.list'] };
    }
  }
  // C13: available carousel categories are distinct from eligible articles or existing slides.
  if (effectiveRead && /轮播|焦点图/.test(pos) && /栏目/.test(pos) && /可选|可关联|能挂|哪些|栏目树/.test(pos)
      && !/文章|下线|删除|移除/.test(pos)) return read(['infoApp.homeSlide.categoryList']);
  // C13, C16: keep page codes distinct from login, signature, scene and attendance codes.
  if (!removing && !/短信|scene|场景参数|场景码|短链|登录|签名|签到|签退|打卡|现场码|收款|报名二维码|首页和报名页|(?:证书|表决|名片|从业人员|服务窗口|协会|任职投票)(?:相关)?的?小程序(?:二维)?码/i.test(q)
      && (!/官网|网站|网页/.test(q) || /小程序/.test(q))) {
    const vote = VOTE_PAGE_RE.test(q) && !/任职投票|现场表决|投票选举/.test(q);
    const voteNote = '按用户给出的评选名 voteName、题目名 questionName、选项名 optionName 直接查询，可单传或组合。题目打开所属评选页，选项直达详情。重名先确认。';
    const page = vote || /小程序|超管|详情页|列表页|填写页|会刊|入口路径|协会简报|入会申请|问卷|信息(?:收集|搜集|采集)|文章详情|页面路径|页面.*二维码|活动介绍|活动日程|会议日程|海报版活动|产品详情|专家主页|竞赛排行榜|课程章节|继续教育|在线课堂|知识竞赛|每日答题|投稿作品|相册详情|项目展示|项目申报|申报资料|分支机构详情|培训课程|证书检索/.test(q);
    const note = vote ? voteNote : 'query 传页面名称，itemName 传业务名称，分类传 categoryName。章节、课时、投稿作品、套餐等可加 parentName。问卷或信息搜集直达表单用“问卷调查填写页”或“信息收集填写页”。重名先确认。';
    const code = /二维码|小程序码|QR码|出码|生成码/i.test(q);
    if (page && (code || /路径|路由|跳转参数|页面参数|页地址|页面地址|入口链接|页面链接|怎么跳转|如何跳转/.test(q)
        || /小程序.*(?:详情页|列表页|具体页面|页面)$/.test(q) || vote && /(?:题目|选项|评选)(?:详情)?页(?:面)?$/.test(q))) {
      if (code && !effectiveRead && !intent.negatedText && PAGE_CODE_RE.test(pos)) {
        return { ids: ['workflow.miniapp.generate_qrcode', 'super.chamber.getWxCode', 'workflow.miniapp.resolve_page'],
          readOnly: false, note: note + '方形码传 codeType=qrcode。' };
      }
      return read(['workflow.miniapp.resolve_page'], note + '离线查目录用 xhy_find(mode="miniapp")。');
    }
    if (vote && !code && !intent.hasPositiveWriteAction && /(?:投票评选|题目|选项)(?:名称|有哪些|列表)?[？?]?$/.test(q)) {
      return read(/题目|选项/.test(q) ? ['questionnaire.questionsWithOptions', 'questionnaire.questionnaireList'] : ['questionnaire.questionnaireList'],
        '按 type=2 核对评选，再用 questionnaireId 查看题目和选项。');
    }
  }
  // C4, C13: creating the questionnaire itself does not add questions or assign respondents.
  if (!effectiveRead && !impact && !removing && intent.action === 'create' && /问卷/.test(pos)
      && !/题目|道题|问题|选项|参与|人员|指定|答卷|答案|记录|导入|复制|拷|克隆|副本|照搬|表单|字段|投票|题库|分组|二维码|分类|链接/.test(pos)) {
    return { ids: ['questionnaire.addQuestionnaire', 'questionnaire.questionnaireList'], readOnly: false };
  }
  // C4, C5, C13
  if (!impact && !removing && !intent.negatedText && !intent.hasReadOnlyPositive) {
    if (!effectiveRead && /任职/.test(pos) && /批量|名单|excel|csv/i.test(pos) && /导入|新增|补关联/.test(pos) && !/候选|申请|模板|离任/.test(pos)) {
      return { ids: ['workflow.offer.import'], readOnly: false, note: '先预览任职机构、职务和会籍，已有任职只补关联用 action=link。' };
    }
    if (!effectiveRead && /申报书|项目申报|申报项目/.test(pos) && /创建|搭建|新建|配置/.test(pos) && /模板|word|申报书|分页/i.test(pos) && !/已有|既有|更新|修改|专家|评审/.test(pos)) {
      return { ids: ['workflow.declaration.project'], readOnly: false, note: '按业务计划搭建新申报。先检查 Word 并用 stage=preflight 验证模板。' };
    }
    if (!effectiveRead && /申报|mms|申请人|虚构/i.test(pos) && /测试答卷|虚构.*答卷|测试填报/.test(pos) && !/考试|问卷/.test(pos)) {
      return { ids: ['workflow.declaration.test'], readOnly: false, note: '申请人虚构测试先用 stage=scaffold，测试草稿和正式提交分别核对。' };
    }
    if (
      (/^(?:请|帮我|麻烦|帮忙|给我)*(?:生成|导出|下载)(?!过)[^，。]*申报(?:表|书|答卷)/.test(pos) ||
        /^(?:请|帮我|麻烦|帮忙|给我)*(?:把|将|为|对)[^，。]*申报(?:表|书|答卷)[^，。]*(?:生成|导出|下载)(?!过)/.test(pos)) &&
      !/(?:的那|是否|了没|过的|吗|没有|[?？]|谁导出|导出的|导出过)/.test(pos) &&
      /word|docx|验收|核验|答卷/i.test(pos) &&
      !/模板列表|专家|评审|历史|任务/.test(pos) &&
      (!effectiveRead || /(?:并|再|然后)(?:核验|验收)(?:文字)?$/.test(pos))
    ) {
      return { ids: ['workflow.declaration.export'], readOnly: false, note: '根据原答卷生成 Word，须指定项目、答卷、模板和 expectedText。' };
    }
  }
  if (GROUP_NOUN_RE.test(q) && !GROUP_EXCLUDE_RE.test(q)
      && (impact || effectiveRead || removing || GROUP_MUTATION_RE.test(pos) || /(?:审批|流程)组(?:成员|人员|名单)/.test(q))) {
    const reads = ['process.groupDetail', 'process.userGroupList', 'process.groupUsers'];
    const note = '审批组以整组保存。先读 process.groupDetail，保留全部应留成员（users[] 每项须传 userId），遗漏成员会被移除，空名单会清空成员。';
    if (impact || effectiveRead) return { ...read(reads, note), inspect: 'process.saveGroupUser' };
    return { ids: ['process.saveGroupUser', 'process.groupDetail'], readOnly: false, note };
  }
  if (!removing && /专家/.test(pos) && /修改|编辑|更新|改/.test(pos) && /手机号|电话|邮箱|职称|地址|证件照|照片|寸照|头像|单个字段|字段答案/.test(pos) && !/申请|导入|导出|表单字段|字段池|证书/.test(q)) {
    const note = '修改专家单个字段答案使用 expert.updateSingleFieldAns；修改整页资料使用 expert.save（须组装 formPages）。';
    if (impact || effectiveRead) return { ...read(['expert.list', 'expert.formPages'], note), inspect: 'expert.updateSingleFieldAns' };
    return { ids: ['expert.updateSingleFieldAns', 'expert.save', 'expert.list'], readOnly: false, note };
  }
  // C4, C13: an expert profile and a project assignment have different targets.
  const profile = /(?:新增|新建|创建|添加|新录|录入|修改|编辑|更新|保存)(?:一个|一名|一位|这个|这位|该)?(?:评审)?专家(?:的)?(?:资料|信息|档案)?(?:$|[，。！？?]|的?影响|前|后|会)/.test(pos || q)
    || /专家/.test(pos) && /建(?:一下|个)?档/.test(pos);
  if (!removing && profile
      && !/页签|字段|排序|风采|标签|编号|证书|分类|申请|导入|导出|抽签|抽取|离库|表单|组|打分|评分|评审(?!专家)|申报|项目|分配|指派/.test(q)) {
    const note = '专家编辑页统一使用 expert.save，编辑传 expertId，新增和修改都要组装 formPages。';
    if (impact || effectiveRead) return { ...read(['expert.list', 'expert.formPages'], note), inspect: 'expert.save' };
    return { ids: ['expert.save', 'expert.formPages'], readOnly: false, note };
  }
  // C4, C13: adding a category and changing an existing one use separate console operations.
  if (!removing && /自定义栏目|栏目.{0,12}自定义/.test(pos)
      && !/模块|文章|新闻稿|绑定|排序|顺序|移动|上移|下移|轮播|模板|子站|批量/.test(pos)) {
    const newTarget = /设[成为][^，。]{0,10}一?个新(?:的)?自定义栏目/.test(pos) && !/修改|编辑|更新|更名|改名|已有/.test(pos);
    const adding = newTarget || intent.positiveActions.has('create');
    const editing = !newTarget && intent.positiveActions.has('update');
    if (adding || editing) {
      const checks = ['infoApp.category.categoryList'];
      if (impact || effectiveRead || adding === editing) return read(checks);
      return { ids: [adding ? 'infoApp.category.add' : 'infoApp.category.update', ...checks], readOnly: false };
    }
  }
  if (/商会指南/.test(q) && /排序|顺序|上移|下移|往前|往后|挪|拖拽/.test(q)) {
    const note = '商会指南排序和拖拽都取行内 categoryId 作为 id，传入 sortOrder。不要传文章 id。';
    if (impact || effectiveRead) return { ...read(['infoApp.category.categoryList'], note), inspect: 'infoApp.category.move' };
    return { ids: ['infoApp.category.move', 'infoApp.chamber_guide.updateSort'], readOnly: false, note };
  }
  if (/问卷/.test(q) && /(?:答案|选项).*(?:占比|比例|百分比|百分之几)|(?:占比|比例|百分比|百分之几).*(?:答案|选项)/.test(q)) {
    return read(['form.answerStat', 'questionnaire.questionAndAnswerPercentage'],
      '答题统计页面传 formId 和 subjectType=7，不要把问卷 id 直接当作表单 id。');
  }
  if (!removing && !/新增|新建|创建|添加|修改|编辑|更新|保存/.test(pos) && /(?:查询|查看)?专家分类(?:列表)?[？?。]?$/.test(q)) {
    return read(['classification.getList', 'classification.list'],
      '专家列表在 expertList.vue 第 717 行查询专家分类，传 type=1 及分页参数。');
  }
  if (/(?:问卷)?题目(?:的)?(?:分值|计分)(?:配置|设置)?/.test(q) && !/考试/.test(q)) {
    const note = '后端未匹配且前端入口未触发（题库 scoreSet 按钮已注释），题目分值不能改用协会积分设置（point.*）或修改题目选项。';
    if (impact) return read(['questionnaire.questionsList'], note);
    if (effectiveRead || !/修改|设置|保存|更新|调整/.test(pos)) return { ids: ['questionnaire.scoreConfig'], readOnly: true, note };
    return { ids: ['questionnaire.updateScoreConfig'], readOnly: false, note };
  }
  if (!removing && /(?:专家|评委).{0,10}(?:抽签|抽取)|(?:抽签|抽取).{0,10}(?:专家|评委)/.test(q)
      && /(?:继续|接着|沿用|再抽|抽一轮)/.test(pos) && !/回避|清空|结果|列表|历史|详情/.test(q)) {
    const note = '按抽取记录继续执行专家抽签统一使用 expertExtract.saveAndExtract（切勿误用 expertExtract.markAvoided，那是标记抽签回避）。';
    if (impact || effectiveRead) return { ...read(['expertExtract.recordList', 'expertExtract.list'], note), inspect: 'expertExtract.saveAndExtract' };
    return { ids: ['expertExtract.saveAndExtract', 'expertExtract.extract'], readOnly: false, note };
  }
  if (!removing && /导出/.test(pos || q) && /专家评审(?:记录|评语)/.test(q) && !/汇总|统计|申报表|附件|评分/.test(q)) {
    const note = '申报记录页导出详情与专家评审记录使用 declaration.expertCommentExport 提交异步任务，按筛选范围或所选记录导出。';
    if (impact || effectiveRead) return { ...read(['declaration.list', 'declaration.detail'], note), inspect: 'declaration.expertCommentExport' };
    return { ids: ['declaration.expertCommentExport', 'declaration.exportRecordExpertAudit'], readOnly: false, note };
  }
  // C4: strictly separate company/enterprise admin from association backend admin; never escalate or misroute revocations.
  if (intent.fullyNegated && /管理员|管理账号/.test(q)) {
    return read(['chamber_admin.adminList', 'user.manage.getCompanyList'], '当前语句为否定或禁止执行指令，仅提供只读查看。');
  }
  if (intent.adminKind && /新增|新建|创建|添加|修改|编辑|更新|设为|设成|设置为|指定为|升级为|任命为|变成|更换|变更|改成|换成|换给|取消|撤销|移除|解除|去掉/.test(pos)) {
    if (intent.adminKind === 'company') {
      if (/取消|撤销|移除|解除|去掉/.test(pos) && !/更换|改为|换成|设为|设置为|指定|变成/.test(pos)) {
        return read(
          ['user.manage.getCompanyList', 'user.manage.getPersonList'],
          '后台没有单独取消单位管理员权限的接口；user.manage.changeCompanyAdmin 仅支持将单位管理员更换为其他人员，请先确认接任人员。',
        );
      }
      const note = '设置或更换单位/企业管理员请使用 user.manage.changeCompanyAdmin（先查 user.manage.getCompanyList 与个人列表），切勿调用协会后台管理员接口 chamber_admin.updateAdmin。';
      if (impact || effectiveRead) return { ...read(['user.manage.getCompanyList', 'user.manage.getPersonList'], note), inspect: 'user.manage.changeCompanyAdmin' };
      return { ids: ['user.manage.changeCompanyAdmin', 'user.manage.getCompanyList'], readOnly: false, note };
    }
    if (intent.adminKind === 'ambiguous') {
      return read(
        ['chamber_admin.adminList', 'user.manage.getCompanyList'],
        '请先明确要修改的是协会后台管理员（chamber_admin.updateAdmin）还是单位/企业管理员（user.manage.changeCompanyAdmin），切勿混淆权限范围。',
      );
    }
    if (intent.adminKind === 'association' && !/菜单|角色列表|操作日志|详情|密码/.test(pos)) {
      const note = '管理账号页按 userId 使用 chamber_admin.updateAdmin 管理已有人员的协会后台管理员身份（含设为管理员、取消权限、分配角色和分支），先查 chamber_admin.adminList 或 user.manage.getPersonList 核对 userId。';
      if (impact || effectiveRead) return { ...read(['chamber_admin.adminList'], note), inspect: 'chamber_admin.updateAdmin' };
      return { ids: ['chamber_admin.updateAdmin', 'chamber_admin.adminList'], readOnly: false, note };
    }
  }
  // C4: activity registration fees have no delete endpoint; never substitute fee.deleteFee or misroute billing-ratio queries.
  if ((removing || /下线|下架|停用|停掉|停售|停卖|别再卖|不再卖|关闭|关掉/.test(pos)) && ((/活动|年会|峰会|会议|论坛|报名/.test(pos) && /收费|票种|报名费|票|收费档位/.test(pos)) || /早鸟票|VIP票|学生票|票种|收费档位/i.test(pos)) && !/协会服务费用|分账|比例|抽成|手续费|发票|开票|投票/.test(q)) {
    const note = '活动报名收费票种没有删除接口（切勿误用 fee.deleteFee，那是删除协会服务费用项）。先查 signUp.feeList 核对票种，再按需用 signUp.updateFeeOnline 下线。';
    if (impact || effectiveRead) return read(['signUp.feeList'], note);
    return { ids: ['signUp.updateFeeOnline', 'signUp.feeList'], readOnly: false, note };
  }
  if (!removing && /活动|年会|峰会|会议|论坛/.test(pos) && /(?:关闭|关掉|停止|结束|截止).{0,6}报名|(?:自主|线上|网上|自己)?报名(?:入口|通道|开关).{0,6}(?:关闭|关掉|停用|停掉|停止|截止)|关闭活动|(?:不让|别让|不再允许|不允许).{0,6}(?:自己|自主|线上)报名/.test(pos)) {
    const note = '关闭活动报名可先查 activity._id_.detailV3 / signUp.signUpInfoBySuId，再通过 signUp.updateSignInfo 调整自主报名开关或报名截止时间，或用 activity.online 将活动下线。';
    if (impact || effectiveRead) return read(['activity._id_.detailV3', 'signUp.signUpInfoBySuId'], note);
    return { ids: ['signUp.updateSignInfo', 'activity.online', 'activity._id_.detailV3'], readOnly: false, note };
  }
  // C10: colloquial website visual/layout edits must start with local preview before writing to backend.
  if (!removing && /官网|页脚/.test(pos) && /修改|调整|改|更换|设置|设计|自定义/.test(pos)
      && /页头|页尾|页脚|logo|标志|顶部|底部|导航|配色|主题|背景|首页布局/i.test(pos)
      && !/轮播|文章|栏目|域名|证书|ssl/i.test(q)
      && !/^(?:更新官网全局配置|修改官网(?:顶部|底部|页头|页尾)配置)$/.test(q)) {
    const note = '官网公共配置和页面修改须先调用 workflow.site.local_preview 本地预览截图并看图精修，确认后再由 workflow.site.public_update / compose_apply 写入后台，不可直接 xhy_write 底层 infoApp.web.*。';
    if (impact || effectiveRead) return read(['workflow.site.local_preview', 'workflow.site.inspect'], note);
    return { ids: ['workflow.site.local_preview', 'workflow.site.public_update', 'workflow.site.inspect'], readOnly: false, note };
  }
  // C4: follow newsEvents.vue channel distinction; require explicit channel for both adding and removing/hiding carousel items, stripping deferred future clauses ("过几天再上").
  if (/(?:轮播|滚动大图|焦点图|滚动.{0,4}图)/.test(q) && /文章|新闻|动态|轮播图|焦点图|滚动大图|首屏|这张图|该图|滚动.{0,4}图|第[一二三四五六七八九十\d]+张|首页.*轮播|轮播.*(?:撤下|下线|上线|上架|隐藏|先藏|暂停展示|暂不展示|删除)/.test(q) && !/查询|可选|可加入|可上轮播|列表/.test(q)) {
    const immediatePos = pos.replace(FUTURE_DEFERRED_RE, '');
    if (/撤下|下线|上线|上架|启用|恢复|取消|移除|删除|不展示|停用|隐藏|先藏|藏起来|暂不展示|暂停展示|先不展示/.test(immediatePos) && !/发到|放到|挂到|加入|添加到|推送|同步/.test(immediatePos)) {
      if (intent.channel === 'web') {
        const note = '官网视图轮播模块调整请先查 workflow.site.inspect 再走 workflow.site.local_preview；小程序/工作台首页轮播才使用 infoApp.homeSlide.online / delete（或优先用 workflow.carousel.set_status / delete）。';
        return read(['workflow.site.inspect', 'workflow.site.local_preview'], note);
      }
      if (intent.channel === 'miniapp') {
        const note = '先查 infoApp.homeSlide.list 核对小程序首页轮播记录 ID（slideType=0），再优先用 workflow.carousel.set_status / delete（或 infoApp.homeSlide.online / delete）。';
        if (impact || effectiveRead) return read(['infoApp.homeSlide.list'], note);
        const keepRecord = /保留|撤下|下线|隐藏|先藏|不展示|暂不展示|暂停展示|过几天再|后面再|后面还要用/.test(q) && !/永久删除|彻底删除|删掉记录/.test(immediatePos);
        return { ids: keepRecord ? ['infoApp.homeSlide.online', 'infoApp.homeSlide.list'] : ['infoApp.homeSlide.online', 'infoApp.homeSlide._id_.delete', 'infoApp.homeSlide.list'], readOnly: false, note };
      }
      return read(
        ['infoApp.homeSlide.list', 'workflow.site.inspect'],
        '请先明确要调整小程序首页轮播（workflow.carousel.set_status / infoApp.homeSlide.online）还是官网首页轮播（workflow.site.inspect -> local_preview），切勿操作错渠道。',
      );
    }
    if (/发到|放到|挂到|加入|添加到|推送|同步|上(?!线|架)/.test(immediatePos)) {
      if (intent.channel === 'miniapp') {
        const note = '小程序首页轮播使用 infoApp.homeSlide.add（小程序首页传 slideType=0，小程序活动传 slideType=2，切勿传官网 slideType=1），不会修改官网视图轮播模块。';
        if (impact || effectiveRead) return read(['infoApp.homeSlide.list'], note);
        return { ids: ['infoApp.homeSlide.add', 'infoApp.homeSlide.list'], readOnly: false, note };
      }
      if (intent.channel === 'web') {
        const note = '官网首页视图轮播模块使用 infoApp.web.addArticleToViewCarousel（先用 infoApp.web.viewCarouselSyncEligible 检查主站点是否支持）；小程序首页轮播请用 infoApp.homeSlide.add（slideType=0）。';
        if (impact || effectiveRead) return read(['infoApp.web.viewCarouselSyncEligible', 'infoApp.homeSlide.list'], note);
        return { ids: ['infoApp.web.addArticleToViewCarousel', 'infoApp.web.viewCarouselSyncEligible'], readOnly: false, note };
      }
      if (intent.channel === 'both') {
        const note = '小程序首页轮播用 infoApp.homeSlide.add（slideType=0），额外同步官网视图轮播用 infoApp.web.addArticleToViewCarousel。';
        if (impact || effectiveRead) return read(['infoApp.homeSlide.list', 'infoApp.web.viewCarouselSyncEligible'], note);
        return { ids: ['infoApp.homeSlide.add', 'infoApp.web.addArticleToViewCarousel'], readOnly: false, note };
      }
      return read(
        ['infoApp.homeSlide.list', 'infoApp.web.viewCarouselSyncEligible'],
        '请先明确要放到小程序首页轮播（infoApp.homeSlide.add，slideType=0）还是官网视图轮播模块（infoApp.web.addArticleToViewCarousel），切勿误改错误展示渠道。',
      );
    }
  }
  if (!removing && /会员/.test(pos) && !/排序|模板|配置|定义|费用|开放申请|代金券|同步|职务名称|等级名称|等级列表/.test(q) && (
      /(?:修改|调整|更改|更换|改|变更).*(?:会员的|这个会员|该会员|某个会员|某位会员|一位会员).*(?:职务|任职|等级)|(?:会员的|这个会员|该会员|某个会员|某位会员|一位会员).*(?:修改|调整|更改|更换|改|变更).*(?:职务|任职|等级)/.test(pos)
      || /(?:转到|转去|转入|转会|调到|调至|换到).*(?:分会|分支|专委会)|(?:分会|分支|专委会).*(?:转到|转去|转入|转会|调到|调至|换到)/.test(pos)
  )) {
    const note = '调整会员分支归属或修改现有任职共用 user.batchTransferMember（先查 user.memberList、memberOffer.offerList、job.listV2 确认 ID）；新增任职用 memberOffer.quickAddOffer / memberOffer.addOffer，切勿误改职务定义（job._id_.update）。';
    if (impact || effectiveRead) return read(['user.memberList', 'memberOffer.offerList', 'job.listV2'], note);
    return { ids: ['user.batchTransferMember', 'memberOffer.quickAddOffer', 'user.memberList'], readOnly: false, note };
  }
  if (!removing && /还原|回滚|恢复/.test(pos) && /刚刚|改坏|配置|修改|原数据|快照/.test(pos) && !/退会|会员资格|已删|标签页/.test(q)) {
    const note = '先用 workflow.snapshot.list 查出本地保存的改前快照 ID，再用 workflow.snapshot.restore 还原。';
    if (impact || effectiveRead) return read(['workflow.snapshot.list'], note);
    return { ids: ['workflow.snapshot.restore', 'workflow.snapshot.list'], readOnly: false, note };
  }
  if (effectiveRead && /直播.*弹幕|弹幕.*直播/.test(q))
    return read([], '直播弹幕接口会改变队列状态，无法只读查看。请先确认是否要消费弹幕。');
  if (!removing && /证书/.test(pos || q) && /颁发|发证/.test(pos || q) && !/模板|图片|分类|审核|申请|记录|时间|流程|详情|已颁发|已发证/.test(q)) {
    const op = batch ? 'cert.batchIssueMemberCert' : 'cert.issueMemberCert';
    const list = ['cert.searchMemberCerts'];
    if (effectiveRead || impact || /待颁发证书/.test(q) && !/颁发.*待颁发/.test(pos))
      return { ...read(list, '先核对持证记录的状态，state=0 才是待颁发。'), inspect: op };
    return { ids: [op, ...list], readOnly: false };
  }
  if (removing || impact) {
    // C4, C5, C13: removing a binding needs both keys. Never fall through to deleting the parent.
    if (/报名人|参会者|参会人|活动报名|报名名单|报名记录/.test(pos) && /标签|活动身份/.test(pos)) {
      const checks = ['activityTag.getCommonTags', 'signUp.existTags'];
      if (/继续教育|培训|展会|考试/.test(pos)) return read([], '请确认报名业务及标签归属，活动身份不能直接套用到其他报名名单。');
      if (impact || effectiveRead || !batch || /定义|字典|全部|所有|多个标签|标签都|所有标签/.test(pos)
          || !/(?:标签|身份).{0,6}(?:摘掉|摘除|摘下|移除|去掉|删掉)|(?:移除|摘掉|摘下|摘除|去掉).{0,22}(?:标签|身份)/.test(pos))
        return read(checks, '请核对选择的报名人和要解除的具体身份标签，不能据此删除报名记录。');
      return { ids: checks, binding: ['signUserIds', 'tagId'], readOnly: false,
        note: '仅解除所选报名人与指定标签的关系。先按当前活动核对报名人员编号和标签编号。' };
    }
    // C4, C13: the registration page can call a shared service. Only a verified link to its own list is valid.
    if (/继续教育|培训/.test(pos) && /报名/.test(pos) && !/退会|删除.*(?:套餐|模板|文章|问卷|章节)/.test(pos)) {
      const checks = [/继续教育/.test(pos) ? 'continueEducation.signUserList' : 'training.trainingUsers'];
      if (effectiveRead || impact || !batch || !/报名(?:的)?(?:人员?|记录|名单|学员)|报名.{0,12}(?:选中|勾选|勾的)/.test(pos)
          || /申请|请求|课程本身|表单|字段|标签|费用|全部|所有|考试|展会/.test(pos))
        return read(checks, '请先区分要删除的是所选报名人员、整笔报名请求还是其他配置。');
      return { ids: checks, binding: ['signUserIds'], readOnly: false,
        note: '仅删除本次选择的报名人员记录，会影响报名名额。请核对所属课程和报名人员编号。' };
    }
    if (/退会申请.*模板/.test(pos) && !effectiveRead && !impact) return { ids:['memberDepartApplyType.updateDocTemplate'], readOnly:false };
    if (/会员的?(?:个人信息|资料|信息)$/.test(q)) return read(['user.memberList'], '请明确要移除会员资格、关联用户还是某项资料。');
    if (/(?:删除|移除|删掉)(?:这个|一张|该)?证书(?:$|[，。！？?]|后|前|会|的?影响)/.test(q))
      return read(['cert.searchMemberCerts','cert.certList'], '请先明确删除的是持证记录、证书模板还是证书图片。');
    if (/证书的?图片/.test(q)) {
      const op = 'cert.batchDeleteMemberCertImg';
      const reads = ['cert.searchMemberCerts'];
      if (impact || effectiveRead || !batch)
        return { ...read(reads, '清除图片使用批量接口，须核对范围。'), inspect: op };
      return { ids: [op, ...reads], readOnly: false };
    }
    if (/活动(?:的)?人员/.test(q)) return read(['activity_user.list'], '请先明确是报名人员还是其他活动人员。');
    if (/活动报名(?:表单)?字段|文章的?评论/.test(q))
      return read(/评论/.test(q) ? ['comment.list'] : ['activity._id_.detailV3','form.pageWithAnswer'], '请核实目标页面及具体记录，不能据此删除活动或文章。');
    for (const [pattern, single, checks, multi] of categories) {
      if (!pattern.test(q)) continue;
      if (impact || effectiveRead || (batch && !multi)) {
        return { ...read(checks, '仅核对已知引用及约束，报告未查范围。'), inspect: batch && multi || single };
      }
      return { ids: [batch ? multi : single, ...checks], readOnly: false };
    }
    return null;
  }
  if (/导入/.test(q) && /会员/.test(q) && /成功|结果|是否|已导入|查不到/.test(q))
    return read(['user.memberList','workflow.member.reconcile'], '用实际在册名单或原始文件核对，不能再次导入，也不能凭当前状态证明该批次成功。');
  if (effectiveRead && (/(?:导出了|导出的|谁导出)/.test(q) || /导出(?:任务|记录|列表|历史)|导出[^，,。；;！!？?]{0,16}(?:(?:那|这|哪)?(?:条|份|个))?任务/.test(q)))
    return read(['home.exportTaskList', 'operationRecord.page'], '查询历史导出任务与文件地址请用 home.exportTaskList，查看操作人记录请用 operationRecord.page，切勿重复发起新导出任务。');
  if (/导出|导入|新增|添加|修改|设置|更新|编辑|保存|审核|发布|调整|同步|上传|取消|变更/.test(q)) return null;
  if (/会员/.test(q) && /核对|比对|对账|对照|找出差异|对一下/.test(q)) return read(['workflow.member.reconcile','user.memberList']);
  if (!/分会|活动|缴费|会费|入会|证书|退会|签到|报名|任职|分支|新增/.test(q) && /会员/.test(q)
      && /会员(?:总)?(?:人数|数量|总数|有多少|多少人|总共几|一共几|有几)|(?:多少|总共几|一共几|有几)(?:个|名|位)?(?:高级|普通)?会员/.test(q))
    return read(['workflow.member.stats','dashboard.memberOverview','user.memberJobCount']);
  if (/活动|参会者/.test(q) && !/单位统计|标签|资源|宴会|报告|收费|日程|配置|意向|专家|表决|报名表单|报名字段|签到|签退|缴费|人数|多少|详情|统计|通知/.test(q)
      && /报名(?:人员|人|者|用户|名单|列表|记录|清单)|参会者(?:列表|名单)/.test(q)) return read(['activity_user.list']);
  if (/会员证书(?:列表|名单|清单)?[？?。]?$/.test(q)) return read(['cert.memberCerts','cert.searchMemberCerts']);
  if (/发票(?:操作|日志|流水)/.test(q)) return read(['pay_notify.invoice.operateLogList']);
  if (/发票列表|开票订单|已开票的?订单/.test(q) && !/代开/.test(q))
    return read(['pay_notify.orderList','pay_notify.invoice.operateLogList'], '核对要按开票状态筛选订单，还是查看发票操作流水。');
  if (/文章列表|新闻动态列表/.test(q) && !/其他|引用|去重|审核|栏目|分类/.test(q)) return read(['infoApp.article.list_2']);
  return null;
}

export function writeRequirements(entry, params) {
  if (SITE_PREVIEW_OPS.has(entry?.id)) {
    return {
      object: '官网配置或模块',
      scope: 'site_preview',
      instruction: '禁止直接通过 xhy_write 写入官网公共配置、模块、排序或上下线状态，须先运行 workflow.site.local_preview 本地预览并看图精修，再通过 workflow.site.public_update / custom_module_save / compose_apply（支持 moduleOrder 排序与 moduleStatusChanges 上下线）写入后台。',
    };
  }
  if (entry.id === 'declaration.update' && params && (params.deleted == null || [false,0,'0','false'].includes(params.deleted))) return;
  if (entry.id === 'process.saveGroupUser') {
    return {
      object: '流程审批组',
      scope: 'group',
      source: 'process.groupDetail',
      target: 'groupId',
      key: 'id',
      recommendedWorkflows: ['workflow.approval_group.add_members', 'workflow.approval_group.remove_members', 'workflow.approval_group.create'],
      instruction: '优先使用增量安全工作流 workflow.approval_group.add_members / remove_members / create（自动保留原组员并在锁内算 diff）。若直调 xhy_write，须传 groupId、最新未消费的 process.groupDetail 回执 beforeReadId（或 targetHandle）和 task，且 users[] 每项必传 userId。',
    };
  }
  if (entry.id === 'chamber_admin.updateAdmin') {
    return {
      object: '协会后台管理员',
      scope: 'admin',
      source: 'chamber_admin.adminList',
      target: 'userId',
      key: 'userId',
      recommendedWorkflows: ['workflow.admin.grant_branches', 'workflow.admin.revoke_branches', 'workflow.admin.revoke_all'],
      instruction: '优先使用单义安全工作流 workflow.admin.grant_branches / revoke_branches / revoke_all（自动基于 adminList 计算 identityList 与分支差异）。若直调 xhy_write，须传必填 userId、beforeReadId/targetHandle 与明确 task（可附 intentSpec）。',
    };
  }
  if (entry.id === 'user.manage.changeCompanyAdmin') {
    return {
      object: '单位管理员',
      scope: 'company_admin',
      source: 'user.manage.getCompanyList',
      target: 'companyId',
      key: 'id',
      recommendedWorkflows: ['workflow.company_admin.transfer'],
      instruction: '优先使用安全工作流 workflow.company_admin.transfer（接收 company 句柄与 person_user 句柄，拒绝 memberId 混用）。若直调 xhy_write，须传 beforeReadId/targetHandle 与 personReadId/personHandle 并由宿主确认；后台不支持单独取消单位管理员权限。',
    };
  }
  if (entry.id === 'infoApp.homeSlide.add') {
    return {
      object: '首页轮播图',
      scope: 'slide',
      recommendedWorkflows: ['workflow.carousel.publish'],
      instruction: '优先使用安全工作流 workflow.carousel.publish（按枚举 channel=miniapp_home / miniapp_activity / web_home / web_view_carousel 自动路由与填 slideType）。若直调 xhy_write，须传合法 slideType（0=小程序首页且必传 articleId、1=官网首页、2=小程序活动）与明确渠道 task。',
    };
  }
  if (entry.id === 'infoApp.homeSlide.online') {
    return {
      object: '首页轮播图上下线',
      scope: 'slide_online',
      source: 'infoApp.homeSlide.list',
      target: 'id',
      key: 'id',
      recommendedWorkflows: ['workflow.carousel.set_status'],
      instruction: '优先使用安全工作流 workflow.carousel.set_status（强类型渠道句柄 + 线上状态无变化拦截）。若直调 xhy_write，须先查 infoApp.homeSlide.list 传 beforeReadId/targetHandle 核对渠道与 publishStatus（0=下线，1=上线）。',
    };
  }
  if (entry.id === 'infoApp.homeSlide._id_.delete') {
    return {
      object: '首页轮播图',
      scope: 'slide_delete',
      source: 'infoApp.homeSlide.list',
      target: 'path',
      key: 'id',
      recommendedWorkflows: ['workflow.carousel.delete'],
      instruction: '优先使用安全工作流 workflow.carousel.delete（单编号展开路径防路径与参数冲突）；若仅需撤下请用 workflow.carousel.set_status。若直调 xhy_write，须先查 infoApp.homeSlide.list 传 beforeReadId/targetHandle 与明确删除 task。',
    };
  }
  if (entry.id === 'form.deleteByFieldName') {
    return {
      object: '业务表单字段（按名称取消勾选）',
      scope: 'form_delete_by_name',
      source: 'form.pageWithAnswer',
      target: 'formId',
      key: 'formId',
      recommendedWorkflows: ['workflow.field.remove_from_business_form'],
      instruction: '优先使用安全工作流 workflow.field.remove_from_business_form（mode="by_name"，代码层面拒绝源字段池）。若直调 xhy_write，禁止传入源字段池 formId，须传 configReadId、beforeReadId/targetHandle（动态表单另传 formSourceReadId）。',
    };
  }
  if (entry.id === 'form.deleteApplyField') {
    return {
      object: '申请字段配置',
      scope: 'apply_field_delete',
      source: 'expertApply.getExpertApplyFields',
      target: 'id',
      key: 'id',
      recommendedWorkflows: ['workflow.field.remove_apply_field'],
      instruction: '优先使用安全工作流 workflow.field.remove_apply_field（显式传 applyType="expert"|"offer" 与对应申请字段句柄）。若直调 xhy_write，须先查 expertApply.getExpertApplyFields 或 memberOffer.getApplyFields 传 beforeReadId/targetHandle 与 task。',
    };
  }
  if (entry.id === 'memberDepartApplyType.updateDocTemplate') {
    if (params?.docTemplate?.trim?.()) return;
    return { instruction:'仅移除退会申请模板时传 task 并确认，设置模板须传 docTemplate。' };
  }
  const rule = mutations[entry.id];
  if (rule) {
    const [op, target, key, object, batch] = rule;
    return { object, scope: batch ? 'batch' : 'single', source: op, target, key,
      ...(entry.id === 'form.delete' ? { recommendedWorkflows: ['workflow.field.remove_from_business_form', 'workflow.field.delete_from_source_pool'] } : {}),
      instruction: (entry.id === 'declaration.update' ? '仅删除时传 deleted=true。' : '') + '先用同一身份查询 '+op+'，传 beforeReadId（或 targetHandle）和原始任务 task。'+
        (object === '已作废会员证书' ? '仅选 state=2 的持证记录。' : '') +
        (object === '待颁发证书' ? '仅选 state=0 的持证记录。' : '') +
        (entry.id === 'form.delete' ? '优先使用单义安全工作流：仅删业务表单请用 workflow.field.remove_from_business_form，确认全局级联删源字段池请用 workflow.field.delete_from_source_pool。若直调 xhy_write，字段池另传 configReadId 及 poolKey；业务表单传 configReadId 与 formId（动态表单另传 formSourceReadId，指定来源池另传 poolReadId）。' : '') };
  }
  if (entry.effect !== 'read' && (entry.searchAction === 'delete' || /^(?:批量|逻辑|彻底|永久|软)?(?:删除|移除)/.test(entry.summary) || /delete|remove/i.test(entry.path)))
    return { instruction:'删除前提供原始任务 task，核对业务对象、范围和目标编号并确认。' };
}

export function distinct(items) {
  const seen = new Set();
  return items.filter(e => {
    const key = e.path ? [e.service,e.method,e.path,e.encoding,e.effect,!!e.discoveryOnly].join(' ') : e.id;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
