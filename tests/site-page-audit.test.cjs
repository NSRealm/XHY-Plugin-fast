'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http');
const {audit,configure}=require('../packages/domain/site/page-audit.cjs');
const {digest}=require('../packages/domain/site/snapshot.cjs');
const {hash}=require('../packages/core/values.cjs');
const {parse,main}=require('../site-cli.cjs');
const target={shId:'10',siteId:'20'},identity={branchId:'0',adminId:'9007199254740993'};
function snapshot(domain='example.test'){
  const s={schemaVersion:'site-inspect/v1',status:'verified',complete:true,target,identity:{shId:'10',...identity},site:{id:'20',shId:'10',domain},publicSettings:{},modules:[],categories:[],slides:{rows:[]},content:[],coverage:{modules:true,categories:true,slides:true}};
  s.snapshotDigest=digest(s);return s;
}
function input(url='https://example.test/'){
  return {target,identity,pages:[{key:'home',kind:'home',url,expectedText:'Synthetic Association',checks:[{key:'brand',selector:'h1',text:'Synthetic Association'},{key:'navigation',selector:'nav a'}]}],options:{widths:[1440,390],settleMs:80,timeoutMs:5000}};
}
test('page audit validates scope, evidence target and bounded matrix before launch',()=>{
  assert.equal(configure(input(),snapshot()).options.widths.length,2);
  for(const url of ['https://foreign.test/?siteId=20','https://example.test/?siteId=21','https://example.test/?siteId=20&siteId=21','https://example.test/admin/delete','https://example.test/%61dmin/delete','https://u:p@example.test/'])assert.throws(()=>configure(input(url),snapshot()));
  const changed=snapshot();changed.site.id='21';assert.throws(()=>configure(input(),changed),{code:'SNAPSHOT_CHANGED'});
  const bad=input();bad.identity={...identity,adminId:'1'};assert.throws(()=>configure(bad,snapshot()),{code:'SCOPE_MISMATCH'});
  const duplicate=input();duplicate.options.widths=[390,390];assert.throws(()=>configure(duplicate,snapshot()),{code:'INVALID_INPUT'});
  assert.throws(()=>parse(['page-audit','--input','x']));assert.throws(()=>parse(['page-audit','--input','x','--snapshot','s','--out-dir','d','--submit']));
});

test('motion input rejects unbounded matrices and ambiguous probe definitions before launch',()=>{
  const withProbe=p=>{const i=input();i.pages[0].motion=[p];return i;};
  for(const p of [
    {key:'x',selector:'#x',timesMs:[1,200]},
    {key:'x',selector:'#x',timesMs:[0,200,200]},
    {key:'x',selector:'#x',timesMs:[0,60001]},
    {key:'x',selector:'#x',states:['click']},
    {key:'x',selector:'#x',states:['hover','hover']},
    {key:'../x',selector:'#x'},
    {key:'x',selector:'#x',expectMotion:'true'}
  ])assert.throws(()=>configure(withProbe(p),snapshot()),{code:'INVALID_INPUT'});
  const duplicate=withProbe({key:'x',selector:'#x'});duplicate.pages[0].motion.push({key:'x',selector:'#y'});assert.throws(()=>configure(duplicate,snapshot()));
  const oversized=withProbe({key:'x',selector:'#x'});oversized.pages[0].motion.push({key:'y',selector:'#y'});oversized.pages.push({...oversized.pages[0],key:'category'},{...oversized.pages[0],key:'article'});assert.throws(()=>configure(oversized,snapshot()),{code:'INVALID_INPUT'});
  const scopes=input();scopes.pages[0].styleScopes=[{key:'x',root:'#x',selectors:[]}];assert.throws(()=>configure(scopes,snapshot()));
});

