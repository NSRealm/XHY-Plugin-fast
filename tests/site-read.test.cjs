'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {inspect,paginate}=require('../packages/domain/site/inspect.cjs');
const {read}=require('../packages/domain/site/adapter.cjs');
const {capabilities}=require('../packages/domain/site/catalog.cjs');
const {inspectAsset}=require('../packages/domain/site/assets.cjs');
const {main}=require('../site-cli.cjs');
const input={target:{shId:'10',siteId:'20'},identity:{branchId:'0',adminId:'9007199254740993'},options:{contentCategories:['100'],pageSize:1}};
const session={...input.identity,shId:'10',version:'test',token:'secret-token',zToken:'secret-z'};
function fixture(overrides={}) {
  const calls=[];
  return {calls,load:()=>session,read:async(s,action,p)=>{
    calls.push({action,p});if(overrides[action])return overrides[action](p);
    switch(action){
      case 'sites':return [{id:20,shId:10}];
      case 'global':case 'head':case 'foot':return null;
      case 'navigation':return [];
      case 'modules':return p.parentId==='0'?[{id:'9007199254740995',shId:10,siteId:20,parentId:0,showType:0,settings:{}}]:[{id:'9007199254740996',shId:10,siteId:20,parentId:p.parentId,showType:3,settings:{}}];
      case 'categories':return [{id:1,shId:10,categorySn:100,parentSn:0,categoryName:'同名'}];
      case 'children':return p.parentSn==='100'?[{id:2,shId:10,categorySn:101,parentSn:100,categoryName:'同名'}]:[];
      case 'slides':return {count:2,list:[{id:p.page,shId:10}]};
      case 'articles':return {count:1,list:[{id:'9007199254740997',title:'测试',thumbImg:'https://example.invalid/photo.png',publishStatus:1}]};
      default:throw Error('unexpected action');
    }
  }};
}
test('site inspection preserves IDs, recursively queries actual parents and pages association slides',async()=>{
  const deps=fixture(),r=await inspect(input,deps);
  assert.equal(r.complete,true);assert.equal(r.modules[1].parentId,'9007199254740995');
  assert.equal(r.identity.adminId,input.identity.adminId);assert.deepEqual(r.categories[1].path,['同名','同名']);
  assert.equal(r.slides.rows.length,2);assert.equal(r.content[0].quality.withCover,1);assert.equal(r.content[0].quality.imageLoadVerified,false);
  assert.ok(deps.calls.filter(c=>c.action==='slides').every(c=>!('siteId' in c.p)));
  assert.equal(r.coverage.content,'selected-categories-complete');
});
test('wrong identity and site stop before further calls',async()=>{
  const d=fixture();d.load=()=>({...session,shId:'11'});await assert.rejects(inspect(input,d),{code:'SCOPE_MISMATCH'});assert.equal(d.calls.length,0);
  const s=fixture({sites:()=>[{id:30,shId:10}]});await assert.rejects(inspect(input,s),{code:'SCOPE_MISMATCH'});assert.equal(s.calls.length,1);
});
test('ambiguous identity loader errors propagate without choosing active identity',async()=>{
  let queries=0;await assert.rejects(inspect(input,{load:()=>{throw Error('multiple identities');},read:()=>{queries++;}}),/multiple identities/);assert.equal(queries,0);
});
test('reject foreign module, wrong parent, repeated module and category cycles',async()=>{
  for(const patch of [{shId:11},{parentId:99}])await assert.rejects(inspect(input,fixture({modules:()=>[{id:3,showType:3,...patch}]})),{code:'SCOPE_MISMATCH'});
  await assert.rejects(inspect(input,fixture({modules:()=>[{id:3,showType:0}]})),{code:'CONTRACT_DRIFT'});
  await assert.rejects(inspect(input,fixture({children:()=>[{id:4,categorySn:100}]})),{code:'CONTRACT_DRIFT'});
});
test('budgets return partial, do not equate omitted content with no data',async()=>{
  const r=await inspect({...input,options:{maxModules:1,maxPages:1,pageSize:1}},fixture());
  assert.equal(r.status,'partial');assert.equal(r.coverage.modules,false);assert.equal(r.coverage.slides,false);assert.equal(r.coverage.content,'not-requested');
});
test('empty configured site remains a complete read; query failure never becomes an empty snapshot',async()=>{
  const d=fixture({modules:()=>[],categories:()=>[],slides:()=>({count:0,list:[]})});
  const r=await inspect({...input,options:{}},d);assert.equal(r.complete,true);assert.equal(r.modules.length,0);
  await assert.rejects(inspect(input,fixture({head:()=>{throw Error('offline');}})),/offline/);
});

