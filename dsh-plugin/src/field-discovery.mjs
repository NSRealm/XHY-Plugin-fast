import { analyzeIntent, FORM_PATTERNS, isFieldAttributeMutation, POOL_PATTERNS } from './intent.mjs';

const CONFIG = 'chamberConfig.formConfig';
const PAGES = 'form.pageWithAnswer';
const APPLY = 'user_apply_config.applyTypes';
const PROJECT = 'declaration.form.pageWithAnswer';
const POOLS = POOL_PATTERNS;
const FORMS = FORM_PATTERNS;
const POOL_MAP = '超管字段池是管理入口，三个独立 formId 为' + POOLS.map(([key, name]) => name + ' ' + key).join('、')
  + '。业务表单另用 userForm、companyForm、personalMemberForm、companyMemberForm。';
const IMPACT = '按 id 逻辑删除本行及 refId 等于该 id 的全部直接引用，不递归、不反删来源。字段池 fixed 行无删除入口。同表 option[].j 的逗号分隔值含该 id 会阻止删除。前端警告提交数据可能丢失，答案回显会过滤已删字段，删除方法未直接清空答案。';
const FIELD_SETTINGS = [
  [/必填|选填/, 'form.isRequired'],
  [/隐藏|可见|显示字段/, 'form.onShow'],
  [/可编辑|禁止编辑/, 'form.editable'],
  [/可导出|允许导出/, 'form.canExport'],
  [/排序|上移|下移/, 'form.move'],
];

function checkScope(key) {
  const uses = POOLS.find(([id]) => id === key)?.[3] ?? POOLS.map(pool => pool[3]).join('、');
  return '逐表省略 recordId，遍历各页 pageFieldAnswers[].fields[]，按 refId 精确比对目标 id，不凭名称或可添加候选判断。'
    + '核查 personalMemberForm、companyMemberForm、' + uses + '及入会各类型 ' + APPLY + ' 的 formId。'
    + '申报按 declaration.list、declaration.detail、' + PROJECT + ' 核查各类型子页 subPageFieldAnswers。'
    + '没有全局反查接口，列明已查与未查范围，不得据局部结果断言无影响。';
}

function candidateOp(q) {
  if (/默认|静态/.test(q)) return 'form.staticFields';
  if (/入会申请表单页|申请字段/.test(q)) return 'form.chosenAbleApplyFields';
  if (/会员|入会|任职/.test(q)) return 'form.chosenAbleFields';
  if (/单位/.test(q)) return 'form.chosenAbleCompanyFields';
  if (/用户|个人/.test(q)) return 'form.chosenAbleUserFields';
  return 'form.chosenAbleFields';
}

