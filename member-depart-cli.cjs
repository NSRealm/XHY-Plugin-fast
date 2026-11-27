#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const HELP = `会员退会写工具（普通协会会话）
node member-depart-cli.cjs preview|depart --sh-id ID [--branch-id 0] [--admin-id ID] --member-id ID --depart-time yyyy-MM-dd [--note 文本] --out 新文件.json
node member-depart-cli.cjs verify --sh-id ID [--branch-id 0] [--admin-id ID] --member-id ID --keyword 文本 --out 新文件.json
preview 只读核对会员；depart 调 /user/depart；verify 按关键词分页确认会员 ID 消失。
退会不可逆，执行前核对 memberId/姓名/单位。`;
function parse(argv) {
  const command = argv.shift() || 'help';
  if (command === 'help' || command === '--help') return {command:'help',o:{}};
  if (!['preview','depart','verify'].includes(command)) throw Error('未知命令：' + command);
  const allowed = command === 'verify' ? ['--sh-id','--branch-id','--admin-id','--member-id','--keyword','--out'] : ['--sh-id','--branch-id','--admin-id','--member-id','--depart-time','--note','--out'];
  const o={};
  while(argv.length){
    const key=argv.shift();
    if(!allowed.includes(key))throw Error('无效参数：'+key);
    if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+key);
    if(Object.hasOwn(o,key))throw Error('重复参数：'+key);
    o[key]=argv.shift();
  }
  if(!o['--sh-id']||!o['--member-id']||!o['--out'])throw Error('必须指定 --sh-id/--member-id/--out');
  if(command!=='verify'&&!o['--depart-time'])throw Error('depart/preview 需要 --depart-time');
  if(command==='verify'&&!o['--keyword'])throw Error('verify 需要 --keyword');
  return {command,o};
}
function identityOf(session){return {shId:String(session.shId),branchId:String(session.branchId??'0'),adminId:String(session.adminId)};}
async function main(argv=process.argv.slice(2), deps={}) {
  const {command,o}=parse([...argv]);
  if(command==='help'){console.log(HELP);return;}
  const selector={shId:String(o['--sh-id'])};
  if(o['--branch-id']!==undefined)selector.branchId=String(o['--branch-id']);
  if(o['--admin-id']!==undefined)selector.adminId=String(o['--admin-id']);
  const session=(deps.load||loadSession)(selector);
  if(!session)throw Error('没有匹配会话，请先登录');
  const memberId=String(o['--member-id']);
  if(!/^[0-9]{1,20}$/.test(memberId))throw Error('--member-id 必须为数字字符串');
  const request=deps.request||apiRequest;
  const detail=await request(session,'get','/user/memberDetail',{shId:selector.shId,memberId},{timeout:60000});
  if(Number(detail?.errno)!==0)throw Error('读取会员详情失败：'+(detail?.errmsg||'errno='+detail?.errno));
  const m=detail.data;
  if(!m||String(m.memberId)!==memberId)throw Error('会员详情 ID 不符');
  const identity=Array.isArray(m.indentityList)&&m.indentityList[0]?.identity?String(m.indentityList[0].identity):'';
  const info={memberId,userId:String(m.userId??''),memberType:m.memberType,memberNo:m.memberNo??'',branchId:m.branchId??0,identity,joinTime:m.joinTime??null};
  if(command==='preview'){
    const report={schemaVersion:1,command:'preview',status:'complete',identity:identityOf(session),member:info};
    write(o['--out'],report,session);
    console.log(JSON.stringify({out:path.resolve(o['--out']),status:'complete',member:info}));
    return;
  }
  if(command==='depart'){
    const departTime=String(o['--depart-time']);
    if(!/^\d{4}-\d{2}-\d{2}$/.test(departTime))throw Error('--depart-time 必须为 yyyy-MM-dd');
    const note=o['--note']??'框架验证退会';
    const response=await request(session,'form','/user/depart',{shId:selector.shId,memberId,departTime,note,attachment:'',jobName:identity},{timeout:60000});
    if(Number(response?.errno)!==0)throw Error('退会失败：'+(response?.errmsg||'errno='+response?.errno));
    const report={schemaVersion:1,command:'depart',status:'accepted',identity:identityOf(session),member:info,departTime,note,response:{errno:Number(response.errno),errmsg:String(response.errmsg??'')}};
    write(o['--out'],report,session);
    console.log(JSON.stringify({out:path.resolve(o['--out']),status:'accepted',memberId,errno:Number(response.errno)}));
    return;
  }
  const keyword=String(o['--keyword']);
  const list=await request(session,'json','/user/memberList',{shId:selector.shId,page:1,size:100,keyword,branchId:'0',memberType:'',jobId:'',status:''},{timeout:60000});
  if(Number(list?.errno)!==0)throw Error('会员列表回查失败：'+(list?.errmsg||'errno='+list?.errno));
  const rows=Array.isArray(list.data?.list)?list.data.list:[];
  const found=rows.some(r=>String(r.id)===memberId);
  const total=Number(list.data?.count);
  if(!Number.isSafeInteger(total)||total<0)throw Error('会员列表 count 无效');
  const report={schemaVersion:1,command:'verify',status:found?'present':'absent',identity:identityOf(session),memberId,keyword,count:total,found};
  write(o['--out'],report,session);
  console.log(JSON.stringify({out:path.resolve(o['--out']),status:report.status,found,count:total}));
}
function write(file,report,session){
  const out=path.resolve(file);
  if(out.split(/[\\/]/).some(p=>['.git','.private'].includes(p.toLowerCase())))throw Error('输出不能写入凭证或 Git 目录');
  const fd=fs.openSync(out,'wx',0o600);
  try{fs.writeFileSync(fd,JSON.stringify(redact(report,session),null,2)+'\n','utf8');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