test('long motion windows and child style samples are bounded before browser launch',()=>{
  const i=input();i.options.widths=[1440];i.pages[0].motion=[{key:'hero',selector:'#hero',states:['default'],timesMs:[0,8000,16000,24000,32000,60000],styleSamples:[{key:'layers',selector:'.layer',properties:['opacity','backgroundImage','animationDuration']}]}];
  assert.equal(configure(i,snapshot()).pages[0].motion[0].timesMs.at(-1),60000);
  const over=structuredClone(i);over.options.widths=[1440,390];over.pages[0].motion[0].states=['default','reduced-motion'];assert.throws(()=>configure(over,snapshot()),/累计声明采样时长/);
  for(const sample of [{key:'x',selector:'.layer',properties:['cssText']},{key:'x',selector:'.layer',properties:['opacity','opacity']},{key:'x',selector:'.layer',properties:[]}]){
    const bad=structuredClone(i);bad.pages[0].motion[0].styleSamples=[sample];assert.throws(()=>configure(bad,snapshot()),{code:'INVALID_INPUT'});
  }
  const svg=structuredClone(i);svg.pages[0].motion=[];svg.pages[0].svg=[{key:'svg',selector:'svg',mode:'smil',states:['default','reduced-motion'],timesMs:[0,60000]}];svg.options.widths=[1440,390];assert.throws(()=>configure(svg,snapshot()),/累计声明采样时长/);
});
test('interrupted motion screenshot retains earlier frames and partial observations',async t=>{
  const {captureMotion}=require('../packages/domain/site/motion-audit.cjs');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'site-motion-interruption-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  let shots=0;
  const page={locator:()=>({count:async()=>1,scrollIntoViewIfNeeded:async()=>{},boundingBox:async()=>({x:0,y:0,width:100,height:60})}),viewportSize:()=>({width:320,height:240}),
    evaluate:async(fn,args)=>args?({rect:{x:0,y:0,width:100,height:60},visible:true,text:[],animations:[],styles:{}}):({width:320,scale:1}),waitForTimeout:async()=>{},
    screenshot:async()=>{if(++shots===2)throw Error('synthetic screenshot failure');return Buffer.from('synthetic-frame');}};
  const r=await captureMotion(page,{key:'x',selector:'#x',timesMs:[0,1,2],textSelectors:[]},'default',dir,'frame',100);
  assert.equal(r.status,'partial');assert.equal(r.frames.length,2);assert.ok(r.frames[0].screenshot.sha256);assert.equal(r.frames[1].screenshot,undefined);assert.equal(fs.readdirSync(dir).length,1);assert.equal(r.error.code,'MOTION_CAPTURE_FAILED');
});
test('failed browser is recorded, output is exclusive, and no session loader is used',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'site-audit-failure-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const out=path.join(root,'evidence');let calls=0;
  const deps={load:()=>{throw Error('must not load credentials');},launch:async()=>{calls++;throw Error('synthetic launch failure');}};
  const i=path.join(root,'input.json'),s=path.join(root,'snapshot.json');fs.writeFileSync(i,JSON.stringify(input()));fs.writeFileSync(s,JSON.stringify(snapshot()));
  const r=await main(['page-audit','--input',i,'--snapshot',s,'--out-dir',out],deps);assert.equal(r.status,'failed');
  const report=JSON.parse(fs.readFileSync(path.join(out,'report.json'))),{reportHash,...body}=report;assert.equal(reportHash,hash(body));assert.equal(report.scope.authenticated,false);
  await assert.rejects(audit(input(),snapshot(),out,deps),{code:'EEXIST'});assert.equal(calls,1);
});

