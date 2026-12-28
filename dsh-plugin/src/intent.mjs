// C1, C4, C5, C10, C13: single shared structured intent, read/write boundary, and facet engine consumed by discovery, field routing, and write verification.

export const GROUP_NOUN_RE = /(?:审批|流程(?:用户|评审)?|评审)组|初审(?:这)?组|复审(?:这)?组|终审(?:这)?组/;
export const GROUP_EXCLUDE_RE = /党组|通知用户组|资源组|专家评审|工作组|项目申报|申报记录|评审小组|评审轮次|评审组分配|分配(?:情况|状态|结果)/;
export const GROUP_MUTATION_RE = /保存|更新|修改|维护|调整|新增|新建|创建|添加|加人|加进|加入|拉进|拉入|移入|移出(?:去)?|移除|踢出|删除|删掉|删去|去掉|清空|清除/;
// C4, C5: "新增审批组成员张三" targets an existing group's members, never creating a new group.
export const GROUP_CREATE_RE = /(?:新增|新建|创建)(?:一个|个)?(?:新的?)?(?:审批|流程(?:用户|评审)?|评审)组(?!成员|人员|组员|名单|的?(?:成员|人员|组员|人))/;
export const GROUP_EXISTING_HINT_RE = /加进|加入|拉进|拉入|移入|移出(?:去)?|移除|踢出|删除|删掉|清空|清除|修改|编辑|更新|维护|调整|初审|复审|终审|该组|这个组|这组|已有|组成员|组人员|组组员|组里|组内/;

// C4: mask only genuine non-negation compounds containing "别" (clause-final/noun-position 类别/性别/级别 and fixed adverbs/verbs like 分别/特别/识别/别名/别人/别的) so any remaining "别+<汉字>" is unconditionally imperative negation without fragile prefix blacklists.
const NON_NEGATION_BIE_COMPOUND_RE = /(?:[类性级组区差科界职国派]别(?=$|[，,。；;！!？?]|字段|名|称|值|表|列表|项|的|和|与|或|等|中|里|内|上|设置|配置|信息|属性|管理|统计|说明|要求|范围|问题|类型|分类|顺序|排序|筛选|条件)|(?<![这那哪一两三四五六七八九十几每某])个别|分别|特别|识别|鉴别|辨别|甄别|判别|告别|离别|无差别|别名|别称|别人|别的|别处|别样|别致|别墅|别扭|别开生面|别出心裁|别树一帜|别有洞天|别有用心|别无二致|别具一格|别来无恙)/g;
// C4: business-state stop expressions ("早鸟票别再卖了", "不让大家自己报名了", "张三不用再参与审批了") express turning off a business feature or removing a participant, NOT forbidding tool execution.
const BUSINESS_OFFLINE_RE = /(?:[A-Za-z0-9\u4e00-\u9fa5]{0,4}票(?:种)?|收费(?:项|档位)|报名(?:通道)?).{0,6}(?:别再卖|不再卖|别卖|停售|停卖|别再开放|不再开放)|(?:不让|别让|不再允许|不允许)(?:大家|会员|用户|外部|个人|单位|任何人)?.{0,4}(?:自己|自主|线上|网上)报名/;
const BUSINESS_PARTICIPANT_STOP_RE = /(?:不用再|不再|不需要再?)(?:参与|参加|负责|来做|来评|评审|审批|审核)/;
// C4: cover prohibition, deferral, and refusal modals (不要/切勿/禁止/不能/暂缓/暂停/不得/不准/不许/无需/不用/不必) without misfiring on noun modifiers like "不能登录的会员" or domain phrases like "停止报名".
const PRE_NEGATION_BASE_RE = /(?:不要|切勿|勿|禁止|严禁|不准|不许|不得|不允许|先不|暂不|暂缓|暂停(?!.*报名)|缓一缓|不用|不必|无需|无须|不能(?:执行|直接)?(?:新增|新建|创建|添加|删除|删掉|移除|修改|编辑|更新|调整|提交|颁发|发证|清空|设为|设置|授权|下线|上线|关闭|开启|同步|发布|导入|导出|保存|写入|操作|动|改|删)|^(?:请|目前|现在|这次|今天|暂时)?不能(?!.*的)|停止(?:新增|新建|创建|添加|删除|移除|修改|更新|提交|发布|导入|导出|执行|操作|写入|同步|颁发)|不(?:去|要|执行|直接|允许|得)?(?:删|删除|移除|动|改|修改|提交|颁发|发证|清空|设为|设置|授权|添加|新增|新建|创建|下线|关闭|开启|同步|发布|导入|导出)|保留(?!原顺序|全部|应留))/;
const POST_NEGATION_RE = /(?:别动|不要动|不动|勿动|别删|不要删|别改|不要改|保持不变|原样保留|保留不动|不动它|别碰|不要碰|不处理|不改动)/;
const COURTESY_ONLY_RE = /^(?:谢谢|多谢|感谢|辛苦了?|好的|好吧|好|行|嗯|拜托了?|麻烦了?|请|先|明白|收到|ok|thanks?)[!！。.~～]*$/i;
const POSITIVE_ACTION_CUE_RE = /删除|移除|移出(?:去)?|踢出|撤掉|删掉|删去|去掉|只删|仅删|取消勾选|清空|清除|清掉|修改|编辑|更新|调整|更换|更改|设为|设置为|指定为|变成|变为|新增|新建|创建|添加|保存|提交|导入|导出|导成|颁发|发证|上线|下线|撤下|发布|同步|放到|发到|加入|撤销|取消|解除|查询|查看|只查|仅查|只看|仅看|看下|看一下|看看/;
const INLINE_CONJ_NEG_SPLIT_RE = /(?=(?:但是|不过|但|且|同时|而|另外|并且|并)(?:不要|切勿|勿|禁止|严禁|先?别|不能|暂缓|无需|无须|保留))/;
const INLINE_BARE_NEG_SPLIT_RE = /(?=(?:不要|切勿|不能|暂缓|无需|无须|保留(?=.{0,12}(?:池|源字段|表单|权限|管理员|身份))))/;

