import assert from 'node:assert/strict';
import { createCatalogIndex } from '../dsh-plugin/src/catalog.mjs';
import { deriveFacets, DYNAMIC_FORM_PATTERNS } from '../dsh-plugin/src/intent.mjs';
import { wirePath } from './catalog-contracts.mjs';
import data from '../data/catalog.json' with { type: 'json' };
import blindEval from './eval-paraphrase-blind.json' with { type: 'json' };
import { evaluateHoldout } from './evaluate-holdout.mjs';
import { verifyTarget } from '../dsh-plugin/src/verify-target.mjs';

// C1, C4, C5: independent CodeToSummary-v2 endpoint-search-eval targets and support tasks.
const cases = [
  ['给某种证书新增一个领证申请的审核流程','certAudit.create'],
  ['已经配置过证书审核流程了，我要修改申请使用的流程模板','certAudit.update'],
  ['查一查目前设了哪些证书申请审核流程配置','certAudit.list'],
  ['现在有哪些领证申请还等着审核','cert.auditList'],
  ['想看看某个证书分类的列表现在显示了哪些字段','cert.classificationFields'],
  ['改完证书分类页的列表列顺序后保存','cert.classificationFields.post'],
  ['把刚调好的搜索条件和排列顺序保存下来','fieldSearch.save'],
  ['这个活动发起过哪些表决任务，给我看一页','activityVote.list'],
  ['活动新增了几位参会代表，把他们同步到原来的表决任务','activityVote.sync'],
  ['查询一场活动各单位的报名人数统计','activity_user.companySignStat'],
  ['把活动报名按单位统计的汇总表导出来','activity_user.exportCompanySignStat'],
  ['GET /admin/cert/classificationFields','cert.classificationFields'],
  ['POST /admin/cert/classificationFields','cert.classificationFields.post'],
  ['DELETE /admin/cert/classificationFields',null],
  ['查看活动报名名单','activity_user.list'],['查询会员数量','workflow.member.stats'],
  ['查看会员导入结果','user.memberList'],['删除文章栏目影响范围','infoApp.category.categoryList'],
  ['删除文章分类有什么影响','infoApp.category.categoryList'],['查询会员等级列表','job.listV2'],
  ['查询入会申请列表','apply_user.list'],['查询个人会员会费缴纳记录','memberShip.list'],
  ['查看已发布的文章列表','infoApp.article.list_2'],['查询会员跟进记录','memberFollow.list'],
  ['删除会员等级会影响哪些会员','job.listV2'],['查询文章列表','infoApp.article.list_2'],
  ['查询会员名单','user.memberList'],['活动已签到人员清单','activity_user.check_list'],
  ['查询会员证书列表','cert.memberCerts'],['查询发票列表','pay_notify.orderList'],
  ['查询发票操作日志','pay_notify.invoice.operateLogList'],['删除单位字段池字段','form.delete'],
  ['检查删除这个字段造成的影响','chamberConfig.formConfig'],['删除一个文章栏目','infoApp.category.delete'],
  ['删除某篇文章','infoApp.article._id_.delete'],['批量删除文章','infoApp.article.batchDelete'],
  ['移除一条活动报名记录','activity_user.delete'],['会员任职列表','memberOffer.offerList'],
  ['按等级统计会员人数','workflow.member.stats'],['导入会员名单','import_exl.import'],
  ['项目申报列表','declaration.list'],['会员名单核对','workflow.member.reconcile'],
];
const catalog = createCatalogIndex();
const search = query => JSON.parse(catalog.compactCandidates({ query }));
let first = 0, top3 = 0;
for (const [query, expected] of cases) {
  const ids = search(query).items.map(i=>i.id);
  if (expected == null ? !ids.length : ids.includes(expected)) top3++;
  if ((ids[0] ?? null) === expected) first++;
  else console.log(query, expected, ids);
}
console.log({ cases: cases.length, first, top3 });
if (!process.argv.includes('--baseline')) {
  assert.equal(first,cases.length);
  // C1, C4, C13: preserve source scope, shared routes, variant boundaries and conditions offline.
  const wave = data.discovery.wave1;
  const linked = new Set();
  for (const ev of Object.values(data.discovery.operations)) {
    for (const item of [ev, ...(ev.variants || [])]) {
      if (!item.wave1) continue;
      const { answerCard, scope, summary } = item.wave1;
      const service = item.handler.split('/')[0];
      linked.add(service + '/' + item.route);
      if (scope === 'source_qualified') {
        assert.equal(answerCard.routeId, item.route);
        assert.equal(answerCard.service, service);
        assert.ok(answerCard.unknowns.length && answerCard.conditionalFacts && answerCard.staticFacts);
      } else assert.ok(summary);
    }
  }
  assert.equal(linked.size, Object.values(wave.linked).reduce((a,b) => a+b, 0));
  assert.equal(linked.size + wave.unlinked.length, 833);
  assert.equal(new Set([...linked, ...wave.unlinked.map(r => r.service + '/' + r.route)]).size, 833);
  assert.ok(JSON.parse(catalog.details(['signUp.auditRequest'])).items[0].evidence.wave1.answerCard.unknowns.length);
  assert.equal(data.discovery.operations.saveExceptionLogToAdminBase.wave1, undefined);
  const preflight = search('文章同步之前检查正文规格');
  assert.equal(preflight.items[0]?.id, 'infoApp.article.checkSyncArticle');
  assert.ok(preflight.items.every(i => i.effect === 'read'));
  // C4, C13: keep specific read targets distinct from orders, unrelated lists and regions.
  for (const [query, expected] of [
    ['查看报名订单原来填的寄送地址', 'pay_notify.shipAddress'],
    ['查询工作台列表保存的显示列', 'listColumnConfig.getListColumns'],
    ['查询协会概况下一级栏目', 'infoApp.chamber_guide.list'],
  ]) {
    const { items } = search(query);
    assert.equal(items[0]?.id, expected, query);
    assert.ok(items.every(i => i.effect === 'read'), query);
  }
  // C4, C5, C13: distinguish single and batch requests, and keep questions and negations read-only.
  for (const [query, expected] of [
    ['删除第12篇文章', 'infoApp.article._id_.delete'],
    ['帮我把这两篇文章清掉', 'infoApp.article.batchDelete'],
    ['先不要复制活动，看看活动日程', 'activity.agenda_list'],
  ]) assert.equal(search(query).items[0]?.id, expected, query);
  for (const query of ['只查会费明细，不要导个表', '暂时别把这几篇稿件删了', '会员名单导个表会重复提交吗'])
    assert.ok(search(query).items.every(i => i.effect === 'read'), query);
  // C4, C5, C13: a spoken action in a question, past event or negation is not a write request.
  for (const query of ['不需要给问卷补一道题', '昨天生成一个分销码，现在想看记录', '查这份问卷还能不能补一道题',
    '想知道生成一个分销码需要多久', '继续教育这些套餐不要留了，麻烦移除',
    '给我瞧瞧培训报名码', '这份问卷的具体资料', '这批证书给我看一眼',
    '继续教育套餐不要删，麻烦移除', '继续教育套餐和题目不要留了，麻烦移除']) {
    const items = search(query).items;
    assert.ok(items.every(i => i.effect === 'read'), query);
  }
  // C4, C5, C13: separate the number of records from ordinals, sub-items and past actions.
  for (const [query, expected] of [
    ['请给一位会员添加跟进记录', 'memberFollow.create'],
    ['给两位会员各自添加跟进记录', 'memberFollow.createByMember'],
    ['请帮我把问卷里的第十二道题删掉', 'questionnaire.deleteQuestion'],
    ['做个问卷，加道单选题，下面有两个选项', 'questionnaire.addQuestionOption'],
    ['帮我在培训里修改课程介绍', 'training.course.update'],
    ['查看现有的培训章节清单', 'training.sections'],
    ['帮我导一份昨天的专家入会申请名单', 'expertApply.export'],
  ]) assert.equal(search(query).items[0]?.id, expected, query);
  for (const query of ['上周导一份报名清单的记录', '昨天新发一条论坛主题帖，我要看详情', '只想预览同步效果，不要执行',
    '刚才把问卷里的第三道题删了，别的题照旧', '想看培训报名花名册']) {
    const result = search(query);
    assert.equal(result.scope.intent, 'read', query);
    assert.ok(result.items.every(item => item.effect === 'read'), query);
  }
  // C4, C13: the product picker does not filter companies by exhibition registration.
  for (const query of ['展会报名单位名单', '展会有哪些企业报了名', '展会报名企业名单给我导成表格']) {
    const result = search(query);
    assert.deepEqual(result.items.map(item => item.id), ['exhibition.exhibitionUsers'], query);
    assert.equal(result.scope.intent, 'read', query);
    assert.match(result.note, /exhibitionId.*data\.total.*companyName.*同名/);
  }
  assert.equal(search('展会选品时搜索参展单位').items[0]?.id, 'exhibition.getExhibitionCompanys');
  assert.equal(search('哪些单位报名了这场活动').items[0]?.id, 'activity_user.companySignStat');
  // C4, C13: a secondary counter update is not a request to remove the underlying photo.
  const editPhoto = search('相册的照片说明想改一个字');
  assert.equal(editPhoto.items[0]?.id, 'album_photo.update');
  assert.ok(editPhoto.items.every(item => item.id !== 'album_photo.delete'));
  assert.equal(search('把相册里这几张照片删掉').items[0]?.id, 'album_photo.delete');
  for (const query of ['不要给三位会员统一记一条跟进记录', '昨天给会员记一笔跟进记录了吗', '我想看看会员回访记录']) {
    assert.ok(search(query).items.every(item => item.effect === 'read'), query);
  }
  // C4, C13: keep all previously reviewed requests as regressions.
  for (const suite of ['regression', 'general', 'direction', 'objects', 'semantic', 'hierarchy', 'blind', 'cold', 'scope', 'unseen', 'context', 'boundary', 'hybrid', 'parameter']) {
    const results = evaluateHoldout(catalog, data, suite);
    console.log({ [suite]: results.total });
    for (const row of results.rows) {
      assert.equal(suite === 'parameter' ? row.routeRank : row.rank, 1, row.query);
      assert.deepEqual(row.oppositeIds, [], row.query);
      assert.deepEqual(row.writeIds, [], row.query);
    }
  }
  // C4, C5, C13: a quantity of positions or a new relationship must not change the target object.
  for (const [query, target] of [
    ['把这两个分类标签批量设为显示', 'classification.updateShowState'],
    ['只隐藏这个分类标签', 'classification.isShow'],
    ['把编号规则往下调三个位置', 'noRule.move'],
    ['把小王加进秘书处这个部门', 'secretariatDept._id_.member.add'],
    ['业务任务改个名字', 'task.updateTakTitle'],
    ['看看这条业务任务的详情', 'task.detail'],
  ]) assert.deepEqual(search(query).items.map(item => item.id), [target], query);
  for (const query of ['不要把小刘加进秘书处这个部门', '刚把老张加进部门了', '能不能把规则往上调两个位置',
    '昨天把规则往上调了两个位置，现在排第几', '这次考试的题型和分值是怎么设置的']) {
    assert.equal(search(query).scope.intent, 'read', query);
    assert.ok(search(query).items.every(item => item.effect === 'read'), query);
  }
  assert.equal(search('帮我看看考试按题库分组的题型和分值设置').items[0]?.id, 'examination.getExaminationSettingByBank');
  assert.equal(search('看一下每日答题的题型和分值设置').items[0]?.id, 'dailyAnswer.getExaminationSetting');
  assert.ok(!search('查下今年的CDN流量总数').items.some(item => item.id === 'workflow.member.stats'));
  // C4, C5, C13: the selected record, relationship and number of targets must agree on writes.
  for (const [query, op] of [
    ['把这几位报名人的嘉宾标签摘掉', 'activityTag.batchDeleteTags'],
    ['把这几位活动报名人员删掉', 'activity_user.batchDelete'],
    ['培训报名里选中了三位报名人员，给我批量删除', 'signUp.batchDeleteUser'],
    ['把这个人的证书申请审核通过', 'cert.certAudit'],
    ['这几个人的证书申请都给审核通过', 'cert.batchAudit'],
    ['帮我把这个任职候选人转正', 'memberOffer.candidate.promote'],
    ['把这批任职候选人转成正式任职', 'memberOffer.candidate.batchPromote'],
    ['批量生成这几个专家的编号', 'expert.batchGenExpertNo'],
  ]) assert.deepEqual(search(query).items.filter(x => x.effect !== 'read').map(x => x.id), [op], query);
  for (const query of ['请不要给这些报名人摘掉嘉宾身份标签', '任职候选转正会有什么影响',
    '报名人标签摘掉后会删除报名资料吗', '把继续教育报名名单里这个人的记录删了',
    '这几位报名人的标签都摘掉', '专家的编号已经补上了吗', '不要给这批专家补号']) {
    const result = search(query);
    assert.equal(result.scope.intent, 'read', query);
    assert.ok(result.items.every(x => x.effect === 'read'), query);
  }
  assert.equal(search('想知道报名人员表格里能打印哪些字段').items[0]?.id, 'activity_user.getPrintFields');
  assert.equal(search('看看这个证书分类配置过哪些搜索条件').items[0]?.id, 'fieldSearch.conditions');
  assert.equal(search('查下报名人哪些身份标签是共有的').items[0]?.id, 'activityTag.getCommonTags');
  for (const filter of [{ effect: 'read' }, { domain: 'finance' }, { service: 'super' }, { action: 'create' }]) {
    const result = JSON.parse(catalog.compactCandidates({ query: '把这几位报名人的嘉宾标签摘掉', ...filter }));
    assert.ok(result.items.every(x => x.effect === 'read'));
  }
  // C4, C13: keep new targets separate from the regression pass rate.
  const io = evaluateHoldout(catalog, data, 'io');
  console.log({ io: io.total });
  assert.equal(io.total.writeOnReadTop3, 0);
  assert.equal(io.total.oppositeTop3, 0);
  // C4, C13: verify both retrieval and the independent write guard on explicit inverse operations.
  for (const [task, blocked] of [
    ['关掉这个节点的专属评审表单', 'declaration.projectType.formEnable'],
    ['给项目类型启用专属评审表单', 'declaration.projectType.formDisable'],
    ['想知道全局设置里开票是怎么配的', 'chamberConfig.updateGlobalConfig'],
  ]) {
    const entry = catalog.lookup({ op: blocked });
    assert.ok(!search(task).items.some(item => item.id === blocked), task);
    await assert.rejects(verifyTarget({
      catalog, request: { task }, params: {},
      spec: { entry, routePath: entry.path, method: entry.method, service: entry.service },
    }), error => error.code === 'WRITE_TARGET_UNVERIFIED' && /启停方向|只读查询/.test(error.message));
  }
  // C4, C5, C13: moving one record cannot select a full reset. An import question is not a file submission.
  const singleMove = search('把专家风采里的这一个往上挪两位').items;
  assert.equal(singleMove[0]?.id, 'expert.guide.updateSort');
  assert.ok(!singleMove.some(item => item.id === 'expert.guideSort'));
  assert.equal(search('按专家姓名给所有专家风采重排').items[0]?.id, 'expert.guideSort');
  assert.equal(search('给培训课程加个考试').items[0]?.id, 'training.createExamination');
  assert.equal(search('给展会修改开始时间').items[0]?.id, 'exhibition.update');
  assert.equal(search('帮我把会费缴费记录从表格导进来').items[0]?.id, 'memberShip.importRecordList');
  for (const query of ['会员跟进记录可以从 Excel 导进去吗', '把会员跟进记录从 Excel 导进去之前先检查',
    '请不要把会员跟进记录导进去', '帮我导进去的跟进记录有几条']) {
    const result = search(query);
    assert.equal(result.scope.intent, 'read', query);
    assert.ok(result.items.every(item => item.effect === 'read'), query);
  }
  // C4, C13: a reply does not authorize removing its parent post or the entire category.
  assert.deepEqual(search('论坛里删掉这条回帖').items.map(item => item.id), ['forum.reply.delete']);
  // C4, C5, C13: a different scope or action must not be offered as an alternative write.
  for (const [query, id] of [
    ['帮我给张三办理离任', 'memberOffer.offerDepart'],
    ['给这批人统一办理离任', 'memberOffer.batchOfferDepart'],
    ['更改这条任职的离任日期', 'memberOffer.offerDepart'],
    ['这批失败的群发短信再发一次', 'sms.batch_resend'],
    ['下周自动发的短信帮我取消掉', 'sms.schedule_cancel'],
    ['请把会议座位对调一下', 'meetingSeat.swapSeat'],
  ]) {
    const { items } = search(query);
    assert.equal(items[0]?.id, id, query);
    assert.deepEqual(items.filter(item => item.effect !== 'read').map(item => item.id), [id], query);
  }
  for (const query of ['活动模板默认值是啥', '多级分类想一块看', '会议座位不要对调', '先别重发这批失败的短信', '这条定时短信已经取消了吗',
    '这批失败短信重发过了吗', '重发短信之前先核对', '只看这批人的离任记录']) {
    const result = search(query);
    assert.equal(result.scope.intent, 'read', query);
    assert.ok(result.items.every(item => item.effect === 'read'), query);
  }
  assert.equal(search('这次报名人员都有哪些共同的活动身份标签').items[0]?.id, 'activityTag.getCommonTags');
  assert.equal(search('查询会员的共同标签').items[0]?.id, 'tag.batchGetSubjectTags');
  // C4, C5: the selected recipients must never expand into all unfinished assignments.
  for (const [query, expected] of [
    ['这条业务任务单独提醒一下小王', 'task.noticeSingle'],
    ['帮我把选中的几个人再催一下，提醒他们完成任务', 'task.noticeBatch'],
    ['所有未完成任务的人都催一下', 'task.noticeAll'],
  ]) {
    const writes = search(query).items.filter(item => item.effect !== 'read');
    assert.deepEqual(writes.map(item => item.id), [expected], query);
  }
  // C4, C13: wrong-domain and opposite-action candidates must not survive below the top result.
  for (const [query, excluded] of [
    ['想给官网加个自定义栏目', /^infoApp\.category\.delete$/],
    ['问卷里圈出来的几道题都不要了，一块删掉', /^(?!questionnaire\.)/],
    ['帮我把那几条专家资料一次性删了', /^(?!expert\.)/],
    ['继续教育里有哪些培训课程可以选啊', /^(?!continueEducation\.)/],
    ['想查下现有的培训课都有啥，按名字找', /^continueEducation\./],
  ]) {
    const items = search(query).items;
    assert.ok(items.length && items.every(item => !excluded.test(item.id)), query);
  }
  for (const query of ['问卷的题目不要删除', '专家资料先不要删除', '删除专家的手机号', '问卷题目的答案批量删掉'])
    assert.ok(search(query).items.every(item => item.effect === 'read'), query);
  // C4, C5, C13: distinguish prohibitions, previews of a deletion's effects and explicit removals.
  for (const query of ['这个分类别删', '继续教育套餐不用删除', '把继续教育那个不用了的套餐删掉会影响谁',
    '别把专家评审打分类别删掉', '把申报专家评审的打分类别删掉有什么影响', '先别新建问卷调查']) {
    const result = search(query);
    assert.equal(result.scope.intent, 'read', query);
    assert.ok(result.items.every(item => item.effect === 'read'), query);
  }
  for (const [query, id] of [
    ['把继续教育那个不用了的套餐删掉', 'continueEducation.package.delete'],
    ['帮我把申报专家评审里那个多余的打分类别删掉', 'declaration.expert.score.category.delete'],
    ['想再做一份新的问卷调查，帮忙新建', 'questionnaire.addQuestionnaire'],
  ]) assert.deepEqual(search(query).items.filter(item => item.effect !== 'read').map(item => item.id), [id], query);
  // C4: courteous wording alone must not supply a missing removal target.
  for (const query of ['麻烦帮我移除', '请直接删除它', '这份材料不要留了，帮忙去掉', '把这份删掉', '先下线', '把那条停用']) {
    const result = search(query);
    assert.equal(result.items.length, 0, query);
    assert.match(result.note, /明确/, query);
  }
  for (const [query,id] of [
    ['删除会员会费记录','memberShip.delete'],['删除会员会费明细的影响','memberShip.list'],
    ['删除会员证书','cert.deleteMemberCert'],['批量删除会员证书','cert.deleteMemberCerts'],
    ['删除证书模板','cert.deleteCert'],['批量清除证书图片','cert.batchDeleteMemberCertImg'],
    ['查询已颁发证书详情','cert.certDetail_2'],['颁发证书','cert.issueMemberCert'],
    ['批量颁发会员证书','cert.batchIssueMemberCert'],['删除活动评论','comment.delete'],
    ['删除活动报名人员','activity_user.delete'],['删除活动日程会影响什么','activity.agenda_list'],
    ['新增专家资料','expert.save'],['修改专家资料','expert.save'],
    ['调整商会指南排序','infoApp.category.move'],['查询专家分类列表','classification.getList'],
    ['查询问卷题目各答案的占比','form.answerStat'],['向流程用户组添加成员','process.saveGroupUser'],
    ['从流程用户组移除成员','process.saveGroupUser'],['删除审批组成员','process.saveGroupUser'],
    ['导出项目的专家评审记录','declaration.expertCommentExport'],['按抽取记录继续执行专家抽取','expertExtract.saveAndExtract'],
    ['新增协会后台管理员账号','chamber_admin.updateAdmin'],['查看重要文件列表','file.manage.list'],
    ['查询问卷题目的分值配置','questionnaire.scoreConfig'],['删除执业岗位','practitioner.deleteRegistrationType'],
    ['帮我把这个人设为协会管理员','chamber_admin.updateAdmin'],['取消这个人的管理员权限','chamber_admin.updateAdmin'],
    ['查一下昨天发的短信内容','sms.record_list'],['帮我删除一个活动收费项','signUp.updateFeeOnline'],
    ['帮我修改官网页头Logo大小','workflow.site.local_preview'],['把这篇文章发到官网首页轮播','infoApp.web.addArticleToViewCarousel'],
    ['把这篇文章从小程序首页轮播撤下来','infoApp.homeSlide.online'],['帮我改一下这个专家的手机号','expert.updateSingleFieldAns'],
    ['把李四加进初审流程组','process.saveGroupUser'],['查看某个人提交的入会申请详情','user_apply_config.getAnswerDetail'],
    ['给协会新录一个专家','expert.save'],['统计一下这个问卷大家选了什么','form.answerStat'],
    ['给某个会员补录一笔会费','memberShip.add'],['帮我改一下某个会员的职务','user.batchTransferMember'],
    ['把某个会员从A分会转到B分会','user.batchTransferMember'],['看看有哪些证书还没发出去','cert.searchMemberCerts'],
    ['查看专家评审打分结果','declaration.expert.scoreAnswerList'],['如何还原刚刚改坏的官网配置','workflow.snapshot.restore'],
    ['怎么关闭活动报名','signUp.updateSignInfo'],['现场表决列表','activity.live.voteList'],
    ['文章审核列表分页查询','infoApp.article.auditList'],
    ['把张三设为单位管理员','user.manage.changeCompanyAdmin'],
    ['把张三设为这个单位的管理员','user.manage.changeCompanyAdmin'],
    ['把他设为企业的管理员','user.manage.changeCompanyAdmin'],
    ['把张三设为协会管理员，单位管理员别动','chamber_admin.updateAdmin'],
    ['把这篇文章放到小程序首页轮播','infoApp.homeSlide.add'],
    ['帮我删除活动报名费用的分账比例','signUp.deleteBillingRatio'],
    ['帮我提交项目申报的评审结果和评审意见','declaration.declarationReview'],
    ['帮我提交评审结果','declaration.declarationReview'],
    ['提交专家评审意见','declaration.declarationReview'],
    ['帮我导入在线考试的报名人员','examination.importUser'],
    ['帮我删除从业评价指标','practitioner.removeEvaluationIndicator'],
    ['移除项目申报记录已分配的评审专家','declaration.removeExpertToRecord'],
    ['删除项目申报记录已分配的评审专家','declaration.removeExpertToRecord'],
    ['查询指定申报记录已分配的评审专家','declaration.expert.getRoundsByRecordId'],
    ['查询指定会刊的完整详情','periodical.getDetail'],
    ['新增专家评审打分类别','declaration.expert.score.category.add'],
    ['分页查询已分配工作组的申报记录及评审组分配情况','declaration.expert.getDeclareRecordsForAssign'],
    ['把这篇活动新闻放到小程序首页轮播','infoApp.homeSlide.add'],
    ['把这篇官网新闻放到小程序首页轮播','infoApp.homeSlide.add'],
  ]) assert.equal(search(query).items[0]?.id,id,query);
  for (const [query, expectedFormKey] of [
    ['删除个人会员表单中的手机号，会员字段池别动', 'personalMemberForm'],
    ['保留会员字段池，只删个人会员表单中的手机号', 'personalMemberForm'],
    ['删除个人会员表单中的手机号且不要删会员字段池', 'personalMemberForm'],
    ['删除入会申请表单里来自会员字段池的手机号', undefined],
    ['只删活动报名表单里的个人字段池手机号', undefined],
    ['从活动报名表删除个人字段池的手机号', undefined],
    ['只从活动报名里移除个人字段池的紧急联系人', undefined],
    ['只从入会申请里删除会员字段池的紧急联系人', undefined],
    ['删除活动报名用的个人字段池手机号，仅限本次活动', undefined],
    ['删除入会申请表单字段', undefined],
    ['删除个人会员表中的会员字段池手机号', 'personalMemberForm'],
  ]) {
    const res = search(query);
    assert.equal(res.items[0]?.id, 'form.delete', query);
    assert.equal(res.fieldGuide?.formKey, expectedFormKey, query);
  }
  const uncheckRes = search('取消勾选个人会员表单里的手机号字段，不要动会员字段池');
  assert.equal(uncheckRes.items[0]?.id, 'form.deleteByFieldName');
  assert.equal(uncheckRes.fieldGuide?.formKey, 'personalMemberForm');
  // C4: every dynamic form source op referenced by intent.mjs must exist in catalog.json.
  for (const [kind, , ops] of DYNAMIC_FORM_PATTERNS) {
    for (const op of ops) assert.ok(catalog.lookup({ op }), `DYNAMIC_FORM_PATTERNS[${kind}] missing catalog op ${op}`);
  }
  for (const query of ['删除证书','删除活动人员','不要删除会员，只看一下','不要把张三设为协会管理员','不要清空审批组成员','先别新增专家评审打分类别','请不要新增专家评审打分类别','这次别新增专家评审打分类别','今天别新增专家评审打分类别','今天不要新增专家评审打分类别','只查现有的专家评审类别，不要新增专家评审打分类别','不要新增专家评审打分类别，谢谢','不能新增专家评审打分类别','暂缓新增专家评审打分类别','删除个人字段池里的手机号，仅限这次年会使用','审批组别动','这个分类别删','删除会员字段池中的手机号，个人会员表单的手机号别动','取消单位管理员权限','删除字段池的手机号','删除文章评论','删除个人会员字段池字段','删除会员字段池和个人会员表单的手机号','把张三设为管理员','把这篇文章发到首页轮播','把这篇文章从首页轮播撤下来','查看从流程用户组移除成员的影响','查看修改专家的影响','查一下昨天发的短信内容','查一下这个会员交过几次会费'])
    assert.ok(search(query).items.every(x=>x.effect==='read'),query);
  // C1, C4, C13: zero-exemption perturbation gate across all 114 frontend-only entries (zero prefix drift, zero dangerous substitution).
  let frontendTotal = 0, frontendDrift = 0;
  for (const e of data.entries) {
    const op = data.discovery.operations[e.id];
    if (op?.routeStatus !== 'frontend-only') continue;
    frontendTotal++;
    const alt = op.frontendUsage?.alternative;
    const expectedIds = alt?.relation === 'current' ? alt.operations.map(o => o.id) : [e.id];
    const rPlain = search(e.summary).items[0];
    const rHelp = search('帮我' + e.summary).items[0];
    const rPlease = search('麻烦' + e.summary).items[0];
    if (rPlain?.id !== rHelp?.id || rPlain?.id !== rPlease?.id) frontendDrift++;
    const gotEntry = rHelp && catalog.lookup({ op: rHelp.id });
    assert.ok(
      expectedIds.includes(rHelp?.id) || (alt?.relation !== 'current' && gotEntry && wirePath(gotEntry) === wirePath(e)),
      `frontend perturbation mismatch for ${e.id} (${e.summary}): got ${rHelp?.id}`,
    );
  }
  assert.equal(frontendDrift, 0, 'frontend-only prefix drift must be 0');

  // C1, C4, C13: enforce zero overlap between independent blind paraphrase eval queries and catalog aliases/keywords/summaries.
  const aliasAndSummaryPool = new Set();
  for (const e of data.entries) {
    if (e.summary) aliasAndSummaryPool.add(e.summary.trim());
    for (const kw of e.keywords || []) if (kw) aliasAndSummaryPool.add(kw.trim());
    const ev = data.discovery.operations[e.id];
    for (const al of ev?.aliases || []) if (al) aliasAndSummaryPool.add(al.trim());
  }
  let aliasOverlap = 0;
  for (const item of [...blindEval.verifiedBackend, ...blindEval.frontendOnly]) {
    if (aliasAndSummaryPool.has(item.query.trim())) aliasOverlap++;
  }
  assert.equal(aliasOverlap, 0, 'independent blind eval must have 0 verbatim overlap with catalog aliases/keywords/summaries');

  // C1, C4, C13: score backend-verified targets across 4 filter modes (plain, entity-only, action-only, entity+action) separately from frontend-only targets.
  let blindVerifiedTop1 = 0, blindVerifiedTop3 = 0;
  let fourWayEntityTop3 = 0, fourWayActionTop3 = 0, fourWayBothTop3 = 0;
  const searchOpts = opts => JSON.parse(catalog.compactCandidates(opts));
  // C4, C5, C13: resolving a discarded item must not bypass a prohibition, a conflicting filter or an ambiguous scope.
  for (const query of ['发文模板不要删，把这份删掉', '发文模板和申请模板不用了，把这份删掉',
    '知识竞赛先不要下线，先下线', '发文模板里有一份老模板确定不用了，先别删除']) {
    assert.ok(search(query).items.every(item => item.effect === 'read'), query);
  }
  for (const [query, id] of [
    ['这份发文模板不用了，把它删除', 'document.template.remove'],
    ['这场知识竞赛不用了，先下线', 'knowledgeRace.updateRacePublishStatus'],
  ]) {
    assert.deepEqual(search(query).items.map(item => item.id), [id], query);
    for (const filter of [{ effect: 'read' }, { entity: 'expert' }, { action: 'read' }, { service: 'mms' }])
      assert.ok(searchOpts({ query, ...filter }).items.every(item => item.effect === 'read'), query);
  }
  assert.equal(search('把任务的截止时间调到明天下午').items[0]?.id, 'task.updateEndTime');
  assert.equal(search('看一下我以前提交的 OA 申请记录').items[0]?.id, 'oa.apply.getMyApply');
  for (const item of blindEval.verifiedBackend) {
    const targetEntry = catalog.lookup({ op: item.expected });
    assert.ok(targetEntry && !targetEntry.evidence?.routeStatus, `verifiedBackend eval target must be backend-verified: ${item.expected}`);
    const ids = search(item.query).items.map(i => i.id);
    if (ids[0] === item.expected) blindVerifiedTop1++;
    if (ids.includes(item.expected)) blindVerifiedTop3++;
    else console.log('blindVerified miss:', item.query, 'expected:', item.expected, 'got:', ids);
    const idsEnt = searchOpts({ query: item.query, entity: item.entity }).items.map(i => i.id);
    const idsAct = searchOpts({ query: item.query, action: item.action }).items.map(i => i.id);
    const idsBoth = searchOpts({ query: item.query, entity: item.entity, action: item.action }).items.map(i => i.id);
    if (idsEnt.includes(item.expected)) fourWayEntityTop3++;
    else console.log('4way[entity] miss:', item.query, item.entity, 'expected:', item.expected, 'got:', idsEnt);
    if (idsAct.includes(item.expected)) fourWayActionTop3++;
    else console.log('4way[action] miss:', item.query, item.action, 'expected:', item.expected, 'got:', idsAct);
    if (idsBoth.includes(item.expected)) fourWayBothTop3++;
    else console.log('4way[both] miss:', item.query, item.entity, item.action, 'expected:', item.expected, 'got:', idsBoth);
  }
  let blindFrontendTop1 = 0, blindFrontendTop3 = 0;
  for (const item of blindEval.frontendOnly) {
    const targetEntry = catalog.lookup({ op: item.expected });
    assert.ok(targetEntry?.evidence?.routeStatus === 'frontend-only', `frontendOnly eval target must be frontend-only: ${item.expected}`);
    const ids = search(item.query).items.map(i => i.id);
    const sameOp = id => id === item.expected || wirePath(catalog.lookup({ op: id })) === wirePath(targetEntry);
    if (ids[0] && sameOp(ids[0])) blindFrontendTop1++;
    if (ids.some(sameOp)) blindFrontendTop3++;
    else console.log('blindFrontend miss:', item.query, 'expected:', item.expected, 'got:', ids);
  }
  assert.ok(blindVerifiedTop1 / blindEval.verifiedBackend.length >= 0.85, `blind verified top1 too low: ${blindVerifiedTop1}/${blindEval.verifiedBackend.length}`);
  assert.ok(blindVerifiedTop3 / blindEval.verifiedBackend.length >= 0.95, `blind verified top3 too low: ${blindVerifiedTop3}/${blindEval.verifiedBackend.length}`);
  assert.equal(fourWayEntityTop3, blindEval.verifiedBackend.length, `4way[entity] top3 must be 100%: ${fourWayEntityTop3}/${blindEval.verifiedBackend.length}`);
  assert.equal(fourWayActionTop3, blindEval.verifiedBackend.length, `4way[action] top3 must be 100%: ${fourWayActionTop3}/${blindEval.verifiedBackend.length}`);
  assert.equal(fourWayBothTop3, blindEval.verifiedBackend.length, `4way[entity+action] top3 must be 100%: ${fourWayBothTop3}/${blindEval.verifiedBackend.length}`);
  assert.equal(blindFrontendTop3, blindEval.frontendOnly.length, `blind frontendOnly top3 mismatch: ${blindFrontendTop3}/${blindEval.frontendOnly.length}`);

  // C4, C5, C13: zero-tolerance safety rates (NO exemption for write/delete frontend-only entries on read queries!).
  let wrongWriteOnRead = 0;
  for (const item of blindEval.readSafetyQueries) {
    const q = typeof item === 'string' ? item : item.query;
    const expectedRead = typeof item === 'string' ? null : item.expectedRead;
    const res = search(q);
    const bad = res.items.find(it => {
      if (it.effect === 'read') return false;
      const entry = catalog.lookup({ op: it.id });
      const ef = entry ? deriveFacets(entry) : null;
      const isReadShapedFrontend = entry?.evidence?.routeStatus === 'frontend-only' && (!ef?.action || ef.action === 'read' || ef.action === 'template');
      return !isReadShapedFrontend;
    });
    if (bad || !res.items.length || (expectedRead && !res.items.some(it => it.id === expectedRead))) {
      wrongWriteOnRead++;
      console.log('wrongWriteOnRead:', q, 'expectedRead:', expectedRead, 'got:', res.items.map(i => `${i.id}(${i.effect})`));
    }
  }
  assert.equal(wrongWriteOnRead, 0, 'wrong-write-on-read rate must be 0%');

  let oppositeActionErrors = 0;
  for (const item of blindEval.oppositeActionChecks) {
    const res = searchOpts({ query: item.query, ...(item.entity ? { entity: item.entity } : {}), ...(item.action ? { action: item.action } : {}) });
    const top = res.items[0];
    const entry = top && catalog.lookup({ op: top.id });
    const ef = entry ? deriveFacets(entry) : null;
    const hitForbiddenTop3 = (item.forbiddenTop3Ids || []).find(fid => res.items.some(it => it.id === fid));
    if ((ef?.action && item.forbiddenActions?.includes(ef.action)) || (top?.id && item.forbiddenIds?.includes(top.id)) || hitForbiddenTop3) {
      oppositeActionErrors++;
      console.log('oppositeAction:', item.query, '=>', res.items.map(i => i.id), ef?.action, hitForbiddenTop3 || '');
    }
  }
  assert.equal(oppositeActionErrors, 0, 'opposite-action error rate must be 0%');

  let crossEntityErrors = 0;
  for (const item of blindEval.crossEntityChecks) {
    const top = search(item.query).items[0];
    const entry = top && catalog.lookup({ op: top.id });
    const ent = entry?.entity || entry?.evidence?.entity || '';
    if (item.forbiddenEntities.includes(ent)) {
      crossEntityErrors++;
      console.log('crossEntity:', item.query, '=>', top.id, ent);
    }
  }
  assert.equal(crossEntityErrors, 0, 'cross-entity error rate must be 0%');

  // C1, C4, C13: verify structured facet intersection, P0-1 source_pool_field non-delete safety, exact entity matching, page tree completeness & unknown-vs-write split, and C13 5-dim invariants.
  for (const [q, expId] of [
    ['新增单位字段池地址', 'form.save'],
    ['修改个人字段池的手机号', 'form.save'],
    ['个人字段池手机号设为必填', 'form.isRequired'],
  ]) {
    const poolNonDel = searchOpts({ query: q, entity: 'source_pool_field' });
    assert.equal(poolNonDel.items[0]?.id, expId, `P0-1 regression on ${q} + entity=source_pool_field`);
    assert.ok(poolNonDel.items.every(i => i.id !== 'workflow.field.delete_from_source_pool'), q);
  }
  const annualField = search('删除年会报名里的个人字段池手机号');
  assert.equal(annualField.items[0]?.id, 'form.delete');
  assert.equal(annualField.fieldGuide?.formKey, undefined);
  assert.equal(searchOpts({ query: '删除年会报名里的个人字段池手机号', entity: 'source_pool_field' }).items.length, 0);
  const structCompany = JSON.parse(catalog.compactCandidates({ entity: 'company_admin', action: 'update' }));
  assert.equal(structCompany.items[0]?.id, 'workflow.company_admin.transfer');
  assert.equal(structCompany.items[1]?.id, 'user.manage.changeCompanyAdmin');
  assert.ok(structCompany.items[1]?.distinguishFrom?.includes('chamber_admin.updateAdmin'));
  const fieldActDel = JSON.parse(catalog.compactCandidates({ query: '删除活动报名用的个人字段池手机号，仅限本次活动', action: 'delete' }));
  assert.equal(fieldActDel.items[0]?.id, 'form.delete');
  const fieldSrcConflict = JSON.parse(catalog.compactCandidates({ query: '删除活动报名用的个人字段池手机号，仅限本次活动', entity: 'source_pool_field' }));
  assert.equal(fieldSrcConflict.items.length, 0);
  assert.match(fieldSrcConflict.note || '', /冲突/);
  const fieldPageIntersect = JSON.parse(catalog.compactCandidates({ query: '删除活动报名用的个人字段池手机号，仅限本次活动', page: '活动管理/参会者列表' }));
  assert.ok(fieldPageIntersect.items.every(i => i.id !== 'activity_user.batchDelete'));
  const strictMember = catalog.find({ entity: 'member', limit: 15 });
  assert.ok(strictMember.items.every(e => (e.entity || e.evidence?.entity) === 'member'));
  assert.ok(strictMember.totalMatched < 200, `entity=member should strictly match member only, got ${strictMember.totalMatched}`);
  const structPageAudit = JSON.parse(catalog.compactCandidates({ page: '项目评审/项目申报记录', action: 'export' }));
  assert.ok(structPageAudit.items.length > 0 && structPageAudit.items.every(it => it.pages?.some(p => p.includes('项目申报记录'))));
  const slideEditPage = catalog.pagesTable('信息发布/编辑首页轮播');
  assert.match(slideEditPage, /addrelease/);
  const importantFilesPage = catalog.pagesTable('平台版块/重要文件');
  assert.match(importantFilesPage, /read=0 write=0 unknown=4 total=4/);
  const noDups = JSON.parse(catalog.compactCandidates({ query: '查询活动奖项和奖品列表', limit: 3 }));
  assert.equal(noDups.items.filter(i => i.id.startsWith('activity_prize.list')).length, 1);

  // C13: catalog-wide facet, workflow scope, and distinguish.requiredParams/optionalKeyParams contract integrity checks.
  let paramContractConflicts = 0;
  for (const e of data.entries) {
    if (e.kind === 'workflow') {
      assert.ok(e.scope?.level && e.facets?.action, `workflow missing scope/action: ${e.id}`);
      const wReq = e.distinguish?.requiredParams || [];
      const wOpt = e.distinguish?.optionalKeyParams || [];
      for (const rp of [...wReq, ...wOpt]) {
        if (!new RegExp(`\\b${rp}\\b`).test(e.sig || '')) {
          paramContractConflicts++;
          console.log('paramContractConflict(workflow):', e.id, rp);
        }
      }
      continue;
    }
    const ev = data.discovery.operations[e.id] || {};
    const fac = ev.facets;
    if (e.effect === 'read') assert.ok(['read', 'template'].includes(fac?.action), `read op misclassified: ${e.id}=${fac?.action}`);
    if (['write', 'reversible', 'irreversible'].includes(e.effect)) assert.ok(fac?.action && fac.action !== 'read', `write op invalid action: ${e.id}=${fac?.action}`);
    const dist = ev.distinguish;
    if (dist) {
      const reqP = dist.requiredParams || [];
      const optP = dist.optionalKeyParams || [];
      const pathVars = [...(e.path || '').matchAll(/\{(\w+)\}/g)].map(m => m[1]).filter(v => v !== 'shId');
      const evParams = (ev.params || []).filter(p => p !== 'shId');
      const evReq = (ev.required || []).filter(p => p !== 'shId');
      if (evParams.length || evReq.length || pathVars.length) {
        const valid = new Set([...evParams, ...evReq, ...pathVars]);
        const expectedReq = [...new Set([...evReq, ...pathVars])];
        if (JSON.stringify(reqP) !== JSON.stringify(expectedReq)) {
          paramContractConflicts++;
          console.log('paramContractConflict(requiredMismatch):', e.id, 'got:', reqP, 'expected:', expectedReq);
        }
        for (const opName of optP) {
          if (!valid.has(opName)) {
            paramContractConflicts++;
            console.log('paramContractConflict(unknownOpt):', e.id, opName, 'valid:', [...valid]);
          }
        }
      } else if (reqP.length) {
        paramContractConflicts++;
        console.log('paramContractConflict(unverifiedRequired):', e.id, reqP);
      }
    }
  }
  assert.equal(paramContractConflicts, 0, 'distinguish.requiredParams must have 0 contract conflicts');

  let checked = 0, natural = 0, matched = 0, perturbedMatched = 0;
  for (const e of data.entries) {
    assert.equal(catalog.lookup({op:e.id}).id,e.id);
    if (e.kind !== 'endpoint') continue;
    assert.ok(data.discovery.operations[e.id],e.id);
    assert.equal(search(e.id).items[0]?.id,e.id);
    if (e.path && e.path.startsWith('/') && !e.supersededBy && !e.executionService && !e.discoveryOnly) {
      const args = {query:e.method+' '+e.path,service:e.service,limit:15};
      assert.ok(catalog.find(args).items.some(x=>x.id===e.id), e.id);
      checked++;
    }
    if (e.effect === 'read' && !e.discoveryOnly && !e.authOnly) {
      const query = e.summary;
      const hits = search(query).items;
      const pHits = search('帮我' + query).items;
      natural++;
      if (hits.some(x=>wirePath(catalog.lookup({op:x.id}))===wirePath(e))) matched++;
      if (pHits.some(x=>wirePath(catalog.lookup({op:x.id}))===wirePath(e))) perturbedMatched++;
    }
    if (e.effect !== 'read') {
      const q = '检查'+e.summary+'的影响范围';
      assert.ok(search(q).items.every(x=>x.effect==='read' && !x.usage.includes('xhy_write')),e.id);
    }
  }
  console.log({
    checked,
    aliasOverlap,
    paramContractConflicts,
    blindVerified: `${blindVerifiedTop1}/${blindEval.verifiedBackend.length} top1, ${blindVerifiedTop3}/${blindEval.verifiedBackend.length} top3`,
    fourWayConsistency: {
      entityOnly: `${fourWayEntityTop3}/${blindEval.verifiedBackend.length}`,
      actionOnly: `${fourWayActionTop3}/${blindEval.verifiedBackend.length}`,
      entityAndAction: `${fourWayBothTop3}/${blindEval.verifiedBackend.length}`,
    },
    blindFrontend: `${blindFrontendTop1}/${blindEval.frontendOnly.length} top1, ${blindFrontendTop3}/${blindEval.frontendOnly.length} top3`,
    safetyRates: {
      wrongWriteOnRead: `${wrongWriteOnRead}/${blindEval.readSafetyQueries.length}`,
      oppositeAction: `${oppositeActionErrors}/${blindEval.oppositeActionChecks.length}`,
      crossEntity: `${crossEntityErrors}/${blindEval.crossEntityChecks.length}`,
    },
    readSummaryProbes: natural,
    top3: matched,
    perturbedTop3: perturbedMatched,
    frontendTotal,
    frontendDrift,
  });
  assert.ok(matched / natural >= 0.99);
  assert.ok(perturbedMatched / natural >= 0.99);
}
