'use strict';
const {sign}=require('./sign.cjs');
const {encodeParams,runLoginBrowser}=require('./shy-api.cjs');
function parseLosslessJson(text){
 return JSON.parse(String(text).replace(/^\uFEFF/,''),(_k,v,ctx)=>{
  if(typeof v==='number'&&ctx&&typeof ctx.source==='string'&&/^-?\d+$/.test(ctx.source)){
   const n=BigInt(ctx.source);
   if(n>BigInt(Number.MAX_SAFE_INTEGER)||n<BigInt(Number.MIN_SAFE_INTEGER))return ctx.source;
  }
  return v;
 });
}
const {getSmsCode,sliderResultMessage}=require('./sms-code.cjs');
const {maskedMobile}=require('./mobile-store.cjs');
const {normalizeSelector,normalizeSession,id}=require('./mms-session.cjs');
const ORIGIN='https://mms.xiehuiyi.com';
// Vue custom properties and Vue.ls exist only in the page's main world.
// Pin the Patchright fourth argument here; never disable isolation globally.
async function evaluateMmsPage(page,fn,arg) {
  if(new URL(page.url()).origin!==ORIGIN)throw Error('MMS 页面来源不匹配，已停止组件操作。');
  try{return await page.evaluate(fn,arg,undefined,false);}
  catch{throw Error('MMS 页面组件读取或操作失败，请核对页面状态；未自动重试。');}
}


function resolveSource({selector,adminStore,mobileStore}) {
  const query=normalizeSelector({shId:selector.shId});
  const admin=adminStore.load({...query,branchId:selector.branchId,adminId:selector.adminId});
  if(!admin)throw Error('未找到目标协会后台会话；尚未打开浏览器或发送短信。');
  let mobile=admin.loginMobile,source='admin-session';
  if(mobile===undefined){mobile=mobileStore.load();source='shared-backend-mobile';}
  if(!/^1\d{10}$/.test(mobile||''))throw Error('后台旧会话没有登录手机号，且未保存有效默认号码；请先运行 import-mobile.ps1。');
  return {shId:query.shId,mobile,mobileSource:source,chamberName:admin.chamberName,sourceAdminId:String(admin.adminId),sourceBranchId:String(admin.branchId??'0')};
}
function sourceSummary(s){return {shId:s.shId,chamberName:s.chamberName,sourceAdminId:s.sourceAdminId,sourceBranchId:s.sourceBranchId,mobile:maskedMobile(s.mobile),mobileSource:s.mobileSource};}