// C4, C5: strip completed/past-tense background state predicates ("谁导出了X", "昨天导出会员名单的那条任务", "上周导出的那份会员名单", "已经分配完评审组的", "轮次结束了没/结束没有") and deferred future secondary clauses ("过几天再上") before classifying immediate write actions.
const PAST_OR_STATE_PREDICATE_RE = /(?:昨天|前天|上周|上个月|上月|上次|上回|刚才|刚刚|之前|以前|历史|今天(?:早上|上午|中午|下午)?).{0,4}(?:导出|导入|提交|发布|生成|创建|发送|上传|保存)[^，,。；;！!？?]{0,16}的(?=(?:(?:那|这|哪)?(?:条|份|个|批|次|张|篇))?(?:记录|任务|名单|清单|表格|文件|数据|汇总表|统计表|报名表|结果|状态|进度))|(?:已经?|曾|刚|刚才|刚刚|先前|之前|以前|昨天|前天|上周|上个月|上月|上次|上回|历史)?(?:审核通过|审批通过|评审通过|发起|创建|新增|添加|提交|发布|导入|导出|更新|修改|删除|移除|安排|分配|配置|签到|签|作废|审核|评审|颁发|发证|通过|驳回|设置|开启|关闭|上线|下线|展示|上架|播放|显示|启用|隐藏|停用|结束|完成)(?:过(?:了|的)?|好了|完了|完|了的|中的|了(?!解|吧)|(?:了)?没(?:有)?(?=$|[？?！!。，,])|的(?=(?:(?:那|这|哪)?(?:条|份|个|批|次|张|篇))?(?:记录|证书|持证|文章|活动|任务|名单|清单|人员|专家|项目|申报|流程|模板|配置|会员|订单|发票|轮播|企业|单位|用户|报名表|汇总表|统计表|表格|文件|数据)))|(?:昨天|前天|上周|上个月|上月|上次|上回|刚才|刚刚|之前|以前|历史).{0,4}(?:导出|导入|提交|发布|生成|创建|发送|上传|保存)的|(?:正在|当前|目前|处于|原本|本来)(?:展示|上线|上架|播放|显示|开启|启用|隐藏|下线|停用)中?的?/g;
export const FUTURE_DEFERRED_RE = /(?:过几天|回头|之后|以后|后面|改天|明天|下周|下次|等会|稍后)再(?:上|上线|上架|打开|开启|恢复|展示|放出来|放上去)/g;

// C4: field-property mutations (必填/可见/可编辑/可导出/排序) are attribute updates, NEVER field-object deletions (form.delete).
export const FIELD_ATTRIBUTE_CUE_RE = /(?:必填|选填|隐藏|可见|显示字段|可编辑|禁止编辑|可导出|允许导出|排序|上移|下移)/;
const FIELD_ATTRIBUTE_ADJECTIVE_RE = /(?:必填|选填|隐藏|可见|可编辑|可导出)(?:的)?字段/g;
const FIELD_ATTRIBUTE_MUTATION_RE = /(?:去掉|取消|关闭|移除|解除|撤掉|删掉|删除|清掉|清除|设为|设成|设置为|改为|改成|调整|修改|开启|打开).{0,24}(?:必填|选填|可见|显示|隐藏|可编辑|禁止编辑|可导出|允许导出|排序)|(?:必填|选填|可见|显示|隐藏|可编辑|禁止编辑|可导出|允许导出)(?:要求|限制|校验|规则|开关|属性|设置|条件|标记|约束)?.{0,8}(?:去掉|取消|关闭|移除|解除|撤掉|删掉|删除|清掉|清除|改为非必填|改为选填)|(?:设为|设成|设置为|改为|改成|变成|标为).{0,8}(?:非必填|选填|必填|可见|隐藏|可编辑|不可编辑|可导出|不可导出)/;

export function isFieldAttributeMutation(text) {
  const s = String(text || '').replace(/\s+/g, '');
  if (!s || !FIELD_ATTRIBUTE_CUE_RE.test(s)) return false;
  const stripped = s.replace(FIELD_ATTRIBUTE_ADJECTIVE_RE, '字段');
  if (!FIELD_ATTRIBUTE_CUE_RE.test(stripped)) return false;
  return FIELD_ATTRIBUTE_MUTATION_RE.test(stripped);
}

export const IMPACT_INTENT_RE = /影响|后果|波及|风险|连带|依赖关系|被哪些.*使用|删除前|删掉后|能否删除|删除后|删除会(?!员)|删了会/;
// C4, C5: shared interrogative & read-only cues used across discovery and write verification so questions NEVER dispatch destructive writes.
export const STRONG_INTERROGATIVE_RE = /吗|呢|(?<![怎什])么|？|\?|(?:了)?没(?:有)?(?=$|[？?！!。，,])|(?:还能|能不能|能|可以|行|成|算|会|要|是)[^，,。；;！!？?]{0,10}不(?=$|[？?！!。，,])|在哪[儿里]?|何处|哪几[个位名条篇份家次项种]?|哪些|哪位|哪个|哪家|谁(?!能|要|来|去)|是什么|什么(?:状态|情况|结果|内容|占比|比例|字段|配置|栏目|模块|专家|原因)?|是否|有没有|查询|查一查|查一下|查下|查查|查看|看下|看一下|看一看|看看|找一下|找下|找找|查找|翻一下|翻下|搜一下|搜下|帮我查|列出|盘点|(?<![审复])核对(?!公)|核验|比对|对比|查不到|找不到|检查/;
export const SOFT_QUANTITY_READ_RE = /几位|多少[个人位名条篇份家次项种]?|总共[有几多少]|一共[有几多少]|有几[个位名条篇份家次项种]|几个|统计/;
const HOW_TO_RE = /如何|怎么/;
const HOW_TO_ACTION_RE = /关闭|开启|启用|停用|上线|下线|还原|回滚|恢复|修改|编辑|设置|配置|调整|新增|新建|创建|添加|导出|导入|取消|转移|转会|切换|部署|上传|发到|撤下|同步|发布|颁发|发证|补录|设为/;
const READ_NOUN_RE = /列表|名单|清单|记录|详情|情况|状态|结果|进度/;
const PASSIVE_RESULT_RE = /(?:被|已|已经)(?:删除|禁用|启用|更新|修改|拒绝|通过|审核|导入|移除|添加|创建|发布|提交)|(?:导入|导出|上传|提交|发布|更新|修改|删除|部署)(?:任务)?(?:的)?(?:结果|记录|情况|状态|进度|成功|失败|完成)/;

// C4, C5: disambiguate noun modifiers only in explicit removal clauses. Keep “分类别删” protected.
function maskRemovalNouns(text) {
  return text.replace(/不用了的(?=(?:收费)?套餐(?:删除|删掉|移除))/g, '闲置的')
    .replace(/((?:把|将)[^，,。；;！!？?]*(?:打分|评分))类别(?=删除|删掉|移除)/g, '$1类目');
}

function isNegatedClause(compact) {
  if (BUSINESS_OFFLINE_RE.test(compact) || BUSINESS_PARTICIPANT_STOP_RE.test(compact)) return false;
  compact = maskRemovalNouns(compact);
  if (PRE_NEGATION_BASE_RE.test(compact) || POST_NEGATION_RE.test(compact) || /不需要/.test(compact)) return true;
  const masked = compact.replace(NON_NEGATION_BIE_COMPOUND_RE, '__');
  return /别(?=[\u4e00-\u9fa5])/.test(masked);
}

