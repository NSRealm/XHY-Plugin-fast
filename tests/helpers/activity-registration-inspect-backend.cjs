'use strict';
const assert = require('node:assert/strict');
const {main} = require('../../activity-registration-inspect-cli.cjs');
const identity = {shId:'225',branchId:'7',adminId:'90071992547411001'};
const session = {...identity,token:'activity-inspect-fixture',zToken:'activity-inspect-z',version:'fixture'};
const activityId = '90071992547411002';
const registrationId = '90071992547411003';
const secondRegistrationId = '90071992547411031';
const signUpId = '90071992547411004';
const formId = '90071992547411005';
const recordId = '90071992547411006';
const expertFormId = '90071992547411008';
const printFieldId = '90071992547411041';
const passCardSettings = {themeColor:'#A03050',showJob:false,showExpireTime:true};
const privateText = '合成完整记录';
const activityTitle = '合成活动';
const resourceRows = [
  {id:'90071992547411051',shId:225,activityId,resourceName:'合成资源',onShow:true},
  {id:'90071992547411052',shId:225,activityId,resourceName:'合成补充资源',onShow:false}
];
const allocatedResources = [
  {...resourceRows[0],tableId:'90071992547411053',tableNo:2,tableName:privateText,groupNo:'A'},
  resourceRows[1]
];
const resourceId = resourceRows[0].id;
const sourceArticleId = '90071992547411066';
const resourceDetails = {activityTitle,agendaTitle:'合成环节',resource:{...resourceRows[0],agendaId:'90071992547411055',
  autoGroupNo:false,groupVisible:false,groupInsideVisible:true}};
const resourceTables = [
  {id:'90071992547411056',shId:225,activityId,resourceId,seatNum:10,sortOrder:1,users:[]},
  {id:'90071992547411057',shId:225,activityId,resourceId,seatNum:20,sortOrder:2,
    users:[{id:'90071992547411058',activityId,resourceId,groupId:'90071992547411057',actUserId:registrationId,username:privateText}]}
];
const tableId = resourceTables[1].id;
const tableUsers = {seatNum:30,customerNum:1,list:resourceTables[1].users};
const assignedCustomer = {id:registrationId,groupId:tableId,tableOrder:2,username:privateText};
const pendingCustomer = {id:secondRegistrationId,username:privateText};
const logRow = {id:'90071992547411007',shId:225,subjectId:registrationId,username:'合成报名人',
  fieldName:'单位名称',oldValue:privateText,newValue:'合成更新 + &',readStatus:0};
