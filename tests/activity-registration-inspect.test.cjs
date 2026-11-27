'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const {setTimeout:delay} = require('node:timers/promises');
const {query} = require('../packages/domain/activity-registration-inspect.cjs');
const {lockTarget} = require('../packages/domain/admin-transaction.cjs');
const {main}=require('../activity-registration-inspect-cli.cjs');
const {backend,identity,activityId,registrationId,signUpId,formId,recordId,privateText,logRow,expertFormId,expertRows,
  passCardSettings,input,secondRegistrationId,printFieldId,activityTitle,resourceRows,allocatedResources,
  resourceId,resourceDetails,resourceTables,tableId,tableUsers,assignedCustomer,pendingCustomer,sourceArticleId} =
  require('./helpers/activity-registration-inspect-backend.cjs');

const activityPath='/admin/activity/'+activityId+'/detailV3';
const passCardUpdate='activity.registrations.pass-card.update';
const passCardUpdatePath='/admin/activity/updateSignUpCardConfig';
const passCardArgs={expectedSettings:{configured:true,...passCardSettings},changes:{themeColor:'#336699'}};
const printFieldsPath='/admin/activity_user/getPrintFields';
const printInfoPath='/admin/activity_user/getActivityPrintInfo';
const printArgs={registrationIds:[secondRegistrationId,registrationId],fieldIds:[printFieldId]};
const printSummary={...printArgs,registrationStatus:1,rowCount:2,feeCount:1,noteCount:1,answerFieldCount:1};
const resourcesPath='/admin/banquet/resourceList';
const allocationPath='/admin/banquet/signUserAllocateResource';
const allocationSummary={registrationId,registrationStatus:1,resourceCount:2,tableCount:1,groupCount:1};
const detailPath='/admin/banquet/resourceDetail';
const tablesPath='/admin/banquet/tableList';
const tableSummary={resourceId,page:2,size:1,total:2,rowCount:1,seatNum:30,customerNum:1};
const tableUsersPath='/admin/banquet/table/users';
const customersPath='/admin/banquet/customerList';
const tableUsersSummary={resourceId,tableId,rowCount:1,seatNum:30,customerNum:1};
const assignedSummary={resourceId,page:1,size:100,seated:true,total:2,count:1,rowCount:1};
const capacityUpdatePath='/admin/banquet/updateTable';
const capacityCapability='activity.resources.table.capacity.update';
const capacityArgs={resourceId,tableId,expectedSeatNum:20,seatNum:21};
const capacitySummary={resourceId,tableId,previousSeatNum:20,seatNum:21,resourceSeatNum:31,memberCount:1,verified:true};
const tableNameCapability='activity.resources.table.name.update';
const tableNameArgs={resourceId,tableId,expectedTableName:'',tableName:privateText};
const tableNameSummary={resourceId,tableId,previouslyNamed:false,named:true,seatNum:20,resourceSeatNum:30,memberCount:1,verified:true};
const tableOrderCapability='activity.resources.table.order.update';
const tableOrderArgs={resourceId,tableId,expectedTableIds:resourceTables.map(row=>row.id),position:1};
const tableOrderSummary={resourceId,tableId,previousPosition:2,position:1,tableCount:2,verified:true};
const unallocatedSeatCapability='activity.resources.unallocated-seat.update';
const unallocatedSeatPath='/admin/banquet/updateUnallocatedSeat';
const tipText=privateText+' & + 排座';
const tipArgs={resourceId,expectedUnallocatedSeat:'',unallocatedSeat:tipText};
const tipSummary={resourceId,previouslyConfigured:false,configured:true,verified:true};
const resourceDisplayCapability='activity.resources.display.update';
const resourceDisplayPath='/admin/banquet/updateResource';
const displayArgs={resourceId,setting:'autoGroupNo',expectedValue:false,value:true};
const displaySettings={onShow:true,autoGroupNo:true,groupVisible:false};
const displaySummary={resourceId,setting:'autoGroupNo',previousValue:false,settings:displaySettings,verified:true};
const groupVisibilityCapability='activity.resources.group-visibility.update';
const resourceNameCapability='activity.resources.name.update';
const resourceNameArgs={resourceId,expectedResourceName:resourceDetails.resource.resourceName,resourceName:privateText+' + &'};
const resourceNameSummary={resourceId,agendaId:resourceDetails.resource.agendaId,hasResourceLink:false,verified:true};
const resourceAssociationsCapability='activity.resources.associations.update';
const eligibleAgendaId='90071992547411067';
const noAssociations={agendaId:null,resourceLink:null};
const agendaPath='/admin/activity/needChosenAgenda';
const sourceArticlePath='/admin/infoApp/article/'+sourceArticleId+'/detail';
const resourceAssociationsArgs={resourceId,expectedAssociations:{agendaId:resourceDetails.resource.agendaId,resourceLink:null},
  changes:{agendaId:'19',resourceLink:sourceArticleId}};
const resourceAssociationsSummary={resourceId,agendaId:'19',hasResourceLink:true,changedFields:['agendaId','resourceLink'],verified:true};
const resourceLocationCapability='activity.resources.location.update';
const location={latitude:0,longitude:-75.125};
const resourceLocationArgs={resourceId,expectedLocation:null,location};
const resourceLocationSummary={resourceId,previouslyLocated:false,located:true,verified:true};
const groupVisibilityArgs={resourceId,setting:'groupInsideVisible',expectedValue:true,value:false};
const groupVisibilitySummary={resourceId,setting:'groupInsideVisible',previousValue:true,
  settings:{groupVisible:false,groupInsideVisible:false},verified:true};
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const save=(file,value)=>fs.writeFileSync(file,JSON.stringify(value));
function temporary(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'activity-registration-inspect-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:8,retryDelay:100}));
  return dir;
}

test('config verifies the activity and preserves exact long IDs and the redacted result', async()=>{
  const {deps,requests}=backend();
  const result=await query('config',input({}),deps);
  assert.deepEqual(result.summary,{activityId,signUpId,formId});
  assert.equal(result.result.id,signUpId);
  assert.equal(result.result.formId,formId);
  assert.equal(result.result.description,privateText);
  assert.equal(result.result.token,'[REDACTED]');
  assert.deepEqual(requests,[activityPath,'/admin/signUp/signInfo']);
});

test('pass-card reads only scoped activity detail, keeps saved values and distinguishes display defaults', async()=>{
  const stored={...passCardSettings,extra:privateText};
  const {deps,requests}=backend({passCardConfig:JSON.stringify(stored)});
  const result=await query('pass-card',input({}),deps);
  assert.equal(result.capabilityId,'activity.registrations.pass-card.inspect');
  assert.deepEqual(result.summary,{activityId,configured:true,...passCardSettings});
  assert.deepEqual(result.result,stored);
  assert.deepEqual(requests,[activityPath]);
  const empty=await query('pass-card',input({}),backend({passCardConfig:null}).deps);
  assert.deepEqual(empty.summary,{activityId,configured:false,themeColor:'',showJob:true,showExpireTime:false});
  assert.equal(empty.result,null);
  const partial=await query('pass-card',input({}),backend({passCardConfig:'{"showExpireTime":true}'}).deps);
  assert.deepEqual(partial.summary,{activityId,configured:true,themeColor:'',showJob:true,showExpireTime:true});
  assert.deepEqual(partial.result,{showExpireTime:true});
  for (const passCardConfig of ['{','[]','{"showJob":"false"}']) {
    await assert.rejects(query('pass-card',input({}),backend({passCardConfig}).deps),{code:'RESPONSE_INVALID'});
  }
  await assert.rejects(query('pass-card',input({}),backend({activityShId:226}).deps),{code:'SCOPE_MISMATCH'});
});

test('pass-card-update previews and sends the exact scoped form, preserving unknown long numbers and other settings', async t=>{
  const dir=temporary(t),source=path.join(dir,'input.json');
  const raw='{"themeColor":"#A03050","showJob":false,"showExpireTime":true,"extra":{"id":90071992547411009}}';
  const fixture=backend({passCardConfig:raw,lockRoot:path.join(dir,'locks')});
  const out=name=>path.join(dir,name+'.json');
  save(source,input(passCardArgs));
  const invoke=(name,...options)=>main(['pass-card-update','--input',source,'--out',out(name),...options],fixture.deps);
  assert.equal((await invoke('preview')).status,'preview');
  assert.deepEqual(fixture.requests,[activityPath]);
  assert.deepEqual(fixture.passCardWrites,[]);
  assert.deepEqual(read(out('preview')).plan.changedFields,['themeColor']);
  const result=await invoke('write','--submit');
  assert.deepEqual(result,{status:'verified',out:out('write'),activityId,changedFields:['themeColor']});
  assert.deepEqual(fixture.requests,[activityPath,activityPath,passCardUpdatePath,activityPath]);
  assert.deepEqual(fixture.passCardWrites,[raw.replace('#A03050','#336699')]);
  const report=read(out('write'));
  assert.equal(report.capabilityId,passCardUpdate);
  assert.equal(report.after.configMatched,true);
  assert.deepEqual(report.after.settings,{configured:true,...passCardSettings,themeColor:'#336699'});
  assert.equal((await main(['pass-card-verify','--report',out('write')],fixture.deps)).verified,true);
  assert.equal(fixture.passCardWrites.length,1);
});

test('pass-card-update checks activity and original settings before writing and can save displayed defaults for the first time', async t=>{
  const dir=temporary(t);
  const cases=[
    [{activityShId:226},passCardArgs,'SCOPE_MISMATCH'],
    [{},{...passCardArgs,expectedSettings:{...passCardArgs.expectedSettings,showJob:true}},'READBACK_MISMATCH'],
    [{},{...passCardArgs,changes:{themeColor:passCardSettings.themeColor}},'INVALID_INPUT'],
    [{passCardConfig:'{'},passCardArgs,'RESPONSE_INVALID']
  ];
  for(const [index,[options,args,code]] of cases.entries()){
    const fixture=backend({...options,lockRoot:path.join(dir,'locks')});
    const source=path.join(dir,'input-'+index+'.json'),out=path.join(dir,'report-'+index+'.json');
    save(source,input(args));
    await assert.rejects(main(['pass-card-update','--input',source,'--out',out,'--submit'],fixture.deps),{code});
    assert.deepEqual(fixture.passCardWrites,[]);
    assert.equal(fs.existsSync(out),false);
  }
  const fixture=backend({passCardConfig:null,lockRoot:path.join(dir,'locks')});
  const source=path.join(dir,'initial-input.json'),out=path.join(dir,'initial-report.json');
  const defaults={themeColor:'',showJob:true,showExpireTime:false};
  save(source,input({expectedSettings:{configured:false,...defaults},changes:{themeColor:''}}));
  assert.equal((await main(['pass-card-update','--input',source,'--out',out,'--submit'],fixture.deps)).status,'verified');
  assert.deepEqual(fixture.passCardWrites,[JSON.stringify(defaults)]);
  assert.deepEqual(read(out).after.settings,{configured:true,...defaults});
});

