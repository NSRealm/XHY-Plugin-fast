'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const api = require('./person-api.cjs');
const {main, parse} = require('./person-cli.cjs');
const session = {shId: '1', branchId: '0', adminId: '2', chamberName: '测试', token: 'secret-a', zToken: 'secret-b', version: 'test'};
const userId = '12833418911551524', phone = '13000000000';
const jpeg = Buffer.from([255,216,255,224,1,2,3]);
const png = Buffer.from('89504e470d0a1a0a00000000','hex');
function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'person-tools-'));
  // This directory is created exclusively by this test.
  t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
  const photos = path.join(directory, 'photos'); fs.mkdirSync(photos);
  fs.writeFileSync(path.join(photos, phone + '.jpg'), jpeg);
  return {directory, photos};
}
function mock() {
  const calls = []; let url = '';
  const request = async (s,m,p,args) => {
    calls.push({m,p,args});
    if (p.endsWith('getPersonList')) return {data: {total: 1, list: [{userId, mobile: phone}]}};
    if (p.endsWith('getUserInfo')) return {data: {id: userId, shId:'1', mobile: phone, idPhoto:url}};
    if (p.endsWith('userFields')) return {data: [{pageFieldAnswers:[{fields:[{id:'3', shId:'1',recordId:userId,
      fieldProperty:'idPhoto',fieldName:'免冠寸照',paramType:'imgUpload',answerId:'4',answerItems:url?[{answer:url}]:[]}]}]}]};
    if (p.endsWith('updateSingleFieldAns')) { url = args.answers[0].answer; return {errno:0}; }
    if (p.endsWith('insertCosInfo')) return {errno:0};
    throw Error('unexpected path ' + p);
  };
  const upload = async(s,bytes,fileName) => { calls.push({upload:fileName});return {url:'https://console.shanghuiyidisk.com/shy/test.jpg',key:'shy/test.jpg',etag:'ok'}; };
  return {request, upload, calls};
}
test('CLI requires explicit scope and rejects wrong command options', () => {
  assert.throws(() => parse(['list']), /sh-id/);
  assert.throws(() => parse(['detail','--sh-id','1']), /user-id/);
  assert.throws(() => parse(['list','--sh-id','1','--submit']), /无效/);
  assert.throws(() => api.id(Number.MAX_SAFE_INTEGER+1), /精度/);
  assert.equal(api.id(userId),userId);
});
test('personal list uses total, validates pagination, preserves long IDs', async () => {
  let page=0;
  const r=await api.allPersons(session,{size:1},async(s,m,p,args)=>{
    assert.equal(p,'/user/manage/getPersonList'); assert.equal(m,'json');assert.equal(args.page,++page);
    return {data:{total:2,list:[{userId:page===1?userId:'99'}]}};
  });assert.equal(r.list[0].userId,userId);assert.equal(r.total,2);
  for(const value of [undefined,null,false,'',-1,1.5])await assert.rejects(api.listPersons(session,{},async()=>({data:{total:value,list:[]}})),/total/);
});
test('list detects duplicates, changed totals and truncated pagination',async()=>{
  for(const pages of [
    [{total:2,list:[{userId}]},{total:2,list:[{userId}]}],
    [{total:2,list:[{userId}]},{total:3,list:[]}],
    [{total:2,list:[{userId}]},{total:2,list:[]}]
  ]) {let n=0;await assert.rejects(api.allPersons(session,{},async()=>({data:pages[n++]})),/重复|变化|提前/);}
});
test('detail rejects a foreign association',async()=>{
  await assert.rejects(api.getPerson(session,userId,async()=>({data:{id:userId,shId:'9'}})),/归属/);
});
test('scan accepts JPEG/PNG content, blocks duplicate phone and unsupported files', t=>{
  const {photos}=fixture(t);
  fs.writeFileSync(path.join(photos,'13100000000.jpg'),png);
  assert.equal(api.scanPhotos(photos).records[1].ext,'.png');
  fs.writeFileSync(path.join(photos,phone+'.png'),png);
  fs.writeFileSync(path.join(photos,'notes.txt'),'test');
  assert.equal(api.scanPhotos(photos).issues.length,2);
  assert.throws(()=>api.imageInfo(Buffer.from('bad')),/JPEG/);
});
test('preview only reads; exact phone ambiguity blocks all uploads',async t=>{
  const {photos}=fixture(t),m=mock();
  const plan=await api.preparePhotos(session,photos,m.request);
  assert.equal(plan.ready,true);assert.equal(m.calls.length,3);assert.equal(plan.records[0].userId,userId);
  assert.ok(!JSON.stringify(plan).includes('answerItems'));
  const ambiguous=await api.preparePhotos(session,photos,async()=>({data:{total:2,list:[{userId,mobile:phone},{userId:'55',mobile:phone}]}}));
  assert.equal(ambiguous.ready,false);
  await assert.rejects(api.executePhotos(session,ambiguous,{upload:()=>assert.fail('must not upload')}),/预检/);
});
test('submit writes only the photo answer and verifies both detail and form',async t=>{
  const {photos}=fixture(t),m=mock(),plan=await api.preparePhotos(session,photos,m.request);
  await api.executePhotos(session,plan,m);
  assert.equal(plan.records[0].stage,'verified');
  const write=m.calls.find(x=>x.p?.endsWith('updateSingleFieldAns'));
  assert.deepEqual(Object.keys(write.args).sort(),['answerId','answers','fieldId','recordId']);
  assert.equal(write.args.recordId,userId);
  await assert.rejects(api.executePhotos(session,plan,m),/重放/);
});
test('changed bytes or mobile stop before upload',async t=>{
  const {photos}=fixture(t),m=mock(),plan=await api.preparePhotos(session,photos,m.request);
  fs.writeFileSync(path.join(photos,phone+'.jpg'),png);
  await assert.rejects(api.executePhotos(session,plan,m),/内容发生变化/);
  fs.writeFileSync(path.join(photos,phone+'.jpg'),jpeg);
  await assert.rejects(api.executePhotos(session,plan,{...m,request:async()=>({data:{id:userId,shId:'1',mobile:'13100000000'}})}),/手机号/);
  assert.ok(!m.calls.some(x=>x.upload));
});
test('uncertain save stops without retry and retains saving stage',async t=>{
  const {photos}=fixture(t),m=mock(),plan=await api.preparePhotos(session,photos,m.request);let writes=0;
  await assert.rejects(api.executePhotos(session,plan,{...m,request:async(...args)=>{
    if(args[2].endsWith('updateSingleFieldAns')){writes++;throw Error('timeout');}return m.request(...args);
  }}),/timeout/);
  assert.equal(writes,1);assert.equal(plan.records[0].stage,'saving');
});
test('upload signs resource auth and uses temporary COS credentials, correct MIME and checksum',async()=>{
  let config;
  class COS {constructor(c){config=c;}putObject(args,callback){assert.equal(args.ContentType,'image/png');
    assert.equal(args.Bucket,'shy-prod-1-1256800999');callback(null,{statusCode:200,ETag:crypto.createHash('md5').update(png).digest('hex')});}}
  const r=await api.uploadPhoto(session,png,phone+'.png',{COS,fetcher:async(url,init)=>{
    assert.equal(url,'https://www.shanghuiyi.com/resource/cos/authV2');assert.equal(init.method,'POST');
    assert.match(init.body,/shId=1/);assert.match(init.body,/typeName=form/);assert.equal(init.redirect,'error');
    return {ok:true,json:async()=>({errno:0,data:{key:'shy/test.png',credentials:{tmpSecretId:'tmp',tmpSecretKey:'key',sessionToken:'token'}}})};
  }});
  assert.equal(config.ChunkRetryTimes,0);assert.equal(config.SecretId,'tmp');assert.ok(!JSON.stringify(r).includes('token'));
});
test('CLI output conflicts precede network and preview leaves an inspectable report',async t=>{
  const {photos,directory}=fixture(t),out=path.join(directory,'report.json'),m=mock();
  fs.writeFileSync(out,'existing');
  const args=['photos','--sh-id','1','--dir',photos,'--out',out];
  await assert.rejects(main(args,{load:()=>session,...m}),/EEXIST/);assert.equal(m.calls.length,0);
  fs.unlinkSync(out);await main(args,{load:()=>session,...m});
  const report=JSON.parse(fs.readFileSync(out));assert.equal(report.preview,true);assert.equal(report.plan.ready,true);
  assert.ok(!m.calls.some(x=>x.upload));
});
test('failed verification never claims success; CLI retains partial progress',async t=>{
  const {photos,directory}=fixture(t),m=mock(),out=path.join(directory,'failed.json');
  const request=async(...args)=>{
    if(args[2].endsWith('updateSingleFieldAns'))return {errno:0}; // Server claims success but does not save.
    return m.request(...args);
  };
  await assert.rejects(main(['photos','--sh-id','1','--dir',photos,'--out',out,'--submit'],{load:()=>session,request,upload:m.upload}),/回查/);
  const r=JSON.parse(fs.readFileSync(out));assert.equal(r.status,'failed');assert.equal(r.plan.records[0].stage,'saved');
});
test('verify reads report, performs no writes, and rejects another identity',async t=>{
  const {photos,directory}=fixture(t),m=mock(),out=path.join(directory,'done.json'),verify=path.join(directory,'verify.json');
  await main(['photos','--sh-id','1','--dir',photos,'--out',out,'--submit'],{load:()=>session,...m});
  m.calls.length=0;
  await main(['verify','--sh-id','1','--report',out,'--out',verify],{load:()=>session,...m});
  assert.ok(m.calls.every(x=>x.m==='get'));assert.equal(JSON.parse(fs.readFileSync(verify)).results[0].status,'verified');
  await assert.rejects(main(['verify','--sh-id','1','--report',out,'--out',path.join(directory,'wrong.json')],{load:()=>({...session,adminId:'7'}),...m}),/身份不符/);
});
test('COS checksum mismatch stops and never exposes SDK errors',async()=>{
  class COS {putObject(args,cb){cb(null,{statusCode:200,ETag:'bad'});}}
  await assert.rejects(api.uploadPhoto(session,jpeg,'photo.jpg',{COS,fetcher:async()=>({ok:true,json:async()=>({errno:0,data:{key:'shy/file.jpg',credentials:{tmpSecretId:'a',tmpSecretKey:'b',sessionToken:'c'}}})})}),/校验值/);
});
