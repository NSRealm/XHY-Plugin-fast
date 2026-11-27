'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {chromium}=require('patchright');
const {loginWithSms,capturePage}=require('./mms-login.cjs');
const {evaluationWorld}=require('./frame-reader.cjs');

const origin='https://mms.xiehuiyi.com';
const userId='6730324780572664537';
function fixture({sent=true,target='225',config=2}={}) {
  return `<!doctype html><meta charset="utf-8">
<div id="app"><div id="login"></div></div>
<script src="https://static.xiehuiyi.com/mms-vue/fixture-version/js/app.js"></script>
<script>
const vm={
 xhId:${JSON.stringify(target)},mmsLoginConfig:0,mobileCountDown:0,
 clickGetVerifyCode(){
  document.body.dataset.sends=String(Number(document.body.dataset.sends||0)+1);
  ${sent?'setTimeout(()=>{this.mobileCountDown=60;},40);':''}
 },
 async clickLoginByVerifyCode(){
  document.body.dataset.submits=String(Number(document.body.dataset.submits||0)+1);
  if(this.mobileCode!=='0123')throw Error('Unexpected synthetic code');
  const response=await fetch('https://qr.shanghuiyi.com/qr/loginByCode',{method:'POST'});
  const result=await response.json();if(result.errno!==0)return;
  document.querySelector('#app').__vue__={$store:{getters:{'identity/currentIdentity':{
   shId:'225',userId:'${userId}',memberId:'0',offerId:'0',companyId:'0',level:'1',
   chamberInfo:{name:'合成协会'},userInfo:{memberUser:{username:'合成申请人'}}
  }}}};
  window.Vue={ls:{get:key=>({authorization:'synthetic-token',z_token:'synthetic-z'})[key]}};
  location.hash='/home';
 }
};
document.querySelector('#login').__vue__=vm;
setTimeout(()=>{vm.mmsLoginConfig=${config};},80);
</script>`;
}

async function openFixture(context,settings={}) {
  const page=await context.newPage();
  let requests=0;
  await page.route('**/*',async route=>{
    const url=route.request().url();
    if(url==='https://qr.shanghuiyi.com/qr/loginByCode'){
      requests++;return route.fulfill({contentType:'application/json',headers:{'Access-Control-Allow-Origin':origin},body:'{"errno":0}'});
    }
    if(url==='https://static.xiehuiyi.com/mms-vue/fixture-version/js/app.js')
      return route.fulfill({contentType:'application/javascript',body:''});
    if(new URL(url).origin===origin)return route.fulfill({contentType:'text/html',body:fixture(settings)});
    return route.abort();
  });
  await page.goto(origin+'/#/login?xhId=225',{waitUntil:'domcontentloaded'});
  return {page,requests:()=>requests};
}

test('Patchright defaults to isolation while MMS explicitly reads its main-world Vue login and identity',async()=>{
  const browser=await chromium.launch({channel:'msedge',headless:true});
  try {
    const context=await browser.newContext(),{page,requests}=await openFixture(context);
    assert.equal(await evaluationWorld(page),'isolated');
    assert.equal(await page.evaluate(()=>typeof document.querySelector('#login').__vue__),'undefined');
    assert.equal(await capturePage(page),null);
    let queries=0;
    await loginWithSms(page,{shId:'225',mobile:'17000000001',superSession:{token:'synthetic-super',zToken:'synthetic-super-z'},log:()=>{},
      verificationTimeout:2000,fetcher:async()=>{
        queries++;assert.equal(await page.locator('body').getAttribute('data-sends'),'1');
        return {ok:true,status:200,json:async()=>({errno:0,data:'0123'})};
      }});
    assert.equal(queries,1);assert.equal(requests(),1);
    assert.equal(await page.locator('body').getAttribute('data-submits'),'1');
    const captured=await capturePage(page);
    assert.equal(captured.userId,userId);assert.equal(captured.shId,'225');
    assert.equal(captured.token,'synthetic-token');assert.equal(captured.version,'fixture-version');
    assert.equal(await page.evaluate(()=>document.querySelector('#login').__vue__.mobileCode,undefined,undefined,false),'');
    assert.equal(await page.evaluate(()=>typeof window.Vue),'undefined','MMS exceptions must not change default isolation');
  } finally {await browser.close();}
});

test('MMS Patchright flow rejects wrong targets, disabled SMS and missing send confirmation without retry',async()=>{
  const browser=await chromium.launch({channel:'msedge',headless:true});
  try {
    const context=await browser.newContext();
    for(const [settings,expected,sends] of [
      [{target:'999'},/不匹配/,null],[{config:4},/未启用/,null],[{sent:false},/未确认/, '1']
    ]){
      const {page,requests}=await openFixture(context,settings);let queries=0;
      await assert.rejects(loginWithSms(page,{shId:'225',mobile:'17000000001',verificationTimeout:200,log:()=>{},
        fetcher:async()=>{queries++;throw Error('must not query');}}),expected);
      assert.equal(queries,0);assert.equal(requests(),0);
      assert.equal(await page.locator('body').getAttribute('data-sends'),sends);
      assert.equal(await page.locator('body').getAttribute('data-submits'),null);
      await page.close();
    }
  } finally {await browser.close();}
});

test('root and standalone packages pin the same Patchright version with no Playwright dependency',()=>{
  for(const manifest of [require('./package.json'),require('./declare/package.json')]){
    assert.equal(manifest.dependencies.patchright,'1.63.0');
    assert.equal(manifest.dependencies.playwright,undefined);
  }
  assert.equal(require('patchright/package.json').version,'1.63.0');
  for(const lock of [require('./package-lock.json'),require('./declare/package-lock.json')]){
    assert.equal(lock.packages['node_modules/patchright'].version,'1.63.0');
    assert.equal(lock.packages['node_modules/patchright-core'].version,'1.63.0');
    assert.equal(lock.packages['node_modules/playwright'],undefined);
    assert.equal(lock.packages['node_modules/playwright-core'],undefined);
  }
});