const expertRows = [
  {id:'90071992547411009',expertId:'90071992547411019',userId:'90071992547411029',username:'合成专家甲',signStatus:true},
  {id:'90071992547411010',expertId:'90071992547411020',userId:'90071992547411030',username:'合成专家乙',signStatus:false},
  {id:'90071992547411011',expertId:'90071992547411021',userId:'90071992547411031',username:'合成专家丙',signStatus:1}
];
const input = args => ({target:{shId:identity.shId},identity:{branchId:identity.branchId,adminId:identity.adminId},args:{activityId,...args}});
const reply = body => new Response(body);
const success = data => reply(JSON.stringify({errno:0,data}));
function backend({
  activityShId = 225, configSubject = activityId, badAgenda = false, duplicateAgenda = false,
  missingRegistration = false, foreignRecord = false, logsResponse, expertsResponse, expertForm = expertFormId,
  passCardConfig = JSON.stringify(passCardSettings), lostPassCardWrite = false, driftPassCardConfig = false, lockRoot,
  printFieldsResponse, printInfoResponse, resourceResponse, allocationResponse, resourceDetailResponse, resourceTablesResponse,
  tableUsersResponse, resourceCustomersResponse, lostTableWrite = false, driftTable = false, initialTableName,
  lostUnallocatedSeatWrite = false, driftResource = false, lostDisplayWrite = false, driftResourceLink = false,
  eligibleAgendaId = '19', articleResponse, tableOrderRows
} = {}) {
  const requests = [];
  const logParams = [];
  const expertParams = [];
  const passCardWrites = [];
  const printInfoParams = [];
  const resourceCustomersParams = [];
  const tableWrites = [];
  const tableOrderWrites = [];
  const unallocatedSeatWrites = [];
  const displayWrites = [];
  const resourceEditWrites = [];
  const resourceLocationWrites = [];
  let storedPassCard = passCardConfig;
  let storedTable = initialTableName === undefined ? resourceTables[1] : {...resourceTables[1],tableName:initialTableName};
  let orderedTables = tableOrderRows;
  let storedResourceDetail = resourceDetailResponse ?? resourceDetails;
  const deps = {
    lockRoot,
    load(selected) {assert.deepEqual(selected,identity);return session;},
    async fetcher(url,init) {
      const endpoint = new URL(url);
      assert.equal(endpoint.origin,'https://www.shanghuiyi.com');
      assert.equal(init.redirect,'error');
      requests.push(endpoint.pathname);
      if (endpoint.pathname === '/admin/activity_user/list') {
        assert.equal(init.method,'POST');
        const params = JSON.parse(init.body);
        assert.deepEqual({...params,registrationStatus:null},{shId:'225',branchId:7,activityId,page:1,size:100,
          keyword:'',registrationStatus:null,searchCondition:[]});
        assert.ok([0,1].includes(params.registrationStatus));
        const list = missingRegistration ? [] : [{id:registrationId,activityId,shId:225,registrationStatus:params.registrationStatus}];
        if (!missingRegistration && params.registrationStatus === 1) {
          list.push({id:secondRegistrationId,activityId,shId:225,registrationStatus:6});
        }
        return success({total:list.length,list});
      }
      if (endpoint.pathname === '/admin/activity/updateSignUpCardConfig') {
        assert.equal(init.method,'POST');
        assert.equal(init.headers['Content-Type'],'application/x-www-form-urlencoded');
        const params = Object.fromEntries(new URLSearchParams(init.body));
        const {signUpCardConfig} = params;
        assert.deepEqual(params,{shId:'225',branchId:'7',activityId,signUpCardConfig});
        passCardWrites.push(signUpCardConfig);
        storedPassCard = driftPassCardConfig ? JSON.stringify({...JSON.parse(signUpCardConfig),extra:'意外改变'}) : signUpCardConfig;
        if (lostPassCardWrite) throw Error('response lost after fixture write');
        return success(null);
      }
      if (endpoint.pathname === '/admin/banquet/table/move') {
        assert.equal(init.method,'POST');
        assert.equal(init.headers['Content-Type'],'application/x-www-form-urlencoded');
        const params=Object.fromEntries(new URLSearchParams(init.body));
        const {groupId,sortOrder}=params;
        assert.deepEqual(params,{shId:'225',branchId:'7',resourceId,groupId,sortOrder});
        const next=[...(orderedTables??[resourceTables[0],storedTable])];
        const current=next.findIndex(row=>row.id===groupId);
        const target=Number(sortOrder)-1;
        assert.ok(current>=0 && Number.isInteger(target) && target>=0 && target<next.length && current!==target);
        const [moved]=next.splice(current,1);
        next.splice(target,0,moved);
        tableOrderWrites.push(params);
        orderedTables=next.map((row,index)=>({...row,sortOrder:index+1,updateTime:tableOrderWrites.length}));
        if (driftTable) orderedTables[0].tableName='合成无关桌名变化';
        if (lostTableWrite) throw Error('response lost after fixture write');
        return success(null);
      }
      if (endpoint.pathname === '/admin/banquet/updateTable') {
        assert.equal(init.method,'POST');
        assert.equal(init.headers['Content-Type'],'application/json');
        const params = JSON.parse(init.body);
        const {seatNum,tableName} = params;
        assert.ok(seatNum===storedTable.seatNum || tableName===storedTable.tableName);
        const changes={seatNum,...(tableName===undefined?{}:{tableName})};
        assert.deepEqual(params,{...storedTable,shId:'225',activityId,resourceId,id:tableId,...changes,branchId:7});
        tableWrites.push(params);
        storedTable = {...storedTable,...changes,updateTime:tableWrites.length};
        if (tableName==='') delete storedTable.tableName;
        if (driftTable) storedTable.sortOrder++;
        if (lostTableWrite) throw Error('response lost after fixture write');
        return success(null);
      }
      if (endpoint.pathname === '/admin/banquet/updateUnallocatedSeat') {
        assert.equal(init.method,'POST');
        assert.equal(init.headers['Content-Type'],'application/x-www-form-urlencoded');
        const params=Object.fromEntries(new URLSearchParams(init.body));
        const {unallocatedSeat}=params;
        assert.equal(typeof unallocatedSeat,'string');
        assert.deepEqual(params,{shId:'225',branchId:'7',resourceId,unallocatedSeat});
        unallocatedSeatWrites.push(params);
        const resource={...storedResourceDetail.resource,unallocatedSeat,updateTime:unallocatedSeatWrites.length};
        if (driftResource) resource.onShow=!resource.onShow;
        storedResourceDetail={...storedResourceDetail,resource};
        if (lostUnallocatedSeatWrite) throw Error('response lost after fixture write');
        return success(null);
      }
      if (endpoint.pathname === '/admin/banquet/updateResource') {
        assert.equal(init.method,'POST');
        assert.equal(init.headers['Content-Type'],'application/x-www-form-urlencoded');
        const params=Object.fromEntries(new URLSearchParams(init.body));
        if (Object.hasOwn(params,'resourceName')) {
          const {resourceName,agendaId,resourceLink}=params;
          assert.deepEqual(params,{shId:'225',branchId:'7',activityId,id:resourceId,resourceName,agendaId,resourceLink});
          const previousAgendaId=String(storedResourceDetail.resource.agendaId??'0');
          resourceEditWrites.push(params);
          const resource={...storedResourceDetail.resource,resourceName,agendaId,
            resourceLink:driftResourceLink?'99':resourceLink,updateTime:resourceEditWrites.length};
          if (resourceLink==='0' && !driftResourceLink) delete resource.resourceLink;
          if (driftResource) resource.resourceName='模拟名称漂移';
          storedResourceDetail={...storedResourceDetail,resource};
          if (agendaId!==previousAgendaId) {
            if (agendaId==='0') delete storedResourceDetail.agendaTitle;
            else storedResourceDetail.agendaTitle='测试环节';
          }
          if (lostDisplayWrite) throw Error('response lost after fixture write');
          return success(null);
        }
        if (Object.hasOwn(params,'latitude')) {
          const {latitude,longitude}=params;
          assert.deepEqual(params,{shId:'225',branchId:'7',id:resourceId,latitude,longitude});
          assert.equal(typeof longitude,'string');
          resourceLocationWrites.push(params);
          const resource={...storedResourceDetail.resource,latitude,longitude,updateTime:resourceLocationWrites.length};
          if (latitude==='' && longitude==='') {
            delete resource.latitude;
            delete resource.longitude;
          }
          if (driftResource) resource.onShow=!resource.onShow;
          storedResourceDetail={...storedResourceDetail,resource};
          if (lostDisplayWrite) throw Error('response lost after fixture write');
          return success(null);
        }
        const setting=['onShow','autoGroupNo','groupVisible','groupInsideVisible'].find(name=>Object.hasOwn(params,name));
        const value=params[setting];
        const groupSetting=setting==='groupVisible'||setting==='groupInsideVisible';
        assert.ok((groupSetting?['false','true']:['0','1']).includes(value));
        const groupChange=setting==='onShow'&&value==='0';
        assert.deepEqual(params,{shId:'225',branchId:'7',id:resourceId,[setting]:value,...(groupChange?{groupVisible:'false'}:{})});
        displayWrites.push(params);
        const resource={...storedResourceDetail.resource,[setting]:value===(groupSetting?'true':'1'),updateTime:displayWrites.length,
          ...(groupChange?{groupVisible:false}:{})};
        if(driftResource){
          const field=groupSetting?'autoGroupNo':'groupInsideVisible';
          resource[field]=!resource[field];
        }
        storedResourceDetail={...storedResourceDetail,resource};
        if(lostDisplayWrite) throw Error('response lost after fixture write');
        return success(null);
      }
      assert.equal(init.method,'GET');
      assert.equal(init.body,undefined);
      const params = Object.fromEntries(endpoint.searchParams);
      const scope = {shId:'225',branchId:'7'};
      if (endpoint.pathname === '/admin/activity/'+activityId+'/detailV3') {
        assert.deepEqual(params,scope);
        return success({activity:{id:activityId,shId:activityShId,title:activityTitle,signUpCardConfig:storedPassCard}});
      }
      if (endpoint.pathname === '/admin/signUp/signInfo') {
        assert.deepEqual(params,{...scope,subjectId:activityId,type:'1',cs:'12'});
        return reply('{"errno":0,"data":{"id":'+signUpId+',"formId":'+formId+',"expertForm":'+expertForm+',"shId":225,"subjectId":"'+
          configSubject+'","type":1,"description":"'+privateText+'","token":"'+session.token+'"}}');
      }
      if (endpoint.pathname === '/admin/activity/needChosenAgenda') {
        assert.deepEqual(params,{...scope,activityId});
        const row = {id:eligibleAgendaId,shId:225,activityId:badAgenda?'24':activityId,title:'测试环节'};
        return success(duplicateAgenda?[row,row]:[row]);
      }
      if (endpoint.pathname === '/admin/signUp/signUpModifyLogs') {
        const {page,size,username} = params;
        assert.deepEqual(params,{...scope,suId:signUpId,page,size,...(username === undefined ? {} : {username})});
        logParams.push(params);
        return success(logsResponse ?? {total:1,modifyLogList:page==='1'?[logRow]:[]});
      }
      if (endpoint.pathname === '/admin/signUp/signUpExpertList') {
        const {page,size,keyword} = params;
        assert.deepEqual(params,{...scope,suId:signUpId,page,size,...(keyword === undefined ? {} : {keyword})});
        expertParams.push(params);
        const offset = (Number(page)-1)*Number(size);
        return success(expertsResponse ?? {total:expertRows.length,list:expertRows.slice(offset,offset+Number(size))});
      }
      if (endpoint.pathname === '/admin/activity_user/getPrintFields') {
        assert.deepEqual(params,{...scope,suId:signUpId});
        return success(printFieldsResponse ?? [{id:printFieldId,shId:225,formId,fieldName:'合成字段'}]);
      }
      if (endpoint.pathname === '/admin/activity_user/getActivityPrintInfo') {
        const {signUpUserIds,fieldIds}=params;
        assert.deepEqual(params,{...scope,signUpUserIds,fieldIds});
        const selected=signUpUserIds.split(',');
        assert.ok(selected.every(entry=>[registrationId,secondRegistrationId].includes(entry)));
        printInfoParams.push(params);
        return success(printInfoResponse ?? {activityName:activityTitle,notes:[privateText],
          userInfoList:selected.map(()=>({username:privateText,mobile:'',companyName:''})),
          feeInfoList:[{feeName:'合成费用',feeDesc:'',totalFee:25}],sumFee:25,
          answerMap:fieldIds?{[printFieldId]:privateText}:{}});
      }
      if (endpoint.pathname === '/admin/infoApp/article/'+sourceArticleId+'/detail') {
        assert.deepEqual(params,scope);
        return success(articleResponse ?? {id:sourceArticleId,shId:225,title:privateText});
      }
      if (endpoint.pathname === '/admin/banquet/resourceList') {
        assert.deepEqual(params,{...scope,activityId});
        return success(resourceResponse ?? resourceRows);
      }
      if (endpoint.pathname === '/admin/banquet/signUserAllocateResource') {
        assert.ok([registrationId,secondRegistrationId].includes(params.signUserId));
        assert.deepEqual(params,{...scope,activityId,signUserId:params.signUserId});
        return success(allocationResponse ?? allocatedResources);
      }
      if (endpoint.pathname === '/admin/banquet/resourceDetail') {
        assert.deepEqual(params,{...scope,resourceId});
        return success(storedResourceDetail);
      }
      if (endpoint.pathname === '/admin/banquet/tableList') {
        const {page,size}=params;
        assert.deepEqual(params,{...scope,activityId,resourceId,page,size});
        const start=(Number(page)-1)*Number(size);
        if (orderedTables) return success({total:orderedTables.length,seatNum:orderedTables.reduce((sum,row)=>sum+row.seatNum,0),
          customerNum:orderedTables.reduce((sum,row)=>sum+(row.users??[]).length,0),list:orderedTables.slice(start,start+Number(size))});
        const list=[resourceTables[0],storedTable].slice(start,start+Number(size));
        if (typeof resourceTablesResponse === 'function') return success(resourceTablesResponse(params));
        return success(resourceTablesResponse ?? {total:2,seatNum:10+storedTable.seatNum,customerNum:1,list});
      }
      if (endpoint.pathname === '/admin/banquet/table/users') {
        const {groupId} = params;
        assert.ok(resourceTables.some(table => table.id === groupId));
        assert.deepEqual(params,{...scope,activityId,resourceId,groupId});
        return success(tableUsersResponse ?? {...tableUsers,list:groupId===tableId?tableUsers.list:[]});
      }
      if (endpoint.pathname === '/admin/banquet/customerList') {
        const {page,size,seated,username,jobId,sortFiled,sortType} = params;
        assert.deepEqual(params,{...scope,activityId,resourceId,page,size,seated,username,jobId,sortFiled,sortType});
        assert.ok(['true','false'].includes(seated));
        assert.ok([page,size,username,jobId,sortFiled,sortType].every(value=>typeof value==='string'));
        resourceCustomersParams.push(params);
        const row = seated==='true'?assignedCustomer:pendingCustomer;
        return success(resourceCustomersResponse ?? {total:2,count:1,list:page==='1'?[row]:[]});
      }
      assert.equal(endpoint.pathname,'/admin/signUp/checkRecord');
      assert.ok(['1','2'].includes(params.checkType));
      assert.deepEqual(params,{...scope,signUserId:registrationId,checkType:params.checkType});
      return params.checkType==='2' ? success([]) : reply('{"errno":0,"data":[{"id":'+recordId+
        ',"shId":225,"signUserId":"'+(foreignRecord?'39':registrationId)+'","type":1}]}');
    }
  };
  return {deps,requests,logParams,expertParams,passCardWrites,printInfoParams,resourceCustomersParams,tableWrites,
    unallocatedSeatWrites,displayWrites,resourceEditWrites,resourceLocationWrites,tableOrderWrites};
}
if (require.main===module) main(process.argv.slice(2),backend().deps).then(value=>console.log(JSON.stringify(value))).catch(error=>{
  console.error(error.message);
  process.exitCode=error.exitCode||1;
});
module.exports = {backend,identity,activityId,registrationId,signUpId,formId,recordId,privateText,logRow,expertFormId,expertRows,
  passCardSettings,input,secondRegistrationId,printFieldId,activityTitle,resourceRows,allocatedResources,resourceId,
  resourceDetails,resourceTables,tableId,tableUsers,assignedCustomer,pendingCustomer,sourceArticleId};
