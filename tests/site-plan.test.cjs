'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {compilePlan}=require('../packages/domain/site/plan.cjs');
const {digest}=require('../packages/domain/site/snapshot.cjs');
const {sha256}=require('../packages/domain/site/files.cjs');
const {restoreFields}=require('../packages/domain/site/changes.cjs');
const {main}=require('../site-cli.cjs');
function snapshot(){
  const s={schemaVersion:'site-inspect/v1',status:'verified',complete:true,checkedAt:'2026-10-25T00:00:00Z',target:{shId:'10',siteId:'20'},identity:{shId:'10',branchId:'0',adminId:'9007199254740993'},site:{id:20,shId:10},publicSettings:{global:{themeColor:'#123456',moduleStyle:'{}'},head:null,foot:null,navigation:[{categorySn:11,children:[]}]},modules:[{id:'30',parentId:'0',shId:10,siteId:20,showType:0,settings:{title:'parent'},online:true},{id:'31',parentId:'30',shId:10,siteId:20,showType:3,settings:{title:'news',categorySn:'100',moduleHeight:300},online:true},{id:'32',parentId:'0',shId:10,siteId:20,showType:19,settings:{customerContent:'<p>old</p>'},online:true}],categories:[{id:'5',shId:10,categorySn:'100'}],slides:{scope:'association',rows:[],total:0,complete:true},content:[],coverage:{modules:true,categories:true,slides:true,content:'not-requested'}};
  s.snapshotDigest=digest(s);return s;
}
function plan(s=snapshot()){return {schemaVersion:'site-plan/v1',target:s.target,identity:{branchId:s.identity.branchId,adminId:s.identity.adminId},baseSnapshotDigest:s.snapshotDigest,modules:[{key:'news',operation:'create',showType:3,settings:{title:'new',categorySn:'100'}}]};}
function dir(t){const p=fs.mkdtempSync(path.join(os.tmpdir(),'site-plan-'));t.after(()=>fs.rmSync(p,{recursive:true,force:true}));return p;}
function file(root,name,text){fs.writeFileSync(path.join(root,name),text);return {path:name,sha256:sha256(Buffer.from(text))};}
test('plan is deterministic and separate from executable run, no date or machine path enters binding',()=>{
  const s=snapshot(),p=plan(s),a=compilePlan(p,s),b=compilePlan(p,s);
  assert.deepEqual(a,b);assert.equal(a.ready,true);assert.equal(a.executionAvailable,false);assert.equal(a.authorization,'not-evaluated');assert.equal(a.runtimeFormat,'site-run/v2');
  assert.equal(a.steps[0].request.params.shId,'10');assert.equal(a.identity.adminId,'9007199254740993');assert.match(a.planHash,/^[a-f0-9]{64}$/);
});
test('incomplete, tampered, mismatched identity and stale digest are rejected',()=>{
  const s=snapshot();assert.throws(()=>compilePlan(plan(s),{...s,complete:false}));
  const changed=structuredClone(s);changed.modules[0].settings.title='external';assert.throws(()=>compilePlan(plan(s),changed),{code:'SNAPSHOT_CHANGED'});
  const p=plan(s);p.identity.adminId='9';assert.throws(()=>compilePlan(p,s),{code:'SCOPE_MISMATCH'});
  assert.throws(()=>compilePlan({...plan(s),baseSnapshotDigest:'a'.repeat(64)},s),{code:'SNAPSHOT_CHANGED'});
});
test('schema rejects placeholders, unknown operations, sort requests and duplicate ids',()=>{
  const s=snapshot();assert.throws(()=>compilePlan({...plan(s),target:{shId:'<选择协会>',siteId:'20'}},s));
  assert.throws(()=>compilePlan({...plan(s),sortOrder:[1]},s));
  const p=plan(s);p.modules=[{key:'a',operation:'retain',id:'31'},{key:'b',operation:'delete',id:'31'}];assert.throws(()=>compilePlan(p,s),{code:'SCOPE_MISMATCH'});
});
test('creates are ordered after container even if child listed first, frontend menu does not define whitelist',()=>{
  const s=snapshot(),p=plan(s);p.modules=[{key:'child',operation:'create',showType:19,parentKey:'box',settings:{customerContent:'<p>text</p>'}},{key:'box',operation:'create',showType:0,settings:{title:'box'}}];
  const r=compilePlan(p,s);assert.deepEqual(r.steps.map(s=>s.key),['module:box','finalize:box','module:child']);assert.deepEqual(r.steps[2].request.params.parentId,{moduleKey:'box'});assert.ok(r.steps[2].dependsOn.includes('finalize:box'));
  p.modules[0].showType=6;delete p.modules[0].settings.customerContent;const other=compilePlan(p,s);assert.equal(other.ready,false);assert.equal(other.blockers[0].code,'MODULE_ADAPTER_UNAVAILABLE');
});
test('cycles, missing parents, changed parent and deleting a parent with retained child fail',()=>{
  const s=snapshot(),p=plan(s);p.modules=[{key:'a',operation:'create',showType:0,parentKey:'b'},{key:'b',operation:'create',showType:0,parentKey:'a'}];assert.throws(()=>compilePlan(p,s),{code:'DEPENDENCY_CYCLE'});
  p.modules=[{key:'a',operation:'create',showType:3,parentKey:'absent',settings:{categorySn:'100'}}];assert.throws(()=>compilePlan(p,s),{code:'DEPENDENCY_MISSING'});
  p.modules=[{key:'a',operation:'update',id:'31',parentKey:null}];assert.throws(()=>compilePlan(p,s),{code:'CONTRACT_UNRESOLVED'});
  p.modules=[{key:'box',operation:'delete',id:'30'}];assert.throws(()=>compilePlan(p,s),{code:'DEPENDENCY_CONFLICT'});
});
test('deleting container requires all children, verifies child at actual parent',()=>{
  const s=snapshot(),p=plan(s);p.modules=[{key:'box',operation:'delete',id:'30'},{key:'child',operation:'delete',id:'31'}];const r=compilePlan(p,s);
  assert.deepEqual(r.steps.map(s=>s.moduleKey),['child','box']);assert.equal(r.steps[0].verification.parent,'30');assert.equal(r.steps[1].verification.parent,'0');
});
test('same status is no-op; changed status is conditional intent, never unconditional replay',()=>{
  const s=snapshot(),p=plan(s);p.modules=[{key:'news',operation:'status',id:'31',online:true}];assert.equal(compilePlan(p,s).steps.length,0);
  p.modules[0].online=false;const step=compilePlan(p,s).steps[0];assert.equal(step.request,null);assert.equal(step.operation,'ensure-status');assert.equal(step.desiredOnline,false);
});
test('list and container updates preserve unrelated settings',()=>{
  const s=snapshot(),p=plan(s);p.modules=[{key:'news',operation:'update',id:'31',settings:{title:'changed'}}];const r=compilePlan(p,s);
  assert.equal(r.ready,true);assert.equal(r.steps[0].request.params.settings.moduleHeight,300);assert.equal(r.steps[0].changes.length,1);assert.equal(r.steps[0].changes[0].field,'title');
  p.modules[0].online=false;const state=compilePlan(p,s).steps[1];assert.deepEqual(state.precondition,{kind:'verified-step-readback',stepKey:'module:news'});
  p.modules=[{key:'box',operation:'update',id:'30',settings:{title:'changed'}}];assert.equal(compilePlan(p,s).ready,true);
});