// C5, C16: distinguish "给列表页生成码" from requests to look up an existing code or its path.
export const VOTE_PAGE_RE = /投票评选|参评选项|(?:投票|评选).*?(?:题目|选项)|voteDetail|optionDetail/i;
export const PAGE_CODE_RE = /(?:生成|制作|做成|做一?个|出一?个|创建|拿一?个|获取一?个).{0,60}(?:二维码|小程序码|QR码)|(?:小程序|页面|入口|路径|会刊|详情页|超管|协会简报|投票评选|参评选项|(?:投票|评选).{0,24}(?:题目|选项)).{0,24}(?:出码|生成码)|(?:二维码|小程序码|QR码)生成(?:$|小程序|链接)/i;
const NO_PAGE_CODE_RE = /(?:不|别|禁止|不要|无需|勿|暂缓|只查|只看|仅查|仅看|只想知道|怎么|如何|是否|曾经|哪里|之前|昨天|上次).{0,12}(?:生成|制作|出码)|已(?:经)?生成|(?:生成|出码)(?:了|过|没有|了吗|了没|的二维码|的小程序码)|(?:只|仅)(?:需|要)?(?:查|看|核对)|[吗呢?？]$/;

// C4: a position ("第2篇") is not a batch quantity.
export const BATCH_RE = /批量|成批|全部|一批|(?:多|几|(?<![第\d零一两二三四五六七八九十百千万])(?:[两二三四五六七八九十]|[2-9]|[1-9]\d+))[条篇个张项名道位]/;

// C4, C5: rank the number of targets, not the position of a record or the number of its fields.
export function targetCount(text) {
  const question = /[一这那加添补1]道[^，。]{0,4}题|第[一二三四五六七八九十百\d]+道?题/.test(text);
  const focus = question ? text.replace(/[几多一二两三四五六七八九十百\d]+(?:个|条|项)?(?:可选)?(?:答案|选项)/g, '') : text;
  const targets = focus.replace(/[几多一二两三四五六七八九十百\d]+(?:个|条|项)?(?:字(?!段)|参数)/g, '')
    .replace(/第[零一二两三四五六七八九十百千万\d]+(?=[条篇个张项名道位笔份门题])/g, '这');
  if (BATCH_RE.test(targets) || /(?:这些|那些|多笔|多份|[这那整]批|一组人|[两二三四五六七八九十几多](?:人|节课))/.test(targets)) return 'many';
  if (question || /[这那该一1][条篇个张项名道位笔份门题]|单个|单条|单独|只有一/.test(targets)) return 'one';
  return null;
}

// C4, C5: reporting a completed deletion is not an instruction to delete again.
const PAST_REMOVAL_RE = /(?:已经|刚才|之前|昨天|上次|曾经|刚刚|刚)(?:误|不小心)?(?:把|将)[^，。]{1,35}删了/;

// C4, C5: share the action vocabulary across positive and negative clauses.
function spokenAction(s) {
  if (/谁|在哪|是否|有没有|(?:导|拷|克隆|复制)(?:过|了)|历史任务|(?:导成表|导个表|拷贝|克隆|复制).{0,8}的(?:那|这|记录|文件|任务|结果)/.test(s)) return '';
  // C4, C5: keep completed actions and status enquiries separate from an explicit request to act.
  const instruction = !/已经把|曾经|昨天|之前|上次|刚才|能否|可不可以|能不能|是否|有没有|谁|想看|想查|查一下|查看|核对|怎么|如何|[?？吗]|(?:过|了)的/.test(s);
  if (instruction) {
    if (/标签/.test(s) && /摘掉|摘下|摘除/.test(s) && !/摘(?:掉|下|除)(?:了|过|的|后|前)/.test(s)) return '删除';
    if (/转正(?!了|过|后|前|的|记录)|转成正式|转为正式/.test(s) && /候选|任职/.test(s)) return '新增';
    if (/编号|补号/.test(s) && /补上|补齐|补号|生成/.test(s)
        && !/规则|模板|字段|(?:生成|补上|补齐|补号)[过了的]|生成过/.test(s)) return '新增';
    if (/(?:帮我|替我|麻烦|请|给我|重新|一起|直接)存(?:一下|下|起来|好|一份)/.test(s)) return '修改';
  }
  if (!/(?:对调|互换|交换|离任|取消(?:掉)?|重发|补发|再发)(?:过|了|完|成功|失败|的|前|后|记录|情况|状态)|可否|能否|可不可以|能不能|想看|想查|查一下|查下|查看|核对|检查|怎么|如何|[?？吗]/.test(s)) {
    if (/(?:把|将)[^，。]{1,16}(?:加进|拉进|添到)(?!了|过)[^，。]{0,16}(?:部门|小组|团队)/.test(s)
        && !/已经|昨天|之前|上次|刚才|有没有|是否|完成|成功|失败|记录/.test(s)) return '新增';
    if (/对调|互换|交换/.test(s) && /座位|座次|位子|席位/.test(s)) return '交换';
    if (/(?:办理|办一下|办下|批量|一起|统一|让).{0,12}离任(?!人员|名单|详情|原因|日期|时间)/.test(s)) return '离任';
    if (/短信|通知|消息/.test(s) && /重发|补发|再发(?:送)?(?:一?遍|一次|下|一下)/.test(s)) return '重发';
    if (/短信/.test(s) && /取消/.test(s) && /定时|预约|待发|自动发|计划发/.test(s)) return '取消';
    if (/任务/.test(s) && /催(?:办|一?下|一催)|提醒一下|发通知/.test(s)
        && !/新建|发起|表决|创建|发过|发送记录/.test(s)) return '通知';
  }
  // C4, C5: only a forward request can import a file. A past result or an ability question is read-only.
  if (/导进[来去](?:吧|一下|给我)?[。！!]*$/.test(s)
      && !/已经|刚才|之前|上次|没(?:有)?导|未导|能否|能不能|可否|可以|怎么|如何|是否|[不别]导|想看|想查|查查|确认|检查|成功|失败/.test(s)
      && /把|将|帮|麻烦|请|想|需要|一起|批量|从|给我/.test(s)) return '导入';
  if (/(?:导|拉|出|做|弄|整理)(?:成|个|一份|一张|份|成个)(?:excel|表格?|电子表)(?!单|头|决)|(?:拉|导)(?:个|份|一份)[^，。]{0,24}(?:excel|花名册|名册|名单|清单|明细表|统计表|排行榜|排名表)/i.test(s)
      && !/导入|想看|找一下|能否|可否/.test(s)) return '导出';
  if (/拷贝|拷(?:一|个|份)|克隆|复制|做(?:个|一份)副本|照搬/.test(s) && !/复制到剪贴板|复制链接|复制地址/.test(s)) return '复制';
  if (/(?<!参|附)(?:加|添|增设|开设)(?:一?[个条类项门场套笔]|上一个)|(?:想|再|帮我|麻烦|需要)(?:加|添)(?!入|载|密|班|上去)|补上(?:一笔|一条)|补记|补录/.test(s)) return '新增';
  if (/(?<!打|展|离|分|解|撤)开(?:一?[个门场套]|一份)|建(?:一下|个)?档案/.test(s)) return '新增';
  if (/(?:录到|录进|加进|加入).{0,8}库|建(?:个|份)?档|新加|新开(?:个|一)|(?:弄|做|建|搞|生成|补|添|(?<!参|附)加)一?[个张份条道门套笔项场篇章种](?!查询|统计|对比|核对|检查|汇总|分析|列表|清单|报告)/.test(s)) return '新增';
  if (/记录|跟进|回访|走访|备注/.test(s) && /(?:统一|分别|各自?|帮忙|帮我|给[^，。]{1,12})(?:记|写)一?[条笔]/.test(s)
      && !/过去|之前|已经|昨天|上次|上周|曾经|谁|想看|查一下/.test(s)) return '新增';
  if (/(?:一并|一起|全部|统统|一块|帮我|给我|一次性)删(?:了|掉)?|删了吧|删干净|(?:把|将)[^，。]{1,35}删了(?:，(?:其余|其他|其它|别的|剩下)[^，。]{0,8}(?:照旧|不变|保持原样))?$/.test(s)
      && !PAST_REMOVAL_RE.test(s)) return '删除';
  if (/新发(?:布)?一?[条篇个张份]|(?:批量|统一|分别|各自?)增加/.test(s)) return '新增';
  if (/改成|改为|调成|调到|改一下|改下|改名|更正|换成|换一下|换下|修正|修一下|修下/.test(s)) return '修改';
  return '';
}