test('pass-card-update records unknown writes and detects configuration drift without resending', async t=>{
  const dir=temporary(t),source=path.join(dir,'input.json');
  save(source,input(passCardArgs));
  for(const [options,code,verified] of [
    [{lostPassCardWrite:true},'NETWORK_UNKNOWN',true],
    [{driftPassCardConfig:true},'READBACK_MISMATCH',false]
  ]){
    const fixture=backend({...options,lockRoot:path.join(dir,'locks')});
    const out=path.join(dir,code+'.json');
    const invoke=()=>main(['pass-card-update','--input',source,'--out',out,'--submit'],fixture.deps);
    const release=lockTarget(passCardUpdate,identity,activityId,fixture.deps);
    try {
      await assert.rejects(invoke(),{code:'RUN_LOCKED'});
      assert.deepEqual(fixture.requests,[]);
    } finally { release(); }
    await assert.rejects(invoke(),{code});
    assert.equal(read(out).status,'needsReview');
    const result=await main(['pass-card-verify','--report',out],fixture.deps);
    assert.equal(result.verified,verified);
    assert.equal(fixture.passCardWrites.length,1);
  }
});

test('agendas accepts scoped rows and rejects foreign ownership or duplicates', async()=>{
  const valid=backend();
  const result=await query('agendas',input({}),valid.deps);
  assert.equal(result.summary.agendaCount,1);
  assert.deepEqual(valid.requests,[activityPath,'/admin/activity/needChosenAgenda']);
  await assert.rejects(query('agendas',input({}),backend({badAgenda:true}).deps),{code:'SCOPE_MISMATCH'});
  await assert.rejects(query('agendas',input({}),backend({duplicateAgenda:true}).deps),{code:'RESPONSE_INVALID'});
});

test('records proves each requested registration first and queries both attendance types with their documented parameters', async()=>{
  const {deps,requests}=backend();
  const checkedIn=await query('records',input({registrationId,checkType:1}),deps);
  const checkedOut=await query('records',input({registrationId,checkType:2,registrationStatus:0}),deps);
  assert.equal(checkedIn.summary.recordCount,1);
  assert.equal(checkedIn.result[0].id,recordId);
  assert.deepEqual(checkedOut.summary,{activityId,registrationId,checkType:2,recordCount:0});
  assert.deepEqual(requests,['/admin/activity_user/list','/admin/signUp/checkRecord','/admin/activity_user/list','/admin/signUp/checkRecord']);
});

test('wrong identity, activity ownership or registration blocks the dependent request', async()=>{
  const invalid=backend();
  await assert.rejects(query('records', input({registrationId,checkType:3}),invalid.deps),{code:'INVALID_INPUT'});
  await assert.rejects(query('config',input({}),{...invalid.deps,load:()=>null}),{code:'SCOPE_MISMATCH'});
  assert.equal(invalid.requests.length,0);
  const foreign=backend({activityShId:226});
  await assert.rejects(query('config',input({}),foreign.deps),{code:'SCOPE_MISMATCH'});
  assert.deepEqual(foreign.requests,[activityPath]);
  const missing=backend({missingRegistration:true});
  await assert.rejects(query('records',input({registrationId, checkType:1}),missing.deps),{code:'SCOPE_MISMATCH'});
  assert.deepEqual(missing.requests,['/admin/activity_user/list']);
  await assert.rejects(query('config',input({}),backend({configSubject:'14'}).deps),{code:'SCOPE_MISMATCH'});
  await assert.rejects(query('records',input({registrationId,checkType:1}),backend({foreignRecord:true}).deps),{code:'SCOPE_MISMATCH'});
});

test('CLI creates a new result file and keeps report data out of terminal summaries', async t=>{
  const dir=temporary(t);
  const source=path.join(dir,'input.json'),out=path.join(dir,'report.json');
  save(source,input({}));
  const fixture=backend();
  const result=await main(['config','--input',source,'--out',out],fixture.deps);
  assert.ok(!JSON.stringify(result).includes(privateText));
  const report=read(out);
  assert.equal(report.result.description,privateText);
  assert.equal(report.inputSha256,createHash('sha256').update(fs.readFileSync(source)).digest('hex'));
  await assert.rejects(main(['config','--input',source,'--out',out],fixture.deps),/已存在/);
  assert.equal(fixture.requests.length,2);
});

test('modify logs use the verified registration config and keep the applicant and answer values in the local report', async t=>{
  const dir=temporary(t),source=path.join(dir,'input.json'),out=path.join(dir,'logs.json');
  const applicant='合成报名人 + &';
  save(source,input({username:'  '+applicant+'  '}));
  const fixture=backend();
  const result=await main(['logs','--input',source,'--out',out],fixture.deps);
  assert.deepEqual(result,{status:'complete',out,activityId,signUpId,page:1,size:9,total:1,rowCount:1});
  assert.deepEqual(fixture.requests,[activityPath,'/admin/signUp/signInfo','/admin/signUp/signUpModifyLogs']);
  assert.deepEqual(fixture.logParams,[{shId:'225',branchId:'7',suId:signUpId,page:'1',size:'9',username:applicant}]);
  assert.deepEqual(read(out).result,{total:1,modifyLogList:[logRow]});
  assert.ok(!JSON.stringify(result).includes(privateText));
  assert.ok(!JSON.stringify(result).includes(applicant));
  const beyond=backend();
  assert.deepEqual((await query('logs',input({page:2,size:1,username:'  '}),beyond.deps)).summary,
    {activityId,signUpId,page:2,size:1,total:1,rowCount:0});
  assert.equal(beyond.logParams[0].username,undefined);
});

test('modify logs reject foreign scope, duplicate IDs and inconsistent pagination', async()=>{
  const foreign=backend({configSubject:'14'});
  await assert.rejects(query('logs',input({}),foreign.deps),{code:'SCOPE_MISMATCH'});
  assert.equal(foreign.logParams.length,0);
  for (const [logsResponse,code] of [
    [{total:1,modifyLogList:[{...logRow,shId:226}]},'SCOPE_MISMATCH'],
    [{total:1,modifyLogList:[{...logRow,suId:'88'}]},'SCOPE_MISMATCH'],
    [{total:2,modifyLogList:[logRow,logRow]},'RESPONSE_INVALID'],
    [{total:0,modifyLogList:[logRow]},'RESPONSE_INVALID'],
    [{total:'1.5',modifyLogList:[]},'RESPONSE_INVALID']
  ]) {
    await assert.rejects(query('logs',input({}),backend({logsResponse}).deps),{code});
  }
});

test('activity experts use scoped pagination, exact record IDs and the verified expert form', async t=>{
  const dir=temporary(t),source=path.join(dir,'input.json'),out=path.join(dir,'experts.json');
  const keyword='合成专家 + &';
  save(source,input({keyword:'  '+keyword+'  '}));
  const fixture=backend();
  const report=await main(['experts','--input',source,'--out',out],fixture.deps);
  assert.deepEqual(report,{status:'complete',out,activityId,signUpId,expertFormId,page:1,size:20,total:3,rowCount:3,submittedCount:2});
  assert.deepEqual(fixture.requests,[activityPath,'/admin/signUp/signInfo','/admin/signUp/signUpExpertList']);
  assert.deepEqual(fixture.expertParams,[{shId:'225',branchId:'7',suId:signUpId,page:'1',size:'20',keyword}]);
  assert.deepEqual(read(out).result,{total:3,list:expertRows});
  assert.ok(!JSON.stringify(report).includes('合成专家'));

  const second=backend();
  const page=await query('experts',input({page:2,size:2,keyword:' '}),second.deps);
  assert.deepEqual(page.result.list,[expertRows[2]]);
  assert.equal(page.summary.submittedCount,1);
  assert.equal(second.expertParams[0].keyword,undefined);
  const empty=await query('experts',input({}),backend({expertForm:'0',expertsResponse:{total:0,list:[]}}).deps);
  assert.equal(empty.summary.rowCount,0);
  assert.equal(empty.summary.expertFormId,null);
});

test('activity experts reject cross-scope records, duplicates and inconsistent pages', async()=>{
  const foreign=backend({configSubject:'14'});
  await assert.rejects(query('experts',input({}),foreign.deps),{code:'SCOPE_MISMATCH'});
  assert.equal(foreign.expertParams.length,0);
  for (const [expertsResponse,code] of [
    [{total:1,list:[{...expertRows[0],shId:'226'}]},'SCOPE_MISMATCH'],
    [{total:1,list:[{...expertRows[0],suId:'83'}]},'SCOPE_MISMATCH'],
    [{total:2,list:[expertRows[0],expertRows[0]]},'RESPONSE_INVALID'],
    [{total:0,list:[expertRows[0]]},'RESPONSE_INVALID'],
    [{total:1,list:{}},'RESPONSE_INVALID']
  ]) {
    await assert.rejects(query('experts',input({}),backend({expertsResponse}).deps),{code});
  }
});

test('print-fields binds the current signup form, keeps exact IDs and handles an empty field list', async()=>{
  const fixture=backend();
  const report=await query('print-fields',input({}),fixture.deps);
  assert.deepEqual(report.summary,{activityId,signUpId,formId,fieldCount:1});
  assert.deepEqual(report.result,[{id:printFieldId,shId:225,formId,fieldName:'合成字段'}]);
  assert.deepEqual(fixture.requests,[activityPath,'/admin/signUp/signInfo',printFieldsPath]);
  const empty=await query('print-fields',input({}),backend({printFieldsResponse:[]}).deps);
  assert.deepEqual(empty.result,[]);
  assert.equal(empty.summary.fieldCount,0);
  await assert.rejects(query('print-fields',input({}),backend({printFieldsResponse:[{id:printFieldId,shId:225,formId:'9'}]}).deps),
    {code:'SCOPE_MISMATCH'});
});

