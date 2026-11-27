#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput, previewOrProceed } = require('./packages/core/write-guard.cjs');
const HELP = `持证记录删除工具（普通协会会话）
node cert-record-delete-cli.cjs remove --sh-id ID [--branch-id 0] [--admin-id ID] --member-cert-id 记录ID --cert-id 模板ID --out 新文件.json [--submit]
GET /cert/certDetail 核对归属；默认预览，--submit 才执行 POST /cert/deleteMemberCert 并回查确认不存在。`;
function parse(argv) {
  const command = argv.shift() || 'help';
  if (command === 'help' || command === '--help') return {command:'help',o:{}};
  if (command !== 'remove') throw Error('未知命令：' + command);
  const o={};
  while(argv.length){
    const key=argv.shift();
    if(key==='--submit'){if(o.submit)throw Error('重复参数：--submit');o.submit=true;continue;}
    if(!['--sh-id','--branch-id','--admin-id','--member-cert-id','--cert-id','--out'].includes(key))throw Error('无效参数：'+key);
    if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+key);
    if(Object.hasOwn(o,key))throw Error('重复参数：'+key);
    o[key]=argv.shift();
  }
  if(!o['--sh-id']||!o['--member-cert-id']||!o['--cert-id']||!o['--out'])throw Error('缺少必需参数');
  return {command,o};
}
async function main(argv=process.argv.slice(2), deps={}) {
  const {command,o}=parse([...argv]);
  if(command==='help'){console.log(HELP);return;}
  const selector={shId:String(o['--sh-id'])};
  if(o['--branch-id']!==undefined)selector.branchId=String(o['--branch-id']);
  if(o['--admin-id']!==undefined)selector.adminId=String(o['--admin-id']);
  const session=(deps.load||loadSession)(selector);
  if(!session)throw Error('没有匹配会话，请先登录');
  const memberCertId=String(o['--member-cert-id']);
  const certId=String(o['--cert-id']);
  if(!/^[0-9]{1,20}$/.test(memberCertId)||!/^[0-9]{1,20}$/.test(certId))throw Error('ID 必须为数字字符串');
  const outSlot=reserveOutput(o['--out']);
  try{
    const request=deps.request||apiRequest;
    const isZero = r => Boolean(r && (r.errno === 0 || r.errno === '0'));
    const before=await request(session,'get','/cert/certDetail',{memberCertId},{timeout:60000});
    if(!isZero(before))throw Error('读取持证记录失败：'+(before?.errmsg||'errno='+before?.errno));
    if(String(before.data?.certId)!==certId)throw Error('记录模板与 --cert-id 不符');
    const preview=previewOrProceed({submit:!!o.submit,preview:{command:'remove',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},memberCertId,certId,before:{certName:before.data.certName,certOwn:before.data.certOwn,awardStatus:Number(before.data.awardStatus)}}});
    if(preview){outSlot.commit(redact(preview,session));console.log(JSON.stringify({out:outSlot.path,preview:true,executed:false,memberCertId,certId}));return;}
    const deleted=await request(session,'form','/cert/deleteMemberCert',{id:memberCertId},{timeout:60000});
    if(!isZero(deleted))throw Error('删除持证记录失败：'+(deleted?.errmsg||'errno='+deleted?.errno));
    let afterErrno=null;
    try {
      const after=await request(session,'get','/cert/certDetail',{memberCertId},{timeout:60000});
      if(after&&after.errno!==null&&after.errno!==undefined&&after.errno!==''&&typeof after.errno!=='boolean'){
        const n=Number(after.errno);
        if(Number.isFinite(n))afterErrno=n;
      }
    } catch (error) {
      const msg=String(error?.message??error);
      const match=/HTTP\s+200[，,\s]+errno=(\d+)/.exec(msg);
      if(!match||Number(match[1])!==447){
        throw Error('删除请求已提交，但回查失败（结果待核验）：'+msg);
      }
      afterErrno=447;
    }
    if(afterErrno===0)throw Error('删除后记录仍可读取');
    if(afterErrno!==447)throw Error('删除请求已提交，但回查返回未预期状态（errno='+String(afterErrno)+'，结果待核验）');
    const report={schemaVersion:1,command:'remove',status:'complete',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},memberCertId,certId,before:{certName:before.data.certName,certOwn:before.data.certOwn,awardStatus:Number(before.data.awardStatus)},deleted:true,afterErrno,noticeSent:false};
    outSlot.commit(redact(report,session));
    console.log(JSON.stringify({out:outSlot.path,status:report.status,memberCertId,deleted:true,afterErrno}));
  }catch(e){outSlot.abort();throw e;}
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