// C4: extract structured action categories from either positive or negated clauses so forbidden actions and missing positive write intent fail closed.
export function extractActionTypes(text) {
  const raw = String(text || '').replace(/\s+/g, '');
  const actions = new Set();
  if (!raw) return actions;
  const s = raw.replace(PAST_OR_STATE_PREDICATE_RE, ' ').replace(FUTURE_DEFERRED_RE, ' ')
    .replace(/发证(?=(?:用的?)?模板)/g, '证书');
  const verb = spokenAction(s);
  if (verb === '交换' || verb === '离任' || verb === '取消') actions.add('update');
  if (verb === '重发' || verb === '通知') actions.add('notify');
  if (/找出|(?:对调|互换|交换|离任|重发|补发|取消)(?:过|了|的记录|的情况|的状态|成功|失败)/.test(s)) actions.add('read');
  if (verb === '导入') actions.add('import');
  if (verb === '导出') actions.add('export');
  if (verb === '复制' || verb === '新增') actions.add('create');
  if (verb === '删除') actions.add('delete');
  if (verb === '修改') actions.add('update');
  if (/记成|记为|标成/.test(s) && /已|完成|成功|失败/.test(s)) actions.add('status');
  if (PAGE_CODE_RE.test(s) && !NO_PAGE_CODE_RE.test(s)) actions.add('create');
  const attrMutation = isFieldAttributeMutation(s);
  const lookingUpExportRecord = /(?:找一下|找下|找找|查找|查询|查一下|查下|查看|看下|看一下|看看|在哪|还能.{0,6}下载不|谁|昨天|前天|上周|上个月|上次|历史).{0,16}导出|导出(?:(?:那|这|哪)?(?:条|份|个))?(?:任务|记录|列表|历史|进度|状态|结果)|导出[^，,。；;！!？?]{0,14}(?:(?:那|这|哪)?(?:条|份|个))?任务/.test(raw);
  if (/导入模板|下载.*模板|空白.*模板|excel.*模板/i.test(s)) actions.add('template');
  if (/(?:批量)?导入|预检.*导入|导入.*预检/.test(s) && !/导入(?:任务)?的?(?:结果|记录|情况|状态|进度|成功|失败|完成)/.test(raw)) actions.add('import');
  if (!lookingUpExportRecord && /导出(?!任务\s*的?\s*(?:列表|记录|状态|进度|结果)|模板)|导成(?:excel|word|表格?|清单|文件)|下载.*(?:word|excel|汇总表|统计表)|拉一份.*(?:汇总表|统计表|excel)/i.test(s)) actions.add('export');
  if (/(?:通知|提醒|催办).*(?:评审|专家|审核|缴费|参会)/.test(s)) actions.add('notify');
  if (verb !== '重发' && /新增|新建|创建|添加|新录|新添|录(?:入|进去)|建档|补录|补登|补记|开具|发起|抽取|抽签|续抽|再抽|接着抽|抽一轮|排座|备份|提现|代付|发短信|群发/.test(s)) actions.add('create');
  if (!attrMutation && /删除|移除|移出(?:去)?|踢出|撤掉|撤出|拿掉|删掉|删去|去掉|只删|仅删|取消勾选|清空|清除|清掉|作废|淘汰/.test(s)) actions.add('delete');
  if (attrMutation) actions.add('update');
  const reschedule = /(?:日期|时间|日程).{0,6}(?:往[前后]挪|挪到)/.test(s);
  if (reschedule) actions.add('update');
  else if (/排序|重排|上移|下移|往[上下前后]挪|往[上下前后](?:调|移)(?:动)?[一二两三四五六七八九十百\d]+个?(?:位置|位|格|名)|挪一位|挪到|拖拽|顺序|(?:改|调|重置).{0,8}序号|序号.{0,4}(?:改|调)|排到第/.test(s)) actions.add('sort');
  if (/颁发|签发|发证/.test(s)) actions.add('issue');
  if (/上线|下线|上架|下架|启用|停用|停掉|停售|停卖|别再卖|不再卖|禁用|关闭|关掉|开启|置顶|撤下|隐藏|先藏|藏起来|标记为|标为|取消展示|停止展示|不再展示|暂(?:时)?不展示|暂停展示|先不展示|(?<!取消|停止|不再|不)展示/.test(s) || BUSINESS_OFFLINE_RE.test(raw)) actions.add('status');
  if (/修改|编辑|更新|调整|更换|更改|换给|设置(?!是什么|有|吗|呢|[?？]|列表|页面|菜单|模板|$)|保存|设为|设成|设置为|指定为|升级为|任命为|变成|变为|改为|改成|换成|转为|授予|赋予|赋权|撤销|取消.*(?:权限|管理员|授权|报名)|解除|收回|同步|放到|发到|推到|顶到|加入|推送|还原|回滚|恢复|转到|转去|转入|转会|调到|调至|换到|核销|补签|代签到|(?<!已)分配(?!情况|状态|结果|过)|指派|执行(?!前|影响)|改/.test(s)) actions.add('update');
  if (/(?:提交|录入|给出|通过|驳回|拒绝|忽略|结束|完成).{0,6}(?:评审|审核|审批|复核)|(?:评审|审核|审批|复核).{0,6}(?:通过|驳回|拒绝|意见|结果|结论)|^(?:请|帮我|麻烦|批量)?(?:核准|审核|审批|评审|复核)(?!流程|列表|状态|模板|配置|统计|情况|结果)/.test(s) && !/删除|移除|分配|配置|类别|分类|模板|流程/.test(s)) actions.add('audit');
  if (/只查|仅查|只看|仅看|查询|查一查|查一下|查下|查查|查看|看下|看一下|看一看|看看|找一下|找下|找找|查找|翻一下|翻下|搜一下|搜下|帮我查|列出|盘点|(?<!审|复)核对(?!公)|核验|比对|对比/.test(raw)) actions.add('read');
  return actions;
}