test('print-info checks every registration and selected field before requesting the scoped batch', async t=>{
  const dir=temporary(t),source=path.join(dir,'input.json'),out=path.join(dir,'print-info.json');
  save(source,input(printArgs));
  const fixture=backend();
  const report=await main(['print-info','--input',source,'--out',out],fixture.deps);
  assert.deepEqual(report,{status:'complete',out,activityId,...printSummary});
  assert.deepEqual(fixture.requests,[activityPath,'/admin/activity_user/list','/admin/signUp/signInfo',printFieldsPath,printInfoPath]);
  assert.deepEqual(fixture.printInfoParams,[{shId:'225',branchId:'7',signUpUserIds:printArgs.registrationIds.join(','),fieldIds:printFieldId}]);
  const saved=read(out);
  assert.equal(saved.result.userInfoList.length,2);
  assert.equal(saved.result.userInfoList[0].username,privateText);
  assert.equal(saved.result.sumFee,25);
  assert.equal(saved.result.answerMap[printFieldId],privateText);
  assert.ok(!JSON.stringify(report).includes(privateText));

  const cancelled=backend();
  const result=await query('print-info',input({registrationStatus:0,registrationIds:[registrationId]}),cancelled.deps);
  assert.equal(result.summary.registrationStatus,0);
  assert.deepEqual(result.summary.fieldIds,[]);
  assert.deepEqual(cancelled.requests,[activityPath,'/admin/activity_user/list',printInfoPath]);
  assert.equal(cancelled.printInfoParams[0].fieldIds,'');
});

test('print-info stops before querying for foreign registrations and fields and rejects unbound responses', async()=>{
  const missing=backend({missingRegistration:true});
  await assert.rejects(query('print-info',input(printArgs),missing.deps),{code:'SCOPE_MISMATCH'});
  assert.deepEqual(missing.requests,[activityPath,'/admin/activity_user/list']);
  const field=backend();
  await assert.rejects(query('print-info',input({...printArgs,fieldIds:['26']}),field.deps),{code:'SCOPE_MISMATCH'});
  assert.deepEqual(field.requests,[activityPath,'/admin/activity_user/list','/admin/signUp/signInfo',printFieldsPath]);
  const response={activityName:activityTitle,userInfoList:[{}],notes:[],feeInfoList:[],answerMap:{}};
  for(const [printInfoResponse,code] of [
    [{...response,activityName:'其他活动'},'SCOPE_MISMATCH'],
    [{...response,userInfoList:[]},'SCOPE_MISMATCH'],
    [{...response,answerMap:{26:privateText}},'SCOPE_MISMATCH'],
    [{...response,notes:{}},'RESPONSE_INVALID']
  ]){
    await assert.rejects(query('print-info',input({registrationIds:[registrationId]}),backend({printInfoResponse}).deps),{code});
  }
});

test('resources verifies activity ownership and keeps all listed resources and exact IDs', async()=>{
  const fixture=backend();
  const report=await query('resources',input({}),fixture.deps);
  assert.deepEqual(report.summary,{activityId,resourceCount:2});
  assert.deepEqual(report.result,resourceRows);
  assert.deepEqual(fixture.requests,[activityPath,resourcesPath]);
  const empty=await query('resources',input({}),backend({resourceResponse:[]}).deps);
  assert.deepEqual(empty.summary,{activityId,resourceCount:0});
  assert.deepEqual(empty.result,[]);
  await assert.rejects(query('resources',input({}),backend({resourceResponse:[{...resourceRows[0],activityId:'46'}]}).deps),
    {code:'SCOPE_MISMATCH'});
});

test('resource-allocation distinguishes returned resources from table and group values without disclosing the content in the summary', async t=>{
  const dir=temporary(t),source=path.join(dir,'input.json'),out=path.join(dir,'allocation.json');
  save(source,input({registrationId}));
  const fixture=backend();
  const report=await main(['resource-allocation','--input',source,'--out',out],fixture.deps);
  assert.deepEqual(report,{status:'complete',out,activityId,...allocationSummary});
  assert.deepEqual(fixture.requests,[activityPath,'/admin/activity_user/list',allocationPath]);
  assert.deepEqual(read(out).result,allocatedResources);
  assert.ok(!JSON.stringify(report).includes(privateText));

  const cancelled=await query('resource-allocation',input({registrationId,registrationStatus:0}),
    backend({allocationResponse:resourceRows}).deps);
  assert.deepEqual(cancelled.summary,{activityId,registrationId,registrationStatus:0,resourceCount:2,tableCount:0,groupCount:0});
  const empty=await query('resource-allocation',input({registrationId:secondRegistrationId}),backend({allocationResponse:[]}).deps);
  assert.deepEqual(empty.summary,{activityId,registrationId:secondRegistrationId,registrationStatus:1,resourceCount:0,tableCount:0,groupCount:0});
});

test('resource-allocation rejects a foreign registration before the lookup and rejects foreign or duplicate resource rows', async()=>{
  const missing=backend({missingRegistration:true});
  await assert.rejects(query('resource-allocation',input({registrationId}),missing.deps),{code:'SCOPE_MISMATCH'});
  assert.deepEqual(missing.requests,[activityPath,'/admin/activity_user/list']);
  for(const [allocationResponse,code] of [
    [[{...allocatedResources[0],shId:226}],'SCOPE_MISMATCH'],
    [[{...allocatedResources[0],activityId:'29'}],'SCOPE_MISMATCH'],
    [[{...allocatedResources[0],signUserId:'99'}],'SCOPE_MISMATCH'],
    [[allocatedResources[0],allocatedResources[0]],'RESPONSE_INVALID'],
    [{},'RESPONSE_INVALID']
  ]){
    await assert.rejects(query('resource-allocation',input({registrationId}),backend({allocationResponse}).deps),{code});
  }
});

test('resource-detail verifies the selected resource before fetching detail, retaining its exact IDs and configuration', async()=>{
  const fixture=backend();
  const report=await query('resource-detail',input({resourceId}),fixture.deps);
  assert.deepEqual(report.summary,{activityId,resourceId,agendaId:resourceDetails.resource.agendaId});
  assert.deepEqual(report.result,resourceDetails);
  assert.deepEqual(fixture.requests,[activityPath,resourcesPath,detailPath]);
  const agendaAbsent={...resourceDetails,resource:{...resourceDetails.resource,agendaId:0}};
  assert.equal((await query('resource-detail',input({resourceId}),backend({resourceDetailResponse:agendaAbsent}).deps)).summary.agendaId,null);
  await assert.rejects(query('resource-detail',input({resourceId}),backend({resourceDetailResponse:{
    ...resourceDetails,resource:{...resourceDetails.resource,id:'4'}
  }}).deps),{code:'SCOPE_MISMATCH'});
});

test('resource-tables reads the requested page and keeps resource-wide totals even when the page is empty', async t=>{
  const dir=temporary(t),source=path.join(dir,'table-input.json'),out=path.join(dir,'tables.json');
  save(source,input({resourceId,page:2,size:1}));
  const fixture=backend();
  const summary=await main(['resource-tables','--input',source,'--out',out],fixture.deps);
  assert.deepEqual(summary,{status:'complete',out,activityId,...tableSummary});
  assert.deepEqual(fixture.requests,[activityPath,resourcesPath,tablesPath]);
  assert.deepEqual(read(out).result.list,[resourceTables[1]]);
  assert.ok(!JSON.stringify(summary).includes(privateText));
  const empty=await query('resource-tables',input({resourceId,page:3,size:1}),backend().deps);
  assert.deepEqual(empty.summary,{activityId,...tableSummary,page:3,rowCount:0});
  assert.deepEqual(empty.result.list,[]);
});

test('resource queries stop for foreign targets and reject nested guests outside the selected table', async()=>{
  for(const command of ['resource-detail','resource-tables']){
    const fixture=backend();
    await assert.rejects(query(command,input({resourceId:'404'}),fixture.deps),{code:'SCOPE_MISMATCH'});
    assert.deepEqual(fixture.requests,[activityPath,resourcesPath]);
  }
  const {users}=resourceTables[1];
  const response={total:1,seatNum:20,customerNum:1,list:[resourceTables[1]]};
  for(const [resourceTablesResponse,code] of [
    [{...response,list:[{...resourceTables[1],resourceId:'4'}]},'SCOPE_MISMATCH'],
    [{...response,list:[{...resourceTables[1],users:[{...users[0],groupId:'4'}]}]},'SCOPE_MISMATCH'],
    [{...response,seatNum:null},'RESPONSE_INVALID'],
    [{...response,total:2,list:[resourceTables[1],resourceTables[1]]},'RESPONSE_INVALID']
  ]){
    await assert.rejects(query('resource-tables',input({resourceId}),backend({resourceTablesResponse}).deps),{code});
  }
});

test('table-users verifies a table on a later page and preserves resource-wide counts for empty tables', async()=>{
  const firstPage=Array.from({length:100},(_,index)=>({...resourceTables[0],id:String(1000+index)}));
  const fixture=backend({resourceTablesResponse:({page})=>({
    total:101,seatNum:1020,customerNum:1,list:page==='1'?firstPage:[resourceTables[1]]
  })});
  const report=await query('table-users',input({resourceId,tableId}),fixture.deps);
  assert.deepEqual(report.summary,{activityId,...tableUsersSummary});
  assert.deepEqual(report.result,tableUsers);
  assert.deepEqual(fixture.requests,[activityPath,resourcesPath,tablesPath,tablesPath,tableUsersPath]);

  const emptyTable=resourceTables[0].id;
  const empty=await query('table-users',input({resourceId,tableId:emptyTable}),backend().deps);
  assert.deepEqual(empty.summary,{activityId,...tableUsersSummary,tableId:emptyTable,rowCount:0});
  assert.deepEqual(empty.result.list,[]);
});

