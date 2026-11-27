#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const {createHash} = require('node:crypto');
const {parseArgs} = require('node:util');
const {parseJson} = require('./packages/core/values.cjs');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const HELP = `活动签到状态工具（普通协会会话）
node activity-checkin-cli.cjs update --sh-id 225 --activity-id 18774 --id 报名记录ID --check-status 0|1 [--branch-id 0] [--admin-id ID] --out 新文件.json
POST /activity_user/updateCheckStatus，改后按列表回查 checkStatus。可再次调用恢复原值。
node activity-checkin-cli.cjs batch-checkin --input 输入.json --out 新报告.json [--submit]
node activity-checkin-cli.cjs verify-batch --report 原报告.json
batch-checkin 默认预览。--submit 批量代签到并逐条回查。`;
function parse(argv){
  const command=argv.shift()||'help'; if(command==='help'||command==='--help')return {command,o:{}};
  if(command!=='update')throw Error('未知命令：'+command); const o={};
  while(argv.length){const k=argv.shift();if(!['--sh-id','--branch-id','--admin-id','--activity-id','--id','--check-status','--out'].includes(k))throw Error('无效参数：'+k);if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+k);o[k]=argv.shift();}
  if(!o['--sh-id']||!o['--activity-id']||!o['--id']||o['--check-status']===undefined||!o['--out'])throw Error('缺少必需参数'); return {command,o};
}
async function listRow(request,session,shId,activityId,id){
  const r=await request(session,'json','/activity_user/list',{shId,activityId,page:1,size:100,keyword:'',registrationStatus:1,searchCondition:[]},{timeout:60000});
  if(Number(r?.errno)!==0)throw Error('参会者列表查询失败');
  const row=(r.data.list||[]).find(x=>String(x.id)===id);
  if(!row)throw Error('参会者列表找不到记录：'+id);
  return row;
}
async function batchCommand(command, argv, deps) {
  const {run, verify} = require('./packages/domain/activity-batch-checkin.cjs');
  if (command === 'verify-batch') {
    const {values} = parseArgs({args: argv, options: {report: {type: 'string'}}});
    if (!values.report) throw Error('需要 --report 原写入报告');
    return verify(values.report, deps);
  }
  const {values} = parseArgs({args: argv, options: {input: {type: 'string'}, out: {type: 'string'}, submit: {type: 'boolean'}}});
  if (!values.input || !values.out) throw Error('需要 --input 输入文件和 --out 新报告');
  const bytes = fs.readFileSync(values.input);
  const report = await run(parseJson(bytes.toString('utf8')), values.out, {
    ...deps, submit: values.submit === true, inputSha256: createHash('sha256').update(bytes).digest('hex')
  });
  return {status: report.status, out: values.out, activityId: report.plan.activityId, registrationIds: report.plan.registrationIds};
}

async function main(argv=process.argv.slice(2),deps={}){
  if (['batch-checkin', 'verify-batch'].includes(argv[0])) {
    const result = await batchCommand(argv[0], argv.slice(1), deps);
    if (require.main === module) console.log(JSON.stringify(result, null, 2));
    return result;
  }
  const {command,o}=parse([...argv]); if(command==='help'){console.log(HELP);return;}
  const shId=String(o['--sh-id']),activityId=String(o['--activity-id']),id=String(o['--id']),checkStatus=Number(o['--check-status']);
  for(const [k,v] of [['shId',shId],['activityId',activityId],['id',id]])if(!/^[0-9]{1,20}$/.test(v))throw Error(k+' 必须为数字字符串');
  if(![0,1].includes(checkStatus))throw Error('--check-status 必须为 0 或 1');
  const {newReportPath} = require('./packages/domain/admin-transaction.cjs');
  const out = newReportPath(o['--out']);
  const selector={shId}; if(o['--branch-id']!==undefined)selector.branchId=String(o['--branch-id']); if(o['--admin-id']!==undefined)selector.adminId=String(o['--admin-id']);
  const session=(deps.load||loadSession)(selector); if(!session)throw Error('没有匹配会话，请先登录');
  const request=deps.request||apiRequest;
  const {lockRegistrations} = require('./packages/domain/activity-registrations.cjs');
  const release = lockRegistrations({shId}, [id], deps);
  try {
    const before=await listRow(request,session,shId,activityId,id);
    const changed=await request(session,'form','/activity_user/updateCheckStatus',{id,activityId,checkStatus:String(checkStatus)},{timeout:60000});
    if(Number(changed?.errno)!==0)throw Error('签到状态更新失败：'+(changed?.errmsg||'errno='+changed?.errno));
    const after=await listRow(request,session,shId,activityId,id);
    if(Number(after.checkStatus)!==checkStatus)throw Error('回查 checkStatus 不符：'+after.checkStatus);
    const report={schemaVersion:1,command:'update',status:'complete',identity:{shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},activityId,id,beforeCheckStatus:Number(before.checkStatus),afterCheckStatus:Number(after.checkStatus)};
    const fd=fs.openSync(out,'wx',0o600); try{fs.writeFileSync(fd,JSON.stringify(redact(report,session),null,2)+'\n','utf8');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
    console.log(JSON.stringify({out,status:report.status,activityId,id,before:report.beforeCheckStatus,after:report.afterCheckStatus}));
  } finally { release(); }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
