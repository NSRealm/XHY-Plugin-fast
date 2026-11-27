const {test}=require('node:test');
const assert=require('node:assert/strict');
const {getSmsCode,loginWithSms}=require('./sms-code.cjs');
const {sign}=require('./sign.cjs');
const {sliderResultMessage}=require('./sms-code.cjs');
const credentials={token:'test-token',zToken:'test-z-token'};
test('slider logs distinguish unloaded images, uncertain matching and a rejected drag',()=>{
 assert.match(sliderResultMessage({status:'not-ready',reason:'images'}),/图片加载失败或超时/);
 assert.match(sliderResultMessage({status:'uncertain',reason:'outline-confidence'}),/识别不确定/);
 assert.match(sliderResultMessage({status:'not-confirmed'}),/已拖动/);
 assert.match(sliderResultMessage({status:'unsupported',reason:'unknown secret value'}),/当前验证码未确认通过/);
});
test('reference signature and fixed endpoint',async()=>{
 assert.equal(sign({mobile:'17000000000'},1789908151196).sign,'7fbf7bd07607132ada76ce1053e4c02e');
 const code=await getSmsCode('17000000000',credentials,{fetcher:async(url,init)=>{
  assert.equal(url,'https://www.shanghuiyi.com/superAdmin/smsCode');
  assert.equal(init.redirect,'error');assert.equal(init.body,'mobile=17000000000');
  assert.equal(init.headers.Authorization,'Bearer test-token');
  return {ok:true,status:200,json:async()=>({errno:0,data:'0123'})};
 }});assert.equal(code,'0123');
});
test('expired session stops without retry',async()=>{
 let calls=0;
 await assert.rejects(getSmsCode('17000000000',credentials,{fetcher:async()=>{calls++;return {ok:true,status:200,json:async()=>({errno:401,errmsg:'test-token'})};}}),/已过期/);
 assert.equal(calls,1);
});
test('HTTP authentication denial expires credentials even when the response is not JSON',async()=>{
 for(const status of [401,556]){
  let calls=0,expired=0;
  await assert.rejects(getSmsCode('17000000000',credentials,{fetcher:async()=>{
   calls++;return {ok:false,status,json:async()=>assert.fail('authentication denial must be handled before JSON parsing')};
  },expire:value=>{assert.equal(value,credentials);expired++;}}),/超级管理员登录已过期/);
  assert.equal(calls,1);assert.equal(expired,1);
 }
});
test('connection, malformed response and server errors never mark super credentials expired',async()=>{
 for(const fetcher of [async()=>{throw Error('synthetic network failure');},
  async()=>({ok:true,status:200,json:async()=>{throw Error('synthetic invalid JSON');}}),
  async()=>({ok:false,status:500,json:async()=>({errno:500})})]){
  let expired=0;
  await assert.rejects(getSmsCode('17000000000',credentials,{fetcher,expire:()=>expired++}),error=>!error.message.includes('已过期'));
  assert.equal(expired,0);
 }
});
test('invalid phone and malformed code are rejected',async()=>{
 await assert.rejects(getSmsCode('bad',credentials,{fetcher:()=>{throw Error('should not call');}}),/11位/);
 await assert.rejects(getSmsCode('17000000000',credentials,{fetcher:async()=>({ok:true,status:200,json:async()=>({errno:0,data:1234})})}),/数字字符串/);
});