test('resource-customers uses count for pagination and preserves assigned registration IDs and filters', async t=>{
  const pending=backend();
  const defaults=await query('resource-customers',input({resourceId}),pending.deps);
  assert.deepEqual(defaults.summary,{activityId,...assignedSummary,seated:false});
  assert.deepEqual(defaults.result.list,[pendingCustomer]);
  assert.deepEqual(pending.requests,[activityPath,resourcesPath,customersPath]);
  const scope={shId:'225',branchId:'7',activityId,resourceId};
  assert.deepEqual(pending.resourceCustomersParams,[{...scope,page:'1',size:'100',seated:'false',
    username:'',jobId:'',sortFiled:'',sortType:''}]);

  const filters={page:2,size:2,seated:true,username:'查询 & +',jobId:'90071992547411069',sortFiled:2,sortType:0};
  const fixture=backend({resourceCustomersResponse:{total:1,count:3,list:[assignedCustomer]}});
  const dir=temporary(t),source=path.join(dir,'input.json'),out=path.join(dir,'customers.json');
  save(source,input({resourceId,...filters}));
  const summary=await main(['resource-customers','--input',source,'--out',out],fixture.deps);
  assert.deepEqual(summary,{status:'complete',out,activityId,...assignedSummary,page:2,size:2,total:1,count:3});
  assert.deepEqual(fixture.requests,[activityPath,resourcesPath,customersPath,tablesPath]);
  assert.deepEqual(fixture.resourceCustomersParams,[{...scope,...filters,page:'2',size:'2',seated:'true',sortFiled:'2',sortType:'0'}]);
  assert.deepEqual(read(out).result.list,[assignedCustomer]);
  assert.ok(!JSON.stringify(summary).includes(privateText));
  assert.ok(!JSON.stringify(summary).includes(filters.username));

  const empty=backend({resourceCustomersResponse:{total:2,count:0,list:[]}});
  const emptyReport=await query('resource-customers',input({resourceId,seated:true}),empty.deps);
  assert.deepEqual(emptyReport.summary,{activityId,...assignedSummary,count:0,rowCount:0});
  assert.deepEqual(empty.requests,[activityPath,resourcesPath,customersPath]);
});

test('table and customer queries reject foreign scope, contradictory allocation and invalid counts', async()=>{
  for(const [command,args] of [['table-users',{tableId}],['resource-customers',{}]]){
    const fixture=backend();
    await assert.rejects(query(command,input({resourceId:'404',...args}),fixture.deps),{code:'SCOPE_MISMATCH'});
    assert.deepEqual(fixture.requests,[activityPath,resourcesPath]);
  }
  const foreign=backend();
  await assert.rejects(query('table-users',input({resourceId,tableId:'404'}),foreign.deps),{code:'SCOPE_MISMATCH'});
  assert.deepEqual(foreign.requests,[activityPath,resourcesPath,tablesPath]);
  for(const [tableUsersResponse,code] of [
    [{...tableUsers,list:[{...tableUsers.list[0],groupId:'404'}]},'SCOPE_MISMATCH'],
    [{...tableUsers,list:[tableUsers.list[0],tableUsers.list[0]]},'RESPONSE_INVALID'],
    [{...tableUsers,customerNum:-1},'RESPONSE_INVALID']
  ]){
    await assert.rejects(query('table-users',input({resourceId,tableId}),backend({tableUsersResponse}).deps),{code});
  }
  for(const [seated,resourceCustomersResponse,code] of [
    [true,{total:2,count:1,list:[{...assignedCustomer,groupId:'404'}]},'SCOPE_MISMATCH'],
    [true,{total:2,count:1,list:[pendingCustomer]},'SCOPE_MISMATCH'],
    [false,{total:2,count:1,list:[assignedCustomer]},'SCOPE_MISMATCH'],
    [false,{total:2,count:1,list:[{...pendingCustomer,activityId:'404'}]},'SCOPE_MISMATCH'],
    [false,{total:2,count:0,list:[pendingCustomer]},'RESPONSE_INVALID'],
    [false,{total:'',count:1,list:[pendingCustomer]},'RESPONSE_INVALID']
  ]){
    await assert.rejects(query('resource-customers',input({resourceId,seated}),backend({resourceCustomersResponse}).deps),{code});
  }
  const invalid=backend();
  await assert.rejects(query('table-users',input({resourceId,tableId:Number(tableId)}),invalid.deps),{code:'INVALID_INPUT'});
  await assert.rejects(query('resource-customers',input({resourceId,seated:'false'}),invalid.deps),{code:'INVALID_INPUT'});
  assert.deepEqual(invalid.requests,[]);
});

test('table capacity previews, submits one full scoped row and verifies the protected table state',async t=>{
  const dir=temporary(t),source=path.join(dir,'input.json'),previewFile=path.join(dir,'preview.json'),out=path.join(dir,'applied.json');
  save(source,input(capacityArgs));
  const fixture=backend({lockRoot:path.join(dir,'locks')});
  const base=[activityPath,resourcesPath,tablesPath];
  const preview=await main(['table-capacity-update','--input',source,'--out',previewFile],fixture.deps);
  const summary={activityId,resourceId,tableId,previousSeatNum:20,seatNum:21,memberCount:1};
  assert.deepEqual(preview,{status:'preview',out:previewFile,...summary});
  assert.deepEqual(fixture.requests,base);
  assert.equal(fixture.tableWrites.length,0);
  const result=await main(['table-capacity-update','--input',source,'--out',out,'--submit'],fixture.deps);
  assert.deepEqual(result,{status:'verified',out,...summary});
  assert.deepEqual(fixture.requests,[...base,...base,capacityUpdatePath,...base]);
  assert.equal(fixture.tableWrites.length,1);
  assert.deepEqual(fixture.tableWrites[0].users,resourceTables[1].users);
  const report=read(out);
  assert.equal(report.capabilityId,capacityCapability);
  assert.equal(report.status,'verified');
  assert.equal(report.plan.before.tableSha256,report.after.tableSha256);
  assert.equal(report.after.resourceSeatNum,31);
  assert.ok(!JSON.stringify(report).includes(privateText));

  const verified=await main(['table-capacity-verify','--report',out],fixture.deps);
  assert.deepEqual(verified,{activityId,resourceId,tableId,seatNum:21,resourceSeatNum:31,memberCount:1,verified:true});
  assert.equal(fixture.tableWrites.length,1);
});

test('table capacity rejects missing scope, stale or identical values, and a held resource lock',async t=>{
  const dir=temporary(t),source=path.join(dir,'input.json'),out=path.join(dir,'unused.json');
  const lockRoot=path.join(dir,'locks');
  for(const [overrides,code,requests] of [
    [{resourceId:'404'},'SCOPE_MISMATCH',[activityPath,resourcesPath]],
    [{tableId:'404'},'SCOPE_MISMATCH',[activityPath,resourcesPath,tablesPath]],
    [{expectedSeatNum:19},'READBACK_MISMATCH',[activityPath,resourcesPath,tablesPath]],
    [{seatNum:20},'INVALID_INPUT',[activityPath,resourcesPath,tablesPath]],
    [{seatNum:'21'},'INVALID_INPUT',[]]
  ]){
    const fixture=backend({lockRoot});
    save(source,input({...capacityArgs,...overrides}));
    await assert.rejects(main(['table-capacity-update','--input',source,'--out',out,'--submit'],fixture.deps),{code});
    assert.deepEqual(fixture.requests,requests);
    assert.ok(!fs.existsSync(out));
  }
  const fixture=backend({lockRoot});
  const release=lockTarget(capacityCapability,identity,resourceId,{lockRoot});
  try {
    save(source,input(capacityArgs));
    await assert.rejects(main(['table-capacity-update','--input',source,'--out',out,'--submit'],fixture.deps),{code:'RUN_LOCKED'});
    assert.deepEqual(fixture.requests,[]);
  } finally {
    release();
  }
});

test('table capacity uses the original receipt to read back a lost response or a changed table field',async t=>{
  const dir=temporary(t),source=path.join(dir,'input.json');
  save(source,input(capacityArgs));
  for(const [fixtureOptions,verified] of [[{lostTableWrite:true},true],[{driftTable:true},false]]){
    const out=path.join(dir,String(verified)+'.json');
    const fixture=backend({...fixtureOptions,lockRoot:path.join(dir,'locks')});
    await assert.rejects(main(['table-capacity-update','--input',source,'--out',out,'--submit'],fixture.deps),/needsReview/);
    const original=fs.readFileSync(out,'utf8');
    assert.equal(JSON.parse(original).status,'needsReview');
    const result=await main(['table-capacity-verify','--report',out],fixture.deps);
    assert.equal(result.seatNum,21);
    assert.equal(result.verified,verified);
    assert.equal(fixture.tableWrites.length,1);
    assert.equal(fs.readFileSync(out,'utf8'),original);
  }
});

test('table name previews, clears an existing name and restores it using scoped table reads',async t=>{
  const dir=temporary(t),source=path.join(dir,'input.json'),previewFile=path.join(dir,'preview.json');
  const clearFile=path.join(dir,'clear.json'),restoreFile=path.join(dir,'restore.json');
  const fixture=backend({initialTableName:privateText,lockRoot:path.join(dir,'locks')});
  const command=['table-name-update','--input',source,'--out'];
  const clearInput=input({...tableNameArgs,expectedTableName:privateText,tableName:''});
  save(source,clearInput);
  const preview=await main([...command,previewFile],fixture.deps);
  const summary={activityId,resourceId,tableId,previouslyNamed:true,named:false,seatNum:20,memberCount:1};
  assert.deepEqual(preview,{status:'preview',out:previewFile,...summary});
  assert.deepEqual(fixture.requests,[activityPath,resourcesPath,tablesPath]);
  assert.equal(fixture.tableWrites.length,0);
  assert.equal(read(previewFile).plan.before.tableName,privateText);
  const cleared=await main([...command,clearFile,'--submit'],fixture.deps);
  assert.deepEqual(cleared,{status:'verified',out:clearFile,...summary});
  const {plan,after}=read(clearFile);
  assert.equal(after.tableName,'');
  assert.equal(after.tableSha256,plan.before.tableSha256);
  assert.deepEqual(await main(['table-name-verify','--report',clearFile],fixture.deps),
    {activityId,resourceId,tableId,seatNum:20,resourceSeatNum:30,memberCount:1,named:false,verified:true});

  save(source,input(tableNameArgs));
  const restored=await main([...command,restoreFile,'--submit'],fixture.deps);
  assert.equal(restored.named,true);
  assert.equal(restored.previouslyNamed,false);
  assert.equal(read(restoreFile).after.tableName,privateText);
  assert.ok(!JSON.stringify(restored).includes(privateText));
  assert.deepEqual(fixture.tableWrites.map(row=>row.tableName),['',privateText]);
  assert.ok(fixture.tableWrites.every(row=>row.seatNum===20));
});