// 调用官方组件发送短信；反机器人参数和腾讯验证码由页面自身处理。
async function loginWithSms(page,{shId,mobile,superSession,verificationTimeout=300000,autoSlider=false,sliderAttempt,fetcher,expire,log=console.error}) {
  id(shId,'shId');if(!/^1\d{10}$/.test(mobile))throw Error('MMS 登录手机号无效。');
  await page.waitForFunction(()=>Array.from(document.querySelectorAll('*')).some(el=>{
    const v=el.__vue__;return v&&typeof v.clickGetVerifyCode==='function'&&typeof v.clickLoginByVerifyCode==='function';
  }),{},{timeout:30000});
  // Vue 组件会先挂载，再异步读取协会登录配置；不能把初始值0当作短信被禁用。
  try{await page.waitForFunction(()=>Array.from(document.querySelectorAll('*')).some(el=>{
    const v=el.__vue__;return v&&typeof v.clickGetVerifyCode==='function'&&typeof v.clickLoginByVerifyCode==='function'&&Number(v.mmsLoginConfig)>0;
  }),{},{timeout:30000});}catch{throw Error('MMS 登录配置尚未就绪或未启用登录，尚未发送短信。');}
  const prepared=await evaluateMmsPage(page,({mobile,shId})=>{
    const v=Array.from(document.querySelectorAll('*')).map(el=>el.__vue__).find(v=>v&&typeof v.clickGetVerifyCode==='function'&&typeof v.clickLoginByVerifyCode==='function');
    if(!v||String(v.xhId)!==shId)return 'target-mismatch';
    if(!(Number(v.mmsLoginConfig)&2))return 'sms-disabled';
    if(v.mobileCountDown>0)return 'already-sent';
    v.activeName='2';v.mobile=mobile;v.mobileCode='';return 'ready';
  },{mobile,shId:String(shId)});
  if(prepared!=='ready')throw Error(prepared==='sms-disabled'?'目标 MMS 尚未启用短信登录。':prepared==='already-sent'?'短信验证码仍在倒计时中，请稍候或确认页面状态。':'MMS 登录页面与目标协会不匹配。');
  // 倒计时仅在短信发送接口 errno=0 后设置；在触发前开始观察，避免短提示丢失。
  let smsConfirmed=false;
  const sent=page.waitForFunction(({mobile,shId})=>{
    const v=Array.from(document.querySelectorAll('*')).map(el=>el.__vue__).find(v=>v&&typeof v.clickGetVerifyCode==='function'&&typeof v.clickLoginByVerifyCode==='function');
    return !!v&&String(v.xhId)===shId&&v.mobile===mobile&&v.mobileCountDown>0;
  },{mobile,shId:String(shId)},{timeout:verificationTimeout}).then(()=>{smsConfirmed=true;return true;},()=>false);
  try{await evaluateMmsPage(page,()=>{
    const v=Array.from(document.querySelectorAll('*')).map(el=>el.__vue__).find(v=>v&&typeof v.clickGetVerifyCode==='function'&&typeof v.clickLoginByVerifyCode==='function');
    // 不 await 网络/验证码回调；同步异常仍由 evaluate 抛出。
    v.clickGetVerifyCode();
  });}catch{throw Error('MMS 短信发送未完成，未查询验证码；不自动重试。');}
  log('已请求 MMS 短信。若出现验证码，请在专用窗口完成验证；发送成功后自动取码。');
  if(autoSlider){try{log(sliderResultMessage(await (sliderAttempt||require('./captcha-slider.cjs').attemptSlider)(page,{isSmsSent:()=>smsConfirmed})));}catch{log('自动滑块未完成，等待人工验证；不自动重试。');}}
  if(!await sent)throw Error('未确认 MMS 短信发送成功，已停止取码及登录；不自动重试。');
  log('MMS 短信发送成功，正在调用超管取码接口。');
  let code=await getSmsCode(mobile,superSession,{fetcher,expire});
  try{
    const response=page.waitForResponse(r=>{
      const url=new URL(r.url());return url.origin==='https://qr.shanghuiyi.com'&&url.pathname==='/qr/loginByCode'&&r.request().method()==='POST';
    },{timeout:30000}).then(async r=>{
      try{const data=await r.json();return {ok:r.ok(),status:r.status(),errno:data?.errno};}
      catch{return {ok:false,status:r.status()};}
    },()=>null);
    const submitted=await evaluateMmsPage(page,async({mobile,shId,code})=>{
      const v=Array.from(document.querySelectorAll('*')).map(el=>el.__vue__).find(v=>v&&typeof v.clickGetVerifyCode==='function'&&typeof v.clickLoginByVerifyCode==='function');
      if(!v||String(v.xhId)!==shId||v.mobile!==mobile)return false;
      v.mobileCode=code;
      try{await v.clickLoginByVerifyCode();return true;}finally{v.mobileCode='';}
    },{mobile,shId:String(shId),code});
    if(!submitted)throw Error('target changed');
    const result=await response;
    if(!result||!result.ok||(result.errno!==0&&result.errno!=='0'))throw Error('login rejected');
  }catch{throw Error('MMS 登录提交未完成，未自动重试；请检查页面错误及目标身份。');}
  finally{code=null;}
}

