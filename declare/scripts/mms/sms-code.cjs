'use strict';
const {sign}=require('./sign.cjs');
const {sharedStore}=require('./super-session.cjs');
function saveSuperSession(s,protect){sharedStore(protect).save(s);}
function loadSuperSession(protect){return sharedStore(protect).load();}
function sliderResultMessage(result) {
 if(result.status==='sms-sent')return '已确认短信验证码发送成功。';
 const reasons={images:'验证码图片加载失败或超时',render:'验证码图片尚未实际显示','outline-confidence':'拼图位置识别不确定',
  geometry:'拼图组件未准备完成',instruction:'当前验证码类型不支持','multiple-pieces':'当前拼图布局不支持',
  'movement-scale':'未检测到有效的拼图移动比例'};
 const detail=reasons[result.reason]||(result.status==='not-found'?'未找到支持的拼图窗口':result.status==='not-confirmed'?'已拖动，但未确认短信发送成功':'当前验证码未确认通过');
 return '自动滑块：'+detail+'；等待人工完成，不会自动重试。';
}
async function getSmsCode(mobile,s,{fetcher=fetch,timeout=30000,expire=()=>{}}={}){
  if(!/^1\d{10}$/.test(mobile))throw Error('需要11位登录手机号。');
  const params={mobile};let res,data;
  try{res=await fetcher('https://www.shanghuiyi.com/superAdmin/smsCode',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(timeout),
    headers:{Accept:'application/json','Content-Type':'application/x-www-form-urlencoded',
      Authorization:'Bearer '+s.token,'z-token':s.zToken,Origin:'https://www.shanghuiyi.com',Referer:'https://www.shanghuiyi.com/super/',...sign(params)},
    body:new URLSearchParams(params).toString()});
  }catch{throw Error('验证码查询连接失败或响应格式错误，未自动重试。');}
  const rejectExpired=()=>{expire(s);throw Error('超级管理员登录已过期，请重新导入有效凭证。');};
  if([401,556].includes(res.status))rejectExpired();
  try{data=await res.json();}catch{throw Error('验证码查询连接失败或响应格式错误，未自动重试。');}
  if([401,556].includes(Number(data?.errno)))rejectExpired();
  if(!res.ok||data?.errno!==0)throw Error('验证码查询失败，HTTP '+res.status+'，errno='+String(data?.errno)+'。');
  if(data.data==null||data.data==='')throw Error('接口未返回验证码：可能尚未生成或已过期。请在登录页完成发送验证码后重新登录。');
  if(typeof data.data!=='string'||!/^\d{4,12}$/.test(data.data))throw Error('验证码不是预期的数字字符串，已停止登录。');
  return data.data;
}
// Use visible DOM controls; website handlers own validation, tokens and identity selection.
async function smsForm(page,mobile,chamber,timeout){
 try {
  if(!await page.getByPlaceholder('请输入验证码',{exact:true}).filter({visible:true}).count())
   await page.getByRole('button',{name:'验证码登录',exact:true}).filter({visible:true}).click({timeout});
  const form=page.locator('.sign-box').filter({visible:true}).filter({has:page.getByPlaceholder('请输入验证码',{exact:true})});
  await form.waitFor({state:'visible',timeout}); // Strict matching rejects ambiguous forms.
  const association=form.getByPlaceholder('请输入协会名',{exact:true}),phone=form.getByPlaceholder('请输入手机号',{exact:true}),code=form.getByPlaceholder('请输入验证码',{exact:true});
  const submit=form.getByRole('button',{name:/^登\s*录$/});await submit.waitFor({state:'visible',timeout});
  await association.fill(chamber,{timeout});await phone.fill(mobile,{timeout});await code.fill('',{timeout});
  return {association,phone,code,send:form.getByText('获取验证码',{exact:true}),submit};
 }catch{throw Error('验证码登录表单未就绪或不兼容，未请求短信。请检查页面后重试。');}
}
async function checkSmsInputs(form,mobile,chamber,timeout){
 try{
  if(await form.association.inputValue({timeout})!==chamber||await form.phone.inputValue({timeout})!==mobile)throw Error('changed');
 }catch{throw Error('登录表单中的协会或手机号已变化，已停止自动登录。请重新开始。');}
}
async function loginWithSms(page,{mobile,chamber,superSession,fetcher,verificationTimeout=5*60*1000,formTimeout=30000,smsSentMobile,expire,autoSlider=false,sliderAttempt}){
  if(!/^1\d{10}$/.test(mobile)||!chamber?.trim())throw Error('自动验证码登录需要 --mobile 和 --chamber。');
  if(smsSentMobile!==undefined && smsSentMobile!==mobile)throw Error('已发送验证码的手机号与登录手机号不一致。');
  const form=await smsForm(page,mobile,chamber,formTimeout);
  await checkSmsInputs(form,mobile,chamber,formTimeout);
  if(smsSentMobile===undefined){
  // Start observing before clicking so a fast success toast is not missed.
  const sent=page.getByText('验证码已发送！',{exact:false}).waitFor({state:'visible',timeout:verificationTimeout}).then(()=>true,()=>false);
  try{await form.send.click({timeout:formTimeout});}
  catch{throw Error('未能确认验证码发送操作，已停止自动登录，不自动重试。');}
  console.error(autoSlider?'已请求发送验证码，正在尝试支持的拼图滑块；未通过时请在窗口中完成验证。':'已请求发送验证码。若出现滑块，请在专用登录窗口完成验证；确认发送后将自动取码并提交。');
  // Start observing the actual SMS success message before any slider attempt,
  // so a short-lived message is not missed while the solver is completing.

  if(autoSlider) {
    try {
      const result=await (sliderAttempt||require('./captcha-slider.cjs').attemptSlider)(page);
      console.error(sliderResultMessage(result));
    }catch {console.error('自动滑块未完成，等待人工验证；不会自动重试。');}
  }
  try{
    // 仅等待主页面发送成功提示，不把验证码 iframe 的“验证成功”当成短信已发送。
    if(!await sent)throw Error('send not confirmed');
  }catch{
    throw Error('未确认短信验证码发送成功，已停止取码。请检查滑块验证、手机号或页面错误提示后重试。');
  }
  }else console.error('使用受控浏览器已确认发送的验证码，正在取码并提交；不重复发送短信。');
  await checkSmsInputs(form,mobile,chamber,formTimeout);
  let code=await getSmsCode(mobile,superSession,{fetcher,expire});
  try{
    await checkSmsInputs(form,mobile,chamber,formTimeout);
    await form.code.fill(code,{timeout:formTimeout});
    await checkSmsInputs(form,mobile,chamber,formTimeout);
    await form.submit.click({timeout:formTimeout});
  }catch{throw Error('自动提交登录失败，未重试。请检查官网是否更新登录页面。');}
  finally{code=null;}
}
function forgetSuperSession(){sharedStore(require('./shy-api.cjs').protect).forget();}
module.exports={saveSuperSession,loadSuperSession,getSmsCode,loginWithSms,forgetSuperSession,sliderResultMessage};