test('table name rejects stale data and shares the existing capacity lock, and reads the original receipt after a lost response',async t=>{
  const dir=temporary(t),source=path.join(dir,'input.json'),out=path.join(dir,'receipt.json');
  const lockRoot=path.join(dir,'locks');
  const command=['table-name-update','--input',source,'--out',out,'--submit'];
  save(source,input(tableNameArgs));
  const stale=backend({initialTableName:'另一个桌名',lockRoot});
  await assert.rejects(main(command,stale.deps),{code:'READBACK_MISMATCH'});
  assert.deepEqual(stale.requests,[activityPath,resourcesPath,tablesPath]);
  assert.ok(!fs.existsSync(out));
  const held=lockTarget(capacityCapability,identity,resourceId,{lockRoot});
  const fixture=backend({lockRoot,lostTableWrite:true});
  try {
    await assert.rejects(main(command,fixture.deps),{code:'RUN_LOCKED'});
    assert.deepEqual(fixture.requests,[]);
  } finally {
    held();
  }
  await assert.rejects(main(command,fixture.deps),/needsReview/);
  const bytes=fs.readFileSync(out,'utf8');
  assert.equal(JSON.parse(bytes).status,'needsReview');
  const verified=await main(['table-name-verify','--report',out],fixture.deps);
  assert.equal(verified.verified,true);
  assert.equal(verified.named,true);
  assert.equal(fixture.tableWrites.length,1);
  assert.equal(fs.readFileSync(out,'utf8'),bytes);
});

test('unallocated seat tip previews, writes a scoped form and clears the original empty state',async t=>{
  const dir=temporary(t),source=path.join(dir,'input.json'),previewFile=path.join(dir,'preview.json');
  const writeFile=path.join(dir,'write.json'),clearFile=path.join(dir,'clear.json');
  const fixture=backend({lockRoot:path.join(dir,'locks')});
  const command=['unallocated-seat-update','--input',source,'--out'];
  const reads=[activityPath,resourcesPath,detailPath];
  save(source,input(tipArgs));
  const preview=await main([...command,previewFile],fixture.deps);
  const summary={activityId,resourceId,previouslyConfigured:false,configured:true};
  assert.deepEqual(preview,{status:'preview',out:previewFile,...summary});
  assert.deepEqual(fixture.requests,reads);
  assert.deepEqual(fixture.unallocatedSeatWrites,[]);

  const saved=await main([...command,writeFile,'--submit'],fixture.deps);
  assert.deepEqual(saved,{status:'verified',out:writeFile,...summary});
  assert.deepEqual(fixture.requests,[...reads,...reads,unallocatedSeatPath,...reads]);
  const {plan,after}=read(writeFile);
  assert.equal(plan.before.unallocatedSeat,'');
  assert.equal(after.unallocatedSeat,tipText);
  assert.equal(after.resourceSha256,plan.before.resourceSha256);
  assert.ok(!JSON.stringify(saved).includes(tipText));
  assert.deepEqual(await main(['unallocated-seat-verify','--report',writeFile],fixture.deps),
    {activityId,resourceId,configured:true,verified:true});

  save(source,input({...tipArgs,expectedUnallocatedSeat:tipText,unallocatedSeat:''}));
  const cleared=await main([...command,clearFile,'--submit'],fixture.deps);
  assert.deepEqual(cleared,{status:'verified',out:clearFile,activityId,resourceId,previouslyConfigured:true,configured:false});
  assert.equal(read(clearFile).after.unallocatedSeat,'');
  assert.deepEqual(fixture.unallocatedSeatWrites.map(row=>row.unallocatedSeat),[tipText,'']);
});

test('unallocated seat tip checks resource ownership, expected text and the resource lock before writing',async t=>{
  const dir=temporary(t),source=path.join(dir,'input.json'),out=path.join(dir,'receipt.json');
  const lockRoot=path.join(dir,'locks');
  const command=['unallocated-seat-update','--input',source,'--out',out,'--submit'];
  const reads=[activityPath,resourcesPath,detailPath];
  for(const [args,params,code,requests] of [
    [{resourceId:'404'},{},'SCOPE_MISMATCH',[activityPath,resourcesPath]],
    [{},{resourceDetailResponse:{...resourceDetails,resource:{...resourceDetails.resource,activityId:'410'}}},'SCOPE_MISMATCH',reads],
    [{expectedUnallocatedSeat:'另一个提示'},{},'READBACK_MISMATCH',reads],
    [{unallocatedSeat:''},{},'INVALID_INPUT',reads],
    [{},{resourceDetailResponse:{...resourceDetails,resource:{...resourceDetails.resource,unallocatedSeat:9}}},'RESPONSE_INVALID',reads]
  ]){
    save(source,input({...tipArgs,...args}));
    const fixture=backend({lockRoot,...params});
    await assert.rejects(main(command,fixture.deps),{code});
    assert.deepEqual(fixture.requests,requests);
    assert.ok(!fs.existsSync(out));
  }
  save(source,input(tipArgs));
  const fixture=backend({lockRoot});
  const release=lockTarget(unallocatedSeatCapability,identity,resourceId,{lockRoot});
  try {
    await assert.rejects(main(command,fixture.deps),{code:'RUN_LOCKED'});
    assert.deepEqual(fixture.requests,[]);
  } finally {
    release();
  }
});

test('unallocated seat tip uses the original receipt after a lost response and detects unrelated resource drift',async t=>{
  const dir=temporary(t),source=path.join(dir,'input.json');
  save(source,input(tipArgs));
  for(const [fixtureOptions,verified] of [[{lostUnallocatedSeatWrite:true},true],[{driftResource:true},false]]){
    const out=path.join(dir,String(verified)+'.json');
    const fixture=backend({...fixtureOptions,lockRoot:path.join(dir,'locks')});
    await assert.rejects(main(['unallocated-seat-update','--input',source,'--out',out,'--submit'],fixture.deps),/needsReview/);
    const original=fs.readFileSync(out,'utf8');
    assert.equal(JSON.parse(original).status,'needsReview');
    assert.deepEqual(await main(['unallocated-seat-verify','--report',out],fixture.deps),
      {activityId,resourceId,configured:true,verified});
    assert.equal(fixture.unallocatedSeatWrites.length,1);
    assert.equal(fs.readFileSync(out,'utf8'),original);
  }
});

test('resource display previews and submits the console form for hiding a resource and its public groups',async t=>{
  const dir=temporary(t),source=path.join(dir,'input.json'),previewFile=path.join(dir,'preview.json'),out=path.join(dir,'write.json');
  const command=['resource-display-update','--input',source,'--out'];
  const fixture=backend({lockRoot:path.join(dir,'locks'),
    resourceDetailResponse:{...resourceDetails,resource:{...resourceDetails.resource,groupVisible:true}}});
  save(source,input({resourceId,setting:'onShow',expectedValue:true,value:false}));
  const settings={onShow:false,autoGroupNo:false,groupVisible:false};
  const summary={activityId,resourceId,setting:'onShow',previousValue:true,settings};
  const preview=await main([...command,previewFile],fixture.deps);
  assert.deepEqual(preview,{status:'preview',out:previewFile,...summary});
  assert.deepEqual(read(previewFile).plan.before.settings,{onShow:true,autoGroupNo:false,groupVisible:true});
  assert.deepEqual(fixture.requests,[activityPath,detailPath]);
  assert.deepEqual(fixture.displayWrites,[]);

  const saved=await main([...command,out,'--submit'],fixture.deps);
  assert.deepEqual(saved,{status:'verified',out,...summary});
  assert.deepEqual(fixture.requests,[activityPath,detailPath,activityPath,detailPath,resourceDisplayPath,activityPath,detailPath]);
  const base={shId:'225',branchId:'7',id:resourceId};
  assert.deepEqual(fixture.displayWrites,[{...base,onShow:'0',groupVisible:'false'}]);
  const {plan,after}=read(out);
  assert.equal(plan.before.resourceSha256,after.resourceSha256);
  assert.deepEqual(await main(['resource-display-verify','--report',out],fixture.deps),
    {activityId,resourceId,setting:'onShow',settings,verified:true});

  save(source,input({resourceId,setting:'onShow',expectedValue:false,value:true}));
  const reopened=await main([...command,path.join(dir,'reopen.json'),'--submit'],fixture.deps);
  assert.deepEqual(reopened.settings,{...settings,onShow:true});
  assert.deepEqual(fixture.displayWrites[1],{...base,onShow:'1'});
});

test('resource display changes sequence visibility through scoped detail even when the resource list omits it',async t=>{
  const dir=temporary(t),source=path.join(dir,'input.json'),out=path.join(dir,'write.json');
  const fixture=backend({resourceResponse:[],lockRoot:path.join(dir,'locks'),
    resourceDetailResponse:{...resourceDetails,resource:{...resourceDetails.resource,onShow:false,autoGroupNo:'0'}}});
  save(source,input(displayArgs));
  const saved=await main(['resource-display-update','--input',source,'--out',out,'--submit'],fixture.deps);
  assert.deepEqual(saved,{status:'verified',out,activityId,resourceId,setting:'autoGroupNo',previousValue:false,
    settings:{onShow:false,autoGroupNo:true,groupVisible:false}});
  assert.deepEqual(fixture.requests,[activityPath,detailPath,resourceDisplayPath,activityPath,detailPath]);
  assert.deepEqual(fixture.displayWrites,[{shId:'225',branchId:'7',id:resourceId,autoGroupNo:'1'}]);
});