test('native list updates preserve numeric category no-op and long string IDs without lossy coercion',()=>{
  for(const type of [3,4,5])for(const category of [100,'9007199254740993']){
    const s=snapshot();s.modules[1].showType=type;s.modules[1].settings.categorySn=category;s.categories[0].categorySn=String(category);s.modules[1].settings.slidesPerView='3';s.snapshotDigest=digest(s);
    const p=plan(s);p.modules=[{key:'native',operation:'update',id:'31',settings:{categorySn:String(category)}}];assert.equal(compilePlan(p,s).steps.length,0);
    p.modules[0].settings.title='changed';const result=compilePlan(p,s);assert.equal(result.ready,true);assert.equal(result.steps[0].request.params.settings.categorySn,category);assert.equal(result.steps[0].request.params.settings.slidesPerView,'3');assert.equal(result.steps[0].request.params.parentId,'30');
  }
});

test('native category switches require current association membership and content files remain rich-only',()=>{
  const s=snapshot();s.categories.push({id:'6',shId:10,categorySn:'101'});s.snapshotDigest=digest(s);const p=plan(s);p.modules=[{key:'news',operation:'update',id:'31',settings:{categorySn:'101'}}];
  assert.equal(compilePlan(p,s).steps[0].request.params.settings.categorySn,'101');
  p.modules[0].settings.categorySn='999';assert.throws(()=>compilePlan(p,s),{code:'SCOPE_MISMATCH'});
  p.modules[0].settings.categorySn=9007199254740992;assert.throws(()=>compilePlan(p,s),{code:'INVALID_INPUT'});
  p.modules[0].settings={};p.modules[0].contentFile={path:'native.html',sha256:'a'.repeat(64)};assert.throws(()=>compilePlan(p,s),{code:'INVALID_INPUT'});
});