export const POOL_PATTERNS = [
  ['memberPool', '会员', /会员(?:信息)?的?字段池|会员池|memberPool/i, '会员信息、任职 offerForm'],
  ['userPool', '个人（用户）', /(?:个人|用户|人员)(?:信息)?的?字段池|(?:个人|用户)池|userPool/i, '个人 userForm、完善信息 userBasicInfoForm、代表人和联络人、活动报名、问卷、从业人员'],
  ['companyPool', '单位', /单位(?:信息)?的?字段池|单位池|companyPool/i, '单位 companyForm、从业机构'],
];

export const FORM_PATTERNS = [
  ['personalMemberForm', /个人会员(?:信息)?的?(?:表单|表(?!格|达|示|现)|字段(?!池))|personalMemberForm/i],
  ['companyMemberForm', /单位会员(?:信息)?的?(?:表单|表(?!格|达|示|现)|字段(?!池))|companyMemberForm/i],
  ['userForm', /(?:个人|用户)(?:信息)?的?(?:表单|字段设置)|\buserForm\b/i],
  ['companyForm', /单位(?:信息)?的?(?:表单|字段设置)|\bcompanyForm\b/i],
  ['offerForm', /任职(?:信息)?的?(?:表单|表(?!格|达|示|现)|字段(?!池))|offerForm/i],
];

// C4: detect dynamic business forms whether phrased with "表单", "表", domain-location ("从活动报名里"), or usage scope ("活动报名用的/仅限本次活动") and bind each to catalog-verified source ops + XhySignUpInfo.type.
export const DYNAMIC_FORM_PATTERNS = [
  ['applyForm', /入会申请(?:信息)?(?:的)?(?:表单?|字段|里|中|上|内|页|用的)|(?:从|在)入会申请|入会(?:信息)?的?表单|申请入会(?:的)?表单?|入会用的/, ['user_apply_config.applyTypes'], null],
  ['activitySignUpForm', /(?:活动|年会|峰会|会议|论坛|讲座|沙龙|研讨会|大会)报名(?:信息)?(?:的)?(?:表单?|字段|里|中|上|内|页|用的)|(?:从|在)(?:活动|年会|峰会|会议|论坛|讲座|沙龙|研讨会|大会)报名|(?<!培训|考试)报名(?:信息)?(?:的)?(?:表单?|里|中|上|内|页|用的)/, ['activity._id_.detailV3', 'signUp.signUpInfoBySuId', 'signUp.signInfo'], 1],
  ['trainingForm', /培训报名(?:信息)?(?:的)?(?:表单?|字段|里|中|上|内|页|用的)|(?:从|在)培训报名|培训(?:报名)?(?:信息)?(?:的)?(?:表单?|用的)/, ['training.courseDetail', 'training.courseList', 'signUp.signUpInfoBySuId', 'signUp.signInfo'], 2],
  ['examForm', /考试报名(?:信息)?(?:的)?(?:表单?|字段|里|中|上|内|页|用的)|(?:从|在)考试报名|考试(?:报名)?(?:信息)?(?:的)?(?:表单?|用的)/, ['examination.detail', 'examination.list', 'signUp.signUpInfoBySuId', 'signUp.signInfo'], 3],
  ['declarationForm', /(?:项目)?申报(?:信息)?(?:的)?(?:表单?|字段|里|中|上|内|页|用的)|(?:从|在)(?:项目)?申报/, ['declaration.list', 'declaration.detail'], null],
  ['expertForm', /专家(?:申请|入库)(?:信息)?(?:的)?(?:表单?|字段|里|中|上|内|页|用的)|(?:从|在)专家(?:申请|入库)|专家(?:申请|入库)?(?:信息)?的?表单?/, ['expert.formPages', 'expertApply.getExpertApplyFields', 'expertApplyType.list'], null],
  ['departApplyForm', /退会申请(?:信息)?(?:的)?(?:表单?|字段|里|中|上|内|页|用的)|(?:从|在)退会申请|退会(?:申请)?(?:信息)?的?表单?/, ['memberDepartApplyType.applyTypes'], null],
  ['offerApplyForm', /任职申请(?:信息)?(?:的)?(?:表单?|字段|里|中|上|内|页|用的)|(?:从|在)任职申请/, ['memberOffer.getApplyFields'], null],
  ['questionnaireForm', /(?:问卷|调查)(?:信息)?(?:的)?(?:表单?|字段|里|中|上|内|页|用的)|(?:从|在)问卷/, ['questionnaire.questionnaireList', 'questionnaire.questionnaireDetail'], null],
];
export const DYNAMIC_FORM_RE = /(?:入会申请|入会|(?:活动|年会|峰会|会议|论坛|讲座|沙龙|研讨会|大会)报名|报名|项目申报|申报|专家申请|专家|任职申请|退会申请|问卷|考试|培训|业务|自定义)(?:信息)?的?表单|(?:入会申请|(?:活动|年会|峰会|会议|论坛|讲座|沙龙|研讨会|大会)报名|报名|项目申报|申报|退会申请|任职申请|培训报名|考试报名|问卷|调查)表|(?:从|在)(?:(?:活动|年会|峰会|会议|论坛|讲座|沙龙|研讨会|大会)报名|入会申请|退会申请|任职申请|专家申请|项目申报|培训报名|考试报名|问卷)|(?:(?:活动|年会|峰会|会议|论坛|讲座|沙龙|研讨会|大会)报名|报名|入会申请|入会|项目申报|申报|问卷|培训|考试)用的|(?<!字段池)表单(?:里|中|上|内|的)/;
export const POOL_PROVENANCE_RE = /(?:来自|来源于|引自|源自).{0,10}(?:字段池|源池|池)|(?:表单|会员表|报名表|申请表|申报表|问卷表|调查表|(?:活动|年会|峰会|会议|论坛|讲座|沙龙|研讨会|大会)报名|入会申请|退会申请|任职申请|专家申请|项目申报|培训报名|考试报名)(?:里|中|上|内|的|用的).{0,14}(?:字段池|源池|池)|从.{0,14}(?:表单|会员表|报名表|申请表|申报表|问卷表|调查表|(?:活动|年会|峰会|会议|论坛|讲座|沙龙|研讨会|大会)报名|入会申请|退会申请|任职申请|专家申请|项目申报|培训报名|考试报名)(?:里|中|上|内)?(?:的)?(?:删除|移除|去掉|删掉).{0,12}(?:字段池|源池|池)|(?:字段池|源池|池).{0,14}从.{0,14}(?:表单|会员表|报名表|申请表|申报表|问卷表|调查表|(?:活动|年会|峰会|会议|论坛|讲座|沙龙|研讨会|大会)报名|入会申请|退会申请|任职申请|专家申请|项目申报|培训报名|考试报名).{0,8}(?:删除|移除|去掉|删掉)/;
// C4: any local/single-event/single-form scope restriction is physically incompatible with global cascading source-pool deletion.
export const LOCAL_SCOPE_RE = /仅限|只限|限于|只针对|仅针对|仅对|只对|不波及|不影响(?:其他|其余|别的|源池)|仅影响本|(?:本次|这次|该次|本场|这场|该场|某个|某场|某次)(?:活动|年会|峰会|会议|论坛|报名|入会|申报|问卷|培训|考试|表单)|(?:(?:活动|年会|峰会|会议|论坛|讲座|沙龙|研讨会|大会)报名|报名|入会申请|入会|项目申报|申报|问卷|培训|考试)用的/;