test('resource display checks scope and expected values, shares the resource lock and verifies unknown results read-only',async t=>{
  const dir=temporary(t),source=path.join(dir,'input.json'),out=path.join(dir,'receipt.json'),lockRoot=path.join(dir,'locks');
  const command=['resource-display-update','--input',source,'--out',out,'--submit'];
  const reads=[activityPath,detailPath];
  for(const [args,params,code,requests] of [
    [{},{resourceDetailResponse:{...resourceDetails,resource:{...resourceDetails.resource,activityId:'410'}}},'SCOPE_MISMATCH',reads],
    [{expectedValue:true},{},'READBACK_MISMATCH',reads],
    [{value:false},{},'INVALID_INPUT',reads],
    [{setting:'groupVisible'},{},'INVALID_INPUT',[]]
  ]){
    save(source,input({...displayArgs,...args}));
    const fixture=backend({lockRoot,...params});
    await assert.rejects(main(command,fixture.deps),{code});
    assert.deepEqual(fixture.requests,requests);
    assert.ok(!fs.existsSync(out));
  }
  save(source,input(displayArgs));
  const locked=backend({lockRoot});
  const release=lockTarget(unallocatedSeatCapability,identity,resourceId,{lockRoot});
  try {
    await assert.rejects(main(command,locked.deps),{code:'RUN_LOCKED'});
    assert.deepEqual(locked.requests,[]);
  } finally {
    release();
  }
  for(const [params,verified] of [[{lostDisplayWrite:true},true],[{driftResource:true},false]]){
    const reportFile=path.join(dir,String(verified)+'.json');
    const fixture=backend({lockRoot,...params});
    await assert.rejects(main(['resource-display-update','--input',source,'--out',reportFile,'--submit'],fixture.deps),/needsReview/);
    const original=fs.readFileSync(reportFile,'utf8');
    assert.equal(JSON.parse(original).status,'needsReview');
    assert.deepEqual(await main(['resource-display-verify','--report',reportFile],fixture.deps),
      {activityId,resourceId,setting:'autoGroupNo',settings:displaySettings,verified});
    assert.equal(fixture.displayWrites.length,1);
    assert.equal(fs.readFileSync(reportFile,'utf8'),original);
  }
});

test('resource group visibility previews and writes one boolean per form for each group setting',async t=>{
  const dir=temporary(t),source=path.join(dir,'input.json'),previewFile=path.join(dir,'preview.json');
  const fixture=backend({lockRoot:path.join(dir,'locks')});
  const command=['resource-group-visibility-update','--input',source,'--out'];
  const original={groupVisible:false,groupInsideVisible:true};
  save(source,input({resourceId,setting:'groupVisible',expectedValue:false,value:true}));
  const preview=await main([...command,previewFile],fixture.deps);
  assert.deepEqual(preview,{status:'preview',out:previewFile,activityId,resourceId,setting:'groupVisible',previousValue:false,
    settings:{groupVisible:true,groupInsideVisible:true}});
  assert.deepEqual(read(previewFile).plan.before.settings,original);
  assert.deepEqual(fixture.requests,[activityPath,detailPath]);
  assert.deepEqual(fixture.displayWrites,[]);

  const base={shId:'225',branchId:'7',id:resourceId};
  const cases=[
    ['cross-open','groupVisible',false,true,{...original,groupVisible:true}],
    ['cross-restore','groupVisible',true,false,original],
    ['inside-close','groupInsideVisible',true,false,{...original,groupInsideVisible:false}],
    ['inside-restore','groupInsideVisible',false,true,original]
  ];
  for (const [label,setting,expectedValue,value,settings] of cases) {
    save(source,input({resourceId,setting,expectedValue,value}));
    const reportFile=path.join(dir,label+'.json');
    const saved=await main([...command,reportFile,'--submit'],fixture.deps);
    assert.deepEqual(saved,{status:'verified',out:reportFile,activityId,resourceId,setting,previousValue:expectedValue,settings});
    const report=read(reportFile);
    assert.equal(report.plan.before.resourceSha256,report.after.resourceSha256);
    assert.deepEqual(await main(['resource-group-visibility-verify','--report',reportFile],fixture.deps),
      {activityId,resourceId,setting,settings,verified:true});
  }
  assert.deepEqual(fixture.displayWrites,cases.map(([,setting,,value])=>({...base,[setting]:String(value)})));
});

test('resource group visibility stops stale and foreign writes and shares the existing resource lock',async t=>{
  const dir=temporary(t),source=path.join(dir,'input.json'),out=path.join(dir,'receipt.json'),lockRoot=path.join(dir,'locks');
  const command=['resource-group-visibility-update','--input',source,'--out',out,'--submit'];
  const reads=[activityPath,detailPath];
  for(const [args,params,code,requests] of [
    [{},{resourceDetailResponse:{...resourceDetails,resource:{...resourceDetails.resource,activityId:'410'}}},'SCOPE_MISMATCH',reads],
    [{expectedValue:false},{},'READBACK_MISMATCH',reads],
    [{value:true},{},'INVALID_INPUT',reads],
    [{setting:'onShow'},{},'INVALID_INPUT',[]]
  ]){
    save(source,input({...groupVisibilityArgs,...args}));
    const fixture=backend({lockRoot,...params});
    await assert.rejects(main(command,fixture.deps),{code});
    assert.deepEqual(fixture.requests,requests);
    assert.ok(!fs.existsSync(out));
  }
  save(source,input(groupVisibilityArgs));
  const fixture=backend({lockRoot});
  const release=lockTarget(unallocatedSeatCapability,identity,resourceId,{lockRoot});
  try {
    await assert.rejects(main(command,fixture.deps),{code:'RUN_LOCKED'});
    assert.deepEqual(fixture.requests,[]);
  } finally {
    release();
  }
});

test('resource group visibility resolves an unknown response read-only and detects separate resource drift',async t=>{
  const dir=temporary(t),source=path.join(dir,'input.json');
  save(source,input(groupVisibilityArgs));
  for (const [params,verified] of [[{lostDisplayWrite:true},true],[{driftResource:true},false]]) {
    const reportFile=path.join(dir,String(verified)+'.json');
    const fixture=backend({lockRoot:path.join(dir,'locks'),...params});
    await assert.rejects(main(['resource-group-visibility-update','--input',source,'--out',reportFile,'--submit'],fixture.deps),/needsReview/);
    const original=fs.readFileSync(reportFile,'utf8');
    const {status}=JSON.parse(original);
    assert.equal(status,'needsReview');
    assert.deepEqual(await main(['resource-group-visibility-verify','--report',reportFile],fixture.deps),
      {activityId,resourceId,setting:'groupInsideVisible',settings:{groupVisible:false,groupInsideVisible:false},verified});
    assert.equal(fixture.displayWrites.length,1);
    assert.equal(fs.readFileSync(reportFile,'utf8'),original);
  }
});

test('resource name previews and restores an exact name while preserving long agenda and article IDs', async t=>{
  const dir=temporary(t),source=path.join(dir,'input.json');
  const resourceLink='90071992547411066';
  const fixture=backend({lockRoot:path.join(dir,'locks'),
    resourceDetailResponse:{...resourceDetails,resource:{...resourceDetails.resource,resourceLink}}});
  const command=['resource-name-update','--input',source,'--out'];
  const base={activityId,resourceId,agendaId:resourceDetails.resource.agendaId,hasResourceLink:true};
  save(source,input(resourceNameArgs));
  const preview=path.join(dir,'preview.json');
  assert.deepEqual(await main([...command,preview],fixture.deps),{status:'preview',out:preview,...base});
  assert.deepEqual(fixture.requests,[activityPath,detailPath]);
  assert.deepEqual(fixture.resourceEditWrites,[]);
  const restore={resourceId,expectedResourceName:resourceNameArgs.resourceName,resourceName:resourceNameArgs.expectedResourceName};
  for (const [label,args] of [['rename',resourceNameArgs],['restore',restore]]) {
    const reportFile=path.join(dir,label+'.json');
    save(source,input(args));
    assert.deepEqual(await main([...command,reportFile,'--submit'],fixture.deps),{status:'verified',out:reportFile,...base});
    const {plan,after}=JSON.parse(fs.readFileSync(reportFile,'utf8'));
    assert.equal(plan.before.resourceName,args.expectedResourceName);
    assert.equal(after.resourceName,args.resourceName);
    assert.equal(plan.before.agendaId,base.agendaId);
    assert.equal(after.agendaId,base.agendaId);
    assert.equal(plan.before.resourceLink,resourceLink);
    assert.equal(after.resourceLink,resourceLink);
    assert.match(after.resourceSha256,/^[a-f0-9]{64}$/);
    assert.equal(plan.before.resourceSha256,after.resourceSha256);
    assert.deepEqual(await main(['resource-name-verify','--report',reportFile],fixture.deps),{...base,verified:true});
  }
  assert.deepEqual(fixture.resourceEditWrites,[resourceNameArgs,restore].map(({resourceName})=>
    ({shId:identity.shId,branchId:identity.branchId,activityId,id:resourceId,agendaId:base.agendaId,resourceLink,resourceName})));
});

test('resource name rejects stale, unchanged, or foreign targets and shares the resource lock',async t=>{
  const dir=temporary(t),source=path.join(dir,'input.json'),out=path.join(dir,'receipt.json'),lockRoot=path.join(dir,'locks');
  const command=['resource-name-update','--input',source,'--out',out,'--submit'];
  for (const [args,params,code] of [
    [{},{resourceDetailResponse:{...resourceDetails,resource:{...resourceDetails.resource,activityId:'410'}}},'SCOPE_MISMATCH'],
    [{expectedResourceName:'合成旧值'},{},'READBACK_MISMATCH'],
    [{resourceName:resourceNameArgs.expectedResourceName},{},'INVALID_INPUT']
  ]) {
    save(source,input({...resourceNameArgs,...args}));
    const fixture=backend({lockRoot,...params});
    await assert.rejects(main(command,fixture.deps),{code});
    assert.deepEqual(fixture.requests,[activityPath,detailPath]);
    assert.ok(!fs.existsSync(out));
  }
  save(source,input(resourceNameArgs));
  const fixture=backend({lockRoot});
  const release=lockTarget(unallocatedSeatCapability,identity,resourceId,{lockRoot});
  try {
    await assert.rejects(main(command,fixture.deps),{code:'RUN_LOCKED'});
    assert.deepEqual(fixture.requests,[]);
  } finally {
    release();
  }
});

test('resource name preserves empty references and verifies a lost write without replay, detecting link drift',async t=>{
  const dir=temporary(t),source=path.join(dir,'input.json');
  save(source,input(resourceNameArgs));
  const resourceDetailResponse={...resourceDetails,resource:{...resourceDetails.resource,agendaId:0}};
  for (const [params,verified] of [[{lostDisplayWrite:true},true],[{driftResourceLink:true},false]]) {
    const reportFile=path.join(dir,String(verified)+'.json');
    const fixture=backend({lockRoot:path.join(dir,'locks'),resourceDetailResponse,...params});
    await assert.rejects(main(['resource-name-update','--input',source,'--out',reportFile,'--submit'],fixture.deps),/needsReview/);
    const original=fs.readFileSync(reportFile,'utf8');
    assert.equal(JSON.parse(original).status,'needsReview');
    assert.deepEqual(await main(['resource-name-verify','--report',reportFile],fixture.deps),
      {activityId,resourceId,agendaId:null,hasResourceLink:!verified,verified});
    assert.deepEqual(fixture.resourceEditWrites,[{shId:identity.shId,branchId:identity.branchId,activityId,id:resourceId,
      resourceName:resourceNameArgs.resourceName,agendaId:'0',resourceLink:'0'}]);
    assert.equal(fs.readFileSync(reportFile,'utf8'),original);
  }
});