test('native create explicitly plans visible temporary title and finalization before requested status',()=>{
  for(const type of [3,4,5]){
    const s=snapshot(),p=plan(s);p.modules=[{key:'fresh',operation:'create',showType:type,settings:{title:'',categorySn:'100'},online:false}];
    const r=compilePlan(p,s);assert.deepEqual(r.steps.map(s=>s.operation),['create','finalize-create','ensure-status']);assert.equal(r.steps[1].desiredTitle,'');assert.deepEqual(r.steps[1].dependsOn,['module:fresh']);assert.ok(r.steps[2].dependsOn.includes('finalize:fresh'));assert.ok(r.warnings.some(w=>w.code==='TEMPORARY_TITLE'));
    delete p.modules[0].settings.title;assert.throws(()=>compilePlan(p,s),{code:'INVALID_INPUT'});
  }
});

test('child waits for all new container steps and nested dependencies remain acyclic',()=>{
  const s=snapshot(),p=plan(s);p.modules=[{key:'leaf',operation:'create',showType:19,parentKey:'inner',settings:{customerContent:'text'}},{key:'inner',operation:'create',showType:0,parentKey:'outer',settings:{title:'inner'},online:false},{key:'outer',operation:'create',showType:0,settings:{title:'outer'},online:false}];
  const r=compilePlan(p,s);assert.equal(r.ready,true);const keys=r.steps.map(x=>x.key);assert(keys.indexOf('status:outer')<keys.indexOf('module:inner'));assert(keys.indexOf('status:inner')<keys.indexOf('module:leaf'));
  assert.deepEqual(r.steps.find(x=>x.key==='module:inner').request.params.parentId,{moduleKey:'outer'});
});

