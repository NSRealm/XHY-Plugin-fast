'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),os=require('node:os');
const {chromium}=require('patchright');
const {loginWithSms}=require('./sms-code.cjs');
const form=({missing=false}={})=>`<div class="sign-box"><input placeholder="请输入协会名">${missing?'':'<input placeholder="请输入手机号">'}<input placeholder="请输入验证码"><span class="send">获取验证码</span><button class="submit" disabled>登 录</button></div>`;
function html({active=false,duplicate=false,missing=false,submitDuplicate=false}={}){
 return `<meta charset="utf-8"><div hidden>${form()}</div><button id="switch">验证码登录</button><section id="sms" ${active?'':'hidden'}>${form({missing})}${duplicate?form():''}</section><div id="sent" hidden>验证码已发送！</div><output id="result"></output><script>
 document.querySelector('#switch').onclick=()=>{document.querySelector('#sms').hidden=false;document.querySelector('#switch').hidden=true;};
 Object.defineProperty(document.body,'__vue__',{get(){throw Error('Forbidden Vue access');}});
 const panel=document.querySelector('#sms');let inputs=0,sends=0;
 panel.addEventListener('input',()=>{inputs++;const code=panel.querySelector('[placeholder="请输入验证码"]');if(code.value)setTimeout(()=>panel.querySelector('.submit').disabled=false,80);});
 panel.querySelector('.send').onclick=()=>{sends++;document.querySelector('#sent').hidden=false;document.body.dataset.sends=String(sends);};
 panel.querySelector('.submit').onclick=()=>{document.querySelector('#result').textContent=inputs>=3?'submitted':'missing input events';};
 ${submitDuplicate?"panel.querySelector('.sign-box').appendChild(panel.querySelector('.submit').cloneNode(true));":''}
 </script>`;
}
for(const browserChannel of ['msedge'])test(browserChannel+' DOM login handles hidden duplicates, delayed buttons, missing and ambiguous forms',async()=>{
 const browser=await chromium.launch({channel:browserChannel,headless:true});
 try{
  const context=await browser.newContext();await context.route('**/*',r=>r.abort());
  const page=await context.newPage();let queries=0;
  const options={mobile:'17000000000',chamber:'合成协会',superSession:{token:'synthetic',zToken:'synthetic'},formTimeout:1000,verificationTimeout:1000,
   fetcher:async()=>{queries++;return {ok:true,status:200,json:async()=>({errno:0,data:'0123'})};}};
  for(const active of [false,true]){
   await page.goto('data:text/html,'+encodeURIComponent(html({active})));
   await loginWithSms(page,options);
   assert.equal(await page.locator('#result').textContent(),'submitted');assert.equal(await page.locator('body').getAttribute('data-sends'),'1');
   assert.equal(await page.locator('#sms input').nth(0).inputValue(),options.chamber);
   assert.equal(await page.locator('#sms input').nth(1).inputValue(),options.mobile);
   assert.equal(await page.locator('#sms input').nth(2).inputValue(),'0123');
  }
  for(const scenario of [{missing:true},{duplicate:true},{submitDuplicate:true}]){
   const before=queries;await page.goto('data:text/html,'+encodeURIComponent(html({active:true,...scenario})));
   await assert.rejects(loginWithSms(page,options),/表单未就绪或不兼容/);
   assert.equal(queries,before);assert.equal(await page.locator('body').getAttribute('data-sends'),null);
  }
 }finally{await browser.close();}
});