test('resource associations preview, set each target and clear both with exact scoped forms',async t=>{
  const dir=temporary(t),source=path.join(dir,'input.json'),lockRoot=path.join(dir,'locks');
  const resourceDetailResponse={activityTitle,resource:{...resourceDetails.resource,agendaId:'0'}};
  const fixture=backend({resourceDetailResponse,eligibleAgendaId,lockRoot});
  const command=['resource-associations-update','--input',source,'--out'];
  const withAgenda={...noAssociations,agendaId:eligibleAgendaId};
  const withBoth={...withAgenda,resourceLink:sourceArticleId};
  const preview=path.join(dir,'preview.json');
  save(source,input({resourceId,expectedAssociations:noAssociations,changes:withBoth}));
  assert.deepEqual(await main([...command,preview],fixture.deps),{status:'preview',out:preview,activityId,resourceId,
    agendaId:eligibleAgendaId,hasResourceLink:true,changedFields:['agendaId','resourceLink']});
  assert.deepEqual(fixture.requests,[activityPath,detailPath,activityPath,agendaPath,sourceArticlePath]);
  assert.deepEqual(fixture.resourceEditWrites,[]);
  const cases=[
    ['agenda',noAssociations,{agendaId:eligibleAgendaId},withAgenda,['agendaId']],
    ['article',withAgenda,{resourceLink:sourceArticleId},withBoth,['resourceLink']],
    ['clear',withBoth,noAssociations,noAssociations,['agendaId','resourceLink']]
  ];
  for (const [label,expectedAssociations,changes,after,changedFields] of cases) {
    const reportFile=path.join(dir,label+'.json');
    save(source,input({resourceId,expectedAssociations,changes}));
    const summary={activityId,resourceId,agendaId:after.agendaId,hasResourceLink:after.resourceLink!==null,changedFields};
    assert.deepEqual(await main([...command,reportFile,'--submit'],fixture.deps),{status:'verified',out:reportFile,...summary});
    const {plan,after:observed}=read(reportFile);
    assert.deepEqual(plan.expectedAfterAssociations,after);
    assert.equal(observed.resourceLink,after.resourceLink);
    assert.equal(observed.resourceName,resourceDetails.resource.resourceName);
    assert.equal(observed.resourceSha256,plan.before.resourceSha256);
    assert.deepEqual(await main(['resource-associations-verify','--report',reportFile],fixture.deps),{...summary,verified:true});
  }
  assert.deepEqual(fixture.resourceEditWrites,[withAgenda,withBoth,noAssociations].map(state=>({
    shId:identity.shId,branchId:identity.branchId,activityId,id:resourceId,resourceName:resourceDetails.resource.resourceName,
    agendaId:state.agendaId??'0',resourceLink:state.resourceLink??'0'
  })));
});

test('resource associations stop before writing on stale, invalid or foreign references and a held resource lock',async t=>{
  const dir=temporary(t),source=path.join(dir,'input.json'),out=path.join(dir,'receipt.json'),lockRoot=path.join(dir,'locks');
  const command=['resource-associations-update','--input',source,'--out',out,'--submit'];
  const reads=[activityPath,detailPath];
  const withAgenda=[...reads,activityPath,agendaPath];
  for (const [args,params,code,requests] of [
    [{expectedAssociations:noAssociations},{},'READBACK_MISMATCH',reads],
    [{changes:{agendaId:'27'}},{},'SCOPE_MISMATCH',withAgenda],
    [{},{articleResponse:{id:sourceArticleId,shId:226}},'SCOPE_MISMATCH',[...withAgenda,sourceArticlePath]],
    [{},{articleResponse:{id:'27',shId:225}},'SCOPE_MISMATCH',[...withAgenda,sourceArticlePath]],
    [{},{resourceDetailResponse:{...resourceDetails,resource:{...resourceDetails.resource,activityId:'410'}}},'SCOPE_MISMATCH',reads],
    [{changes:{resourceLink:'001'}},{},'INVALID_INPUT',[]],
    [{changes:{agendaId:resourceAssociationsArgs.expectedAssociations.agendaId}},{},'INVALID_INPUT',reads]
  ]) {
    save(source,input({...resourceAssociationsArgs,...args}));
    const fixture=backend({lockRoot,...params});
    await assert.rejects(main(command,fixture.deps),{code});
    assert.deepEqual(fixture.requests,requests);
    assert.deepEqual(fixture.resourceEditWrites,[]);
    assert.ok(!fs.existsSync(out));
  }
  save(source,input(resourceAssociationsArgs));
  const fixture=backend({lockRoot});
  const release=lockTarget(unallocatedSeatCapability,identity,resourceId,{lockRoot});
  try {
    await assert.rejects(main(command,fixture.deps),{code:'RUN_LOCKED'});
    assert.deepEqual(fixture.requests,[]);
  } finally {
    release();
  }
});

test('resource associations resolve a lost response read-only and detect drift in the resource name',async t=>{
  const dir=temporary(t),source=path.join(dir,'input.json');
  save(source,input(resourceAssociationsArgs));
  for (const [params,verified] of [[{lostDisplayWrite:true},true],[{driftResource:true},false]]) {
    const reportFile=path.join(dir,String(verified)+'.json');
    const fixture=backend({lockRoot:path.join(dir,'locks'),...params});
    await assert.rejects(main(['resource-associations-update','--input',source,'--out',reportFile,'--submit'],fixture.deps),/needsReview/);
    const original=fs.readFileSync(reportFile,'utf8');
    assert.equal(JSON.parse(original).status,'needsReview');
    assert.deepEqual(await main(['resource-associations-verify','--report',reportFile],fixture.deps),
      {...resourceAssociationsSummary,activityId,verified});
    assert.equal(fixture.resourceEditWrites.length,1);
    assert.equal(fs.readFileSync(reportFile,'utf8'),original);
  }
});

test('resource location previews, saves a zero coordinate and clears the exact pair using empty form values',async t=>{
  const dir=temporary(t),source=path.join(dir,'input.json'),lockRoot=path.join(dir,'locks');
  const fixture=backend({lockRoot});
  const command=['resource-location-update','--input',source,'--out'];
  const preview=path.join(dir,'preview.json');
  save(source,input(resourceLocationArgs));
  assert.deepEqual(await main([...command,preview],fixture.deps),
    {status:'preview',out:preview,activityId,resourceId,previouslyLocated:false,located:true});
  assert.deepEqual(fixture.requests,[activityPath,detailPath]);
  assert.deepEqual(fixture.resourceLocationWrites,[]);
  const clearArgs={resourceId,expectedLocation:location,location:null};
  for (const [label,args] of [['set',resourceLocationArgs],['clear',clearArgs]]) {
    const reportFile=path.join(dir,label+'.json');
    save(source,input(args));
    const located=args.location!==null;
    assert.deepEqual(await main([...command,reportFile,'--submit'],fixture.deps),
      {status:'verified',out:reportFile,activityId,resourceId,previouslyLocated:args.expectedLocation!==null,located});
    const {plan,after}=read(reportFile);
    assert.deepEqual(plan.before.location,args.expectedLocation);
    assert.deepEqual(plan.expectedAfterLocation,args.location);
    assert.deepEqual(after.location,args.location);
    assert.equal(after.resourceSha256,plan.before.resourceSha256);
    assert.deepEqual(await main(['resource-location-verify','--report',reportFile],fixture.deps),
      {activityId,resourceId,located,verified:true});
  }
  const target={shId:identity.shId,branchId:identity.branchId,id:resourceId};
  assert.deepEqual(fixture.resourceLocationWrites,[
    {...target,latitude:'0',longitude:'-75.125'},
    {...target,latitude:'',longitude:''}
  ]);
});

test('resource location stops stale, malformed and out-of-scope writes and shares the resource lock',async t=>{
  const dir=temporary(t),source=path.join(dir,'input.json'),out=path.join(dir,'receipt.json'),lockRoot=path.join(dir,'locks');
  const command=['resource-location-update','--input',source,'--out',out,'--submit'];
  const reads=[activityPath,detailPath];
  for (const [args,params,code,requests] of [
    [{expectedLocation:location},{},'READBACK_MISMATCH',reads],
    [{location:null},{},'INVALID_INPUT',reads],
    [{location:{latitude:91,longitude:120}},{},'INVALID_INPUT',[]],
    [{location:{latitude:0}},{},'INVALID_INPUT',[]],
    [{},{resourceDetailResponse:{...resourceDetails,resource:{...resourceDetails.resource,latitude:0}}},'RESPONSE_INVALID',reads],
    [{},{resourceDetailResponse:{...resourceDetails,resource:{...resourceDetails.resource,activityId:'410'}}},'SCOPE_MISMATCH',reads]
  ]) {
    save(source,input({...resourceLocationArgs,...args}));
    const fixture=backend({lockRoot,...params});
    await assert.rejects(main(command,fixture.deps),{code});
    assert.deepEqual(fixture.requests,requests);
    assert.deepEqual(fixture.resourceLocationWrites,[]);
    assert.ok(!fs.existsSync(out));
  }
  save(source,input(resourceLocationArgs));
  const fixture=backend({lockRoot});
  const release=lockTarget(unallocatedSeatCapability,identity,resourceId,{lockRoot});
  try {
    await assert.rejects(main(command,fixture.deps),{code:'RUN_LOCKED'});
    assert.deepEqual(fixture.requests,[]);
  } finally {
    release();
  }
});