test('container preserves explicit width intent, needs no category and rejects unverified field encodings',()=>{
  const s=snapshot(),p=plan(s);p.modules=[{key:'box',operation:'create',showType:0,settings:{title:'',widthType:1,moduleWidth:'80%',moduleBgColor:'#123456'}}];
  const r=compilePlan(p,s);assert.equal(r.ready,true);assert.equal(r.steps[0].request.params.settings.moduleWidth,'80%');assert.equal(Object.hasOwn(r.steps[0].request.params.settings,'categorySn'),false);
  for(const [k,v]of [['widthType','2'],['moduleWidth',100],['moduleBgColor',null]]){const invalid=structuredClone(p);invalid.modules[0].settings[k]=v;assert.throws(()=>compilePlan(invalid,s),{code:'INVALID_INPUT'});}
});
test('public partial intent never becomes a guessed request; moduleStyle object is encoded',()=>{
  const s=snapshot(),p=plan(s);p.modules=[];p.publicSettings={global:{themeColor:'#654321',moduleStyle:{verticalSpacing:24}},navigation:[{categorySn:11,children:[]}]};
  const r=compilePlan(p,s);assert.equal(r.ready,false);const step=r.steps[0];assert.equal(step.request,null);assert.equal(step.patch.moduleStyle,'{"verticalSpacing":24}');assert.equal(step.changes.length,2);
  p.publicSettings={head:{siteId:42}};assert.throws(()=>compilePlan(p,s));
});
test('rich text updates merge complete settings without claiming server partial merge',()=>{
  const s=snapshot();s.modules[2].settings={customerContent:'old',moduleWidth:100,moduleHeight:0,linkUrl:'',extra:{keep:true}};s.snapshotDigest=digest(s);
  const p=plan(s);p.modules=[{key:'rich',operation:'update',id:'32',settings:{customerContent:'new'}}];
  const r=compilePlan(p,s);assert.equal(r.ready,true);assert.deepEqual(r.steps[0].request.params.settings,{...s.modules[2].settings,customerContent:'new'});assert.equal(r.steps[0].changes.length,1);
  assert.ok(r.warnings.some(w=>w.code==='FULL_SETTINGS_UPDATE'));assert.equal(r.steps[0].request.params.parentId,'0');
  assert.ok(r.compilerBinding.files['contracts/protocols/site-module-save.v1.json']);
});
function publicFixture(){const s=snapshot();Object.assign(s.publicSettings,JSON.parse(fs.readFileSync(path.join(__dirname,'../test-fixtures/site/public-settings.json'),'utf8')));s.snapshotDigest=digest(s);return s;}
test('public plan normalizes only witnessed numeric strings and encodes moduleStyle once',()=>{
  const s=publicFixture(),p=plan(s);p.modules=[];p.publicSettings={global:{appletCodeSwitch:'2',moduleStyle:{verticalSpacing:28}},head:{navFontSize:'18',navSingleWidth:'160'}};
  const r=compilePlan(p,s);assert.equal(r.ready,true);assert.equal(r.steps[0].request.params.appletCodeSwitch,2);assert.equal(r.steps[0].request.params.moduleStyle,'{"verticalSpacing":28}');assert.equal(r.steps[1].request.params.navFontSize,18);
  p.publicSettings={global:{appletCodeSwitch:'0'},head:{navFontSize:'16'}};assert.equal(compilePlan(p,s).steps.length,0);
});
test('unsupported public fields, missing old fields, unobserved encodings and new configs stay blocked',()=>{
  for(const patch of [{global:{unknownField:false}},{head:{slogan:'hello'}},{foot:{customerContent:'new'}},{global:{flipSpeed:'6'}},{head:{showWeather:'false'}},{head:{logo:null}}]){
    const s=publicFixture(),p=plan(s);p.modules=[];p.publicSettings=patch;const r=compilePlan(p,s);assert.equal(r.ready,false);assert.equal(r.steps[0].request,null);
  }
  for(const value of [null,{}]){const s=publicFixture();s.publicSettings.global=value;s.snapshotDigest=digest(s);const p=plan(s);p.modules=[];p.publicSettings={global:{flipSpeed:6}};assert.equal(compilePlan(p,s).ready,false);}
});

test('footer encodes witnessed fields only, preserves resource strings and recognizes no-op',()=>{
  const s=publicFixture(),p=plan(s);p.modules=[];p.publicSettings={foot:{bgColor:'#234567'}};
  const r=compilePlan(p,s);assert.equal(r.ready,true);assert.equal(r.steps[0].request.path,'/infoApp/web/updateFootSetting');assert.equal(r.steps[0].request.method,'json');
  assert.equal(r.steps[0].request.params.showTechnicalSupport,'1');assert.equal(r.steps[0].request.params.showSuggest,false);assert.equal(r.steps[0].request.params.recordNo,'test-record');assert.equal(Object.hasOwn(r.steps[0].request.params,'id'),false);
  p.publicSettings={foot:{bgColor:s.publicSettings.foot.bgColor}};assert.equal(compilePlan(p,s).steps.length,0);
});

