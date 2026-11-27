'use strict';
const {test} = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const T = require('../scripts/mms/test-record.cjs');
const {hash} = require('../scripts/mms/mms-upload.cjs');
const clone = value => JSON.parse(JSON.stringify(value));
test('state verification does not call draft a submission or numeric zero a draft',()=>{
 const job={input:{mode:'submit'}};
 const draft=T.verification(job,{record:{status:0,recordStatusShow:'草稿'},fieldAnswerChecks:1},'900');
 assert.equal(draft.answersVerified,true);assert.equal(draft.verified,false);assert.equal(draft.draft,true);
 assert.equal(T.verification(job,{record:{status:0,processId:'800',processUserBo:{nodeType:'uploadDeclareApplyDoc'}},fieldAnswerChecks:1},'900').verified,true);
 assert.equal(T.verification(job,{record:{status:1},fieldAnswerChecks:1},'900').verified,false);
 assert.equal(T.responseId({data:'900'},'draft'),'900');
});
test('resume continues an unsent task and reuses saved commit response without replay',async t=>{
 const f=fixture(t),upload=f.deps.upload;
 f.deps.upload=async()=>{throw Error('local dependency missing');};
 await assert.rejects(T.execute({mode:'apply',inputFile:f.inputFile,runDir:f.runDir,submit:true},f.deps),/local dependency/);
 assert.equal((await T.execute({mode:'status',runDir:f.runDir})).recovery,'continue-unsent');
 f.deps.upload=upload;
 await T.execute({mode:'resume',inputFile:f.inputFile,runDir:f.runDir,submit:true},f.deps);
 const stateFile=path.join(f.runDir,'test-state.json'),state=JSON.parse(fs.readFileSync(stateFile));delete state.recordId;state.status='attention';fs.writeFileSync(stateFile,JSON.stringify(state));
 await T.execute({mode:'resume',inputFile:f.inputFile,runDir:f.runDir,submit:true},f.deps);
 assert.equal(f.calls.filter(c=>c.route==='/mms/declaration/commit').length,1);assert.equal(f.uploads.length,1);
});
test('lost response cannot replay; explicit record reconciles answers and resumes without another commit',async t=>{
 const f=fixture(t),request=f.deps.request;
 f.deps.request=async(...a)=>{const r=await request(...a);if(a[2]==='/mms/declaration/commit')throw Error('lost response');return r;};
 await assert.rejects(T.execute({mode:'apply',inputFile:f.inputFile,runDir:f.runDir,submit:true},f.deps),/lost response/);
 await assert.rejects(T.execute({mode:'resume',inputFile:f.inputFile,runDir:f.runDir,submit:true},f.deps),/主提交结果未知/);
 const r=await T.execute({mode:'reconcile',inputFile:f.inputFile,runDir:f.runDir,recordId:'900'},f.deps);assert.equal(r.verified,true);
 await T.execute({mode:'resume',inputFile:f.inputFile,runDir:f.runDir,recordId:'900',submit:true},f.deps);
 assert.equal(f.calls.filter(c=>c.route==='/mms/declaration/commit').length,1);assert.ok(fs.existsSync(path.join(f.runDir,'commit.pending.json')));
});
test('scaffold covers repeated pages and subrows without uploads or submission',async t=>{
 const f=fixture(t),out=path.join(f.root,'sample.json');await T.execute({mode:'scaffold',inputFile:f.inputFile,out},f.deps);
 const sample=JSON.parse(fs.readFileSync(out));assert.equal(sample.mode,'draft');assert.equal(sample.rowsByPage['11'].length,2);assert.equal(sample.rowsByPage['10'][0]['证明表'].length,2);
 await T.execute({mode:'preview',inputFile:out,out:path.join(f.root,'sample-preview.json')},f.deps);
 assert.equal(f.uploads.length,0);assert.ok(!f.calls.some(c=>c.route.includes('/commit')));
});
test('commit returning a draft fails overall verification despite correct answers',async t=>{
 const f=fixture(t),request=f.deps.request;
 f.deps.request=async(...a)=>{const r=await request(...a);if(a[2]==='/mms/declaration/recordDetail'){r.data.record.recordStatusShow='草稿';r.data.record.processUserBo=null;}return r;};
 await assert.rejects(T.execute({mode:'apply',inputFile:f.inputFile,runDir:f.runDir,submit:true},f.deps),/提交状态未通过/);
 const report=JSON.parse(fs.readFileSync(path.join(f.runDir,'main-verification.json')));assert.equal(report.answersVerified,true);assert.equal(report.submissionStateVerified,false);
});
test('node response loss resumes by reading attachment log without resubmitting answers or node',async t=>{
 const f=fixture(t,{uploads:{rich:{file:'rich.txt',typeName:'fullInput'},pdf:{file:'test.pdf',typeName:'activity'}},signoff:{upload:'pdf',unsignedTestOnly:true}}),request=f.deps.request;
 f.deps.request=async(...a)=>{const r=await request(...a);if(a[2]==='/mms/process/audit')throw Error('lost node response');return r;};
 await assert.rejects(T.execute({mode:'apply',inputFile:f.inputFile,runDir:f.runDir,submit:true},f.deps),/lost node/);
 const result=await T.execute({mode:'resume',inputFile:f.inputFile,runDir:f.runDir,submit:true},f.deps);assert.equal(result.nodeAttachmentVerified,true);
 assert.equal(f.calls.filter(c=>c.route==='/mms/process/audit').length,1);assert.equal(f.calls.filter(c=>c.route==='/mms/declaration/commit').length,1);
});
function fixture(t, overrides = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'declare-mms-'));
  t.after(() => {assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)); fs.rmSync(root, {recursive: true, force: true});});
  const inputFile = path.join(root, 'input.json'), runDir = path.join(root, 'run');
  const session = {schema: 1, kind: 'mms', shId: '42', userId: '81000000000000001', memberId: '0', offerId: '0', companyId: '0', level: '1', token: 'synthetic-token', zToken: 'synthetic-z', version: 'test'};
  const input = {target: {shId: '42', declarationId: '300', userId: session.userId}, testOnly: true, mode: 'submit', rowsByPage: {
    '10': [{'项目名称': '虚构项目', '简介': {$upload: 'rich'}, '证明表': [{'名称': '测试行1'}, {'名称': '测试行2'}]}],
    '11': [{'姓名': '测试甲'}, {'姓名': '测试乙'}],
  }, uploads: {rich: {file: 'rich.txt', typeName: 'fullInput'}}, ...overrides};
  fs.writeFileSync(path.join(root, 'rich.txt'), '<p>虚构测试文本</p>');
  fs.writeFileSync(path.join(root, 'test.pdf'), '%PDF-1.4 TEST ONLY UNSIGNED');
  fs.writeFileSync(inputFile, JSON.stringify(input));
  const field = (id, pageId, name, type, extra = {}) => ({id, pageId, formId: '500', fieldName: name, paramType: type, shId: '42', onShow: 1, refId: '-1', refForm: '0', fieldProperty: '', ...extra});
  const pages = [{id: '10', shId: '42', formId: '500', flag: 6, multiAble: false, pageName: '基本', pageFieldAnswers: [{idx: 1, fields: [field('100', '10', '项目名称', 'input', {fieldProperty: 'projectName'}), field('101', '10', '简介', 'fullInput'), field('102', '10', '证明表', 'subForm', {refForm: '600'})]}]},
    {id: '11', shId: '42', formId: '500', flag: 4, multiAble: true, pageName: '人员', pageFieldAnswers: [{idx: 1, fields: [field('103', '11', '姓名', 'input')]}]}];
  const sub = [{id: '0', shId: '42', formId: '600', pageFieldAnswers: [{idx: 1, fields: [field('104', '0', '名称', 'input', {formId: '600'})]}]}];
  const nodePages = [{id: '20', shId: '42', formId: '700', pageFieldAnswers: [{idx: 1, fields: [field('201', '20', '签章PDF', 'fileUpload', {formId: '700', fieldProperty: 'applyDoc'})]}]}];
  const calls = [], uploads = []; let payload, nodePayload, record;
  const deps = {
    verifyUpload: async () => true,
    store: {load: () => session, expire: () => {}}, verifySession: async () => ({verified: true}),
    upload: async options => {uploads.push(options); return {stage: 'complete', sha256: hash(fs.readFileSync(options.file)), url: 'https://mms.shanghuiyidisk.com/shy/42/test/' + path.basename(options.file)};},
    request: async (s, method, route, params) => {
      calls.push({method, route, params: clone(params)});
      if (route === '/mms/declaration/detail') return {data: {declaration: {id: '300', shId: '42', formId: '500', title: '合成项目', declarationSubject: 3}}};
      if (route === '/mms/declaration/projectType/projectTypes') return {data: [{id: '400', shId: '42', declarationId: '300', name: '测试类型'}]};
      if (route === '/mms/form/pageWithAnswer') return {data: clone(sub)};
      if (route === '/mms/declaration/form/pageWithAnswer') {
        if (params.formId === '700') return {data: clone(nodePages)};
        if (!params.recordId) return {data: clone(pages)};
        const live = clone(payload.formPages);
        for (const p of live) for (const g of p.pageFieldAnswers) for (const f of g.fields) if (f.paramType === 'subForm') f.refForm = '600';
        return {data: live};
      }
      if (route === '/mms/declaration/commit' || route === '/mms/declaration/commitDraft') {
        payload = clone(params);
        record = {id: '900', shId: s.shId, userId: s.userId, declarationId: '300', projectTypeId: '400', status: input.mode === 'draft' ? 0 : 1, recordStatusShow: input.mode === 'draft' ? '草稿' : '上传签章申报书', processId: '800',
          processUserBo: {nodeType: 'uploadDeclareApplyDoc', subjectId: '900', processId: '800', formId: '700', nodeId: '801', userIds: [s.userId], processStatus: 0}};
        return {data: {subjectId: '900'}};
      }
      if (route === '/mms/declaration/recordDetail') return {data: {record: clone(record)}};
      if (route === '/mms/form/subFormAnswers') return {data: [{formId: '600', pageFieldAnswers: clone(payload.formPages[0].pageFieldAnswers[0].fields.find(f => f.paramType === 'subForm').subFieldAnswers)}]};
      if (route === '/mms/process/audit') {nodePayload = clone(params); record.status = 2; record.recordStatusShow = '已通过'; record.processUserBo.nodeType = 'end'; record.processUserBo.processStatus = 1; return {data: true};}
      if (route === '/mms/declaration/getUploadApplyProcess') return {data: [{formPages: [{pageFieldAnswers: [{fields: clone(nodePayload.answer)}]}]}]};
      throw Error('Unexpected endpoint ' + route);
    },
  };
  return {root, inputFile, runDir, input, session, pages, calls, uploads, deps, get payload() {return payload;}};
}
test('preview reads live definitions, serializes repeat/subform and never uploads or submits', async t => {
  const f = fixture(t), out = path.join(f.root, 'preview.json');
  const r = await T.execute({mode: 'apply', inputFile: f.inputFile, out, runDir: f.runDir}, f.deps);
  assert.equal(r.writing, false); assert.equal(f.uploads.length, 0); assert.equal(fs.existsSync(f.runDir), false);
  assert.ok(f.calls.every(x => !['/mms/declaration/commit', '/mms/process/audit'].includes(x.route)));
  const p = JSON.parse(fs.readFileSync(out)).payload;
  assert.equal(p.formPages[1].pageFieldAnswers.length, 2); assert.equal(p.formPages[0].pageFieldAnswers[0].fields[2].subFieldAnswers.length, 2);
  assert.ok(!fs.readFileSync(out, 'utf8').includes(f.session.token));
});
test('formal submit saves and verifies all repeat/subform answers and current upload node', async t => {
  const f = fixture(t, {uploads: {rich: {file: 'rich.txt', typeName: 'fullInput'}, pdf: {file: 'test.pdf', typeName: 'activity'}}, signoff: {upload: 'pdf', unsignedTestOnly: true}});
  const r = await T.execute({mode: 'apply', inputFile: f.inputFile, runDir: f.runDir, submit: true}, f.deps);
  assert.equal(r.verified, true); assert.equal(r.fieldAnswerChecks, 7); assert.equal(r.nodeAttachmentVerified, true); assert.equal(r.statusShow, '已通过');
  const audit = f.calls.find(x => x.route === '/mms/process/audit').params;
  assert.equal(audit.formid, '700'); assert.equal(audit.curNodeId, '801'); assert.ok(Array.isArray(audit.answer));
  assert.equal(f.calls.filter(x => x.route === '/mms/declaration/commit').length, 1);
  await assert.rejects(T.execute({mode: 'apply', inputFile: f.inputFile, runDir: f.runDir, submit: true}, f.deps), /执行目录已有/);
  assert.equal(f.calls.filter(x => x.route === '/mms/declaration/commit').length, 1);
  const before = f.calls.length;
  await T.execute({mode: 'verify', inputFile: f.inputFile, runDir: f.runDir, out: path.join(f.root, 'again.json')}, f.deps);
  assert.ok(f.calls.slice(before).every(x => !['/mms/declaration/commit', '/mms/process/audit'].includes(x.route)));
});
test('draft uses commitDraft without signoff; unconfirmed draft node completion is rejected', async t => {
  const f = fixture(t, {mode: 'draft'});
  const r = await T.execute({mode: 'apply', inputFile: f.inputFile, runDir: f.runDir, submit: true}, f.deps);
  assert.equal(r.draft, true); assert.equal(r.statusShow, '草稿'); assert.ok(f.calls.some(x => x.route === '/mms/declaration/commitDraft'));
  assert.ok(!f.calls.some(x => x.route === '/mms/process/audit'));
  f.input.signoff = {upload: 'rich', unsignedTestOnly: true}; fs.writeFileSync(f.inputFile, JSON.stringify(f.input));
  assert.throws(() => T.loadInput(f.inputFile), /正式提交/);
});
test('unknown commit result retains pending and prevents automatic replay', async t => {
  const f = fixture(t), original = f.deps.request;
  f.deps.request = async (...args) => {if (args[2] === '/mms/declaration/commit') {f.calls.push({route: args[2]}); throw Error('network result unknown');} return original(...args);};
  await assert.rejects(T.execute({mode: 'apply', inputFile: f.inputFile, runDir: f.runDir, submit: true}, f.deps), /先只读核验/);
  assert.ok(fs.existsSync(path.join(f.runDir, 'commit.pending.json')));
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.runDir, 'test-state.json'))).status, 'attention');
  await assert.rejects(T.execute({mode: 'apply', inputFile: f.inputFile, runDir: f.runDir, submit: true}, f.deps), /执行目录已有/);
  assert.equal(f.calls.filter(x => x.route === '/mms/declaration/commit').length, 1);
});
test('ownership mismatch and changed live schema stop writes', async t => {
  const f = fixture(t), original = f.deps.request; let detailCount = 0;
  f.deps.request = async (...args) => {const r = await original(...args); if (args[2] === '/mms/declaration/detail' && ++detailCount === 2) f.pages[0].pageFieldAnswers[0].fields[0].fieldName = 'changed'; return r;};
  await assert.rejects(T.execute({mode: 'apply', inputFile: f.inputFile, runDir: f.runDir, submit: true}, f.deps), /实时表单已变化/);
  assert.ok(!f.calls.some(x => x.route === '/mms/declaration/commit'));
  const g = fixture(t);
  g.deps.request = async (...args) => {const r = await original(...args); if (args[2] === '/mms/declaration/detail') r.data.declaration.shId = '99'; return r;};
  await assert.rejects(T.execute({mode: 'preview', inputFile: g.inputFile, out: path.join(g.root, 'out.json')}, g.deps), /归属不一致/);
});
test('readback mismatch remains failure even when server reports commit success', async t => {
  const f = fixture(t), original = f.deps.request;
  f.deps.request = async (...args) => {const r = await original(...args); if (args[2] === '/mms/declaration/form/pageWithAnswer' && args[3].recordId) r.data[1].pageFieldAnswers[1].fields[0].answerItems[0].answer = 'missing second person'; return r;};
  await assert.rejects(T.execute({mode: 'apply', inputFile: f.inputFile, runDir: f.runDir, submit: true}, f.deps), /答案未保存/);
  assert.equal(f.calls.filter(x => x.route === '/mms/declaration/commit').length, 1);
});
test('foreign rich resource URL is rejected before upload or business write', async t => {
  const f = fixture(t);
  f.input.rowsByPage['10'][0]['简介'] = 'https://mms.shanghuiyidisk.com/shy/99/doc/foreign.txt';
  fs.writeFileSync(f.inputFile, JSON.stringify(f.input));
  await assert.rejects(T.execute({mode: 'apply', inputFile: f.inputFile, runDir: f.runDir, submit: true}, f.deps), /资源不属于/);
  assert.equal(f.uploads.length, 0); assert.ok(!f.calls.some(x => x.route === '/mms/declaration/commit'));
});
test('collective submission preserves subject 1 and flag 30 through commit and readback', async t => {
  const f = fixture(t), original = f.deps.request;
  f.pages[0].flag = 30;
  f.deps.request = async (...args) => {const r = await original(...args); if (args[2] === '/mms/declaration/detail') r.data.declaration.declarationSubject = 1; return r;};
  await T.execute({mode:'preview',inputFile:f.inputFile,out:path.join(f.root,'collective-preview.json')},f.deps);
  assert.equal(f.uploads.length,0);
  const result=await T.execute({mode:'apply',inputFile:f.inputFile,runDir:f.runDir,submit:true},f.deps);
  assert.equal(result.verified,true);assert.equal(f.payload.declarationSubject,1);assert.equal(f.payload.formPages[0].flag,30);
  assert.equal(f.calls.filter(x=>x.route==='/mms/declaration/commit').length,1);
  assert.equal(f.calls.filter(x=>x.route==='/mms/process/audit').length,0);
});
test('other declaration subjects remain inspectable but cannot guess submission contract', async t => {
  const f = fixture(t), original = f.deps.request;
  f.deps.request = async (...args) => {const r = await original(...args); if (args[2] === '/mms/declaration/detail') r.data.declaration.declarationSubject = 4; return r;};
  await T.execute({mode: 'inspect', inputFile: f.inputFile, out: path.join(f.root, 'inspect.json')}, f.deps);
  await assert.rejects(T.execute({mode: 'apply', inputFile: f.inputFile, runDir: f.runDir, submit: true}, f.deps), /需补充参数契约/);
  assert.equal(f.uploads.length, 0); assert.ok(!f.calls.some(x => x.route === '/mms/declaration/commit'));
});
test('talent submission preserves live subject, talent page and nested answers without replay', async t => {
  const f = fixture(t), original = f.deps.request;
  f.pages[0].flag = 29;
  f.pages[0].pageFieldAnswers[0].fields[0].fieldProperty = 'username';
  f.deps.request = async (...args) => {const r = await original(...args); if (args[2] === '/mms/declaration/detail') r.data.declaration.declarationSubject = 2; return r;};
  await T.execute({mode:'preview',inputFile:f.inputFile,out:path.join(f.root,'talent-preview.json')},f.deps);
  assert.equal(f.uploads.length,0);
  assert.ok(!f.calls.some(c=>c.route.includes('/commit')));
  const result = await T.execute({mode:'apply',inputFile:f.inputFile,runDir:f.runDir,submit:true},f.deps);
  assert.equal(result.verified,true);
  assert.equal(f.payload.declarationSubject,2);
  assert.equal(f.payload.formPages[0].flag,29);
  assert.equal(f.payload.formPages[0].pageFieldAnswers[0].fields[0].fieldProperty,'username');
  assert.equal(f.payload.formPages[0].pageFieldAnswers[0].fields[2].subFieldAnswers.length,2);
  assert.equal((await T.execute({mode:'resume',inputFile:f.inputFile,runDir:f.runDir,submit:true},f.deps)).verified,true);
  assert.equal(f.calls.filter(c=>c.route==='/mms/declaration/commit').length,1);
  assert.equal(f.calls.filter(c=>c.route==='/mms/process/audit').length,0);
});
test('malformed credential input never prints secret-bearing JSON parse diagnostics', () => {
  const {spawnSync} = require('node:child_process');
  const result = spawnSync(process.execPath, [path.join(__dirname, '../scripts/declare.cjs'), 'mms', 'credentials', 'super-import'], {input: '{"token":"SYNTHETIC_PRIVATE_VALUE"broken}', encoding: 'utf8', windowsHide: true});
  assert.notEqual(result.status, 0); assert.match(result.stderr, /有效 JSON/); assert.ok(!result.stderr.includes('SYNTHETIC_PRIVATE_VALUE'));
});
test('semantic creation mapping translates subform columns and rejects stale plan', async t => {
  const f = fixture(t), projectRun = path.join(f.root, 'project'); fs.mkdirSync(projectRun);
  const plan = {target: {shId: '42'}, pages: [{key: 'basic', name: '基本', fields: [{key: 'name', name: '项目名称', type: 'input'}, {key: 'rich', name: '简介', type: 'fullInput'}, {key: 'proof', name: '证明表', type: 'subForm', columns: [{key: 'proof-name', name: '名称',type:'input'}]}]}, {key: 'people', name: '人员', fields: [{key: 'person-name', name: '姓名', type: 'input'}]}]};
  const state = {status: 'complete', planHash: hash(JSON.stringify(plan)), target: {shId: '42'}, runtime: {project: {id: '300', formId: '500'}, pages: {basic: {id: '10'}, people: {id: '11'}}, fields: {name: {id: '100'}, rich: {id: '101'}, proof: {id: '102',refForm:'600'}, 'proof-name':{id:'104',formId:'600',pageId:'0',paramType:'input'}, 'person-name': {id: '103'}}}};
  fs.writeFileSync(path.join(projectRun, 'project-state.json'), JSON.stringify(state)); fs.writeFileSync(path.join(f.root, 'business.json'), JSON.stringify(plan));
  delete f.input.rowsByPage; Object.assign(f.input, {projectRun: 'project', projectPlan: 'business.json', rowsByPageKey: {basic: [{name: '虚构项目', rich: {$upload: 'rich'}, proof: [{'proof-name': '子表语义测试'}]}], people: [{'person-name': '测试甲'}, {'person-name': '测试乙'}]}});
  fs.writeFileSync(f.inputFile, JSON.stringify(f.input));
  await T.execute({mode: 'preview', inputFile: f.inputFile, out: path.join(f.root, 'preview.json')}, f.deps);
  const p = JSON.parse(fs.readFileSync(path.join(f.root, 'preview.json'))).payload;
  assert.equal(p.formPages[0].pageFieldAnswers[0].fields[2].subFieldAnswers[0].fields[0].answerItems[0].answer, '子表语义测试');
  const oldHash=T.loadInput(f.inputFile).jobHash;
  state.error='historical diagnostic';state.updatedAt='later';fs.writeFileSync(path.join(projectRun,'project-state.json'),JSON.stringify(state));
  assert.equal(T.loadInput(f.inputFile).jobHash,oldHash);
  await T.execute({mode:'apply',inputFile:f.inputFile,runDir:f.runDir,submit:true},f.deps);
  state.error='refreshed diagnostic';fs.writeFileSync(path.join(projectRun,'project-state.json'),JSON.stringify(state));
  assert.equal((await T.execute({mode:'verify',inputFile:f.inputFile,runDir:f.runDir,out:path.join(f.root,'stable-verify.json')},f.deps)).verified,true);
  const original=f.deps.request;f.deps.request=async(...args)=>{const r=await original(...args);if(args[2]==='/mms/form/pageWithAnswer')r.data[0].pageFieldAnswers[0].fields[0].id='999';return r;};
  await assert.rejects(T.execute({mode:'preview',inputFile:f.inputFile,out:path.join(f.root,'changed.json')},f.deps),/子表列与创建映射/);
  state.runtime.fields['proof-name'].id='999';fs.writeFileSync(path.join(projectRun,'project-state.json'),JSON.stringify(state));assert.notEqual(T.loadInput(f.inputFile).jobHash,oldHash);
  plan.pages[0].name = 'changed'; fs.writeFileSync(path.join(f.root, 'business.json'), JSON.stringify(plan));
  assert.throws(() => T.loadInput(f.inputFile), /已变化/);
});
test('MMS bundle stays synchronized without depending on root at runtime', {skip: !fs.existsSync(path.join(__dirname, '../../mms-cli.cjs'))}, () => {
  require('../scripts/sync-mms.cjs').sync(true);
});
test('copied standalone scripts load login and answer modules without repository files', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'declare-standalone-'));
  t.after(() => {assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)); fs.rmSync(root, {recursive: true, force: true});});
  fs.cpSync(path.join(__dirname, '../scripts'), path.join(root, 'scripts'), {recursive: true});
  const {spawnSync} = require('node:child_process');
  const result = spawnSync(process.execPath, [path.join(root, 'scripts/declare.cjs'), 'mms', 'help'], {encoding: 'utf8', windowsHide: true});
  assert.equal(result.status, 0, result.stderr); assert.match(result.stdout, /MMS/);
  const answerModule = spawnSync(process.execPath, ['-e', 'require(process.argv[1])', path.join(root, 'scripts/mms/test-record.cjs')], {encoding: 'utf8', windowsHide: true});
  assert.equal(answerModule.status, 0, answerModule.stderr);
});