const COMPANY_ADMIN_RE = /(?:单位|企业|公司|机构)(?:的|里|内|下|中|对应)?(?:列表里)?(?:登记的)?(?:后台|系统)?(?:管理员|管理人|负责人|后台号|管理账号)|(?:更换|修改|指定|设为|设成|设置为|改成|变成|换给|换成|取消|撤销|移除).{0,10}(?:单位|企业|公司|机构).{0,8}(?:管理员|管理人|负责人|后台号)/;
const ASSOC_ADMIN_RE = /(?:协会|商会|学会|本会|总会|分会|后台|系统)(?:的|里|内|下|中)?(?:后台)?管理员|管理账号|管理员账号|管理员权限/;

export function splitPolarClauses(raw) {
  const text = String(raw || '').trim();
  const primary = text.split(/[，,。；;！!]+/).map(s => s.trim()).filter(Boolean);
  const clauses = [];
  for (const seg of primary) {
    // C4: only split an unpunctuated segment inline when a conjunction introduces negation OR an explicit positive action precedes the negation (never splitting off time/polite prefixes like "今天"/"这次"/"请").
    let parts = seg.split(INLINE_CONJ_NEG_SPLIT_RE).map(s => s.trim()).filter(Boolean);
    if (parts.length === 1) {
      const candidate = seg.split(INLINE_BARE_NEG_SPLIT_RE).map(s => s.trim()).filter(Boolean);
      if (candidate.length > 1 && POSITIVE_ACTION_CUE_RE.test(candidate[0].replace(/\s+/g, ''))) {
        parts = candidate;
      }
    }
    for (const part of parts) {
      const compact = part.replace(/\s+/g, '');
      const negated = isNegatedClause(compact);
      clauses.push({ text: part, compact, negated });
    }
  }
  // C4: exclude courtesy/acknowledgement-only clauses ("谢谢"/"辛苦了") so "不要新增X，谢谢" stays fullyNegated.
  const positiveText = clauses.filter(c => !c.negated && !COURTESY_ONLY_RE.test(c.compact)).map(c => c.compact).join('，');
  const negatedText = clauses.filter(c => c.negated).map(c => c.compact).join('，');
  const fullyNegated = !positiveText && Boolean(negatedText);
  return { clauses, positiveText, negatedText, fullyNegated };
}

function normalizePoolLabel(text) {
  return POOL_PATTERNS.some(([, , pattern]) => pattern.test(text))
    ? text
    : text.replace(/字段池[的中里内下]*[：:·/-]?(会员|用户|个人|单位)(?:字段(?!池)|页签|$)/, '$1字段池');
}

// C4: evaluate admin actor strictly from positive clauses so negated clauses ("单位管理员别动") never hijack target identity.
export function detectAdminKind(positiveText) {
  const q = String(positiveText || '').replace(/\s+/g, '');
  if (!q || !/管理员|管理人|管理账号|后台号|企业负责人/.test(q) || /报名|活动|备注/.test(q)) return null;
  if (COMPANY_ADMIN_RE.test(q)) return 'company';
  if (ASSOC_ADMIN_RE.test(q)) return 'association';
  return 'ambiguous';
}

// C4: evaluate target channel from explicit destination/slot expressions before broad keywords so article subjects like "官网新闻" never mask "放到小程序首页轮播".
export function detectChannel(positiveText) {
  const q = String(positiveText || '').replace(/\s+/g, '');
  if (!q) return 'unknown';
  const webSlot = /(?:放到|发到|推到|顶到|加到|加入|添加到|同步到|上|从|撤下|下线|删除).{0,6}(?:官网|网站|pc端)|(?:官网|网站|网页|pc端)(?:首页|首屏|视图|顶部|底部|页头|页尾|导航|模块|配置|轮播)|视图轮播/i.test(q);
  const miniSlot = /(?:放到|发到|推到|顶到|加到|加入|添加到|同步到|上|从|撤下|下线|删除).{0,6}(?:小程序|工作台|公众号|app)|(?:小程序|工作台|公众号)(?:首页|首屏|焦点图|活动(?:页|频道)?|轮播)/i.test(q);
  if (webSlot && miniSlot) return 'both';
  if (miniSlot) return 'miniapp';
  if (webSlot) return 'web';
  const stripped = q.replace(/(?:官网|网站|小程序)(?:新闻|文章|动态|资讯|通知|公告|稿件)/g, '');
  const hasWeb = /官网|网站|网页|pc端|视图轮播/i.test(stripped);
  const hasMini = /小程序|工作台|公众号|app/i.test(stripped);
  if (hasWeb && hasMini) return 'both';
  if (hasWeb) return 'web';
  if (hasMini) return 'miniapp';
  return 'unknown';
}

export function detectActor(query) {
  const q = String(query || '').replace(/\s+/g, '');
  if (/mms|申请人端/i.test(q)) return 'mms';
  if (/申请人|申报人|代填申报|个人申报提交/i.test(q) && !/评审|审核|审批|会审|后台|管理员/.test(q)) return 'mms';
  if (/超管|超级管理员|superadmin/i.test(q)) return 'super';
  return 'admin';
}

export function detectAction(query, positiveText, fullyNegated = false, positiveActions = null) {
  if (fullyNegated) return null;
  const q = String(query || '').replace(/\s+/g, '');
  const pos = String(positiveText || '');
  if (!pos) return null;
  const acts = positiveActions || extractActionTypes(pos);
  if (acts.has('template')) return 'template';
  if (acts.has('import')) return 'import';
  if (acts.has('export')) return 'export';
  if (acts.has('notify')) return 'notify';
  const hasStrongRead = STRONG_INTERROGATIVE_RE.test(q);
  const hasWriteAct = [...acts].some(a => a !== 'read');
  if (!hasStrongRead && acts.has('audit')) return 'audit';
  if (acts.has('delete')) return 'delete';
  if (acts.has('sort')) return 'sort';
  if (acts.has('status')) return 'status';
  if (acts.has('issue')) return 'create';
  if (acts.has('create')) return 'create';
  if (acts.has('update')) return 'update';
  if (hasStrongRead || (!hasWriteAct && (SOFT_QUANTITY_READ_RE.test(q) || /等着审核|待审核|未审核|已审核|分页|列表|记录|详情/.test(q)))) return 'read';
  return null;
}

