const {test}=require('node:test');
const assert=require('node:assert/strict');
const {scopeParams,encodeParams,buildRequest,apiRequest,protect,capturePage}=require('./shy-api.cjs');
const {sign}=require('./sign.cjs');
const {parseArgs,runLoginBrowser}=require('./shy-api.cjs');
const {EventEmitter}=require('node:events');
const s={schema:1,token:'fake-auth-secret',zToken:'fake-z-secret',shId:'225',adminId:'123',branchId:'0',version:'5.8.0.0914.1137',cookies:[]};

function browserFixture() {
  const browser=new EventEmitter();
  browser.connected=true;browser.closeCalls=0;
  browser.isConnected=()=>browser.connected;
  browser.close=async()=>{browser.closeCalls++;browser.connected=false;browser.emit('disconnected');};
  return browser;
}
test('keep-open is a login-only switch and consumes no following option',()=>{
  assert.deepEqual(parseArgs(['login','--keep-open','--mobile','17000000000','--chamber','测试']),
    {command:'login',o:{'keep-open':true,mobile:'17000000000',chamber:'测试'}});
  assert.equal(parseArgs(['login']).o['keep-open'],undefined);
  for(const args of [['status','--keep-open'],['login','--keep-open','false'],['login','--keep-open','--keep-open']])
    assert.throws(()=>parseArgs(args));
});