test('resource location checks unknown writes from the original report and detects unrelated resource changes',async t=>{
  const dir=temporary(t),source=path.join(dir,'input.json');
  save(source,input(resourceLocationArgs));
  for (const [params,verified] of [[{lostDisplayWrite:true},true],[{driftResource:true},false]]) {
    const reportFile=path.join(dir,String(verified)+'.json');
    const fixture=backend({lockRoot:path.join(dir,'locks'),...params});
    await assert.rejects(main(['resource-location-update','--input',source,'--out',reportFile,'--submit'],fixture.deps),/needsReview/);
    const original=fs.readFileSync(reportFile,'utf8');
    assert.equal(JSON.parse(original).status,'needsReview');
    assert.deepEqual(await main(['resource-location-verify','--report',reportFile],fixture.deps),
      {activityId,resourceId,located:true,verified});
    assert.equal(fixture.resourceLocationWrites.length,1);
    assert.equal(fs.readFileSync(reportFile,'utf8'),original);
  }
});

function resourceWithManyTables() {
  return [...resourceTables,...Array.from({length:99},(_,index)=>({
    ...resourceTables[0],id:String(90071992547413000n+BigInt(index)),sortOrder:index+3
  }))];
}

test('table order previews all pages, moves across a page boundary and restores the full group order',async t=>{
  const dir=temporary(t),source=path.join(dir,'input.json');
  const tableOrderRows=resourceWithManyTables();
  const order=tableOrderRows.map(row=>row.id);
  const movedOrder=[order[0],...order.slice(2),tableId];
  const fixture=backend({tableOrderRows,lockRoot:path.join(dir,'locks')});
  const command=['table-order-update','--input',source,'--out'];
  const move={resourceId,tableId,expectedTableIds:order,position:101};
  const restore={resourceId,tableId,expectedTableIds:movedOrder,position:2};
  const preview=path.join(dir,'preview.json');
  const base={activityId,resourceId,tableId,tableCount:101};
  save(source,input(move));
  assert.deepEqual(await main([...command,preview],fixture.deps),{status:'preview',out:preview,...base,previousPosition:2,position:101});
  assert.deepEqual(fixture.requests,[activityPath,resourcesPath,tablesPath,tablesPath]);
  assert.deepEqual(fixture.tableOrderWrites,[]);
  assert.deepEqual(read(preview).plan.expectedAfterTableIds,movedOrder);
  for (const [label,args,expected] of [['move',move,movedOrder],['restore',restore,order]]) {
    const reportFile=path.join(dir,label+'.json');
    save(source,input(args));
    assert.deepEqual(await main([...command,reportFile,'--submit'],fixture.deps),{
      status:'verified',out:reportFile,...base,previousPosition:args.expectedTableIds.indexOf(tableId)+1,position:args.position
    });
    const {plan,after}=read(reportFile);
    assert.deepEqual(after.tableIds,expected);
    assert.deepEqual(after.sortOrders,Array.from({length:101},(_,index)=>index+1));
    assert.equal(after.tablesSha256,plan.before.tablesSha256);
    assert.equal(after.seatNum,1020);
    assert.equal(after.customerNum,1);
    assert.deepEqual(await main(['table-order-verify','--report',reportFile],fixture.deps),{...base,position:args.position,verified:true});
  }
  assert.deepEqual(fixture.tableOrderWrites,[move,restore].map(({position})=>({
    shId:identity.shId,branchId:identity.branchId,resourceId,groupId:tableId,sortOrder:String(position)
  })));
});

test('table order rejects stale, foreign and inconsistent pages before writing and shares the table lock',async t=>{
  const dir=temporary(t),source=path.join(dir,'input.json'),out=path.join(dir,'receipt.json'),lockRoot=path.join(dir,'locks');
  const command=['table-order-update','--input',source,'--out',out,'--submit'];
  const reads=[activityPath,resourcesPath,tablesPath];
  const tableRows=resourceWithManyTables();
  const pageFixture=pageTwo=>({resourceTablesResponse:({page})=>({
    total:101,seatNum:1020,customerNum:1,list:page==='1'?tableRows.slice(0,100):pageTwo
  })});
  for (const [args,params,code,requests] of [
    [{expectedTableIds:[...tableOrderArgs.expectedTableIds].reverse()},{},'READBACK_MISMATCH',reads],
    [{tableId:'2468'},{},'SCOPE_MISMATCH',reads],
    [{position:3},{},'INVALID_INPUT',reads],
    [{position:2},{},'INVALID_INPUT',reads],
    [{expectedTableIds:[tableId,tableId]},{},'INVALID_INPUT',[]],
    [{},pageFixture([]),'RESPONSE_INVALID',[...reads,tablesPath]],
    [{},pageFixture([tableRows[0]]),'RESPONSE_INVALID',[...reads,tablesPath]]
  ]) {
    save(source,input({...tableOrderArgs,...args}));
    const fixture=backend({lockRoot,...params});
    await assert.rejects(main(command,fixture.deps),{code});
    assert.deepEqual(fixture.requests,requests);
    assert.deepEqual(fixture.tableOrderWrites,[]);
    assert.ok(!fs.existsSync(out));
  }
  save(source,input(tableOrderArgs));
  const fixture=backend({lockRoot});
  const release=lockTarget(capacityCapability,identity,resourceId,{lockRoot});
  try {
    await assert.rejects(main(command,fixture.deps),{code:'RUN_LOCKED'});
    assert.deepEqual(fixture.requests,[]);
  } finally {
    release();
  }
});

test('table order verifies a lost response read-only and detects unrelated table field changes',async t=>{
  const dir=temporary(t),source=path.join(dir,'input.json');
  save(source,input(tableOrderArgs));
  for (const [params,verified] of [[{lostTableWrite:true},true],[{driftTable:true},false]]) {
    const reportFile=path.join(dir,String(verified)+'.json');
    const fixture=backend({lockRoot:path.join(dir,'locks'),...params});
    await assert.rejects(main(['table-order-update','--input',source,'--out',reportFile,'--submit'],fixture.deps),/needsReview/);
    const original=fs.readFileSync(reportFile,'utf8');
    assert.equal(JSON.parse(original).status,'needsReview');
    assert.deepEqual(await main(['table-order-verify','--report',reportFile],fixture.deps),
      {activityId,resourceId,tableId,position:1,tableCount:2,verified});
    assert.equal(fixture.tableOrderWrites.length,1);
    assert.equal(fs.readFileSync(reportFile,'utf8'),original);
  }
});

async function runInstalledFrameworkCases(t, cases) {
  const dir=temporary(t);
  const {createInstalledActivityRunner, adaptLegacyBackendDeps}=require('./helpers/activity-native-runner.cjs');
  const runner=await createInstalledActivityRunner(dir);
  for (const [operation,args,cap,summary] of cases) {
    const write=['pass-card-update','table-capacity-update','table-name-update','unallocated-seat-update','resource-display-update',
      'resource-group-visibility-update','resource-name-update','resource-associations-update','resource-location-update',
      'table-order-update'].includes(operation);
    const state=backend();
    const status=await runner.runOperation('registration.'+operation, input(args), adaptLegacyBackendDeps(state.deps));
    assert.equal(status.status,'completed');
    assert.equal(status.cleanupStatus,'verified');
    assert.equal(status.output.executionBoundary,'isolated');
    if (write) assert.equal(status.output.writeTracking,'framework-broker');
    assert.equal(status.output.effect,write?'write':'read');
    assert.equal(status.output.capabilityId,cap);
    assert.deepEqual(status.output.identity,identity);
    assert.ok(!JSON.stringify(status.output).includes(privateText));
    for(const [key,value] of Object.entries(summary)) assert.deepEqual(status.output.data[key],value);
    assert.equal(createHash('sha256').update(fs.readFileSync(status.output.data.reportFile)).digest('hex'),status.output.data.reportSha256);
  }
}

test('installed framework executes the core read operations and binds each full report', {timeout:180000},async t=>{
  await runInstalledFrameworkCases(t, [
    ['config',{},'activity.registrations.config.inspect',{signUpId,formId}],
    ['agendas',{},'activity.agendas.list',{agendaCount:1}],
    ['records',{registrationId,checkType:2},'activity.checkin.records.list',{registrationId,checkType:2,recordCount:0}],
    ['logs',{page:1,size:10,username:'合成'},'activity.registrations.logs.list',{signUpId,page:1,size:10,total:1,rowCount:1}],
    ['experts',{page:2,size:2},'activity.registrations.experts.list',{signUpId,expertFormId,page:2,size:2,total:3,rowCount:1,submittedCount:1}],
    ['print-fields',{},'activity.registrations.print.fields.list',{signUpId,formId,fieldCount:1}],
    ['print-info',printArgs,'activity.registrations.print.info.inspect',printSummary]
  ]);
});

test('installed framework executes the resource and pass-card read operations and binds each full report', {timeout:180000},async t=>{
  await runInstalledFrameworkCases(t, [
    ['resources',{},'activity.resources.list',{resourceCount:2}],
    ['resource-allocation',{registrationId},'activity.registrations.resources.inspect',allocationSummary],
    ['resource-detail',{resourceId},'activity.resources.detail',{resourceId,agendaId:resourceDetails.resource.agendaId}],
    ['resource-tables',{resourceId,page:2,size:1},'activity.resources.tables.list',tableSummary],
    ['table-users',{resourceId,tableId},'activity.resources.table.users.list',tableUsersSummary],
    ['resource-customers',{resourceId,seated:true},'activity.resources.customers.list',assignedSummary],
    ['pass-card',{},'activity.registrations.pass-card.inspect',{configured:true,...passCardSettings}]
  ]);
});

test('installed framework executes the write operations and binds each full report', {timeout:240000},async t=>{
  await runInstalledFrameworkCases(t, [
    ['pass-card-update',passCardArgs,passCardUpdate,{changedFields:['themeColor'],verified:true}],
    ['table-capacity-update',capacityArgs,capacityCapability,capacitySummary],
    ['table-name-update',tableNameArgs,tableNameCapability,tableNameSummary],
    ['unallocated-seat-update',tipArgs,unallocatedSeatCapability,tipSummary],
    ['resource-display-update',displayArgs,resourceDisplayCapability,displaySummary],
    ['resource-group-visibility-update',groupVisibilityArgs,groupVisibilityCapability,groupVisibilitySummary],
    ['resource-name-update',resourceNameArgs,resourceNameCapability,resourceNameSummary],
    ['resource-associations-update',resourceAssociationsArgs,resourceAssociationsCapability,resourceAssociationsSummary],
    ['resource-location-update',resourceLocationArgs,resourceLocationCapability,resourceLocationSummary],
    ['table-order-update',tableOrderArgs,tableOrderCapability,tableOrderSummary]
  ]);
});