// C4, C5: unified read-only query detector shared by discovery (catalog.mjs) and execution guard (verify-target.mjs).
export function computeIsReadOnlyQuery(raw, intent) {
  let q = String(raw || '').replace(/\s+/g, '');
  if (!q) return false;
  if (/二维码|小程序码|QR码|出码/i.test(q) && NO_PAGE_CODE_RE.test(q)) return true;
  if (intent.fullyNegated || intent.hasReadOnlyPositive || (Boolean(intent.negatedText) && !intent.hasPositiveWriteAction)) return true;
  if (IMPACT_INTENT_RE.test(q)) return true;
  if (/(?:摘掉|摘下|摘除|转正|转成正式|补号|记成|记为|标成)/.test(q)
      && /能不能|能否|有没有|是否|怎么|如何|不许|不要|先别|别把|昨天|上次|之前|刚才|已经把|(?:摘掉|摘下|摘除|转正|补号)(?:了|过|后|前|的)/.test(q)) return true;
  // C4, C5: counts of past outcomes cannot authorize a fresh submission or export.
  if (/(?:成功|失败|完成|通过|驳回)(?:了|的有|的|有)?(?:多少|几)[条笔份项人个家名次]/.test(q)
      && !/再发|重发|补发|重新提交|导出|导成|下载/.test(q)) return true;
  // C4, C5: questions about an existing configuration, membership or previous move are not instructions.
  if (/(?:怎么|如何)(?:设置|配置?|安排)的[呢呀吗？?。]*$/.test(q)) return true;
  if (/(?:加进|拉进|添到|往[上下前后][调移])/.test(q)
      && /能不能|可否|可不可以|是否|(?:已经|昨天|上回|之前|刚才|刚把).*(?:加进|拉进|添到|往[上下前后][调移])|(?:加进|拉进|添到).{0,16}(?:小组|团队|部门)了[。！!]*$/.test(q)) return true;
  if (/预览(?:同步|更新|修改)|只(?:想|要)?预览/.test(q) && !/(?:然后|再|后|并)(?:执行|同步|更新|修改)/.test(q)) return true;
  // C4, C5: asking about feasibility or looking up a previous operation cannot authorize a new one.
  if (/能不能|可不可以|想知道|需要多久/.test(q) && intent.spokenVerb) return true;
  if (/(?:之前|昨天|上次|刚才|已经).{0,12}(?:生成|建|加|补|做).{0,24}(?:想看|想查|记录|历史|进度|状态)/.test(q)) return true;
  if (intent.spokenVerb && /(?:上周|上月|上次|前天|昨天|刚才|之前|已经)[^，。]{0,6}(?:导|拉|新发|换)[^。]{0,28}(?:任务|历史|记录|在哪|详情|进度|状态|要看|想看)/.test(q)) return true;
  // C4, C5: a preflight question does not authorize the later write.
  if (/(?:同步|发布|发送|提交|导入|删除)(?:之)?前(?:先)?(?:检查|校验|核对|确认)/.test(q)
      && !/(?:再|然后|接着|并|通过后)(?:执行|直接)?(?:同步|发布|发送|提交|导入|删除)/.test(q)) return true;
  if (/(?:不要|禁止|先不|别|不需要)(?:执行|直接)?(?:删除|移除|删掉|修改|提交|发证|颁发)|仅(?:查看|检查|查询)|只[查看]/.test(maskRemovalNouns(q))) return true;
  // Explicit export imperative (e.g. "按公司汇总这场活动报了几个人，给我导成 Excel") is a write export ONLY when not asking a question about past exports ("今天谁导出了会员名单", "昨天导出会员名单的那条任务", "上周导出的那份会员名单还能下载不").
  if (intent.positiveActions.has('export') && !STRONG_INTERROGATIVE_RE.test(q)) return false;
  if (HOW_TO_RE.test(q)) return !HOW_TO_ACTION_RE.test(q);
  // C5, C16: in “查询页面路径并生成二维码” the lookup is a prerequisite. Keep all other question and negation checks.
  if (!intent.negatedText && intent.positiveActions.has('create') && (VOTE_PAGE_RE.test(q) || /小程序|页面路径|填写页|详情页|列表页/.test(q))
      && /(?:并|再|然后|后|[，,])(?:生成|制作)(?:方形|圆形)?(?:二维码|小程序码)[。！!]*$/.test(q)) {
    q = q.replace(/查询|查一下|查下|查找|找一下|核对/, '');
  }
  // Strong interrogative markers (哪几位/哪些/谁/在哪儿/结束没有/还能...不/找下/是否/有没有/吗/?/查看/查询/核对) force read-only unless paired with a clear non-read write imperative without a question ending.
  if (STRONG_INTERROGATIVE_RE.test(q)) {
    const endsAsQuestion = /[?？吗呢]$|(?:了)?没(?:有)?(?=$|[？?！!。，,])|(?:还能|能不能|能|可以|行|成|算|会|要|是)[^，,。；;！!？?]{0,10}不(?=$|[？?！!。，,])|在哪[儿里]?|何处|哪几|哪些|哪位|哪个|哪家|谁(?!能|要|来|去)|是什么|什么(?:状态|情况|结果|内容|占比|比例|字段|配置|栏目|模块|专家|原因)?|是否|有没有|查询|查一查|查一下|查下|查看|看下|看一下|看看|找一下|找下|找找|查找|列出|盘点|(?<![审复])核对(?!公)|核验|比对|对比/.test(q);
    if (endsAsQuestion || !intent.hasPositiveWriteAction) return true;
  }
  // Background quantifiers (几位/几个/多少/总共几/统计) and passive states ("已经导入了") are read-only when there is no imperative write action.
  if (!intent.hasPositiveWriteAction) {
    if (/^(?:请|麻烦|帮忙|给我|帮我|想)*查/.test(q)) return true;
    if (PAST_REMOVAL_RE.test(q) || /想(?:一起|一块)?看|啥|瞧瞧|瞧一瞧|瞅瞅|看一眼|过目|列一下|列给我|列个单子|花名册|能不能|可不可以|几章|几节课/.test(q)) return true;
    if (SOFT_QUANTITY_READ_RE.test(q)) return true;
    if (PASSIVE_RESULT_RE.test(q)) return true;
    if (READ_NOUN_RE.test(q) || /(?:详细|具体)(?:资料|信息|内容)/.test(q)) return true;
  }
  return false;
}

// C4, C13: only distinguish one-way transitions. A combined switch has no fixed direction.
export function switchDirection(text) {
  const on = /启用|开启|打开|开(?:一?[张个份])(?:[一-龥]{0,6})表(?:单)?/.test(text);
  const off = /禁用|停用|关闭|关掉/.test(text);
  return on === off ? 0 : on ? 1 : -1;
}