function formFixture({sent=async()=>{},send=async()=>{},submit=async()=>{},prepare=async()=>{},initiallyVisible=false}={}){
 const values={};let switches=0;
 const field=name=>({fill:async value=>{values[name]=value;},inputValue:async()=>values[name]});
 const form={filter(){return this;},waitFor:prepare,getByPlaceholder:name=>field(name),getByText:()=>({click:send}),getByRole:()=>({waitFor:async()=>{},click:submit})};
 const page={evaluate:()=>assert.fail('no page script evaluation'),waitForFunction:()=>assert.fail('no main-world polling'),
  getByPlaceholder:()=>({filter(){return this;},count:async()=>initiallyVisible?1:0}),
  getByRole:()=>({filter(){return this;},click:async()=>{switches++;}}),locator:()=>form,
  getByText:()=>({waitFor:sent})};
 return {page,values,get switches(){return switches;}};
}
const input={mobile:'17000000000',chamber:'测试协会',superSession:credentials};
const response=async()=>({ok:true,status:200,json:async()=>({errno:0,data:'0123'})});
test('visible form fills inputs, sends once, queries and clicks submit without page evaluation',async()=>{
 const events=[];const f=formFixture({send:async()=>{
  assert.equal(f.values['请输入手机号'],input.mobile);assert.equal(f.values['请输入协会名'],input.chamber);assert.equal(f.values['请输入验证码'],'');events.push('send');
 },sent:async()=>events.push('sent'),submit:async()=>events.push('submit')});
 await loginWithSms(f.page,{...input,fetcher:async()=>{events.push('query');return response();}});
 assert.equal(f.switches,1);assert.equal(f.values['请输入验证码'],'0123');assert.deepEqual(events,['sent','send','query','submit']);
});
test('missing code has an actionable error',async()=>{
 await assert.rejects(getSmsCode(input.mobile,credentials,{fetcher:async()=>({ok:true,status:200,json:async()=>({errno:0,errmsg:'成功'})})}),/接口未返回验证码/);
});
test('failed send confirmation never queries or submits',async()=>{
 const f=formFixture({sent:async()=>{throw Error('timeout');},submit:()=>assert.fail('no submit')});
 await assert.rejects(loginWithSms(f.page,{...input,fetcher:()=>assert.fail('no query')}),/未确认短信验证码发送成功/);
});
test('external send uses visible form without switching tabs or resending',async()=>{
 const f=formFixture({initiallyVisible:true,send:()=>assert.fail('no resend')});
 await loginWithSms(f.page,{...input,smsSentMobile:input.mobile,fetcher:response,autoSlider:true,sliderAttempt:()=>assert.fail('no slider')});
 assert.equal(f.switches,0);assert.equal(f.values['请输入验证码'],'0123');
});
test('external send rejects another phone before any browser or API operation',async()=>{
 await assert.rejects(loginWithSms({}, {...input,smsSentMobile:'17000000001'}),/手机号不一致/);
});
test('auto slider observes confirmation before dragging and only then queries',async()=>{
 const events=[];let markSent;
 const f=formFixture({send:async()=>events.push('send'),sent:()=>{events.push('watch');return new Promise(resolve=>markSent=resolve);},submit:async()=>events.push('submit')});
 await loginWithSms(f.page,{...input,autoSlider:true,sliderAttempt:async()=>{events.push('drag');markSent();return {status:'sms-sent'};},fetcher:async()=>{events.push('query');return response();}});
 assert.deepEqual(events,['watch','send','drag','query','submit']);
});
test('failed slider never retries or queries an old code',async()=>{
 let calls=0;const f=formFixture({sent:async()=>{throw Error('not sent');},submit:()=>assert.fail('no submit')});
 await assert.rejects(loginWithSms(f.page,{...input,autoSlider:true,sliderAttempt:async()=>{calls++;throw Error('unsupported');},fetcher:()=>assert.fail('no query')}),/未确认短信验证码发送成功/);
 assert.equal(calls,1);
});
test('form, send and submit errors hide locator diagnostics and do not retry',async()=>{
 for(const stage of ['prepare','send','submit']){
  let queries=0,calls=0;const f=formFixture({[stage]:async()=>{calls++;throw Error('secret diagnostic');}});
  await assert.rejects(loginWithSms(f.page,{...input,fetcher:async()=>{queries++;return response();}}),error=>{assert.ok(!error.message.includes('secret'));return true;});
  assert.equal(calls,1);assert.equal(queries,stage==='submit'?1:0);
 }
});
test('editing the identity while waiting for SMS prevents querying or submission',async()=>{
 const f=formFixture({sent:async()=>{f.values['请输入手机号']='17000000001';},submit:()=>assert.fail('no submit')});
 await assert.rejects(loginWithSms(f.page,{...input,fetcher:()=>assert.fail('no query')}),/已变化/);
});
test('editing identity during code query prevents submission without exposing values',async()=>{
 const f=formFixture({submit:()=>assert.fail('no submit')});
 await assert.rejects(loginWithSms(f.page,{...input,fetcher:async()=>{f.values['请输入协会名']='changed';return response();}}),/自动提交登录失败/);
});