// C1, C4: follow the console's form selection within the confirmed association, never infer a pool from a member type.
export function fieldDiscovery(keyword, question, effect) {
  const q = keyword.replace(/\s+/g, '');
  if (!/字段|表单|池|(?:user|member|company)Pool|(?:user|member|company|offer)Form/i.test(q)) return null;
  if (/非源字段池/.test(q) && /会员.*业务表单/.test(q) && question)
    return { ids:['user.memberFields'], readOnly:true, guide:{target:'核对会员业务表单字段。'} };
  const intent = analyzeIntent(keyword);
  const pos = intent.positiveText;
  const pools = intent.allPools;
  const pool = pools.length > 0 || /字段池|超管池/.test(q);
  const forms = intent.allForms;
  const attrTarget = (pos || q).replace(/(?:必填|选填|隐藏|可见|可编辑|可导出)(?:的)?字段/g, '字段');
  const attrMutation = isFieldAttributeMutation(pos || q);
  const setting = FIELD_SETTINGS.find(([pattern]) => pattern.test(attrTarget));
  const unset = Boolean(setting && attrMutation && /(?:去掉|取消|关闭|移除|解除|撤掉|删掉|删除|清掉|清除|非必填|选填|不可编辑|不可导出|隐藏)/.test(pos || q));
  const option = /(?:删除|移除|去掉).*选项/.test(pos);
  // C4: field attribute toggles ("去掉必填限制"/"取消必填校验") NEVER fall into field deletion (form.delete / delete_from_source_pool).
  const remove = !attrMutation && !unset && !option && Boolean(pos) && /删除|删掉|删去|移除|取消勾选|去掉|删字段|只删|仅删/.test(pos);
  const saving = attrMutation || unset || option || (Boolean(pos) && /新增|添加|修改|更改|改名|编辑|更新|保存|引用到|映射到|设为|设置为|改为|隐藏|上移|下移/.test(pos));
  const impact = /影响|风险|后果|波及|牵连|连带|依赖|被.*(?:引用|用)|使用情况|在用|占用|关联跳转|删(?:除|掉)?[前后]|能否删|能不能删|可以删|会删|删了|有无引用/.test(q);
  const references = /引用|关联表单|关联字段|使用范围|用在哪|在哪用|哪里用|用到|refId/i.test(q);
  const candidate = /可(?:以)?(?:添加|引用|映射)|可选|候选|可用字段/.test(q);
  const project = /申报/.test(q);
  const apply = /入会申请|入会表单/.test(q);
  const member = /会员(?:表单)?的?字段|会员表单/.test(q);
  const field = /字段/.test(q);
  const inspect = impact || (remove && question) || (references && !candidate && !remove && !saving);
  if (!pool && !inspect && field && /答案|字段值|填报值/.test(q) && !saving && !remove && !member) {
    if (/个人|用户|单位/.test(q)) {
      return { ids: [/单位/.test(q) ? 'user.manage.companyFields' : 'user.manage.userFields'], readOnly: true,
        guide: { target: '读取具体档案的字段与答案，不用于确认源池归属。' } };
    }
  }
  if (!pool && !forms.length && !(field && (inspect || references || (candidate && /入会|单位|用户|个人|会员|任职/.test(q)) ||
      (member && !/答案|导入|导出|统计|排序|隐藏|必填/.test(q)) ||
      (remove && (intent.hasDynamicForm || /表单字段|入会申请字段|任职申请字段|专家申请字段|删(?:除|掉)?(?:这个|该|某个)?字段/.test(q)))))) return null;

  // C4: parse clause-level polarity and fixed/dynamic business forms (including "从活动报名里/从入会申请里") so they never fall back to source pools.
  const explicitBusiness = /取消勾选|(?:只|仅)移除引用/.test(q)
    || /从.+?(?:表单|会员表|报名表|申请表|申报表|问卷表|调查表|(?:活动|年会|峰会|会议|论坛|讲座|沙龙|研讨会|大会)报名|入会申请|退会申请|任职申请|专家申请|项目申报|培训报名|考试报名).*(?:移除|删除|去掉|删掉)|(?:引用|添加)到.*(?:表单|会员表|报名表|申请表|申报表|(?:活动|年会|峰会|会议|论坛|讲座|沙龙|研讨会|大会)报名|入会申请)|(?:表单|会员表|报名表|申请表|申报表|(?:活动|年会|峰会|会议|论坛|讲座|沙龙|研讨会|大会)报名|入会申请).{0,4}(?:移除|删除|去掉|删掉).*池/.test(q)
    || (references && /(?:表单|会员表|报名表|申请表|申报表)(?:里|中|上|内|的).*(?:池|引用字段)/.test(q) && !/池.*(?:表单|会员表|报名表|申请表|申报表)/.test(q));
  const poolOnlyNegated = intent.negatedPoolMention
    && intent.positivePools.length === 0
    && !/字段池|超管池|源池|源字段/.test(pos);
  const dynamicBusiness = intent.hasPoolProvenance || intent.hasLocalScopeConstraint
    || (intent.hasDynamicForm && intent.positivePools.length === 0 && !/字段池|超管池/.test(pos));
  const bothPositive = (intent.positivePools.length > 0 || /字段池|超管池/.test(pos))
    && (intent.positiveForms.length > 0 || intent.hasDynamicForm)
    && !explicitBusiness
    && !intent.hasPoolProvenance
    && !intent.hasLocalScopeConstraint;
  const business = explicitBusiness || dynamicBusiness || (poolOnlyNegated && (intent.positiveForms.length > 0 || intent.hasDynamicForm));
  const source = pool && !business;
  // C4: backend FormServiceImpl.deleteField cascades deletion to all ref_id rows; deleting a source pool while asked to preserve a business form or restrict to a local scope is impossible.
  const cascadeConflict = source && remove && (intent.negatedBusinessFormMention || intent.hasLocalScopeConstraint);
  const localScopeAmbiguous = !source && remove && intent.hasLocalScopeConstraint && !intent.positiveForms.length && !intent.dynamicForms.length;
  const ambiguous = (source && /(?:个人|单位)会员的?字段池/.test(q)) || bothPositive || cascadeConflict || localScopeAmbiguous;
  const choices = source
    ? (intent.positivePools.length ? intent.positivePools : pools)
    : (intent.positiveForms.length ? intent.positiveForms : (dynamicBusiness ? [] : forms));
  const key = !ambiguous && choices.length === 1 ? choices[0] : null;
  const guide = {};
  if (pool || inspect) guide.scope = POOL_MAP + '字段池页面需超管或技术支持权限，使用目标协会 admin 会话，顶层指定 shId 或 chamber。';
  if (cascadeConflict) guide.target = '后端删除源字段池字段会联带逻辑删除所有直接引用它的业务表单字段，无法在删除源池的同时保留引用该字段的业务表单；请先核对业务表单引用或放弃删源池。';
  else if (bothPositive) guide.target = '同时提及字段池和业务表单且未明确只操作其一，请先确认要改源字段池还是业务表单，避免误删源池联带删除引用。';
  else if (ambiguous) guide.target = '先确认是会员源池、个人或单位源池，还是个人会员或单位会员业务表单，不按会员类型猜池。';
  else if (source && !key) guide.target = '先确认目标池。池配置为空时不能改用同名业务字段。';
  else if (business && !key && dynamicBusiness) guide.target = '仅处理该动态业务表单上的本行（入会申请查 user_apply_config.applyTypes，活动报名查 activity._id_.detailV3 或 type=1 的 signUp.signUpInfoBySuId，问卷查 questionnaire.questionnaireList/Detail，退会申请通过 xhy_write 调用 memberDepartApplyType.applyTypes 获取来源回执），绝不删除源字段池或传入来源 refId。';
  else if (business) guide.target = '仅处理业务表单上的本行，不能将来源 refId 作为删除 id。';
  else if (!pool && !key && member) guide.target = '先确认个人会员或单位会员业务表单，根据各页字段的 refId 核对来源池。';
  if (key) {
    guide.formKey = key;
    guide.xhy_read = { steps: [
      { as: 'config', op: CONFIG },
      { as: 'fields', op: PAGES, params: { formId: '$steps.config.' + key } },
    ] };
  }

  const readOnly = intent.fullyNegated || !pos || (source && !key) || ambiguous || question || inspect || candidate || effect === 'read' || (!remove && !saving && effect !== 'write');
  const ids = [CONFIG, PAGES];
  if (dynamicBusiness && !key) {
    if (intent.dynamicForms.includes('activitySignUpForm')) ids.push('activity._id_.detailV3', 'signUp.signUpInfoBySuId');
    else if (intent.dynamicForms.includes('trainingForm')) ids.push('training.courseDetail', 'signUp.signUpInfoBySuId');
    else if (intent.dynamicForms.includes('examForm')) ids.push('examination.detail', 'signUp.signUpInfoBySuId');
    else if (intent.dynamicForms.includes('questionnaireForm')) ids.push('questionnaire.questionnaireList', 'questionnaire.questionnaireDetail');
    else if (intent.dynamicForms.includes('expertForm')) ids.push('expert.formPages', 'expertApply.getExpertApplyFields', 'expertApplyType.list');
    else if (intent.dynamicForms.includes('departApplyForm')) ids.push('memberDepartApplyType.applyTypes');
    else if (intent.dynamicForms.includes('offerApplyForm')) ids.push('memberOffer.getApplyFields');
  }
  if (remove && /取消勾选/.test(q)) {
    guide.target = '取消勾选按表单、页和名称匹配，可能涉及同页多行，不联删引用。';
    if (!readOnly) ids.unshift('form.deleteByFieldName');
  } else if (remove && !source && /专家申请|任职申请/.test(q)) {
    guide.target = '仅移除申请字段配置，不删除池字段。';
    if (!readOnly) ids.unshift('form.deleteApplyField');
  } else if (inspect || remove) {
    guide.impact = IMPACT;
    guide.check = checkScope(key);
    if (project) ids.push(PROJECT, 'declaration.list', 'declaration.detail', APPLY);
    else ids.push(APPLY, 'declaration.list', 'declaration.detail', PROJECT);
    if (!readOnly) {
      guide.confirm = '先核对协会、表单、页、字段 id 和影响，同名或归属不明先澄清。明确确认后传目标行 id，勿传来源 refId。';
      ids.splice(source && !key ? 2 : 0, 0, 'form.delete');
    }
  } else if (project && /映射/.test(q)) {
    ids.unshift('declaration.form.mappingOptions', PROJECT);
    if (!readOnly) ids.unshift('declaration.form.mapField');
  } else if (candidate) {
    ids.unshift(candidateOp(q));
  } else if (!readOnly) {
    if (saving) ids.splice(source && !key ? 2 : 0, 0, option ? 'form.save' : setting?.[1] ?? 'form.save');
    else ids.push('form.save', 'form.delete');
  } else if (!source && member) {
    ids.unshift('user.memberFields');
  }
  return { ids, guide, readOnly, targetScope: source ? 'source_pool' : 'business_form', isDelete: Boolean(remove), ambiguous };
}