async function capturePage(page) {
  const url=new URL(page.url());
  if(url.origin!==ORIGIN||/^#\/login(?:[/?]|$)/.test(url.hash))return null;
  return evaluateMmsPage(page,()=>{
    const vm=document.querySelector('#app')?.__vue__,store=vm?.$store;
    const current=store?.getters['identity/currentIdentity'];
    const ls=window.Vue?.ls;
    const token=ls?.get('authorization'),zToken=ls?.get('z_token');
    if(!current?.shId||!current?.userId||!token||!zToken)return null;
    const version=Array.from(document.scripts).map(s=>s.src).find(s=>s.includes('/mms-vue/'))?.match(/\/mms-vue\/([^/]+)\//)?.[1];
    if(!version)return null;
    const user=current.userInfo?.memberUser||{};
    return {schema:1,kind:'mms',token,zToken,version,shId:current.shId,userId:current.userId,memberId:current.memberId,offerId:current.offerId,companyId:current.companyId,level:current.level,
      chamberName:current.chamberInfo?.name||current.chamberInfo?.shortName||'',username:user.username||'',userAgent:navigator.userAgent};
  });
}
function expiredError(){const e=Error('MMS 申请人会话已过期，请重新运行 mms-cli.cjs login；未自动升级身份或重试。');e.exitCode=3;return e;}
async function verifySession(input,{fetcher=fetch,timeout=30000,expire=()=>{},allowExpired=false}={}) {
  const s=normalizeSession(input);if(s.expired&&!allowExpired)throw expiredError();
  const params={shId:s.shId,userId:s.userId,memberId:s.memberId==='0'?'':s.memberId,offerId:s.offerId==='0'?'':s.offerId};
  const url='https://www.shanghuiyi.com/mms/my/userInfo?'+encodeParams(params);
  let res,data;
  try{res=await fetcher(url,{method:'GET',redirect:'error',signal:AbortSignal.timeout(timeout),headers:{Accept:'application/json',Authorization:'Bearer '+s.token,'Z-TOKEN':s.zToken,Origin:ORIGIN,Referer:ORIGIN+'/',...(s.userAgent?{'User-Agent':s.userAgent}:{}),...sign(params)}});}catch{throw Error('MMS 只读核验连接失败，结果未知，未自动重试。');}
  if([401,556].includes(res.status)){expire(input);throw expiredError();}
  try{data=typeof res.text==='function'?parseLosslessJson(await res.text()):await res.json();}catch{throw Error('MMS 核验响应不是 JSON，结果未知，未自动重试。');}
  if(!data||typeof data!=='object'||Array.isArray(data))throw Error('MMS 核验响应不是 JSON 对象，结果未知，未自动重试。');
  if(data.errno===401||data.errno==='401'||data.errno===556||data.errno==='556'){expire(input);throw expiredError();}
  if(data.errno===496||data.errno==='496')throw Object.assign(Error('MMS 服务端要求更新版本，请重新登录后核对；未重试。'),{code:'CONSOLE_VERSION_REQUIRED'});
  if(!res.ok||!Object.hasOwn(data,'errno')||(data.errno!==0&&data.errno!=='0')||!data.data||typeof data.data!=='object'||Array.isArray(data.data)||!Object.keys(data.data).length)throw Error('MMS 核验失败：HTTP '+res.status+'，errno='+String(data?.errno)+'；未重试。');
  // 服务端若回传用户/协会标识，必须与页面选定身份相符。只返回核验结论，不输出业务详情。
  for(const [key,value] of [['shId',data.data.shId],['shId',data.data.memberUser?.shId],['userId',data.data.userId],['userId',data.data.memberUser?.id]]) {
    if(value!==undefined&&value!==null&&id(value,key)!==s[key])throw Error('MMS 服务端返回身份与选定申请人不一致，未保存会话。');
  }
  return {verified:true,verifiedAt:new Date().toISOString(),endpoint:'/mms/my/userInfo'};
}
async function collectSession({browser,page,store,source,selector,timeout=600000,capture=capturePage,verify=verifySession,log=console.error,sleep=ms=>new Promise(r=>setTimeout(r,ms))}) {
  const query=normalizeSelector(selector),deadline=Date.now()+timeout;let previous='',stable=0;
  while(Date.now()<deadline){
    if(!browser.isConnected()||page.isClosed())throw Error('MMS 登录窗口已关闭，未保存新会话。');
    let raw=null;try{raw=await capture(page);}catch{}
    if(raw){
      const s=normalizeSession(raw),key=JSON.stringify(s);stable=key===previous?stable+1:0;previous=key;
      if(stable>=2){
        if(!Object.entries(query).every(([k,v])=>s[k]===v))throw Error('MMS 登录身份与指定目标不匹配，未覆盖缓存。');
        const checked=await verify(s);
        // 核验期间用户可能切换身份；再次采集后才保存。
        const after=await capture(page);if(!after||JSON.stringify(normalizeSession(after))!==key)throw Error('MMS 身份在核验期间发生变化，未保存会话。');
        const result={...s,loginMobile:source.mobile,mobileSource:source.mobileSource,sourceAdminId:source.sourceAdminId,sourceBranchId:source.sourceBranchId,savedAt:new Date().toISOString(),verifiedAt:checked.verifiedAt,expired:false};
        result.lastCheckStatus='valid';result.lastCheckedAt=checked.verifiedAt;
        const saved=store.save(result,{successfulUse:true});log('MMS 申请人会话已通过只读核验并加密保存。');return saved||result;
      }
    }else{previous='';stable=0;}
    await sleep(750);
  }
  throw Error('等待 MMS 登录超时；请核对页面错误或选择申请人身份，未保存会话。');
}
async function login({source,selector,superSession,superStore,mmsStore,autoSlider=false,keepOpen=false,timeout=600000,launch,log=console.error,smsLogin=loginWithSms,collect=collectSession}) {
  const query=normalizeSelector(selector);
  if(query.shId!==source.shId)throw Error('MMS 登录目标与手机号来源协会不一致。');
  const release=mmsStore.acquireLoginLock();
  try{
    const browser=await (launch||(()=>require('patchright').chromium.launch({channel:'msedge',headless:false})))();
    return await runLoginBrowser(browser,async()=>{
      const context=await browser.newContext(),page=await context.newPage();
      await page.goto(ORIGIN+'/#/login?xhId='+query.shId,{waitUntil:'domcontentloaded',timeout:60000});
      await smsLogin(page,{shId:query.shId,mobile:source.mobile,superSession,autoSlider,expire:s=>superStore.expire(s),log});
      log('登录已提交。若有多个申请人身份，请在窗口选择；页面报错时不会自动重新发送短信。');
      const session=await collect({browser,page,store:mmsStore,source,selector:query,timeout,log});
      // 登录锁只覆盖采集与保存，保留窗口不应阻止另一个申请人登录。
      release();return session;
    },{keepOpen,log});
  }finally{release();}
}
module.exports={ORIGIN,resolveSource,sourceSummary,loginWithSms,capturePage,verifySession,collectSession,login};
