import assert from 'node:assert/strict';
import { createCatalogIndex } from '../dsh-plugin/src/catalog.mjs';

// C4, C13: paraphrases based on the two evidence sets, not independent blind queries.
const probes = [
  ['查看报名订单原来填的寄送地址', 'pay_notify.shipAddress'],
  ['看看OA表单哪些字段能做流程分支条件', 'process.oaBranchFields'],
  ['按职位统计正式任职人数', 'memberOffer.offerJobCount'],
  ['查看活动现场收款码已有记录', 'activity_checkImg.getcollectcode'],
  ['看看证书自动生成任务的历史记录', 'cert.certAutoImg.record'],
  ['查询工作台列表保存的显示列', 'listColumnConfig.getListColumns'],
  ['查看最近发出去的短信批次', 'sms.batch_list'],
  ['查后台角色各自已有的菜单树', 'adminRole.listRoleWithRoutes'],
  ['查看专委会这个主题下的申请台账', 'committeeActivity.list'],
  ['按年度查每位会员的会费统计', 'stat.statMemberFee'],
  ['查知识竞赛某一场考试的榜单', 'knowledgeRace.getKnowledgeRaceRankList'],
  ['预览阶段实例跟当前配置有哪些差异', 'stage.instance.syncPreview'],
  ['查看这个人的关联单位名称', 'user.manage.getAssociatedCompanyName'],
  ['按当前阶段统计实例数量', 'stage.instance.stageCount'],
  ['查历史会员届次详情', 'chamberSession.sessionDetail'],
  ['查这个阶段的任务和提交记录', 'stage.instance.stageTaskList'],
  ['查本协会图片目录', 'CosInfo.getFileListByShId'],
  ['查询这条流程的审批日志', 'process.searchProcessLogs'],
  ['按职务统计活动报名费和人数', 'activity_user.statActivityFeeCount'],
  ['文章同步之前检查正文规格', 'infoApp.article.checkSyncArticle'],
  ['查询协会概况下一级栏目', 'infoApp.chamber_guide.list'],
  ['把活动议程按开始时间倒序重排', 'activity.agenda_sortByTime'],
  ['设置报名附加费用为必选', 'signUp.updateAddFeeRequiredConfig'],
  ['查活动看板里浏览后没报名的人数', 'activity.board.signUp'],
  ['查这个分销码成功报名的明细', 'signUp.getSignUpDetailByDisCodeId'],
  ['查公众号和小程序的预授权入口', 'api.auth.goto_auth_url'],
  ['查看机构资料和我能看到的菜单', 'chamber.detail'],
  ['查会员优惠申请的答案和办理人', 'memberOffer.getApplyAnswers'],
  ['查询商城图书支付的子商户', 'chamber.getMBPayInfo'],
  ['查看协会本地保存的企业微信配置', 'wechatWork.getWechatWork'],
  ['新建一个小程序签名待办', 'sign.qr.create'],
  ['给短信生成一个小程序页面短链接', 'sms.getShortLink'],
];
const index = createCatalogIndex(process.argv[2]);
let first = 0, top3 = 0;
for (const [query, expected] of probes) {
  const target = index.lookup({ op: expected });
  assert.ok(target?.evidence?.route, expected);
  const { items } = JSON.parse(index.compactCandidates({ query }));
  const ids = items.slice(0, 3).map(i => i.id);
  const rank = ids.indexOf(expected) + 1;
  if (rank === 1) first++;
  if (rank) top3++;
  console.log([rank, query, expected, ...ids].join('\t'));
}
console.log({ cases: probes.length, first, top3 });
