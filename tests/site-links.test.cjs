'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http');
const {audit,configure}=require('../packages/domain/site/page-audit.cjs');
const {digest}=require('../packages/domain/site/snapshot.cjs');
const {hash}=require('../packages/core/values.cjs');
const {sha256}=require('../packages/domain/site/files.cjs');
const target={shId:'10',siteId:'20'},identity={branchId:'0',adminId:'9007199254740993'};
function snapshot(domain){const s={schemaVersion:'site-inspect/v1',status:'verified',complete:true,target,identity:{shId:'10',...identity},site:{id:'20',shId:'10',domain},publicSettings:{},modules:[],categories:[],slides:{rows:[]},content:[],coverage:{modules:true,categories:true,slides:true}};s.snapshotDigest=digest(s);return s;}
function link(key,selector,expectedUrl,extra={}){return {key,selector,expectedUrl,expectedText:'Expected Article',contentSelector:'.title',...extra};}
function input(url,linkChecks){return {target,identity,pages:[{key:'home',kind:'home',url,expectedText:'Synthetic Association',checks:[],linkChecks}],options:{widths:[1000],height:900,settleMs:60,timeoutMs:5000}};}
test('link plans reject foreign, protected and ambiguous-site destinations and reserve all target contexts',()=>{
  const base='https://example.test/',s=snapshot('example.test');
  for(const url of ['https://foreign.test/article',base+'admin/delete',base+'%61dmin/delete',base+'article?siteId=99',base+'article?siteId=20&siteId=20','javascript:alert(1)','https://user:pass@example.test/article'])assert.throws(()=>configure(input(base,[link('a','#a',url)]),s));
  for(const extra of [{expectedText:''},{contentSelector:''},{key:'../bad'}])assert.throws(()=>configure(input(base,[link('a','#a',base+'article',extra)]),s));
  assert.throws(()=>configure(input(base,[link('a','#a',base),link('a','#b',base)]),s));
  const i=input(base,Array.from({length:4},(_,n)=>link('x'+n,'#x'+n,base+'article')));i.options.widths=[390,1000,1400];i.pages.push({...i.pages[0],key:'category'},{...i.pages[0],key:'article'});assert.throws(()=>configure(i,s));
  assert.equal(configure(input(base,[link('a','#a',base+'article#section')]),s).pages[0].linkChecks[0].expectedUrl,base+'article#section');
});
test('Edge link checks bind source href to isolated landing evidence without clicking',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'site-links-')),hits=new Map(),targetCookies=[];let posts=0;
  const server=http.createServer((req,res)=>{
    const pathname=new URL(req.url,'http://localhost').pathname;hits.set(pathname,(hits.get(pathname)||0)+1);if(req.method==='POST')posts++;
    if(pathname==='/redirect'){res.writeHead(302,{location:'/redirect-final'});res.end();return;}
    if(pathname==='/missing.png'){res.writeHead(404);res.end();return;}
    res.setHeader('Content-Type','text/html; charset=utf-8');
    if(pathname.startsWith('/home')){
      res.setHeader('Set-Cookie','synthetic_source=only; Path=/');
      res.end(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><h1>${pathname==='/home-wrong'?'Wrong Association':'Synthetic Association'}</h1>
      <a id="good" href="/article?siteId=20" target="_blank" ping="/ping" onclick="fetch('/clicked',{method:'POST'})">Article</a>
      <a id="wrong" href="/unexpected">Wrong URL</a><a id="download" href="/download" download>Download</a><a id="hidden" href="/hidden" style="display:none">Hidden</a>
      <a id="script" href="javascript:fetch('/clicked',{method:'POST'})">Script</a><a id="placeholder" href="#">Empty</a><button id="button">Button</button>
      <a class="duplicate" href="/article">One</a><a class="duplicate" href="/article">Two</a>
      <a id="wrong-content" href="/wrong-content">Wrong content</a><a id="duplicate-content" href="/duplicate-content">Duplicate content</a><a id="hidden-content" href="/hidden-content">Hidden content</a>
      <a id="fragment" href="/hash#entry">Hash route</a><a id="redirect" href="/redirect">Redirect</a><a id="navigate" href="/navigate">Client navigation</a><a id="hashchange" href="/hashchange#entry">Changed fragment</a>
      <a id="assets" href="/assets">Missing resource</a>`);return;
    }
    targetCookies.push({pathname,cookie:req.headers.cookie||null});
    const title=pathname==='/wrong-content'?'Other Article':'Expected Article';
    res.end(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><h1 class="title" ${pathname==='/hidden-content'?'style="display:none"':''}>${title}</h1>
      ${pathname==='/wrong-content'?'<aside>Expected Article</aside>':''}${pathname==='/duplicate-content'?'<h2 class="title">Expected Article</h2>':''}
      ${pathname==='/hash'?'<script>document.querySelector(".title").textContent=location.hash==="#entry"?"Fragment Article":"Wrong fragment"</script>':''}
      ${pathname==='/navigate'?'<script>location.href="/unexpected-client"</script>':''}
      ${pathname==='/hashchange'?'<script>history.replaceState(null,"","#other")</script>':''}
      ${pathname==='/assets'?'<img src="/missing.png" width="50" height="50">':''}`);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await require('patchright').chromium.launch({channel:'msedge',headless:true});
  t.after(async()=>{await browser.close();await new Promise(resolve=>server.close(resolve));fs.rmSync(root,{recursive:true,force:true});});
  const host='127.0.0.1:'+server.address().port,base='http://'+host,s=snapshot(host);
  let sequence=0;
  async function run(checks,mutate=()=>{},failDestination=false){
    const config=input(base+'/home',checks);mutate(config);const out=path.join(root,'run-'+(++sequence));let contexts=0;
    await audit(config,s,out,{launch:async()=>({version:()=>browser.version(),newContext:o=>{if(failDestination&&++contexts===2)throw Error('synthetic context failure');return browser.newContext(o);},close:async()=>{}})});
    const r=JSON.parse(fs.readFileSync(path.join(out,'report.json'))),{reportHash,...body}=r;assert.equal(reportHash,hash(body));
    for(const row of r.pages)if(row.screenshot)assert.equal(sha256(fs.readFileSync(path.join(out,row.screenshot.file))),row.screenshot.sha256);
    return r;
  }
  await t.test('matching href and unique visible content verify independently on desktop/mobile with no shared cookies or clicks',async()=>{
    const r=await run([link('article','#good',base+'/article?siteId=20')],i=>{i.options.widths=[1000,390];});
    assert.equal(r.schemaVersion,'site-page-audit/v3');assert.equal(r.status,'observed',JSON.stringify(r.pages));assert.deepEqual(r.linkSummary,{planned:2,inspected:2,destinations:2,verified:2});
    assert.equal(r.pages.length,4);for(const row of r.pages.filter(p=>p.linkKey)){assert.equal(row.kind,'link-destination');assert.equal(row.linkVerification.status,'matched');assert.equal(row.linkVerification.clickBehavior,'not-tested');assert.equal(r.pages[row.sourceCaptureIndex].linkChecks[0].destinationVerified,true);}
    assert.ok(targetCookies.filter(c=>c.pathname==='/article').every(c=>c.cookie===null));assert.equal(posts,0);assert.equal(hits.get('/ping')||0,0);
  });
  await t.test('wrong href, hidden and download anchors are never replaced with guessed requests',async()=>{
    const before=hits.get('/article')||0;
    const r=await run([link('wrong','#wrong',base+'/article'),link('download','#download',base+'/download'),link('hidden','#hidden',base+'/hidden'),link('script','#script',base+'/article')]);
    assert.equal(r.pages.length,1);assert.deepEqual(r.pages[0].linkChecks.map(l=>l.findings[0].code),['LINK_URL_MISMATCH','LINK_DOWNLOAD_NOT_FOLLOWED','LINK_NOT_VISIBLE','LINK_NON_PUBLIC_URL']);assert.equal(r.linkSummary.verified,0);
    for(const route of ['/unexpected','/download','/hidden'])assert.equal(hits.get(route)||0,0);assert.equal(hits.get('/article')||0,before);assert.equal(posts,0);
  });
  await t.test('invalid or nonunique selectors and placeholder/non-anchor targets remain explicit',async()=>{
    const r=await run([link('invalid','[',base+'/article'),link('duplicate','.duplicate',base+'/article'),link('button','#button',base+'/article'),link('empty','#placeholder',base+'/article')]);
    assert.equal(r.status,'partial');assert.equal(r.pages.length,1);assert.deepEqual(r.pages[0].linkChecks.map(l=>l.findings[0].code),['LINK_SELECTOR_INVALID','LINK_NOT_UNIQUE','LINK_NOT_ANCHOR','LINK_EMPTY_OR_PLACEHOLDER']);
  });
  await t.test('HTTP 200 and text elsewhere cannot substitute for unique target content',async()=>{
    const r=await run([link('wrong','#wrong-content',base+'/wrong-content'),link('duplicate','#duplicate-content',base+'/duplicate-content')]);
    assert.equal(r.linkSummary.verified,0);for(const row of r.pages.filter(p=>p.linkKey)){assert.equal(row.httpStatus,200);assert.equal(row.dom.expectedTextFound,true);assert.equal(row.linkVerification.contentMatched,false);assert.equal(row.linkVerification.status,'mismatch');}
    const hidden=await run([link('hidden','#hidden-content',base+'/hidden-content')],i=>{i.options.timeoutMs=600;});assert.equal(hidden.pages[1].linkVerification.status,'inconclusive');assert.equal(hidden.linkSummary.verified,0);
  });
  await t.test('declared fragments reach the exact logical URL while changed fragments fail',async()=>{
    const source=await run([link('article','#good',base+'/article?siteId=20')],i=>{i.pages[0].url=base+'/home#source';});assert.equal(source.linkSummary.verified,1);assert.equal(source.pages[0].actualUrl,base+'/home#source');
    const good=await run([link('hash','#fragment',base+'/hash#entry',{expectedText:'Fragment Article'})]);assert.equal(good.linkSummary.verified,1);assert.equal(good.pages[1].actualUrl,base+'/hash#entry');
    const changed=await run([link('changed','#hashchange',base+'/hashchange#entry')]);assert.equal(changed.linkSummary.verified,0);assert.equal(changed.pages[1].linkVerification.urlMatched,false);assert.equal(changed.pages[1].actualUrl,base+'/hashchange#other');
  });
  await t.test('redirects and client navigation never escape the explicitly allowed target',async()=>{
    const r=await run([link('redirect','#redirect',base+'/redirect'),link('navigate','#navigate',base+'/navigate')]);
    assert.equal(r.linkSummary.verified,0);assert.ok(r.pages[1].blocked.some(b=>b.reason==='REDIRECT'));assert.ok(r.pages[2].blocked.some(b=>b.reason==='UNPLANNED_NAVIGATION'));
    assert.equal(hits.get('/redirect-final')||0,0);assert.equal(hits.get('/unexpected-client')||0,0);
  });
  await t.test('wrong source branding and incomplete destination resources do not verify',async()=>{
    const wrong=await run([link('good','#good',base+'/article?siteId=20')],i=>{i.pages[0].url=base+'/home-wrong';});assert.equal(wrong.linkSummary.verified,0);assert.equal(wrong.pages[1].linkVerification.sourceContentMatched,false);
    const assets=await run([link('assets','#assets',base+'/assets')]);assert.equal(assets.linkSummary.verified,0);assert.equal(assets.pages[1].linkVerification.contentMatched,true);assert.equal(assets.pages[1].linkVerification.status,'inconclusive');
  });
  await t.test('a target-context failure preserves source evidence and closes pending verification',async()=>{
    const r=await run([link('good','#good',base+'/article?siteId=20')],()=>{},true);assert.equal(r.status,'failed');assert.equal(r.linkSummary.verified,0);assert.equal(r.pages[0].linkChecks[0].verification,'inconclusive');assert.ok(r.pages[0].linkChecks[0].findings.some(f=>f.code==='LINK_TARGET_NOT_COMPLETED'));
  });
});
