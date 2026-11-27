'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http');
const {audit,configure}=require('../packages/domain/site/page-audit.cjs');
const {configureSvg,imageResponse,rememberImageResponse}=require('../packages/domain/site/svg-audit.cjs');
const {digest}=require('../packages/domain/site/snapshot.cjs');
const {sha256}=require('../packages/domain/site/files.cjs');
const target={shId:'10',siteId:'20'},identity={branchId:'0',adminId:'9007199254740993'};
function snapshot(domain){const s={schemaVersion:'site-inspect/v1',status:'verified',complete:true,target,identity:{shId:'10',...identity},site:{id:'20',shId:'10',domain},publicSettings:{},modules:[],categories:[],slides:{rows:[]},content:[],coverage:{modules:true,categories:true,slides:true}};s.snapshotDigest=digest(s);return s;}
function probe(key,mode,extra={}){return {key,selector:'#'+key,mode,states:['default'],timesMs:[0,180,420],...extra};}
function input(url,svg){return {target,identity,pages:[{key:'home',kind:'home',url,expectedText:'Synthetic SVG',checks:[],svg}],options:{widths:[1000],height:900,settleMs:70,timeoutMs:5000}};}
test('SVG configuration keeps mechanisms explicit and includes all states in page budgets',()=>{
  for(const p of [probe('x','unknown'),probe('x','smil',{states:['hover']}),probe('x','smil',{timesMs:null}),probe('x','smil',{timesMs:[0,60001]}),probe('x','smil',{maxElements:501})])assert.throws(()=>configureSvg([p]),{code:'INVALID_INPUT'});
  assert.equal(configureSvg([probe('x','smil',{timesMs:[0,7000]})])[0].timesMs.at(-1),7000);
  assert.throws(()=>configureSvg([probe('x','smil'),probe('x','image')]));
  const i=input('https://example.test/',Array.from({length:4},(_,n)=>probe('x'+n,'inline-static',{states:['default','reduced-motion']})));i.options.widths=[1000,390,1400];i.pages.push({...i.pages[0],key:'category'});assert.throws(()=>configure(i,snapshot('example.test')));
});
test('passive SVG body evidence never reads oversized or unbounded image bodies',async()=>{
  let reads=0;for(const length of [undefined,'bad','99999999']){const r=await imageResponse({headers:()=>({'content-length':length}),status:()=>200,body:async()=>{reads++;return Buffer.from('x');}},'https://example.test/a');assert.equal(r.error,'SVG_IMAGE_BODY_BUDGET_OR_LENGTH_UNKNOWN');}assert.equal(reads,0);
});
test('repeated URL responses cannot silently replace the image provenance used by a probe',()=>{
  const resources={records:new Map()},url='https://example.test/a.svg';
  rememberImageResponse(resources,url,{url,status:200,sha256:'first',text:'first-source'});rememberImageResponse(resources,url,{url,status:200,sha256:'first',text:'first-source'});
  assert.equal(resources.records.get(url).sha256,'first');
  rememberImageResponse(resources,url,{url,status:200,sha256:'second',text:'second-source'});const r=resources.records.get(url);assert.equal(r.error,'SVG_IMAGE_RESPONSE_CHANGED');assert.equal(r.text,undefined);assert.deepEqual(r.revisions.map(v=>v.sha256),['first','second']);
});
test('Edge SVG evidence separates static, CSS, SMIL, external images and unresolved references',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'site-svg-'));let posts=0,redirectTargets=0;
  const image='<svg xmlns="http://www.w3.org/2000/svg" width="160" height="80"><rect width="160" height="80" fill="orange"/><script>fetch("/write",{method:"POST"})</script></svg>';
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=','base64');
  const server=http.createServer((req,res)=>{
    if(req.method==='POST')posts++;
    if(req.url==='/redirect-target.svg')redirectTargets++;
    if(req.url==='/redirect.svg'){res.writeHead(302,{location:'/redirect-target.svg'});res.end();return;}
    if(req.url==='/chunked.svg'){res.setHeader('Content-Type','image/svg+xml');res.write(image.slice(0,80));res.end(image.slice(80));return;}
    if(req.url==='/asset.svg'||req.url==='/pretend.svg'){
      const body=req.url==='/asset.svg'?Buffer.from(image):png;res.setHeader('Content-Type',req.url==='/asset.svg'?'image/svg+xml':'image/png');res.setHeader('Content-Length',body.length);res.end(body);return;
    }
    if(req.url==='/broken.svg'){const body=Buffer.from('<html>not an SVG</html>');res.writeHead(404,{'content-type':'text/html','content-length':body.length});res.end(body);return;}
    res.setHeader('Content-Type','text/html; charset=utf-8');
    res.end(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>
      svg,img{width:160px;height:80px;vertical-align:top} @keyframes drift{from{transform:translateX(0);fill:red}to{transform:translateX(70px);fill:blue}}.moving{animation:drift .9s linear infinite alternate}@media(prefers-reduced-motion:reduce){.moving{animation:none}}
    </style><h1>Synthetic SVG</h1>
    <svg id="static" viewBox="0 0 160 80"><defs><linearGradient id="paint"><stop stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient></defs><rect width="160" height="80" fill="url(#paint)"/></svg>
    <svg id="css" viewBox="0 0 160 80"><circle class="moving" cx="20" cy="40" r="15"/></svg>
    <svg id="smil" viewBox="0 0 160 80"><circle cx="20" cy="40" r="15" fill="green"><animate attributeName="cx" values="20;130;20" dur=".9s" repeatCount="indefinite"/></circle></svg>
    <svg id="pending" viewBox="0 0 160 80"><circle cx="20" cy="40" r="15"><animate attributeName="cx" from="20" to="130" dur="1s" begin="indefinite"/></circle></svg>
    <svg id="refs" viewBox="0 0 160 80"><rect width="60" height="60" fill="url(#missing)"/><use href="#shared"/></svg><svg><rect id="shared" width="20" height="20"/></svg>
    ${req.url.includes('collision')?'<svg><defs><linearGradient id="paint"/></defs></svg>':''}
    <img id="external" src="/asset.svg"><img id="renamed" src="/pretend.svg"><img id="broken" src="/broken.svg"><img id="chunked" src="/chunked.svg"><img id="redirected" src="/redirect.svg">
    <div id="html">Not SVG</div>`);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await require('patchright').chromium.launch({channel:'msedge',headless:true});
  t.after(async()=>{await browser.close();await new Promise(resolve=>server.close(resolve));fs.rmSync(root,{recursive:true,force:true});});
  const host='127.0.0.1:'+server.address().port,base='http://'+host,s=snapshot(host);
  const deps={launch:async()=>({version:()=>browser.version(),newContext:o=>browser.newContext(o),close:async()=>{}})};
  async function run(name,probes){
    const out=path.join(root,name);await audit(input(base+'/'+name,probes),s,out,deps);const r=JSON.parse(fs.readFileSync(path.join(out,'report.json')));
    for(const row of r.pages)for(const frame of row.svg?.frames||[])if(frame.screenshot)assert.equal(sha256(fs.readFileSync(path.join(out,frame.screenshot.file))),frame.screenshot.sha256);
    return r;
  }
  await t.test('static SVG captures actual values and resolved local references without claiming visual acceptance',async()=>{
    const r=await run('static',[probe('static','inline-static')]),svg=r.pages[1].svg;
    assert.equal(svg.status,'observed');assert.equal(svg.svgValuesChanged,false);assert.equal(svg.imageChanged,false);assert.equal(svg.cssAnimationObserved,false);assert.equal(svg.smilDeclared,false);
    assert.ok(svg.frames[0].svg.references.some(ref=>ref.status==='resolved-inside'));assert.equal(svg.visualAcceptance,'not-assessed');assert.equal(svg.uploadVerification,'not-performed');assert.ok(r.svgSourceSha256);
  });
  await t.test('CSS-driven SVG changes child paint/geometry and reduced-motion is independently sampled',async()=>{
    const r=await run('css',[probe('css','css-animation',{states:['default','reduced-motion']})]),normal=r.pages[1].svg,reduced=r.pages[2].svg;
    assert.equal(normal.cssAnimationObserved,true);assert.equal(normal.svgValuesChanged,true);assert.equal(normal.imageChanged,true);assert.equal(normal.smilDeclared,false);
    assert.equal(reduced.cssAnimationObserved,false);assert.equal(reduced.svgValuesChanged,false);assert.equal(reduced.imageChanged,false);assert.equal(reduced.frames[0].reducedMotion,true);
  });
  await t.test('SMIL animated values differ from declarations and may continue under reduced-motion',async()=>{
    const r=await run('smil',[probe('smil','smil',{states:['default','reduced-motion']})]);
    for(const row of r.pages.filter(p=>p.svgKey)){assert.equal(row.svg.smilDeclared,true);assert.equal(row.svg.smilStarted,true);assert.equal(row.svg.cssAnimationObserved,false);assert.equal(row.svg.svgValuesChanged,true);assert.equal(row.svg.imageChanged,true);}
    assert.ok(r.pages[2].svg.findings.some(f=>f.code==='SVG_REDUCED_MOTION_CHANGED'));
    const pending=await run('pending',[probe('pending','smil')]),p=pending.pages[1].svg;assert.equal(p.smilDeclared,true);assert.equal(p.smilStarted,false);assert.ok(p.findings.some(f=>f.code==='SVG_SMIL_NOT_STARTED'));assert.ok(p.findings.some(f=>f.code==='SVG_CHANGE_NOT_OBSERVED'));
  });
  await t.test('duplicate IDs, missing targets and cross-module references have separate evidence',async()=>{
    const r=await run('collision',[probe('static','inline-static'),probe('refs','inline-static')]);
    assert.ok(r.pages[1].svg.findings.some(f=>f.code==='SVG_ID_COLLISION'));assert.ok(r.pages[1].svg.findings.some(f=>f.code==='SVG_REFERENCE_AMBIGUOUS'));
    assert.ok(r.pages[2].svg.findings.some(f=>f.code==='SVG_REFERENCE_MISSING'));assert.ok(r.pages[2].svg.findings.some(f=>f.code==='SVG_REFERENCE_OUTSIDE_TARGET'));
  });
  await t.test('external SVG requires decoded image plus actual response bytes; extension and HTTP 200 are insufficient',async()=>{
    const r=await run('images',[probe('external','image'),probe('renamed','image'),probe('broken','image')]);
    const good=r.pages[1].svg,renamed=r.pages[2].svg,broken=r.pages[3].svg;
    assert.equal(good.imageSource.svgRootVerified,true);assert.equal(good.imageSource.sha256,sha256(Buffer.from(image)));assert.equal(good.frames[0].svg.naturalWidth,160);assert.equal(good.imageSource.text,undefined);assert.equal(good.uploadVerification,'not-performed');
    assert.equal(renamed.frames[0].svg.complete,true);assert.ok(renamed.frames[0].svg.naturalWidth>0);assert.equal(renamed.imageSource.svgRootVerified,false);assert.ok(renamed.findings.some(f=>f.code==='SVG_IMAGE_NOT_SVG'));
    assert.ok(broken.findings.some(f=>f.code==='SVG_IMAGE_NOT_DECODED'));assert.ok(broken.findings.some(f=>f.code==='SVG_IMAGE_HTTP_ERROR'));assert.equal(posts,0);
  });
  await t.test('missing response budgets and blocked redirects stay partial without refetching assets',async()=>{
    const r=await run('limited',[probe('chunked','image'),probe('redirected','image')]);
    assert.equal(r.pages[1].svg.status,'partial');assert.ok(r.pages[1].svg.findings.some(f=>f.code==='SVG_IMAGE_BODY_BUDGET_OR_LENGTH_UNKNOWN'));
    assert.equal(r.pages[2].svg.status,'partial');assert.ok(r.pages[2].svg.findings.some(f=>f.code==='SVG_IMAGE_RESPONSE_NOT_OBSERVED'));assert.equal(redirectTargets,0);
  });
  await t.test('wrong element types, invalid selectors and over-budget SVG trees cannot pass',async()=>{
    const r=await run('invalid',[probe('html','inline-static'),probe('bad','smil',{selector:'['}),probe('static','inline-static',{maxElements:1}),probe('css','image')]);
    assert.deepEqual(r.pages.slice(1).map(p=>p.svg.findings[0].code),['SVG_TARGET_NOT_SVG','SVG_INVALID_SELECTOR','SVG_ELEMENT_BUDGET','SVG_IMAGE_TARGET_NOT_IMG']);assert.ok(r.pages.slice(1).every(p=>p.svg.status==='partial'));
  });
});
