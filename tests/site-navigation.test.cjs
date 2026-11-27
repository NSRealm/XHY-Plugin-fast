'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const nav=require('../packages/domain/site/navigation.cjs'),runner=require('../packages/domain/site/run.cjs'),{compilePlan}=require('../packages/domain/site/plan.cjs'),{digest}=require('../packages/domain/site/snapshot.cjs');
function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'site-nav-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const categories=[{id:'1',categorySn:'100',categoryName:'A',parentSn:'0'},{id:'2',categorySn:'101',categoryName:'A child',parentSn:'100'},{id:'3',categorySn:'200',categoryName:'B',parentSn:'0'},{id:'4',categorySn:'300',categoryName:'New',parentSn:'0'}];
 const templates=new Map(categories.map(c=>[c.categorySn,{...c,readonlySetting:'preserved'}]));
 const render=nodes=>nodes.map(n=>({...structuredClone(templates.get(String(n.categorySn))),children:render(n.children||[])}));
 const old=[{categorySn:'100',children:[{categorySn:'101',children:[]}]},{categorySn:'200',children:[]}],desired=[old[1],old[0]];
 const s={schemaVersion:'site-inspect/v1',status:'verified',complete:true,checkedAt:'2026-10-25',target:{shId:'10',siteId:'20'},identity:{shId:'10',branchId:'0',adminId:'11'},site:{id:'20',shId:'10'},publicSettings:{global:null,head:{id:7,navBars:JSON.stringify(nav.wire(old)),logo:'same',updateTime:'before'},foot:null,navigation:render(old)},modules:[],categories,slides:{rows:[],complete:true},content:[],coverage:{modules:true,categories:true,slides:true,content:'not-requested'}};s.snapshotDigest=digest(s);
 const base=structuredClone(s),input={schemaVersion:'site-plan/v1',target:s.target,identity:{branchId:'0',adminId:'11'},baseSnapshotDigest:s.snapshotDigest,modules:[],publicSettings:{navigation:desired}};let calls=0;
 const deps={resourceRoot:path.join(root,'locks'),load:()=>({...s.identity,token:'test-token',zToken:'test-z',version:'test'}),inspect:async()=>{s.snapshotDigest=digest(s);return structuredClone(s);},send:async req=>{assert.ok(req.url.endsWith('/saveNavBars'));assert.equal(req.init.headers['Content-Type'],'application/x-www-form-urlencoded');const p=Object.fromEntries(new URLSearchParams(req.init.body)),tree=JSON.parse(p.navBars);calls++;s.publicSettings.navigation=render(tree);s.publicSettings.head.navBars=JSON.stringify(tree,null,2);s.publicSettings.head.updateTime='after';return {errno:0};}};
 const dir=path.join(root,'run');return {root,s,base,input,deps,dir,old,desired,render,get calls(){return calls;},prepare:()=>runner.preview(input,base,dir)};
}
test('navigation plan uses FORM JSON tree, ignores decoration for no-op, preserves long IDs',t=>{
 const c=fixture(t),p=compilePlan(c.input,c.base);assert.equal(p.ready,true);assert.equal(p.steps[0].request.method,'form');assert.deepEqual(JSON.parse(p.steps[0].request.params.navBars),nav.wire(c.desired));
 c.input.publicSettings.navigation=c.old;assert.equal(compilePlan(c.input,c.base).steps.length,0);
 assert.equal(nav.wire(nav.tree([{categorySn:'9007199254740993'}]))[0].categorySn,'9007199254740993');
});
test('duplicate, unknown and moved nodes fail before requests; metadata is not writable',t=>{
 const c=fixture(t);for(const tree of [[{categorySn:'100'},{categorySn:100}],[{categorySn:'999'}],[{categorySn:'101'}],[{categorySn:'100',categoryName:'rename'}]]){c.input.publicSettings.navigation=tree;assert.throws(()=>compilePlan(c.input,c.base));}assert.equal(c.calls,0);
});
test('navigation requires existing head storage and rejects malformed, deep or excessive input',t=>{
 const c=fixture(t);c.base.publicSettings.head=null;c.base.snapshotDigest=digest(c.base);c.input.baseSnapshotDigest=c.base.snapshotDigest;assert.equal(compilePlan(c.input,c.base).ready,false);
 assert.throws(()=>nav.tree([{categorySn:'1',children:null}]));let tree=[];for(let i=1;i<25;i++)tree=[{categorySn:String(i),children:tree}];assert.throws(()=>nav.tree(tree));assert.throws(()=>nav.tree(Array.from({length:2001},(_,i)=>({categorySn:String(i+1)}))));
});
test('reorder reads back both navigation representations and repeated resume sends nothing',async t=>{
 const c=fixture(t);c.prepare();assert.equal((await runner.operate(c.dir,'apply',c.deps)).status,'completed');assert.equal(c.calls,1);assert.deepEqual(nav.tree(c.s.publicSettings.navigation),c.desired);
 await runner.operate(c.dir,'resume',c.deps);assert.equal(c.calls,1);assert.equal(c.s.publicSettings.head.logo,'same');
});
test('lost response reconciles without another save, unchanged server stays unknown',async t=>{
 const c=fixture(t);c.prepare();await runner.operate(c.dir,'apply',{...c.deps,afterResponse:()=>{throw Error('lost');}});assert.equal((await runner.operate(c.dir,'reconcile',c.deps)).status,'completed');assert.equal(c.calls,1);
 const d=fixture(t);d.prepare();await runner.operate(d.dir,'apply',{...d.deps,beforeSend:()=>{throw Error('crash');}});assert.equal((await runner.operate(d.dir,'resume',d.deps)).status,'unknown');assert.equal(d.calls,0);
});
test('head mismatch, existing navigation metadata drift and non-target edits remain conflicts',async t=>{
 for(const mutate of [s=>{s.publicSettings.head.navBars='[]';},s=>{s.publicSettings.navigation[0].categoryName='external';},s=>{s.publicSettings.head.logo='changed';}]){
  const c=fixture(t);c.prepare();assert.equal((await runner.operate(c.dir,'apply',{...c.deps,afterResponse:()=>mutate(c.s)})).status,'conflict');assert.equal(c.calls,1);
 }
});
test('adding inspected categories verifies their identity, name and parent; missing nodes never pass',async t=>{
 const c=fixture(t);c.input.publicSettings.navigation=[{categorySn:'300',children:[]}];c.prepare();assert.equal((await runner.operate(c.dir,'apply',c.deps)).status,'completed');assert.equal(c.calls,1);
 const d=fixture(t);d.input.publicSettings.navigation=[{categorySn:'300',children:[]}];d.prepare();assert.equal((await runner.operate(d.dir,'apply',{...d.deps,afterResponse:()=>{d.s.publicSettings.navigation[0].id='999';}})).status,'conflict');
 const e=fixture(t);e.prepare();assert.equal((await runner.operate(e.dir,'apply',{...e.deps,afterResponse:()=>{e.s.publicSettings.navigation.pop();}})).status,'conflict');
});
test('restoring order uses a fresh plan, canonicalizes head JSON only and preserves raw evidence',async t=>{
 const c=fixture(t);c.prepare();await runner.operate(c.dir,'apply',c.deps);c.s.snapshotDigest=digest(c.s);const p={...c.input,baseSnapshotDigest:c.s.snapshotDigest,publicSettings:{navigation:c.old}},dir=path.join(c.root,'restore');runner.preview(p,c.s,dir);await runner.operate(dir,'apply',c.deps);
 assert.deepEqual(runner.world(c.s),runner.world(c.base));assert.notEqual(c.s.publicSettings.head.navBars,c.base.publicSettings.head.navBars);assert.equal(nav.headValue('not-json'),'not-json');
});