test('auto-slider composes with keep-open and is a login-only boolean',()=>{
 assert.deepEqual(parseArgs(['login','--chamber','测试','--auto-slider','--keep-open']),
  {command:'login',o:{chamber:'测试','auto-slider':true,'keep-open':true}});
 for(const args of [['request','--auto-slider'],['login','--auto-slider','--auto-slider'],['login','--auto-slider','false']])
  assert.throws(()=>parseArgs(args));
});
test('successful login normally closes the browser; failure closes it even with keep-open',async()=>{
  const browser=browserFixture();
  assert.equal(await runLoginBrowser(browser,async()=>s),s);
  assert.equal(browser.closeCalls,1);
  const failed=browserFixture();let logged=false;
  await assert.rejects(runLoginBrowser(failed,async()=>{throw Error('save failed');},
    {keepOpen:true,log:()=>{logged=true;}}),/save failed/);
  assert.equal(failed.closeCalls,1);assert.equal(logged,false);
});
test('keep-open preserves a saved login until user closes the browser',async()=>{
  const browser=browserFixture();let saved=false,finished=false;
  const pending=runLoginBrowser(browser,async()=>{saved=true;return s;},{keepOpen:true,log:()=>{}})
    .then(value=>{finished=true;return value;});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(saved,true);assert.equal(finished,false);assert.equal(browser.closeCalls,0);
  browser.connected=false;browser.emit('disconnected');
  assert.equal(await pending,s);assert.equal(browser.listenerCount('disconnected'),0);
});
test('keep-open does not hang if browser disconnects just before the wait',async()=>{
  const browser=browserFixture();
  assert.equal(await runLoginBrowser(browser,async()=>s,{keepOpen:true,log:()=>{browser.connected=false;}}),s);
  assert.equal(browser.listenerCount('disconnected'),0);
});
test('scope rejects wrong chamber/branch and injects before signing',()=>{
  assert.throws(()=>scopeParams({shId:'216'},s),/不一致/);
  assert.throws(()=>scopeParams({branchId:7},{...s,branchId:'8'}),/不一致/);
  const r=buildRequest(s,'json','/user/memberList',{page:1});
  const p=JSON.parse(r.init.body);assert.equal(p.shId,'225');
  assert.equal(r.init.headers.sign,sign(p,Number(r.init.headers.signTimeStamp)).sign);
  assert.deepEqual(scopeParams([{memberId:'1'}],s),[{memberId:'1',shId:'225'}]);
});
test('encoding and fixed origin prevent redirect/credential leakage',()=>{
  assert.equal(encodeParams({a:['中','b'],n:null,z:0,f:false}), 'a%5B0%5D=%E4%B8%AD&a%5B1%5D=b&n=&z=0&f=false');
  for(const p of ['https://example.com','//example.com','/../x','/x?next=1','/x\\y'])assert.throws(()=>buildRequest(s,'get',p,{}));
  const r=buildRequest(s,'form','/chamber_branch/add',{branchName:'中文 & 名称',branchType:2});
  assert.equal(r.init.redirect,'error');assert.equal(new URLSearchParams(r.init.body).get('branchName'),'中文 & 名称');
});
test('expired HTTP/body responses stop once without retry',async()=>{
  for(const response of [{status:401,ok:false},{status:200,ok:true,json:async()=>({errno:556})}]){
    let calls=0,expired=0;
    await assert.rejects(apiRequest(s,'json','/user/memberList',{}, {fetcher:async()=>{calls++;return response;},expire:()=>expired++}),e=>e.exitCode===3);
    assert.equal(calls,1);assert.equal(expired,1);
  }
  let calls=0;
  await assert.rejects(apiRequest(s,'form','/user/depart',{}, {fetcher:async()=>{calls++;throw Error('network');}}),/未知/);
  assert.equal(calls,1);
});
test('response credentials redacted; business error handled',async()=>{
  const result=await apiRequest(s,'get','/user/memberDetail',{}, {fetcher:async()=>({status:200,ok:true,json:async()=>({errno:0,data:{token:'another-secret',text:s.token}})})});
  assert.equal(result.data.token,'[REDACTED]');assert.equal(result.data.text,'[REDACTED]');
  await assert.rejects(apiRequest(s,'get','/user/memberDetail',{}, {fetcher:async()=>({status:200,ok:true,json:async()=>({errno:403,errmsg:'denied'})})}),/403/);
});
test('Windows DPAPI round trip and corrupted ciphertext failure',()=>{
  const text=Buffer.from('synthetic credential 测试').toString('base64');
  const encrypted=protect('protect',text);assert.notEqual(encrypted,text);
  assert.equal(protect('unprotect',encrypted),text);
  assert.throws(()=>protect('unprotect','invalid'),/失败/);
});
test('private directory ACL can be restricted',()=>{
  const fs=require('node:fs'),path=require('node:path');
  const dir=path.join(__dirname,'.private');fs.mkdirSync(dir,{recursive:true});
  assert.equal(protect('acl','',dir),'OK');
});
test('browser capture waits for login and identity, only selected fields',async()=>{
  const {chromium}=require('patchright');const browser=await chromium.launch({channel:'msedge',headless:true});
  try{
    const context=await browser.newContext();
    await context.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<html><script src="https://static.xiehuiyi.com/console-vue/5.8.0.0914.1137/js/test.js"></script></html>'}));
    const page=await context.newPage();await page.goto('https://www.shanghuiyi.com/console/#/login');
    await page.evaluate(()=>{localStorage.setItem('_XHY_AUTHORIZATION_','fixture');localStorage.setItem('_XHY_Z_TOKEN_','fixture-z');localStorage.setItem('shId','225');localStorage.setItem('_XHY_ADMIN_ID_','123');localStorage.setItem('unrelatedPrivateData','not-captured');});
    assert.equal(await capturePage(page),null);
    await page.goto('https://www.shanghuiyi.com/console/#/dashboard/home');assert.equal(await capturePage(page),null);
    await page.evaluate(()=>localStorage.setItem('currentIdentity',JSON.stringify({branchId:0,roleLevel:3})));
    const captured=await capturePage(page);assert.equal(captured.shId,'225');assert.equal(captured.version,s.version);assert.equal(captured.unrelatedPrivateData,undefined);
  }finally{await browser.close();}
});

