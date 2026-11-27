'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http');
const {audit,configure}=require('../packages/domain/site/page-audit.cjs');
const {configureCarousels,captureCarousel}=require('../packages/domain/site/carousel-audit.cjs');
const {digest}=require('../packages/domain/site/snapshot.cjs');
const {hash}=require('../packages/core/values.cjs');
const {sha256}=require('../packages/domain/site/files.cjs');
const target={shId:'10',siteId:'20'},identity={branchId:'0',adminId:'9007199254740993'};
const businessA='90071992547409930001',businessB='90071992547409930002';
function snapshot(domain){const s={schemaVersion:'site-inspect/v1',status:'verified',complete:true,target,identity:{shId:'10',...identity},site:{id:'20',shId:'10',domain},publicSettings:{},modules:[],categories:[],slides:{rows:[]},content:[],coverage:{modules:true,categories:true,slides:true}};s.snapshotDigest=digest(s);return s;}
function probe(extra={}){return {key:'hero',selector:'#hero',itemSelector:'.slide',identityAttribute:'data-business-id',expectedIds:[businessA,businessB],cloneSelector:'.clone',timesMs:[0,90],controls:[{key:'next',selector:'.next'}],...extra};}
function input(url,p=probe()){return {target,identity,pages:[{key:'home',kind:'home',url,expectedText:'Synthetic Association',checks:[],carousels:[p]}],options:{widths:[1000],height:900,settleMs:30,timeoutMs:5000}};}
test('carousel configuration bounds identities, selectors, timings, controls and context budget',()=>{
  for(const change of [{expectedIds:[1]},{expectedIds:['a','a']},{identityAttribute:'src'},{identityAttribute:'data-a]'}, {timesMs:[0,10001]},{timesMs:[10,20]},{timesMs:[0,0]},{selector:''},{itemSelector:''},{cloneSelector:''},{expectAutoChange:'yes'},{controls:[{key:'next',selector:''}]}])assert.throws(()=>configureCarousels([probe(change)]),{code:'INVALID_INPUT'});
  assert.throws(()=>configureCarousels([probe(),probe()]),{code:'INVALID_INPUT'});
  const i=input('https://example.test');i.options.widths=[390,1000,1400];i.pages[0].motion=[{key:'a',selector:'#a'},{key:'b',selector:'#b'}];i.pages[0].carousels.push(probe({key:'second'}));i.pages.push({...i.pages[0],key:'article'});assert.throws(()=>configure(i,snapshot('example.test')),{code:'INVALID_INPUT'});
});
test('Edge carousel evidence separates business inventory, clones and visible image changes',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'site-carousel-'));let writes=0,clicks=0;
  const image='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="80"><rect width="200" height="80" fill="blue"/></svg>');
  function html(mode){
    const slide=(id,cls='',style='')=>`<div class="slide ${cls}" ${id===null?'':`data-business-id="${id}"`} style="${style}"><img src="${image}"></div>`;
    return `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><h1>Synthetic Association</h1><style>
      #hero{position:relative;width:300px;height:120px;overflow:hidden}.slide{position:absolute;inset:0}.slide img{width:200px;height:80px}.next{position:absolute;bottom:0;right:0}.animated{animation:color .15s infinite alternate}@keyframes color{to{opacity:.4}}
      </style><section id="hero">
      ${slide(mode==='missing-id'?null:businessA,'first'+(mode==='pixel-only'?' animated':''))}
      ${slide(businessB,'second',mode==='lazy'?'left:400px':'display:none')}
      ${mode==='clone'||mode==='unmarked'?slide(businessA,mode==='clone'?'clone':'swiper-slide-duplicate','display:none'):''}
      ${mode==='orphan'?slide('orphan','clone','display:none'):''}
      ${mode==='unexpected'?slide('extra','','display:none'):''}
      ${mode==='many'?Array.from({length:201},()=>slide(businessA,'clone','display:none')).join(''):''}
      <button type="button" class="next" ${mode==='disabled'?'disabled':''} onclick="fetch('/clicked',{method:'POST'})">Next</button>
      ${mode==='duplicate-control'?'<button class="next">Duplicate</button>':''}
      </section><a id="detail" href="/target">Detail</a>${mode==='root-duplicate'?'<section id="hero"></section>':''}
      <script>
      ${mode==='auto'?`window.addEventListener('test-start-auto',()=>setTimeout(()=>{document.querySelector('.first').style.display='none';document.querySelector('.second').style.display='block';document.documentElement.dataset.autoComplete='yes'},0),{once:true});`:''}
      ${mode==='broken'?`document.querySelector('.first img').src='/missing.png';`:''}
      ${mode==='lazy'?`document.querySelector('.second img').src='/missing.png';`:''}
      </script>`;
  }
  const server=http.createServer((req,res)=>{if(req.method!=='GET')writes++;if(req.url==='/clicked')clicks++;if(req.url==='/missing.png'){res.writeHead(404);res.end();return;}res.setHeader('Content-Type','text/html; charset=utf-8');res.end(html(req.url.slice(1)));});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await require('patchright').chromium.launch({channel:'msedge',headless:true});
  t.after(async()=>{await browser.close();await new Promise(resolve=>server.close(resolve));fs.rmSync(root,{recursive:true,force:true});});
  const host='127.0.0.1:'+server.address().port,base='http://'+host;let sequence=0;
  async function run(mode,extra={},mutate=()=>{}){
    const i=input(base+'/'+mode,probe(extra));mutate(i);const out=path.join(root,'run-'+(++sequence));
    const newContext=async options=>{
      const context=await browser.newContext(options);
      if(mode==='auto'){
        const newPage=context.newPage.bind(context);
        context.newPage=async()=>{
          const page=await newPage(),goto=page.goto.bind(page),screenshot=page.screenshot.bind(page);let started=false;
          // Reproduce a first capture later than the old 650 ms page-load timer.
          page.goto=async(...args)=>{const response=await goto(...args);await page.waitForTimeout(800);return response;};
          page.screenshot=async options=>{
            const bytes=await screenshot(options);
            if(options.clip&&!started){
              started=true;
              // Control only fixture timing; retain the real collector, DOM and screenshots.
              await page.evaluate(()=>window.dispatchEvent(new Event('test-start-auto')));
              await page.locator('html[data-auto-complete="yes"]').waitFor({state:'attached',timeout:5000});
            }
            return bytes;
          };
          return page;
        };
      }
      return context;
    };
    await audit(i,snapshot(host),out,{launch:async()=>({version:()=>browser.version(),newContext,close:async()=>{}})});
    const report=JSON.parse(fs.readFileSync(path.join(out,'report.json'))),{reportHash,...body}=report;assert.equal(reportHash,hash(body));
    assert.equal(report.carouselSourceSha256,sha256(fs.readFileSync(path.resolve(__dirname,'../packages/domain/site/carousel-audit.cjs'))));
    const rows=report.pages.filter(p=>p.carouselKey);for(const row of rows)for(const f of row.carousel.frames)if(f.screenshot)assert.equal(sha256(fs.readFileSync(path.join(out,f.screenshot.file))),f.screenshot.sha256);
    return {report,rows,c:rows[0].carousel};
  }
  await t.test('clones map to existing string IDs and do not add business items on desktop or narrow view',async()=>{
    const {report,rows}=await run('clone',{},i=>{i.options.widths=[1000,390];});assert.equal(report.status,'observed',JSON.stringify(report.pages));assert.equal(report.schemaVersion,'site-page-audit/v2');assert.equal(report.pages.length,4);
    for(const row of rows){const c=row.carousel;assert.equal(c.inventoryMatched,true);assert.equal(c.autoChange,'not-observed');for(const f of c.frames){assert.equal(f.domItemCount,3);assert.equal(f.cloneCount,1);assert.deepEqual(f.ids,[businessA,businessB]);assert.deepEqual(f.visibleImageIds,[businessA]);assert.equal(f.controls[0].behavior,'not-tested');}}
    assert.equal(writes,0);assert.equal(clicks,0);
  });
  await t.test('auto change follows visible image identities even when both entries reuse the same image',async()=>{
    const {c}=await run('auto',{timesMs:[0,900,1150],expectAutoChange:true});assert.equal(c.inventoryMatched,true);assert.equal(c.autoChange,'observed');assert.equal(c.visibleImageIdsChanged,true);assert.deepEqual(c.frames[0].visibleImageIds,[businessA]);assert.deepEqual(c.frames.at(-1).visibleImageIds,[businessB]);
  });
  await t.test('carousel and explicit link checks retain independent rows and source associations',async()=>{
    const {report,rows}=await run('static',{},i=>{i.pages[0].linkChecks=[{key:'detail',selector:'#detail',expectedUrl:base+'/target',expectedText:'Synthetic Association',contentSelector:'h1'}];});
    assert.equal(report.schemaVersion,'site-page-audit/v3');assert.equal(report.pages.length,3);assert.equal(rows.length,1);assert.deepEqual(report.linkSummary,{planned:1,inspected:1,destinations:1,verified:1});assert.equal(report.pages[2].sourceCaptureIndex,0);assert.equal(report.pages[0].linkChecks[0].destinationCaptureIndex,2);
  });
  await t.test('motion of one image never substitutes for a business slide change',async()=>{
    const {c}=await run('pixel-only',{timesMs:[0,230,470],expectAutoChange:true});assert.equal(c.autoChange,'not-observed');assert.equal(c.visibleImageIdsChanged,false);assert.ok(c.findings.some(f=>f.code==='CAROUSEL_AUTO_CHANGE_NOT_OBSERVED'));
  });
  await t.test('unmarked duplicates, missing identities and orphan clones remain inconclusive',async()=>{
    for(const [mode,code] of [['unmarked','CAROUSEL_ORIGINAL_ID_AMBIGUOUS'],['missing-id','CAROUSEL_IDENTITY_MISSING'],['orphan','CAROUSEL_CLONE_WITHOUT_ORIGINAL']]){const {c,report}=await run(mode);assert.equal(report.status,'partial');assert.equal(c.autoChange,'inconclusive');assert.equal(c.inventoryMatched,false);assert.ok(c.findings.some(f=>f.code===code));}
  });
  await t.test('declared inventory mismatch and visible broken images cannot verify automatic change',async()=>{
    const unexpected=await run('unexpected');assert.equal(unexpected.c.inventoryMatched,false);assert.ok(unexpected.c.findings.some(f=>f.code==='CAROUSEL_UNEXPECTED_ITEMS'));
    const missing=await run('static',{expectedIds:[businessA,businessB,'missing']});assert.ok(missing.c.findings.some(f=>f.code==='CAROUSEL_EXPECTED_ITEMS_MISSING'));
    const broken=await run('broken');assert.equal(broken.c.autoChange,'inconclusive');assert.ok(broken.c.findings.some(f=>f.code==='CAROUSEL_VISIBLE_IMAGE_NOT_DECODED'));
    const lazy=await run('lazy');assert.ok(!lazy.c.findings.some(f=>f.code==='CAROUSEL_VISIBLE_IMAGE_NOT_DECODED'));assert.deepEqual(lazy.c.frames[0].visibleImageIds,[businessA]);assert.equal(lazy.c.networkComplete,false);assert.equal(lazy.c.autoChange,'inconclusive');assert.equal(lazy.report.status,'partial');
  });
  await t.test('controls are sampled without clicking; invalid and duplicate selectors are retained',async()=>{
    const disabled=await run('disabled');assert.ok(disabled.c.findings.some(f=>f.code==='CAROUSEL_CONTROL_UNAVAILABLE_SAMPLE'));assert.equal(disabled.c.controlsBehavior,'not-tested');
    const duplicate=await run('duplicate-control');assert.equal(duplicate.c.status,'partial');assert.ok(duplicate.c.findings.some(f=>f.code==='CAROUSEL_CONTROL_NOT_UNIQUE'));
    const invalid=await run('static',{controls:[{key:'invalid',selector:'['}]});assert.equal(invalid.c.status,'partial');assert.equal(invalid.c.frames[0].controls[0].error,'INVALID_SELECTOR');assert.equal(clicks,0);
  });
  await t.test('ambiguous roots, invalid item selectors and truncation cannot become complete samples',async()=>{
    const root=await run('root-duplicate');assert.equal(root.c.error.code,'CAROUSEL_ROOT_NOT_UNIQUE');
    const invalid=await run('static',{itemSelector:'['});assert.equal(invalid.c.status,'partial');assert.equal(invalid.c.frames.length,0);
    const many=await run('many');assert.equal(many.c.status,'partial');assert.ok(many.c.findings.some(f=>f.code==='CAROUSEL_SAMPLE_TRUNCATED'));
  });
  await t.test('later screenshot failure preserves earlier frames and never reports completed change',async()=>{
    const context=await browser.newContext({viewport:{width:1000,height:900}});try{
      const page=await context.newPage();await page.setContent(html('static'));let captures=0;
      const proxy={locator:s=>page.locator(s),evaluate:(...args)=>page.evaluate(...args),viewportSize:()=>page.viewportSize(),waitForTimeout:t=>page.waitForTimeout(t),screenshot:args=>++captures===2?Promise.reject(Error('synthetic screenshot failure')):page.screenshot(args)};
      const out=path.join(root,'failure');fs.mkdirSync(out);const c=await captureCarousel(proxy,probe(),out,'partial',1500);
      assert.equal(c.status,'partial');assert.equal(c.autoChange,'inconclusive');assert.equal(c.frames.length,2);assert.ok(c.frames[0].screenshot);assert.equal(c.frames[1].screenshot,undefined);
    }finally{await context.close();}
  });
});