test('real Edge motion evidence isolates states and detects scope leaks without writing',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'site-motion-browser-'));let writes=0,protectedReads=0;
  const server=http.createServer((req,res)=>{
    if(req.method!=='GET')writes++;if(req.url.startsWith('/admin/'))protectedReads++;
    res.setHeader('Content-Type','text/html; charset=utf-8');
    res.end(`<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><style>
      body{margin:20px}button{width:180px;height:80px;background:rgb(200,200,200)}button:hover{background:rgb(20,120,180)}button:focus{color:rgb(220,0,0)}
      @keyframes pulse{from{opacity:.25}to{opacity:1}}.pulse{width:200px;height:80px;background:green;animation:pulse .8s linear infinite alternate}
      @media(prefers-reduced-motion:reduce){#pulse{animation:none}}
      #obscured{position:relative;width:200px;height:80px}#obscured span{display:block;width:150px;height:40px}#cover{position:absolute;inset:0;background:black;z-index:2}
      .leak{color:purple}#many{width:200px;height:80px}
      #layers{position:relative;width:200px;height:100px}#layers .layer{position:absolute;inset:0;background-image:linear-gradient(gold,green);animation:pulse .8s linear infinite alternate}#layers .layer:nth-child(2){background-image:linear-gradient(blue,white);animation-delay:-.4s}
      #layers .glass{position:absolute;inset:10px;backdrop-filter:blur(6px) saturate(150%)}
      @media(prefers-reduced-motion:reduce){#layers .layer{animation:none;opacity:0}#layers .layer:first-child{opacity:1}}
    </style><h1>Synthetic Association</h1><nav><a href="#">News</a></nav>
    <section id="module"><div class="leak">inside</div><button id="card">Card</button><div id="pulse" class="pulse">Motion</div><div id="persistent" class="pulse">Persistent</div></section>
    <div class="leak">outside</div><div id="still">Static</div><div id="obscured"><span>Important text</span><div id="cover"></div></div>
    <section id="layers"><div class="layer"></div><div class="layer"></div><div class="glass"></div></section><section id="many">${'<i></i>'.repeat(21)}</section>
    <script>document.querySelector('#card').addEventListener('mouseenter',()=>fetch('/write',{method:'POST'}).catch(()=>{}));document.querySelector('#card').addEventListener('focus',()=>fetch('/admin/delete').catch(()=>{}));</script>`);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await require('patchright').chromium.launch({channel:'msedge',headless:true});
  t.after(async()=>{await browser.close();await new Promise(resolve=>server.close(resolve));fs.rmSync(root,{recursive:true,force:true});});
  const host='127.0.0.1:'+server.address().port,s=snapshot(host);
  const deps={launch:async()=>({version:()=>browser.version(),newContext:o=>browser.newContext(o),close:async()=>{}})};
  async function run(name,probes,modify=()=>{}){
    const i=input('http://'+host+'/'+name);i.options.widths=[1000];i.pages[0].motion=probes;modify(i);
    const dir=path.join(root,name);await audit(i,s,dir,deps);const r=JSON.parse(fs.readFileSync(path.join(dir,'report.json')));
    const {reportHash,...body}=r;assert.equal(reportHash,hash(body));
    for(const row of r.pages)for(const f of row.motion?.frames||[])if(f.screenshot)assert.equal(require('../packages/domain/site/files.cjs').sha256(fs.readFileSync(path.join(dir,f.screenshot.file))),f.screenshot.sha256);
    return r;
  }
  const probe=(key,selector,states)=>({key,selector,states,timesMs:[0,120,300]});
  await t.test('animated frames and reduced-motion use fresh contexts and retain per-frame hashes',async()=>{
    const r=await run('animation',[{...probe('pulse','#pulse',['default','reduced-motion']),expectMotion:true}]);
    assert.equal(r.schemaVersion,'site-page-audit/v2');assert.equal(r.status,'observed');
    const normal=r.pages[1].motion,reduced=r.pages[2].motion;
    assert.equal(normal.frames.length,3);assert.equal(normal.imageChanged,true);assert.equal(normal.timelineAdvanced,true);assert.equal(normal.computedChanged,true);
    assert.equal(normal.frames[0].reducedMotion,false);assert.equal(reduced.frames[0].reducedMotion,true);assert.equal(reduced.imageChanged,false);assert.equal(reduced.frames[0].animations.length,0);
    assert.equal(r.scope.visualAcceptance,'not-assessed');assert.ok(normal.frames[2].elapsedMs>=300);
  });
  await t.test('hover and focus differ from default, handlers cannot send writes or protected GETs',async()=>{
    const r=await run('interactions',[probe('card','#card',['default','hover','focus'])],i=>{i.pages[0].styleScopes=[{key:'states',root:'#module',selectors:['#card:hover','#card:focus']}];});
    const normal=r.pages[1].motion,hover=r.pages[2].motion,focus=r.pages[3].motion;
    assert.equal(normal.frames[0].focused,false);assert.equal(normal.frames[0].hovered,false);
    assert.equal(hover.frames[0].hovered,true);assert.notEqual(hover.frames[0].styles.backgroundColor,normal.frames[0].styles.backgroundColor);
    assert.equal(focus.frames[0].focused,true);assert.equal(focus.frames[0].hovered,false);assert.notEqual(focus.frames[0].styles.color,normal.frames[0].styles.color);
    assert.equal(r.pages[1].styleScopes[0].matches[0].count,0);assert.equal(r.pages[2].styleScopes[0].matches[0].count,1);assert.equal(r.pages[3].styleScopes[0].matches[1].count,1);
    assert.equal(writes,0);assert.equal(protectedReads,0);assert.equal(r.status,'partial');assert.ok(r.pages[2].blocked.some(b=>b.reason==='METHOD'));assert.ok(r.pages[3].blocked.some(b=>b.reason==='PROTECTED_URL'));
  });
  await t.test('child background layers and glass are observed without inventing business identity',async()=>{
    const r=await run('layers',[{...probe('layers','#layers',['default','reduced-motion']),styleSamples:[{key:'layers',selector:'.layer',properties:['opacity','backgroundImage','animationDuration']},{key:'glass',selector:'.glass',properties:['backdropFilter']}]}]);
    const normal=r.pages[1].motion,reduced=r.pages[2].motion;
    assert.equal(normal.status,'observed');assert.equal(normal.sampledStylesChanged,true);assert.equal(reduced.sampledStylesChanged,false);
    assert.equal(normal.frames[0].sampledStyles[0].count,2);assert.match(normal.frames[0].sampledStyles[0].samples[0].styles.backgroundImage,/linear-gradient/);
    assert.match(normal.frames[0].sampledStyles[1].samples[0].styles.backdropFilter,/blur\(6px\)/);assert.match(normal.sampledStylesIdentity,/not stable DOM or business identity/);
    assert.equal(reduced.frames[0].sampledStyles[0].samples[0].styles.opacity,'1');assert.equal(reduced.frames[0].sampledStyles[0].samples[1].styles.opacity,'0');
  });
  await t.test('invalid, missing and out-of-root child selectors remain unresolved',async()=>{
    const r=await run('bad-style-samples',[{...probe('layers','#layers',['default']),styleSamples:[{key:'invalid',selector:'[',properties:['opacity']},{key:'missing',selector:'.absent',properties:['opacity']},{key:'outside',selector:'.leak',properties:['color']}]}]);
    assert.equal(r.pages[1].motion.status,'partial');assert.ok(r.pages[1].motion.findings.some(f=>f.code==='MOTION_STYLE_SAMPLE_UNRESOLVED'));assert.equal(r.pages[1].motion.frames[0].sampledStyles[2].count,0);
  });
  await t.test('child style samples truncate explicitly at twenty nodes',async()=>{
    const r=await run('many-style-samples',[{...probe('many','#many',['default']),styleSamples:[{key:'nodes',selector:'i',properties:['opacity']}]}]);
    const row=r.pages[1].motion;
    assert.equal(row.frames[0].sampledStyles[0].count,21);assert.equal(row.frames[0].sampledStyles[0].samples.length,20);assert.equal(row.frames[0].truncated,true);
    assert.equal(row.status,'partial');
  });
  await t.test('declared CSS match scope detects outside nodes and invalid roots/selectors',async()=>{
    const r=await run('scope',[],i=>{i.pages[0].styleScopes=[{key:'leak',root:'#module',selectors:['.leak','#module button','[']},{key:'missing',root:'#absent',selectors:['button']}];});
    const row=r.pages[0];assert.equal(row.status,'partial');assert.equal(row.styleScopes[0].matches[0].outsideCount,1);assert.equal(row.styleScopes[0].matches[1].outsideCount,0);
    for(const code of ['STYLE_SELECTOR_OUTSIDE_SCOPE','STYLE_SELECTOR_INVALID','STYLE_SCOPE_NOT_RESOLVED'])assert.ok(row.findings.some(f=>f.code===code));
  });
  await t.test('static targets, ignored reduced-motion and obscured text produce explicit findings',async()=>{
    const r=await run('no-change',[{...probe('static','#still',['default']),expectMotion:true},probe('persistent','#persistent',['reduced-motion'])]);
    assert.ok(r.pages[1].findings.some(f=>f.code==='MOTION_CHANGE_NOT_OBSERVED'));assert.ok(r.pages[2].findings.some(f=>f.code==='REDUCED_MOTION_ANIMATION_ACTIVE'));
    const obscured=await run('obscured',[{...probe('text','#obscured',['default']),textSelectors:['span']}]);assert.ok(obscured.pages[1].findings.some(f=>f.code==='MOTION_TEXT_OBSCURED_SAMPLE'));
  });
  await t.test('ambiguous, invalid and unfocusable targets stay partial; touch hover is not emulated',async()=>{
    const r=await run('invalid',[probe('ambiguous','.leak',['default']),probe('static','#still',['focus'])]);
    assert.equal(r.status,'partial');assert.equal(r.pages[1].motion.error.code,'MOTION_TARGET_NOT_UNIQUE');assert.equal(r.pages[2].motion.error.code,'MOTION_TARGET_NOT_FOCUSABLE');
    const invalid=await run('invalid-selector',[probe('invalid','[',['default'])]);assert.equal(invalid.pages[1].motion.status,'partial');
    const touch=await run('touch',[probe('card','#card',['hover'])],i=>{i.options.widths=[390];});assert.equal(touch.pages[1].motion.status,'unsupported');assert.equal(touch.pages[1].requests,0);assert.ok(touch.pages[1].findings.some(f=>f.code==='HOVER_UNAVAILABLE_ON_TOUCH'));
  });
});
test('real Edge page matrix detects layout, landing, image and request issues',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'site-audit-browser-'));let writes=0,protectedReads=0,redirectReads=0;
  const server=http.createServer((req,res)=>{
    const pathname=new URL(req.url,'http://localhost').pathname;
    if(req.method==='POST')writes++;
    if(pathname.startsWith('/admin/'))protectedReads++;
    if(pathname==='/foreign')redirectReads++;
    if(pathname==='/redirect'){res.writeHead(302,{location:'/foreign'});res.end();return;}
    if(pathname==='/missing.png'){res.writeHead(404);res.end();return;}
    res.setHeader('Content-Type','text/html; charset=utf-8');
    res.end(`<!doctype html><html><head>${pathname==='/fixed'?'':'<meta name="viewport" content="width=device-width,initial-scale=1">'}<style>body{margin:0}main{${pathname==='/fixed'?'width:1200px;':'width:100%;'}}@keyframes fade{from{opacity:.4}to{opacity:1}}h1{animation:fade 2s infinite} .hidden{display:none}</style></head><body><main><h1>${pathname==='/wrong'?'Wrong Organization':'Synthetic Association'}</h1><nav><a href="/category?siteId=20">News</a></nav><img src="/missing.png" width="80" height="80"><span class="hidden">hidden</span><svg width="20" height="20"><circle r="4" cx="8" cy="8"/></svg></main>${pathname==='/blocked'?'<script>fetch("/write",{method:"POST"}).catch(()=>{});fetch("/admin/delete").catch(()=>{});</script>':''}${pathname==='/delayed'?'<script>document.querySelector("main").style.display="none";setTimeout(()=>document.querySelector("main").style.display="block",250);</script>':''}</body></html>`);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await require('patchright').chromium.launch({channel:'msedge',headless:true});
  t.after(async()=>{await browser.close();await new Promise(resolve=>server.close(resolve));fs.rmSync(root,{recursive:true,force:true});});
  const host='127.0.0.1:'+server.address().port,base='http://'+host,s=snapshot(host);
  const deps={launch:async()=>({version:()=>browser.version(),newContext:o=>browser.newContext(o),close:async()=>{}})};
  async function run(name,mutate=()=>{}){
    const config=input(base+'/'+name+'?siteId=20');mutate(config);const out=path.join(root,name);await audit(config,s,out,deps);return JSON.parse(fs.readFileSync(path.join(out,'report.json')));
  }
  await t.test('responsive matrix keeps independent mobile viewport and screenshot hashes',async()=>{
    const r=await run('responsive');assert.equal(r.status,'observed');assert.equal(r.pages.length,2);
    for(const row of r.pages){assert.ok(row.dom.checks.every(c=>c.visibleCount===1));assert.ok(row.findings.some(f=>f.code==='VIEWPORT_IMAGE_NOT_DECODED'));assert.ok(row.findings.some(f=>f.code==='RESOURCE_HTTP_ERROR'));assert.ok(!row.findings.some(f=>f.code==='NARROW_LAYOUT_SCALED'));assert.equal(row.dom.animation.verification,'metadata-only');assert.ok(row.dom.animation.states.length);assert.equal(row.dom.animation.inlineSvgCount,1);assert.equal(require('../packages/domain/site/files.cjs').sha256(fs.readFileSync(path.join(root,'responsive',row.screenshot.file))),row.screenshot.sha256);}
    assert.equal(r.scope.visualAcceptance,'not-assessed');assert.equal(r.pages[1].dom.viewport.clientWidth,390);
  });
  await t.test('fixed width without viewport meta is reported as narrow scaling',async()=>{
    const r=await run('fixed',i=>{i.pages[0].motion=[{key:'main',selector:'main',states:['default'],timesMs:[0,50]}];});
    const narrow=r.pages.find(p=>p.width===390&&!p.motionKey),motion=r.pages.find(p=>p.width===390&&p.motionKey);
    assert.ok(narrow.findings.some(f=>f.code==='NARROW_LAYOUT_SCALED'));assert.equal(narrow.dom.viewport.meta,null);assert.equal(motion.motion.error.code,'MOTION_VIEWPORT_SCALED');assert.equal(motion.motion.frames.length,0);
  });
  await t.test('HTTP 200 is insufficient; hidden and invalid selectors fail checks',async()=>{
    const r=await run('wrong',i=>{i.options.widths=[390];i.pages[0].checks.push({key:'hidden',selector:'.hidden'},{key:'invalid',selector:'['});});
    assert.equal(r.pages[0].httpStatus,200);assert.ok(r.pages[0].findings.some(f=>f.code==='LANDING_TEXT_MISSING'));
    assert.deepEqual(r.pages[0].findings.filter(f=>f.code==='REQUIRED_ELEMENT_MISSING').map(f=>f.detail),['brand','hidden','invalid']);
  });
  await t.test('POST, protected GET and wrong-destination redirects never reach server',async()=>{
    const r=await run('blocked',i=>{i.options.widths=[390];i.options.settleMs=300;});assert.equal(r.status,'partial');assert.equal(writes,0);assert.equal(protectedReads,0);assert.equal(r.pages[0].blockedCount,2);
    const redirect=await run('redirect',i=>{i.options.widths=[390];});assert.equal(redirect.status,'partial');assert.equal(redirectReads,0);assert.ok(redirect.pages[0].blocked.some(b=>b.reason==='REDIRECT'));
  });
  await t.test('request budget makes evidence partial instead of complete',async()=>{
    const r=await run('budget',i=>{i.options.widths=[390];i.options.maxRequests=1;});assert.equal(r.status,'partial');assert.ok(r.pages[0].blocked.some(b=>b.reason==='REQUEST_BUDGET'));
  });
  await t.test('readiness waits for delayed branding and records missing readiness as partial',async()=>{
    const delayed=await run('delayed',i=>{i.options.widths=[390];i.pages[0].readySelector='h1';});assert.equal(delayed.pages[0].ready,'visible');assert.equal(delayed.pages[0].dom.expectedTextFound,true);
    const timeout=await run('not-ready',i=>{i.options.widths=[390];i.options.timeoutMs=500;i.pages[0].readySelector='#absent';});assert.equal(timeout.status,'partial');assert.ok(timeout.pages[0].findings.some(f=>f.code==='READINESS_NOT_CONFIRMED'));
  });
});