const {createMobileStore,resolveLoginMobile,maskedMobile}=require('./mobile-store.cjs');
function mobileFixture(t) {
  const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'shy-mobile-test-'));
  t.after(()=>{for(const file of fs.readdirSync(directory))fs.unlinkSync(path.join(directory,file));fs.rmdirSync(directory);});
  const codec=(action,input)=>action==='acl'?'OK':action==='protect'?'cipher:'+input:input.slice(7);
  return {directory,codec,store:createMobileStore({directory,protect:codec})};
}
test('default mobile is saved separately, replaced explicitly, masked and forgotten',t=>{
  const {directory,store}=mobileFixture(t),fs=require('node:fs'),path=require('node:path');
  assert.equal(store.load(),null);store.save('17000000000');
  assert.equal(store.load(),'17000000000');assert.equal(maskedMobile(store.load()),'170****0000');
  assert.ok(!fs.readFileSync(path.join(directory,'login-mobile.dpapi'),'utf8').includes('17000000000'));
  fs.writeFileSync(path.join(directory,'super-session.dpapi'),'unrelated');
  store.save('17000000001');assert.equal(store.load(),'17000000001');
  assert.throws(()=>store.save(17000000000),/11位/);assert.equal(store.load(),'17000000001');
  assert.equal(store.forget(),true);assert.equal(store.load(),null);assert.equal(store.forget(),false);
  assert.equal(fs.readFileSync(path.join(directory,'super-session.dpapi'),'utf8'),'unrelated');
});
test('mobile encryption failures and concurrent writes preserve previous configuration',t=>{
  const {directory,codec,store}=mobileFixture(t),fs=require('node:fs'),path=require('node:path');
  store.save('17000000000');
  const failing=createMobileStore({directory,protect:(action,input)=>{
    if(action==='protect')throw Error('private value');return codec(action,input);
  }});
  assert.throws(()=>failing.save('17000000001'),e=>e.message.includes('原配置未更改')&&!e.message.includes('private value'));
  fs.writeFileSync(path.join(directory,'login-mobile.lock'),'');
  assert.throws(()=>store.save('17000000001'),/正在更新/);assert.equal(store.load(),'17000000000');
});
test('mobile decryption failure and malformed data are not treated as missing configuration',t=>{
  const {directory,store,codec}=mobileFixture(t),fs=require('node:fs'),path=require('node:path');
  store.save('17000000000');
  const broken=createMobileStore({directory,protect:()=>{throw Error('secret');}});
  assert.throws(()=>broken.load(),e=>e.message.includes('DPAPI')&&!e.message.includes('secret'));
  for(const data of [{schema:2,mobile:'17000000000'},{schema:1,mobile:'bad'}]) {
    fs.writeFileSync(path.join(directory,'login-mobile.dpapi'),codec('protect',Buffer.from(JSON.stringify(data)).toString('base64')));
    assert.throws(()=>store.load(),/内容无效/);
  }
});
test('saved mobile requires explicit chamber; explicit mobile overrides without reading saved configuration',()=>{
  let calls=0;const load=()=>{calls++;return '17000000000';};
  assert.equal(resolveLoginMobile({},load),undefined);assert.equal(calls,0);
  assert.equal(resolveLoginMobile({chamber:'四川省中医药学会'},load),'17000000000');assert.equal(calls,1);
  assert.equal(resolveLoginMobile({mobile:'17000000001',chamber:'四川省中医药学会'},load),'17000000001');assert.equal(calls,1);
  assert.throws(()=>resolveLoginMobile({mobile:'bad',chamber:'测试'},load),/11位/);assert.equal(calls,1);
  assert.throws(()=>resolveLoginMobile({chamber:'测试'},()=>null),/import-mobile/);
  assert.throws(()=>resolveLoginMobile({chamber:'测试'},()=>{throw Error('DPAPI failure');}),/DPAPI/);
  assert.throws(()=>resolveLoginMobile({mobile:'17000000000'},load),/--chamber/);
});

test('mobile store works with real Windows DPAPI without writing plaintext',t=>{
  const {directory}=mobileFixture(t),fs=require('node:fs'),path=require('node:path');
  const store=createMobileStore({directory,protect});
  store.save('17000000000');assert.equal(store.load(),'17000000000');
  assert.ok(!fs.readFileSync(path.join(directory,'login-mobile.dpapi'),'utf8').includes('17000000000'));
  store.forget();assert.equal(store.load(),null);
});