test('scoped inspection omits unrelated category and slide reads while retaining explicit coverage',async()=>{
 const d=fixture(),r=await inspect({...input,options:{includeCategories:false,includeSlides:false}},d);
 assert.equal(r.complete,true);assert.equal(r.coverage.modules,true);assert.equal(r.coverage.categories,false);assert.equal(r.coverage.slides,false);
 assert.ok(!d.calls.some(c=>['categories','children','slides','articles'].includes(c.action)));
 await assert.rejects(inspect({...input,options:{includeCategories:false,contentCategories:['100']}},fixture()),{code:'INVALID_INPUT'});
});
test('pagination detects repeated IDs, changing count and premature empty page',async()=>{
  const o={maxPages:3,pageSize:1},t={shId:'10'};
  await assert.rejects(paginate(async()=>({count:2,list:[{id:1}]}),o,t),/重复ID/);
  await assert.rejects(paginate(async p=>({count:p+1,list:[{id:p}]}),o,t),/总数变化/);
  await assert.rejects(paginate(async()=>({count:1,list:[]}),o,t),/数量矛盾/);
});
test('read allowlist rejects writes and stray parameters before fetch',async()=>{
  const deps={fetcher:()=>{throw Error('must not fetch');}};
  await assert.rejects(read(session,'addModule',{},deps),{code:'CONTRACT_UNRESOLVED'});
  await assert.rejects(read(session,'slides',{shId:'10',siteId:'20'},deps),{code:'INVALID_INPUT'});
});
test('observed count/list children are traversed; truncated response stays partial',async()=>{
  const children=p=>({count:p.parentSn==='100'?1:0,list:p.parentSn==='100'?[{id:2,categorySn:101,parentSn:100}]:[]});
  const r=await inspect(input,fixture({children}));assert.equal(r.categories.length,2);assert.equal(r.complete,true);
  const p=await inspect(input,fixture({children:()=>({count:1,list:[]})}));assert.equal(p.coverage.categories,false);
});
test('missing data is accepted only for observed unset public settings',async()=>{
  const deps={fetcher:async()=>({ok:true,status:200,text:async()=>'{"errno":0,"errmsg":"成功"}'})};
  assert.equal(await read(session,'foot',{shId:'10',siteId:'20'},deps),null);
  await assert.rejects(read(session,'sites',{shId:'10'},deps),{code:'CONTRACT_DRIFT'});
});
test('transport parses lossless JSON, redacts secrets and classifies session failure',async()=>{
  const r=await read(session,'sites',{shId:'10'},{fetcher:async()=>({ok:true,status:200,text:async()=>' {"errno":0,"data":[{"id":9007199254740993,"token":"secret-token"}]} '})});
  assert.equal(r[0].id,'9007199254740993');assert.equal(r[0].token,'[REDACTED]');
  await assert.rejects(read(session,'sites',{shId:'10'},{fetcher:async()=>({status:401})}),{code:'AUTH_EXPIRED'});
  await assert.rejects(read(session,'sites',{shId:'10'},{fetcher:async()=>({ok:true,status:200,text:async()=>'<html>'})}),{code:'CONTRACT_DRIFT'});
});
test('catalog separates knowledge and executable capability and never mandates style2',()=>{
  const all=capabilities();assert.equal(all.modules.length,29);assert.equal(all.writeToolAvailable,true);
  assert.deepEqual(all.execution.createShowTypes,require('../contracts/protocols/site-module-create.v1.json').supportedShowTypes);
  assert.deepEqual(all.modules.filter(m=>m.operations.update).map(m=>m.showType).sort((a,b)=>a-b),[...require('../contracts/protocols/site-module-save.v1.json').supportedShowTypes].sort((a,b)=>a-b));
  assert.equal(capabilities(19).modules[0].implementation,'site-build-v2');assert.equal(capabilities(1).writeToolAvailable,false);assert.equal(capabilities(1).modules[0].implementation,'knowledge-only');
  assert.match(capabilities(27).modules[0].notes[0],/不强制/);assert.throws(()=>capabilities(13));
});
function temp(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'site-read-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;}
test('CLI reserves output exclusively before online reads, rejects unsupported write flags',async t=>{
  const dir=temp(t),src=path.join(dir,'input.json'),out=path.join(dir,'out.json');fs.writeFileSync(src,JSON.stringify(input));fs.writeFileSync(out,'keep');
  const d=fixture();await assert.rejects(main(['inspect','--input',src,'--out',out],d));assert.equal(d.calls.length,0);assert.equal(fs.readFileSync(out,'utf8'),'keep');
  await assert.rejects(main(['inspect','--submit']),{code:'INVALID_INPUT'});await assert.rejects(main(['apply']),{code:'INVALID_INPUT'});
});
test('failed CLI read saves explicit failed report, not server error containing secrets',async t=>{
  const dir=temp(t),src=path.join(dir,'input.json'),out=path.join(dir,'out.json');fs.writeFileSync(src,JSON.stringify(input));
  await assert.rejects(main(['inspect','--input',src,'--out',out],fixture({head:()=>{throw Error(session.token);}})));
  const data=fs.readFileSync(out,'utf8');assert.equal(JSON.parse(data).status,'failed');assert.ok(!data.includes(session.token));
});
test('asset metadata distinguishes SVG viewBox from pixel dimensions, does not upload or render',async t=>{
  const dir=temp(t),file=path.join(dir,'a.svg');fs.writeFileSync(file,'<svg viewBox="0 0 100 40" width="100%"><style>@keyframes a{}</style></svg>');
  const r=await inspectAsset({file,role:'generated-decoration'});assert.equal(r.width,null);assert.equal(r.aspectRatio,null);assert.deepEqual(r.viewBox,[0,0,100,40]);assert.equal(r.uploaded,false);assert.equal(r.renderVerified,false);
  await assert.rejects(inspectAsset({file,maxBytes:2}),{code:'INVALID_ASSET'});
});
test('asset detection uses bytes rather than extension and rejects malformed JPEG',async t=>{
  const dir=temp(t),file=path.join(dir,'photo.jpg');const b=Buffer.alloc(24);Buffer.from([137,80,78,71,13,10,26,10]).copy(b);b.write('IHDR',12);b.writeUInt32BE(200,16);b.writeUInt32BE(50,20);fs.writeFileSync(file,b);
  const r=await inspectAsset({file});assert.equal(r.format,'png');assert.equal(r.aspectRatio,4);assert.equal(r.decoded,false);
  fs.writeFileSync(file,Buffer.from([255,216,0,0]));await assert.rejects(inspectAsset({file}),{code:'INVALID_ASSET'});
});
test('remote asset reading has no credentials and respects stream budget',async()=>{
  let init;const fetcher=async(u,o)=>{init=o;return {ok:true,body:(async function*(){yield Buffer.alloc(10);})()};};
  await assert.rejects(inspectAsset({url:'https://example.invalid/a',maxBytes:2},{fetcher}),{code:'INVALID_ASSET'});
  assert.equal(init.redirect,'error');assert.equal(init.headers,undefined);
});