test('footer custom HTML transfer, missing configs and unwitnessed encodings stay blocked',()=>{
  for(const patch of [{botType:5},{customerContent:'<p>new</p>'},{showTechnicalSupport:1},{showSuggest:0},{botType:'3'},{mobile:null},{unknown:true}]){
    const s=publicFixture(),p=plan(s);p.modules=[];p.publicSettings={foot:patch};assert.equal(compilePlan(p,s).ready,false);
  }
  const missing=structuredClone(publicFixture().publicSettings.foot);delete missing.qrCode;
  for(const value of [null,{},missing]){
    const s=publicFixture();s.publicSettings.foot=value;s.snapshotDigest=digest(s);const p=plan(s);p.modules=[];p.publicSettings={foot:{bgColor:'#234567'}};assert.equal(compilePlan(p,s).ready,false);
  }
  const s=publicFixture();s.publicSettings.foot.botType=5;s.snapshotDigest=digest(s);const p=plan(s);p.modules=[];p.publicSettings={foot:{bgColor:'#234567'}};assert.equal(compilePlan(p,s).ready,false);
});
test('content file and CSS are hash-bound, original input stays unchanged, changed file rejects',t=>{
  const root=dir(t),s=snapshot(),p=plan(s),html=file(root,'hero.html','<section class="demo">hello</section>'),css=file(root,'home.css','.demo{animation:demo-a 3s infinite}@keyframes demo-a{to{opacity:.5}}');
  p.modules=[{key:'hero',operation:'create',showType:19,contentFile:html}];p.styles=[{key:'theme',providerKey:'hero',file:css,affects:['hero'],scope:'module'}];
  const before=JSON.stringify(p),r=compilePlan(p,s,{baseDir:root});assert.equal(JSON.stringify(p),before);assert.equal(r.files.length,2);assert.match(r.steps[0].request.params.settings.customerContent,/<style data-site-style/);assert.ok(r.warnings.some(w=>w.code==='MOTION_REVIEW'));
  fs.writeFileSync(path.join(root,'hero.html'),'changed');assert.throws(()=>compilePlan(p,s,{baseDir:root}),{code:'SOURCE_CHANGED'});
});
test('local resource bindings generate executable upload prerequisites; unknown refs fail',t=>{
  const root=dir(t),s=snapshot(),p=plan(s),asset=file(root,'photo.svg','<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>'),html=file(root,'hero.html','<img src="{{asset:photo}}">');
  p.assets=[{key:'photo',file:asset}];p.modules=[{key:'hero',operation:'create',showType:19,contentFile:html}];const r=compilePlan(p,s,{baseDir:root});assert.equal(r.ready,true);assert.equal(r.steps[0].key,'asset:photo');assert.deepEqual(r.steps[1].dependsOn,['asset:photo']);
  p.assets=[];assert.throws(()=>compilePlan(p,s,{baseDir:root}),{code:'DEPENDENCY_MISSING'});
  p.modules=[{key:'hero',operation:'create',showType:19,settings:{customerContent:'<img src="{{asset:Photo}}">'}}];assert.throws(()=>compilePlan(p,s,{baseDir:root}),{code:'INVALID_INPUT'});
});
test('path traversal, absolute files, symlinks and style closing tag fail',t=>{
  const root=dir(t),s=snapshot(),p=plan(s),f=file(root,'hero.html','<p>ok</p>');p.modules=[{key:'hero',operation:'create',showType:19,contentFile:f}];
  for(const name of ['../hero.html','C:/outside.html','folder\\hero.html']){p.modules[0].contentFile={...f,path:name};assert.throws(()=>compilePlan(p,s,{baseDir:root}),{code:'INVALID_INPUT'});}
  p.modules[0].contentFile=f;p.styles=[{key:'bad',providerKey:'hero',file:file(root,'bad.css','</style><script>x</script>'),affects:['hero'],scope:'module'}];assert.throws(()=>compilePlan(p,s,{baseDir:root}),{code:'INVALID_INPUT'});
  const real=path.join(root,'real'),link=path.join(root,'linked');fs.mkdirSync(real);fs.writeFileSync(path.join(real,'hero.html'),'<p>ok</p>');fs.symlinkSync(real,link,process.platform==='win32'?'junction':'dir');
  delete p.styles;p.modules[0].contentFile={...f,path:'linked/hero.html'};assert.throws(()=>compilePlan(p,s,{baseDir:root}),{code:'INVALID_INPUT'});
});
test('offlined style providers and missing consumers fail; consumers wait for provider status',t=>{
  const root=dir(t),s=snapshot(),p=plan(s),f=file(root,'hero.html','<p>hi</p>'),css=file(root,'theme.css','.demo{color:red}');
  p.modules=[{key:'consumer',operation:'create',showType:3,settings:{title:'consumer',categorySn:'100'}},{key:'hero',operation:'update',id:'32',contentFile:f,online:false}];p.styles=[{key:'theme',providerKey:'hero',file:css,affects:['consumer'],scope:'home-module-container'}];
  assert.throws(()=>compilePlan(p,s,{baseDir:root}),{code:'DEPENDENCY_CONFLICT'});
  p.modules[1].online=true;s.modules[2].online=false;s.snapshotDigest=digest(s);p.baseSnapshotDigest=s.snapshotDigest;
  const r=compilePlan(p,s,{baseDir:root});assert.ok(r.steps.find(x=>x.key==='module:consumer').dependsOn.includes('status:hero'));
  p.styles[0].scope='site';assert.ok(compilePlan(p,s,{baseDir:root}).blockers.some(b=>b.code==='SITE_STYLE_SCOPE_UNAVAILABLE'));
  s.modules[1].online=false;s.snapshotDigest=digest(s);p.baseSnapshotDigest=s.snapshotDigest;
  p.modules[0]={key:'consumer',operation:'status',id:'31',online:true};
  assert.ok(compilePlan(p,s,{baseDir:root}).steps.find(x=>x.key==='status:consumer').dependsOn.includes('status:hero'));
});
test('three-way restore distinguishes absent from null and compares arrays atomically',()=>{
  assert.equal(restoreFields({}, {x:null}, {x:null})[0].decision,'restore');
  assert.equal(restoreFields({x:1}, {}, {})[0].decision,'restore');
  assert.equal(restoreFields({x:1}, {}, {x:2})[0].decision,'conflict');
  assert.equal(restoreFields({x:1},{x:2},{x:1})[0].decision,'skip');
  assert.equal(restoreFields({x:1},{x:2},{x:3})[0].decision,'conflict');
  assert.equal(restoreFields({nav:[1,2]},{nav:[2,1]},{nav:[1,3]})[0].decision,'conflict');
});
test('CLI plan is offline, preserves output exclusivity and rejects submit',async t=>{
  const root=dir(t),s=snapshot(),p=plan(s),src=path.join(root,'plan.json'),snap=path.join(root,'snapshot.json'),out=path.join(root,'report.json');fs.writeFileSync(src,JSON.stringify(p));fs.writeFileSync(snap,JSON.stringify(s));
  const r=await main(['plan','--input',src,'--snapshot',snap,'--out',out],{load:()=>{throw Error('no login');},fetcher:()=>{throw Error('no network');}});
  assert.equal(r.status,'planned');assert.equal(r.executionAvailable,false);
  await assert.rejects(main(['plan','--input',src,'--snapshot',snap,'--out',out]));await assert.rejects(main(['plan','--submit']),{code:'INVALID_INPUT'});
});

