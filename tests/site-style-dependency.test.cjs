'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http');
const {audit,configure}=require('../packages/domain/site/page-audit.cjs');
const {configureDependencies,captureDependency}=require('../packages/domain/site/style-dependency.cjs');
const {digest}=require('../packages/domain/site/snapshot.cjs');
const {sha256}=require('../packages/domain/site/files.cjs');
const target={shId:'10',siteId:'20'},identity={branchId:'0',adminId:'9007199254740993'};
function snapshot(domain){const s={schemaVersion:'site-inspect/v1',status:'verified',complete:true,target,identity:{shId:'10',...identity},site:{id:'20',shId:'10',domain},publicSettings:{},modules:[],categories:[],slides:{rows:[]},content:[],coverage:{modules:true,categories:true,slides:true}};s.snapshotDigest=digest(s);return s;}
function probe(extra={}){return {key:'shared',provider:'#provider',root:'#root',consumers:[{key:'consumer',selector:'#consumer',expect:'changed'},{key:'protected',selector:'#protected',expect:'unchanged'}],...extra};}
function input(url,probes){return {target,identity,pages:[{key:'home',kind:'home',url,expectedText:'Synthetic Association',checks:[],styleDependencies:probes}],options:{widths:[900],settleMs:50,timeoutMs:5000}};}
test('both distribution formats include every site runtime and site regression entry',()=>{
  const root=path.resolve(__dirname,'..');
  const source=new Set(JSON.parse(fs.readFileSync(path.join(root,'packaging/skill-files.json'))).files);
  const bundled=new Set(Object.keys(JSON.parse(fs.readFileSync(path.join(root,'distribution/files.json')))));
  const expected=[...fs.readdirSync(path.join(root,'packages/domain/site')).filter(f=>f.endsWith('.cjs')).map(f=>'packages/domain/site/'+f),...fs.readdirSync(path.join(root,'tests')).filter(f=>/^site-.*\.test\.cjs$/.test(f)).map(f=>'tests/'+f),'docs/协会官网W4动态取证与验证.md','docs/协会官网W4样式依赖验证.md','docs/协会官网W4-SVG取证与验证.md','docs/协会官网W4链接落地验证.md','docs/协会官网W4轮播取证与验证.md'];
  for(const file of expected){assert.ok(source.has(file),'source package missing '+file);assert.ok(bundled.has(file),'self-contained package missing '+file);}
});
test('dependency input bounds scopes, CSS property names and expanded page matrix',()=>{
  for(const p of [probe({maxElements:501}),probe({provider:''}),probe({consumers:[]}),probe({properties:['color;display:none']}),probe({properties:['color','color']}),probe({consumers:[{key:'c',selector:'#c',expect:'anything'}]})])assert.throws(()=>configureDependencies([p]),{code:'INVALID_INPUT'});
  assert.throws(()=>configureDependencies([probe(),probe()]),{code:'INVALID_INPUT'});
  const i=input('https://example.test/',[probe(),probe({key:'second'})]);i.options.widths=[900,390,1200];
  i.pages[0].motion=[{key:'a',selector:'#a'},{key:'b',selector:'#b'}];i.pages.push({...i.pages[0],key:'category'});
  assert.throws(()=>configure(i,snapshot('example.test')),{code:'INVALID_INPUT'});
});

