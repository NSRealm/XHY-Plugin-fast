'use strict';
// Review-only, offline reproductions. Production sources are not edited.
const fs = require('node:fs'), path = require('node:path'), Module = require('node:module');
const assert = require('node:assert/strict'), {spawnSync} = require('node:child_process');
const root = path.resolve(__dirname, '..');
const runRoot = fs.mkdtempSync(path.join(require('os').tmpdir(), 'review-regression-'));
global.fetch = async () => { throw Error('Review reproduction blocks external network'); };
function fixtureModule(relative, extra, mocks = {}) {
  const file = path.join(root, relative), m = new Module(file, module);
  m.filename = file; m.paths = Module._nodeModulePaths(path.dirname(file));
  const nativeRequire = m.require.bind(m);
  m.require = name => Object.hasOwn(mocks,name) ? mocks[name] : name === 'node:test' ? (() => {}) : nativeRequire(name);
  m._compile(fs.readFileSync(file, 'utf8') + '\n' + extra, file);
  return m.exports;
}
const offerFixture = fixtureModule('offer-import/tests/workflow.test.cjs', 'module.exports={fixture};').fixture;
const certFixture = fixtureModule('cert-image-update/tests/workflow.test.cjs', 'module.exports={fixture,session};');
const offer = require(path.join(root, 'offer-import/scripts/runner.cjs'));
const cert = require(path.join(root, 'cert-image-update/scripts/runner.cjs'));
const results = [];
async function caseRun(id, fn) {
  try { results.push({id, reproduced: true, ...await fn()}); }
  catch (e) { results.push({id, reproduced: false, error: e.stack}); process.exitCode = 1; }
}
(async () => {
  await caseRun('offer-resume-does-not-reverify-completed-rows', async () => {
    const one = offerFixture().config.rows[0], two = structuredClone(one);
    two.row = 4; two.values['姓名'] = '测试乙'; two.values['手机号码'] = '17000000002';
    const f = offerFixture({rows: [one, two]}), dir = path.join(runRoot, 'offer-resume');
    await offer.preview(f.config, null, f.session, f.request, dir);
    await assert.rejects(offer.execute(dir, f.session, f.request, {onProgress() { throw Error('synthetic pause'); }}), /synthetic pause/);
    const firstId = f.offers[0].id;
    f.details.get(firstId).formPages[1].pageFieldAnswers[0].fields.find(x => x.fieldName === '是否').answerItems = [{answer:'是',bizValue:'1',otherOption:''}];
    f.offers[0].fieldAnswers['5'] = [{answer:'是',bizValue:'1',otherOption:''}];
    await assert.rejects(offer.execute(dir,f.session,f.request,{resume:true}),/不能重放/);
    assert.equal(f.writes,1);return {passed:true};
  });
  await caseRun('documented-manual-dead-lock-recovery', async () => {
    const evidence = [];
    for (const name of ['offer','cert']) {
      const f = name === 'offer' ? offerFixture() : certFixture.fixture();
      const runner = name === 'offer' ? offer : cert, session = name === 'offer' ? f.session : certFixture.session;
      const dir = path.join(runRoot, name + '-dead-lock');
      await runner.preview(f.config, undefined, session, f.request, dir, {checkImage:async url=>({url,type:'png'})});
      const child = spawnSync(process.execPath, ['-e', 'require("fs").writeFileSync(process.argv[1],JSON.stringify({pid:process.pid,startedAt:new Date().toISOString()}))',path.join(dir,'.lock')], {windowsHide:true,encoding:'utf8'});
      assert.equal(child.status, 0, child.stderr);
      const owner = JSON.parse(fs.readFileSync(path.join(dir,'.lock'),'utf8'));
      assert.throws(()=>process.kill(owner.pid,0), e=>e.code==='ESRCH');
      let reads = 0, code;
      try { await runner.execute(dir,session,async(...a)=>{reads++;return f.request(...a);},{readOnly:true}); }
      catch(e) { code = e.code; }
      assert.equal(code,'EEXIST'); assert.equal(reads,0);
      evidence.push({module:name, deadPid:owner.pid, readOnlyError:code, remoteCalls:reads, runDir:dir});
    }
    return {classification:'documented-limitation-not-a-finding',evidence};
  });
  await caseRun('offer-verification-accepts-unexpected-extra-answers', async () => {
    const f=offerFixture(), engine=require(path.join(root,'offer-import/scripts/engine.cjs'));
    f.pages[1].pageFieldAnswers[0].fields.find(x=>x.fieldName==='是否').paramType='selectMore';
    const initial=await engine.prepare(f.config,f.request), existingId=f.add(initial.rows[0].payload);
    const field=f.details.get(existingId).formPages[1].pageFieldAnswers[0].fields.find(x=>x.fieldName==='是否');
    field.answerItems.push({answer:'是',bizValue:'',otherOption:'',selectNum:1});
    f.offers[0].fieldAnswers['5']=structuredClone(field.answerItems);
    const dir=path.join(runRoot,'offer-extra-answers');
    const preview=await offer.preview(f.config,undefined,f.session,f.request,dir);
    assert.equal(preview.plan.ready,false);assert.equal(f.writes,0);return {passed:true};
  });
  await caseRun('standalone-transports-round-long-branch-id', async () => {
    const expected='9007199254740993';
    const session={shId:'100',branchId:expected,adminId:'901',token:'synthetic-token',zToken:'synthetic-z',version:'synthetic',cookies:[]};
    const evidence=[];
    for (const relative of ['declare/scripts/transport.cjs','offer-import/scripts/transport.cjs','cert-image-update/scripts/transport.cjs','packages/core/transport/admin-request.cjs']) {
      const t=require(path.join(root,relative));
      const req=t.buildRequest(session,'json','/synthetic',{branchId:expected});
      const actual=String(JSON.parse(req.init.body).branchId);
      evidence.push({module:relative,inputBranchId:expected,encodedBranchId:actual,correct:actual===expected});
    }
    assert(evidence.slice(0,3).every(x=>x.correct)); assert(evidence[3].correct);
    return {evidence};
  });
  await caseRun('verify-cli-exits-success-while-result-unknown', async () => {
    const evidence=[];
    for(const name of ['offer','cert']) {
      const folder=name==='offer'?'offer-import':'cert-image-update';
      const runner=name==='offer'?offer:cert;
      const f=name==='offer'?offerFixture():certFixture.fixture();
      const session=name==='offer'?f.session:certFixture.session;
      const dir=path.join(runRoot,name+'-unknown-exit');
      await runner.preview(f.config,undefined,session,f.request,dir,{checkImage:async url=>({url,type:'png'})});
      if(name==='offer')f.failWrite='before';else f.loseResponse(false);
      await assert.rejects(runner.execute(dir,session,f.request));
      const sessionModule=require(path.join(root,folder,'scripts/session.cjs'));
      const cli=fixtureModule(folder+'/scripts/'+(name==='offer'?'offer.cjs':'cert-images.cjs'),'',{
        './session.cjs':{...sessionModule,load:()=>session},
        './transport.cjs':{apiRequest:async(_s,method,route,params)=>route==='/chamber_admin/getAdminByUserId'?{errno:0,data:{}}:f.request(method,route,params)}
      });
      const previousExit=process.exitCode,previousLog=console.log,logs=[];
      process.exitCode=undefined; console.log=(value)=>logs.push(String(value));
      let exitCode;
      try {await cli.main(['verify','--run-dir',dir]);exitCode=process.exitCode??0;}
      finally {console.log=previousLog;process.exitCode=previousExit;}
      const out=JSON.parse(logs.at(-1));assert.equal(out.status,'uncertain');assert.equal(exitCode,4);
      evidence.push({module:name,status:out.status,exitCode,stages:out.stages,runDir:dir});
    }
    return {evidence};
  });
  fs.writeFileSync(path.join(runRoot,'results.json'),JSON.stringify(results,null,2));

  console.log(JSON.stringify({results},null,2));
  fs.rmSync(runRoot,{recursive:true,force:true});
})().catch(e=>{console.error(e);process.exitCode=1;});
