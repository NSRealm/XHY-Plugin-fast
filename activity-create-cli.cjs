#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput, previewOrProceed } = require('./packages/core/write-guard.cjs');
const HELP = `活动创建工具（普通协会会话，默认预览；加 --submit 才实际创建）
node activity-create-cli.cjs create --sh-id <协会ID> --title <标题> --address <地点> --start '2026-12-01 00:00:00' --end '2026-12-31 00:00:00' --classification-id <分类ID> --out 新文件.json [--reg-start ...] [--reg-end ...] [--organizer ...] [--note ...] [--submit]
POST /activity/add_v3；创建后读 detailV3 回查。`;
function parse(argv){
  const command=argv.shift()||'help'; if(command==='help'||command==='--help')return {command,o:{}};
  if(command!=='create')throw Error('未知命令：'+command); const o={};
  const valueFlags=['--sh-id','--branch-id','--admin-id','--title','--address','--start','--end','--classification-id','--reg-start','--reg-end','--organizer','--note','--out'];
  while(argv.length){
    const k=argv.shift();
    if(k==='--submit'){ if(o[k])throw Error('重复参数：'+k); o[k]=true; continue; }
    if(!valueFlags.includes(k)||Object.hasOwn(o,k))throw Error('无效或重复参数：'+k);
    if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+k);
    o[k]=argv.shift();
  }
  if(!o['--sh-id']||!o['--title']||!o['--address']||!o['--start']||!o['--end']||!o['--classification-id']||!o['--out'])throw Error('缺少必需参数'); return {command,o};
}
function payload(shId,o){
  const start=String(o['--start']), end=String(o['--end']);
  const regStart=String(o['--reg-start']||start), regEnd=String(o['--reg-end']||end);
  const organizer=String(o['--organizer']||''), note=String(o['--note']||'');
  return {certId:'',thumbImg:'',title:String(o['--title']),feeDesc:'',feeRemark:'',showRegisters:0,showRegistersType:0,needRegistration:1,needSign:1,allowDonate:0,needAudit:1,signWithCode:false,handSigned:0,showAgenda:true,searchRegisterEnable:false,memberServiceId:'',memberServiceBtnText:'',gps:0,checkOutGps:0,longitude:'',latitude:'',checkRange:'100',registrationBeginsTime:regStart,registrationEndTime:regEnd,activityStartTime:start,activityEndTime:end,registrationNum:'',cost:0,activityAddress:String(o['--address']),organizersIntroduction:organizer,coOrganizersIntroduction:'',undertakerIntroduction:'',guidanceUnit:'',sponsor:'',note,article:'',disclaimer:'',registrationNotice:'',cancelNotice:'',process:'',publishStatus:0,activityType:1,forbidComment:1,branchId:0,tag:'',strictLimit:false,preventionAudit:false,liveAudit:false,needSignCredit:false,checkRepeat:true,checkIn:false,classificationId:String(o['--classification-id']),classificationIdList:[String(o['--classification-id'])],branchPartake:false,activityLive:{open:false,appId:'',appPath:'',liveType:1,wxVideoId:''},tencentMeeting:{id:'',meetingNo:''},participants:'',orgId:'',attendScene:'',pointRuleId:'',publicStatus:true,canCancel:false,canMultiRegister:true,multiRegisterLimit:'',canSelfRegister:false,canCompanyRegister:false,companyAuditRequired:false,canCodeBuy:false,organizersConfigs:[],eventFieldConfigs:[],activityJump:{activityId:'',appId:'',path:'',id:'',thirdId:'',jumpType:1},suId:'',agendaCentralized:true,groupList:[],albumId:'',questionnaireId:'',independentManage:false,adminUserList:[],createUsername:'',voteClassification:0,showUserNum:true,relateType:1,relateId:'',hostUserId:'',addFeeRequired:false,shId,signUpCardConfig:JSON.stringify({themeColor:'',showJob:true,showExpireTime:false})};
}
async function main(argv=process.argv.slice(2),deps={}){
  const {command,o}=parse([...argv]); if(command==='help'){console.log(HELP);return;}
  const shId=String(o['--sh-id']); if(!/^[0-9]{1,20}$/.test(shId))throw Error('shId 必须为数字字符串');
  const title=String(o['--title']); if(!title.trim()||title.length>100)throw Error('--title 必须为 1–100 字符');
  const selector={shId}; if(o['--branch-id']!==undefined)selector.branchId=String(o['--branch-id']); if(o['--admin-id']!==undefined)selector.adminId=String(o['--admin-id']);
  const body=payload(shId,o);
  const preview=previewOrProceed({submit:!!o['--submit'],preview:{command:'create',endpoint:'/activity/add_v3',shId,title,payload:body}});
  const outSlot=reserveOutput(o['--out']);
  try{
    if(preview){
      outSlot.commit(preview);
      console.log(JSON.stringify({out:outSlot.path,preview:true,executed:false,title}));
      return;
    }
    const session=(deps.load||loadSession)(selector); if(!session)throw Error('没有匹配会话，请先登录');
    const request=deps.request||apiRequest;
    const created=await request(session,'json','/activity/add_v3',body,{timeout:60000});
    if(created?.errno!==0&&created?.errno!=='0')throw Error('新增活动失败：'+(created?.errmsg||'errno='+created?.errno));
    const id=String(created.data?.id??''); if(!/^[0-9]{1,20}$/.test(id))throw Error('新增活动未返回 id');
    const detail=await request(session,'get',`/activity/${id}/detailV3`,{shId},{timeout:60000});
    if(detail?.errno!==0&&detail?.errno!=='0')throw Error('新增后读取详情失败');
    const activity=detail.data?.activity; if(!activity||String(activity.id)!==id||String(activity.title)!==title)throw Error('新增后活动回查不符');
    const report={schemaVersion:1,command:'create',status:'complete',identity:{shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},id,title};
    outSlot.commit(redact(report,session));
    console.log(JSON.stringify({out:outSlot.path,status:report.status,id,title}));
  }catch(e){
    outSlot.abort();
    throw e;
  }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