test('Edge stylesheet dependency probes compare and restore isolated pages',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'site-style-dependency-'));let protectedReads=0;
  const css='#consumer{color:rgb(200,0,0)}#consumer::before{content:"Shared"}';
  const server=http.createServer((req,res)=>{
    if(req.url.startsWith('/admin/'))protectedReads++;
    if(req.url.startsWith('/imported.css')){res.setHeader('Content-Type','text/css');res.end('@import url("/external.css");');return;}
    if(req.url.startsWith('/external.css')){res.setHeader('Content-Type','text/css');res.end(css);return;}
    const leak=req.url.includes('leak')?'.outside,#protected{color:rgb(0,150,0)}':'';
    res.setHeader('Content-Type','text/html; charset=utf-8');
    res.end(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>#root{color:rgb(0,0,0)}#consumer{background-image:url('/admin/blocked.png')}</style>
      ${req.url.includes('imported')?'<link id="provider" rel="stylesheet" href="/imported.css">':req.url.includes('linked')?'<link id="provider" rel="stylesheet" href="/external.css">':`<style id="provider">${css}${leak}#consumer{background-image:none}</style>`}
      <h1>Synthetic Association</h1><main id="root"><div id="consumer"><span>Consumer</span></div><div id="protected">Protected</div><div class="outside">Outside</div><button id="not-style">button</button></main>`);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await require('patchright').chromium.launch({channel:'msedge',headless:true});
  t.after(async()=>{await browser.close();await new Promise(resolve=>server.close(resolve));fs.rmSync(root,{recursive:true,force:true});});
  const host='127.0.0.1:'+server.address().port,base='http://'+host,s=snapshot(host);
  const deps={launch:async()=>({version:()=>browser.version(),newContext:o=>browser.newContext(o),close:async()=>{}})};
  async function run(name,probes=[probe()]){
    const out=path.join(root,name);await audit(input(base+'/'+name,probes),s,out,deps);const r=JSON.parse(fs.readFileSync(path.join(out,'report.json')));
    for(const row of r.pages)for(const checkpoint of row.styleDependency?.checkpoints||[])for(const kind of ['snapshot','screenshot'])if(checkpoint[kind])assert.equal(sha256(fs.readFileSync(path.join(out,checkpoint[kind].file))),checkpoint[kind].sha256);
    return r;
  }
  await t.test('inline stylesheet affects declared descendants and pseudo-elements, restores, and blocks resulting protected resource GET',async()=>{
    const r=await run('normal'),d=r.pages[1].styleDependency;
    assert.equal(d.status,'observed');assert.equal(d.attribution,'restored-match');assert.equal(d.checkpoints.length,3);assert.equal(d.restore.restored,true);assert.deepEqual(d.restorationChanges,[]);
    assert.equal(d.consumers[0].expectationMet,true);assert.equal(d.consumers[1].expectationMet,true);assert.deepEqual(d.undeclaredChanges,[]);
    assert.ok(d.changes.some(n=>n.changes.some(c=>c.property==='::before.content')));assert.ok(d.providerEvidence.inlineSha256);
    assert.ok(r.pages[1].blocked.some(b=>b.reason==='PROTECTED_URL'));assert.equal(protectedReads,0);assert.equal(r.status,'partial');
    const again=await run('independent',[probe(),probe({key:'second'})]);assert.equal(again.pages[1].styleDependency.restore.restored,true);assert.equal(again.pages[2].styleDependency.restore.restored,true);
  });
  await t.test('guard changes, undeclared effects and absent expected dependencies are separate findings',async()=>{
    const r=await run('leak'),d=r.pages[1].styleDependency;
    assert.ok(d.findings.some(f=>f.code==='PROTECTED_STYLE_CONSUMER_CHANGED'));assert.ok(d.findings.some(f=>f.code==='UNDECLARED_STYLE_EFFECT'));
    const absent=await run('no-dependency',[probe({consumers:[{key:'none',selector:'#protected',expect:'changed'}]})]);assert.ok(absent.pages[1].styleDependency.findings.some(f=>f.code==='EXPECTED_STYLE_DEPENDENCY_NOT_OBSERVED'));
  });
  await t.test('linked stylesheets retain URL provenance and CSSOM hash evidence',async()=>{
    const r=await run('linked'),d=r.pages[1].styleDependency;assert.equal(d.status,'observed');assert.equal(d.providerEvidence.href,base+'/external.css');assert.equal(d.providerEvidence.inlineSha256,null);
    const before=JSON.parse(fs.readFileSync(path.join(root,'linked',d.checkpoints[0].snapshot.file)));assert.match(before.source.sha256,/^[a-f0-9]{64}$/);
    const imported=await run('imported'),di=imported.pages[1].styleDependency;assert.equal(di.status,'observed');assert.equal(di.consumers[0].expectationMet,true);
    const importedBefore=JSON.parse(fs.readFileSync(path.join(root,'imported',di.checkpoints[0].snapshot.file)));assert.match(importedBefore.source.sha256,/^[a-f0-9]{64}$/);assert.notEqual(importedBefore.source.sha256,before.source.sha256);
  });
  await t.test('missing, invalid, non-style providers, bad consumers, CSS properties and node budgets stop before disabling',async()=>{
    for(const [name,p,code]of [
      ['missing',probe({provider:'#missing'}),'STYLE_DEPENDENCY_TARGET_NOT_UNIQUE'],
      ['invalid',probe({provider:'['}),'STYLE_DEPENDENCY_INVALID_SELECTOR'],
      ['non-style',probe({provider:'#not-style'}),'STYLE_PROVIDER_NOT_STYLESHEET'],
      ['consumer',probe({consumers:[{key:'c',selector:'div',expect:'changed'}]}),'STYLE_CONSUMER_NOT_UNIQUE_IN_ROOT'],
      ['property',probe({properties:['not-a-css-property']}),'STYLE_PROPERTY_UNSUPPORTED'],
      ['budget',probe({maxElements:1}),'STYLE_DEPENDENCY_ELEMENT_BUDGET']
    ]){const r=await run(name,[p]),d=r.pages[1].styleDependency;assert.equal(d.status,'partial');assert.equal(d.error.code,code);assert.equal(d.restore.notStarted,true);assert.equal(d.checkpoints.length,0);}
  });
  async function local(name,mutate,html){
    const context=await browser.newContext(),page=await context.newPage(),out=path.join(root,name);fs.mkdirSync(out);
    try{
      await page.setContent(html||`<style id="provider">${css}</style><main id="root"><div id="consumer">Consumer</div><div id="protected">Protected</div></main>`);
      let shots=0;const screenshot=page.screenshot.bind(page);page.screenshot=async opts=>{shots++;if(mutate)await mutate(page,shots);return screenshot(opts);};
      const result=await captureDependency(page,configureDependencies([probe()])[0],out,name,5000);
      assert.equal(await page.evaluate(()=>document.querySelector('#provider').sheet.disabled),false);
      return result;
    }finally{await context.close();}
  }
  await t.test('screenshot failures still restore the stylesheet and keep completed checkpoints',async()=>{
    const d=await local('failure',async(page,n)=>{if(n===2)throw Error('synthetic screenshot failure');});
    assert.equal(d.status,'partial');assert.equal(d.restore.restored,true);assert.equal(d.checkpoints.length,3);assert.ok(d.checkpoints[0].screenshot);assert.equal(d.checkpoints[1].screenshot,undefined);assert.ok(d.checkpoints[2].screenshot);
  });
  await t.test('DOM mutations and CSSOM source drift make attribution inconclusive even when sampled styles restore',async()=>{
    const dom=await local('dom-drift',async(page,n)=>{if(n===1)await page.evaluate(()=>document.querySelector('#root').setAttribute('data-updated','true'));});
    assert.equal(dom.status,'partial');assert.equal(dom.attribution,'inconclusive');assert.equal(dom.consumers[0].expectationMet,null);
    const cssom=await local('css-drift',async(page,n)=>{if(n===1)await page.evaluate(()=>document.querySelector('#provider').sheet.insertRule('#not-present{color:blue}'));});
    assert.equal(cssom.attribution,'inconclusive');assert.deepEqual(cssom.restorationChanges,[]);
  });
  await t.test('active page animation marks comparisons inconclusive instead of proving independence',async()=>{
    const d=await local('animation',async(page,n)=>{if(n===1)await page.evaluate(()=>document.querySelector('#consumer').animate([{opacity:.2},{opacity:1}],{duration:1000,iterations:Infinity}));});
    assert.equal(d.status,'partial');assert.equal(d.attribution,'inconclusive');assert.ok(d.findings.some(f=>f.code==='STYLE_DEPENDENCY_UNSTABLE'));
  });
  await t.test('unreadable cross-origin stylesheet source never becomes confirmed dependency evidence',async()=>{
    const d=await local('cross-origin',null,`<link id="provider" rel="stylesheet" href="${base}/external.css"><main id="root"><div id="consumer">Consumer</div><div id="protected">Protected</div></main>`);
    assert.equal(d.status,'partial');assert.equal(d.attribution,'inconclusive');assert.ok(d.findings.some(f=>f.code==='STYLE_SOURCE_UNREADABLE'));
  });
});
