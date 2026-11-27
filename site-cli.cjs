#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path');
const {parseJson,error}=require('./packages/domain/site/common.cjs');
const HELP=`官网工具（盘点、方案编译与受控模块执行）
inspect --input 配置.json --out 新报告.json
capabilities [--show-type 数字] [--out 新报告.json]
assets-inspect --input 资源.json --out 新报告.json
page-audit --input 页面矩阵.json --snapshot 完整盘点.json --out-dir 新证据目录
page-audit的motion/svg支持最长60秒、最多6帧；累计声明采样窗口最多180秒。motion.styleSamples可采集明确后代的背景层与毛玻璃样式，不替代业务身份或图片解码验证。
page-audit可选pages[].carousels：data属性或精确链接映射业务ID、克隆与可见图片逐帧；controls可显式click/press-enter，交互阶段默认拦截新请求；options.publicResources可声明精确公开image GET，每个重定向目标都须声明。
page-audit可选styleInventory盘点明确CSSOM提供者的命名；options.excludedFrames仅按精确URL排除GET子框架并记录原因。
page-audit可选pages[].linkChecks：精确核对href后独立加载声明的同站目标，核验URL与唯一内容；不点击、不跟随重定向。
page-audit可选pages[].svg：区分内联静态/CSS动画/SMIL/外部图片，逐帧和ID引用取证，不代表上传通过。
page-audit可选pages[].styleDependencies：隔离上下文停用明确样式表，比较并回查恢复，不保存官网配置。
page-audit可选pages[].motion多帧/default/hover/focus/reduced-motion和styleScopes选择器范围检查；无登录，observed不代表视觉验收。
plan --input 页面方案.json --snapshot 已保存盘点.json --out 新报告.json
prepare --input 页面方案.json --snapshot 已保存盘点.json --run-dir 新任务目录
apply|resume --run-dir 任务目录 [--submit]
status|verify|reconcile --run-dir 任务目录
observe-run --run-dir 旧任务 --out 新观察.json（独立只读，不改日志、不清pending）
resolve-run --run-dir 旧任务 [--store 版本仓库] --out 原版入口.json（只解析，不执行）
audit-template --run-dir 任务 [--input 真实页面信息.json] --out 新矩阵.json
review-prepare --input 有序运行与取证及评审.json --out-dir 新评审目录（自动元数据，缺结论仍partial）
restore-plan --run-dir 已完成源任务 --snapshot 当前完整盘点.json --out 新恢复差异.json
restore-prepare --run-dir 已完成源任务 --snapshot 当前完整盘点.json --restore-dir 新恢复任务
report --run-dir 最终任务 --snapshot 最终完整盘点.json --input 证据清单.json --out 新最终报告.json
iteration-init --input 目标与身份.json --chain-dir 新迭代目录
iteration-add --chain-dir 迭代目录 --run-dir 已完成任务 [--label 说明] [--input 外部变化证据.json]
iteration-status --chain-dir 迭代目录
迭代登记完全离线；报告可绑定链头、累计写入意图及有文件证据的角色/格式/动效声明，不自动认定资产语义。
visual-review/v2可按用户指令精确排除窄屏缩放、横向溢出及人工标注的内页导航换行；report返回completed-with-exclusions并保留原始问题，不等同全视觉通过。迭代报告另列aggregateAssets保留历史上传/复用收据，不重新下载或删除。
恢复先三方比较已有对象字段，再用新任务apply/resume；不自动删除新建对象、重建已删除对象或清理资源。
inspect 输入：{target:{shId,siteId},identity:{branchId,adminId},options:{contentCategories:[categorySn]}}
默认模块/栏目上限300，深度8；轮播及选定栏目每页50、最多10页。预算不足报告partial。
assets-inspect 输入：{file:本地路径} 或 {url:已知HTTP地址}，可加role。
plan完全离线，不上传、不登录；绑定输入文件目录和SHA-256。blocked报告说明未解决契约。
prepare离线冻结文件；apply/resume默认只读核验，--submit才写入。提交返回不可变最终snapshot引用供取证/报告复用；重复verify效果未变不强制重拍。verification约定页面、宽度和动效缺失不能完成，语义复核按verification.semantic启用。
执行支持容器、富文本及文字/图文/图文轮播列表新增与完整settings更新，条件上下线、删除、已有全局/页头/普通页尾配置及已核对栏目的导航整树保存。容器/原生列表新增会短暂使用唯一标题标记，再恢复正式标题；子项等待新容器全部步骤完成。本地PNG/JPEG/GIF/SVG上传经SHA-256回查后回填模块及公共配置URL；assets可提供reuseReceipt，下载核验后复用已有对象而不上传；unknown不重传，无COS自动删除、自动跨run去重或自动restore。自定义页尾须绑定kind=html的UTF-8文件，fullInput转存回查后保存URL。`;
function parse(argv) {
  const [command='help',...rest]=argv,opts={};const modes={inspect:['input','out'],capabilities:['show-type','out'],'assets-inspect':['input','out'],'page-audit':['input','snapshot','out-dir'],plan:['input','snapshot','out'],prepare:['input','snapshot','run-dir'],apply:['run-dir','submit'],resume:['run-dir','submit'],status:['run-dir'],verify:['run-dir'],reconcile:['run-dir'],'restore-plan':['run-dir','snapshot','out'],'restore-prepare':['run-dir','snapshot','restore-dir'],report:['run-dir','snapshot','input','out'],help:[]};
  Object.assign(modes,{'iteration-init':['input','chain-dir'],'iteration-add':['chain-dir','run-dir','label','input'],'iteration-status':['chain-dir'],'observe-run':['run-dir','out'],'resolve-run':['run-dir','store','out'],'audit-template':['run-dir','input','out'],'review-prepare':['input','out-dir']});
  if(!Object.hasOwn(modes,command))throw error('INVALID_INPUT','当前命令未实现；没有写入入口');
  while(rest.length){const flag=rest.shift();const key=flag.slice(2);if(!flag.startsWith('--')||!modes[command].includes(key)||Object.hasOwn(opts,key))throw error('INVALID_INPUT','参数未知或重复');if(key==='submit'){opts.submit=true;continue;}if(!rest.length||rest[0].startsWith('--'))throw error('INVALID_INPUT','参数缺值');opts[key]=rest.shift();}
  if(['inspect','assets-inspect','plan'].includes(command)&&(!opts.input||!opts.out))throw error('INVALID_INPUT','需要 --input 与新 --out');
  if(command==='plan'&&!opts.snapshot)throw error('INVALID_INPUT','plan需要--snapshot');
  if(command==='page-audit'&&(!opts.input||!opts.snapshot||!opts['out-dir']))throw error('INVALID_INPUT','page-audit需要input、snapshot和新out-dir');
  if(['prepare','apply','resume','status','verify','reconcile'].includes(command)&&!opts['run-dir'])throw error('INVALID_INPUT','需要--run-dir');
  if(command==='prepare'&&(!opts.input||!opts.snapshot))throw error('INVALID_INPUT','prepare需要input和snapshot');
  if(command.startsWith('restore-')&&(!opts['run-dir']||!opts.snapshot||!(command==='restore-plan'?opts.out:opts['restore-dir'])))throw error('INVALID_INPUT','恢复需要源run-dir、snapshot及新输出路径');
  if(command==='report'&&(!opts['run-dir']||!opts.snapshot||!opts.input||!opts.out))throw error('INVALID_INPUT','report需要run-dir、snapshot、input及新out');
  if(command.startsWith('iteration-')&&(!opts['chain-dir']||(command==='iteration-init'&&!opts.input)||(command==='iteration-add'&&!opts['run-dir'])))throw error('INVALID_INPUT','迭代命令需要chain-dir；init需要input；add需要run-dir');
  if(['observe-run','resolve-run','audit-template'].includes(command)&&(!opts['run-dir']||!opts.out))throw error('INVALID_INPUT','需要run-dir与新out');
  if(command==='review-prepare'&&(!opts.input||!opts['out-dir']))throw error('INVALID_INPUT','review-prepare需要input与新out-dir');
  return {command,opts};
}
async function main(argv=process.argv.slice(2),deps={}) {
  const {command,opts}=parse(argv);
  return require('./scripts/site-entry.cjs').execute(__dirname,command,opts,()=>perform(command,opts,deps),deps);
}
async function perform(command,opts,deps){
  if(command==='help')return {help:HELP};
  // Parse before any network activity; reserve output before the first request.
  const input=opts.input?parseJson(fs.readFileSync(opts.input,'utf8')):null;
  const snapshot=opts.snapshot?parseJson(fs.readFileSync(opts.snapshot,'utf8')):null;
  if(command==='iteration-init')return require('./packages/domain/site/iterations.cjs').init(input,opts['chain-dir']);
  if(command==='iteration-add')return require('./packages/domain/site/iterations.cjs').add(opts['chain-dir'],opts['run-dir'],opts.label,input);
  if(command==='iteration-status')return require('./packages/domain/site/iterations.cjs').status(opts['chain-dir']);
  if(command==='page-audit')return require('./packages/domain/site/page-audit.cjs').audit(input,snapshot,opts['out-dir'],deps);
  if(command==='prepare')return require('./packages/domain/site/run.cjs').preview(input,snapshot,opts['run-dir'],{baseDir:path.dirname(path.resolve(opts.input))});
  if(command==='restore-prepare')return require('./packages/domain/site/restore.cjs').prepare(opts['run-dir'],snapshot,opts['restore-dir']);
  if(command==='status')return require('./packages/domain/site/run.cjs').status(opts['run-dir']);
  if(command==='review-prepare')return require('./packages/domain/site/review-prepare.cjs').prepare(input,opts['out-dir'],{baseDir:path.dirname(path.resolve(opts.input))});
  if(['apply','resume','verify','reconcile'].includes(command))return require('./packages/domain/site/run.cjs').operate(opts['run-dir'],['apply','resume'].includes(command)&&!opts.submit?'verify':command,deps);
  let fd;const out=opts.out?path.resolve(opts.out):null;
  if(out){fs.mkdirSync(path.dirname(out),{recursive:true});fd=fs.openSync(out,'wx',0o600);}
  try {
    let result;
    if(command==='inspect')result=await require('./packages/domain/site/inspect.cjs').inspect(input,deps);
    if(command==='observe-run')result=await require('./packages/domain/site/run-observe.cjs').observe(opts['run-dir'],deps);
    if(command==='resolve-run')result=require('./packages/domain/site/run-observe.cjs').resolve(opts['run-dir'],opts.store);
    if(command==='audit-template')result=require('./packages/domain/site/review-prepare.cjs').auditTemplate(opts['run-dir'],input||{});
    if(command==='capabilities')result=require('./packages/domain/site/catalog.cjs').capabilities(opts['show-type']===undefined?undefined:/^\d+$/.test(opts['show-type'])?Number(opts['show-type']):NaN);
    if(command==='assets-inspect')result=await require('./packages/domain/site/assets.cjs').inspectAsset(input,deps);
    if(command==='plan')result=require('./packages/domain/site/plan.cjs').compilePlan(input,snapshot,{baseDir:path.dirname(path.resolve(opts.input))});
    if(command==='restore-plan')result=require('./packages/domain/site/restore.cjs').preview(opts['run-dir'],snapshot);
    if(command==='report')result=require('./packages/domain/site/report.cjs').report(opts['run-dir'],snapshot,input,{baseDir:path.dirname(path.resolve(opts.input))});
    if(fd!==undefined){fs.writeFileSync(fd,JSON.stringify(command==='audit-template'?result.matrix:result,null,2));fs.fsyncSync(fd);}
    return out?{status:result.status||'completed',out,target:result.target,complete:result.complete,...(command==='plan'?{ready:result.ready,executionAvailable:false,steps:result.steps.length,blockers:result.blockers.length,planHash:result.planHash}:command==='restore-plan'?{ready:result.ready,executionAvailable:false,blockers:result.blockers.length,reportHash:result.reportHash}:{})}:result;
  } catch(e) {
    if(fd!==undefined){fs.writeFileSync(fd,JSON.stringify({status:'failed',code:e.code||'READ_FAILED',action:e.siteReadAction,httpStatus:e.httpStatus,errno:e.errno,message:command==='plan'?e.message:'只读检查未完成；不据此判断站点为空。'},null,2));fs.fsyncSync(fd);}
    throw e;
  } finally {if(fd!==undefined)fs.closeSync(fd);}
}
async function runCli(argv){try{const v=await main(argv);console.log(JSON.stringify(v,null,2));if(v.status==='failed')process.exitCode=1;else if(['partial','blocked','unknown','conflict','rejected'].includes(v.status))process.exitCode=2;}catch(e){const detail=String(e?.message||'').replace(/(Bearer\s+|token["':=\s]+|cookie["':=\s]+)[^\s"',}]+/gi,'$1[REDACTED]').slice(0,400);console.error(JSON.stringify({status:'failed',code:e?.code||'READ_FAILED',message:'官网工具未完成；检查输入、身份及新输出路径。',...(detail?{detail}:{})}));process.exitCode=e?.exitCode||1;}}
if(require.main===module)runCli(process.argv.slice(2));
module.exports={main,parse,runCli};