// C1, C4, C13: unified facet derivation shared between discovery filtering and write target verification.
export function deriveFacets(entry) {
  if (!entry) return { actor: 'admin', action: null, actions: [], channel: null };
  const cached = entry.facets || entry.evidence?.facets;
  if (cached) {
    const actions = Array.isArray(cached.actions) && cached.actions.length
      ? cached.actions
      : (cached.action ? [cached.action] : []);
    return {
      actor: cached.actor || 'admin',
      action: cached.action || actions[0] || null,
      actions,
      channel: cached.channel || null,
      channels: cached.channels || (cached.channel ? [cached.channel] : []),
    };
  }
  const id = String(entry.id || '');
  const summary = String(entry.summary || '');
  const pathStr = String(entry.path || '');
  const actor = entry.service === 'mms' ? 'mms' : (entry.service === 'super' || id.startsWith('super.') ? 'super' : 'admin');
  const channel = /^(?:infoApp\.web\.|workflow\.site\.|super\.website\.)/.test(id) ? 'web'
    : (id === 'addrelease' || id.startsWith('infoApp.homeSlide.') || summary.includes('小程序') ? 'miniapp' : null);
  let action = null;
  // C13: read-only endpoints only ever map to template or read.
  if (entry.effect === 'read') {
    action = /导入模板|下载.*模板|空白.*模板|Excel.*模板|getImportExcel|excelTemplate/i.test(`${summary} ${id}`) ? 'template' : 'read';
  } else if (/导入模板|下载.*模板|空白.*模板|Excel.*模板|getImportExcel|excelTemplate/i.test(`${summary} ${id}`)) {
    action = 'template';
  } else if (/导出|export/i.test(`${summary} ${entry.searchAction || ''}`) && !/导出任务.*(?:列表|记录|状态|进度)|导出模板/.test(summary)) {
    action = 'export';
  } else if (/导入|预检.*导入|import/i.test(`${summary} ${id}`) && !/导入.*(?:结果|记录|历史|模板)/.test(summary)) {
    action = 'import';
  } else if ((/^(?:批量)?(?:通知|提醒|催办|重发.*通知|发送.*通知)|notice|remind/i.test(`${summary} ${id}`)) && !/列表|记录|配置|详情/.test(summary)) {
    action = 'notify';
  } else if (/审核|评审|审批|复核|终评|会审|通过或淘汰|驳回/.test(summary) && !/^(?:分页|按.*)?(?:查询|查看|获取|统计)|审批组|流程组|用户组|工作组|列表|记录|详情|流程|模板|配置|类别|分类|分配|删除|移除/.test(summary)) {
    action = 'audit';
  } else if (actor === 'mms' && /提交|申报|commit|submit/i.test(`${summary} ${id}`)) {
    action = 'submit';
  } else if (entry.searchAction === 'delete' || /(?:^|[/._-])(?:batch)?(?:delete|remove|del|clear|revoke)(?=$|[A-Z0-9_./-])/.test(`${id} ${pathStr}`) || /^(?:批量|逻辑|彻底|永久|软)?(?:删除|移除|淘汰|作废)/.test(summary)) {
    action = 'delete';
  } else if (/排序|上移|下移|重排|拖拽/.test(summary) || /(?:moveUp|moveDown|\/move\b|sort)/i.test(`${id} ${pathStr}`)) {
    action = 'sort';
  } else if (/上线|下线|启用|停用|禁用|开启|关闭|置顶/.test(summary)) {
    action = 'status';
  } else if (entry.searchAction === 'create' || /^(?:批量|手工|快捷)?(?:新增|新建|创建|添加|补录|发起)/.test(summary)) {
    action = 'create';
  } else if (entry.searchAction === 'update' || /^(?:批量)?(?:修改|更新|编辑|调整|更换|设置|保存|刷新|重发|同步)/.test(summary)) {
    action = 'update';
  } else if (entry.effect && entry.effect !== 'unknown') {
    action = 'update';
  }
  return { actor, action, actions: action ? [action] : [], channel, channels: channel ? [channel] : [] };
}

export function analyzeIntent(rawQuery) {
  const raw = String(rawQuery || '').trim();
  const compact = raw.replace(/\s+/g, '');
  const { clauses, positiveText, negatedText, fullyNegated } = splitPolarClauses(raw);
  const posNorm = normalizePoolLabel(positiveText);
  const negNorm = normalizePoolLabel(negatedText);
  const fullNorm = normalizePoolLabel(compact);

  const positivePools = POOL_PATTERNS.filter(([, , p]) => p.test(posNorm)).map(([k]) => k);
  const negatedPools = POOL_PATTERNS.filter(([, , p]) => p.test(negNorm)).map(([k]) => k);
  const allPools = POOL_PATTERNS.filter(([, , p]) => p.test(fullNorm)).map(([k]) => k);
  const positiveForms = FORM_PATTERNS.filter(([, p]) => p.test(positiveText)).map(([k]) => k);
  const negatedForms = FORM_PATTERNS.filter(([, p]) => p.test(negatedText)).map(([k]) => k);
  const allForms = FORM_PATTERNS.filter(([, p]) => p.test(compact)).map(([k]) => k);
  const dynamicForms = DYNAMIC_FORM_PATTERNS.filter(([, p]) => p.test(positiveText)).map(([k]) => k);
  const negatedDynamicForms = DYNAMIC_FORM_PATTERNS.filter(([, p]) => p.test(negatedText)).map(([k]) => k);
  const hasGenericDynamicForm = positiveForms.length === 0
    && /(?:业务|自定义)(?:信息)?的?表单|(?<!字段池)表单(?:里|中|上|内|的)|(?:从|在).{0,8}(?:申请表|报名表|申报表|问卷表|调查表)/.test(positiveText);
  const hasDynamicForm = dynamicForms.length > 0 || hasGenericDynamicForm;
  const hasPoolProvenance = POOL_PROVENANCE_RE.test(positiveText);
  const negatedBusinessFormMention = negatedForms.length > 0 || negatedDynamicForms.length > 0
    || /(?:业务|自定义)?表单|会员表|报名表|申请表|申报表|引用(?:字段)?/.test(negatedText);
  const hasLocalScopeConstraint = LOCAL_SCOPE_RE.test(compact);
  const positiveActions = extractActionTypes(positiveText);
  const rawForbiddenActions = extractActionTypes(negatedText);
  rawForbiddenActions.delete('read');
  const hasPositiveWriteAction = [...positiveActions].some(a => a !== 'read');
  const hasReadOnlyPositive = positiveActions.has('read') && !hasPositiveWriteAction;
  const fieldAttrMutation = isFieldAttributeMutation(positiveText || compact);

  const base = {
    raw,
    compact,
    clauses,
    positiveText,
    spokenVerb: spokenAction(positiveText.replace(PAST_OR_STATE_PREDICATE_RE, ' ').replace(FUTURE_DEFERRED_RE, ' ')),
    negatedText,
    fullyNegated,
    positiveActions,
    forbiddenActions: rawForbiddenActions,
    hasPositiveWriteAction,
    hasReadOnlyPositive,
    isFieldAttributeMutation: fieldAttrMutation,
    positivePools,
    negatedPools,
    allPools,
    positiveForms,
    negatedForms,
    allForms,
    dynamicForms,
    negatedDynamicForms,
    hasDynamicForm,
    hasAnyBusinessForm: positiveForms.length > 0 || hasDynamicForm,
    hasPoolProvenance,
    hasLocalScopeConstraint,
    negatedPoolMention: negatedPools.length > 0 || /字段池|源池|源字段/.test(negatedText),
    negatedBusinessFormMention,
    adminKind: detectAdminKind(positiveText),
    channel: detectChannel(positiveText),
    actor: detectActor(positiveText || raw),
    action: detectAction(raw, positiveText, fullyNegated, positiveActions),
  };
  base.isReadOnlyQuery = computeIsReadOnlyQuery(raw, base);
  if (base.isReadOnlyQuery && base.action !== 'template') base.action = 'read';
  return base;
}