test('explicit initialization uses witnessed defaults and refuses existing or ambiguous configuration',()=>{
  const s=snapshot();s.publicSettings.global=null;s.snapshotDigest=digest(s);const p=plan(s);p.modules=[];p.initializePublicSettings=['global','head','foot'];
  const r=compilePlan(p,s);assert.equal(r.ready,true);assert.equal(r.steps.length,3);assert.equal(r.consistency.mode,'site');
  assert.equal(r.steps[0].request.params.flipSpeed,2);assert.equal(r.steps[1].request.params.navSingleWidth,'');assert.equal(r.steps[2].request.params.showContact,true);assert.equal(r.warnings.filter(w=>w.code==='PUBLIC_INITIALIZATION_PERSISTENT').length,3);
  p.publicSettings={global:{themeColor:'#123456'}};assert.equal(compilePlan(p,s).steps[0].request.params.themeColor,'#123456');
  for(const value of [{},publicFixture().publicSettings.global]){const bad=structuredClone(s);bad.publicSettings.global=value;bad.snapshotDigest=digest(bad);p.baseSnapshotDigest=bad.snapshotDigest;assert.equal(compilePlan(p,bad).ready,false);}
});
test('allowCopy and missing navigation width preserve other known fields; unknown propaganda remains blocked',()=>{
  const s=publicFixture();delete s.publicSettings.head.navSingleWidth;s.snapshotDigest=digest(s);const p=plan(s);p.modules=[];p.publicSettings={global:{allowCopy:false},head:{headHeight:201}};
  const r=compilePlan(p,s);assert.equal(r.ready,true);assert.equal(r.steps[0].request.params.allowCopy,false);assert.equal(r.steps[1].request.params.navSingleWidth,'');
  for(const value of [null,false,'auto']){p.publicSettings={head:{navSingleWidth:value}};assert.equal(compilePlan(p,s).ready,false);}
  p.publicSettings={head:{slogan:'not returned'}};assert.equal(compilePlan(p,s).ready,false);
});
