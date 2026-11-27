'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const api = require('./album-api.cjs');
const {main,parse} = require('./album-cli.cjs');
const session = {shId:'1',branchId:'0',adminId:'2'};
const input = {title:'相册',publishTime:'2024-02-29',images:['https://example.com/a.jpg?x=1|y=2','https://example.com/b.jpg']};
function mock() {
  let next = 90071992547409930n, album;
  const photos = [], calls = [];
  const request = async (s,m,p,args) => {
    calls.push({m,p,args});
    if (p === '/album/list') return {data:{count:0,list:[]}};
    if (p === '/album_photo/add') {
      const photo = {id:String(next++),shId:'1',albumId:args.albumId,photo:args.photo,online:1,sortOrder:photos.length+1};
      photos.push(photo); if (album) album.photoCount++; return {data:photo.id};
    }
    if (p === '/album/addV2') {
      album = {...args,id:'123',shId:'1',branchId:'0'}; photos.forEach(p=>p.albumId='123'); return {data:{id:'123'}};
    }
    if (p === '/album/publish') {album.publishStatus=1;return {errno:0};}
    if (p === '/album/123/detail') return {data:structuredClone({album,photoList:photos})};
    throw Error('unexpected '+p);
  };
  return {request,calls,photos,get album(){return album;}};
}
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'album-test-'));
  // Remove only the individually created files inside this exact test directory.
  t.after(()=>{for(const f of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,f));fs.rmdirSync(dir);});
  const file = path.join(dir,'input.json');fs.writeFileSync(file,JSON.stringify(input));
  return {dir,file,out:path.join(dir,'report.json')};
}
test('validates IDs, calendar dates and URL encoding without changing input',()=>{
  assert.equal(api.id('90071992547409931'),'90071992547409931');
  assert.throws(()=>api.id(Number.MAX_SAFE_INTEGER+1),/精度/);
  assert.equal(api.dateTime('2024-02-29'),'2024-02-29 00:00:00');
  for(const v of ['2023-02-29','2024-13-01','2024-01-01 24:00:00']) assert.throws(()=>api.dateTime(v),/日期/);
  assert.deepEqual(api.images(input.images),input.images);
  assert.throws(()=>api.images(['file:///a.jpg']),/HTTP/);
  assert.throws(()=>api.normalize({...input,shId:'9'},session),/shId/);
  assert.throws(()=>api.normalize([input,input],session),/重复/);
});
test('detail rejects wrong association, branch, album and photo ownership',async()=>{
  for(const patch of [{shId:'9'},{id:'9'},{branchId:'9'}]) {
    await assert.rejects(api.detail({...session,branchId:'3'},'123',async()=>({data:{album:{id:'123',shId:'1',branchId:'3',...patch},photoList:[]}})),/归属/);
  }
  await assert.rejects(api.detail(session,'123',async()=>({data:{album:{id:'123',shId:'1'},photoList:[{albumId:'9',shId:'1'}]}})),/图片归属/);
});
test('create preserves dates, query strings, image order, long IDs and defaults to draft',async()=>{
  const m=mock(),rows=await api.prepare(session,input,m.request);
  assert(m.calls.every(c=>c.m==='get'));
  await api.create(session,rows,{request:m.request});
  assert.equal(rows[0].stage,'verified');assert.equal(m.album.publishStatus,0);
  assert.equal(m.album.shootingTime,'2024-02-29 00:00:00');
  assert.equal(m.album.addPhotoList,'90071992547409930,90071992547409931');
  assert(m.calls.filter(c=>c.m!=='get').every(c=>c.m==='form'));
  await assert.rejects(api.create(session,rows,{request:m.request}),/重放/);
});
test('preview validates whole batch and title conflicts before any write',async()=>{
  const m=mock();await assert.rejects(api.prepare(session,[input,{...input,title:'two',images:[]}],m.request),/非空/);assert.equal(m.calls.length,0);
  await assert.rejects(api.prepare(session,input,async()=>({data:{count:1,list:[{}]}})),/匹配标题/);
});
test('append verifies existing IDs and count; publish is idempotent for already-online album',async()=>{
  const m=mock(),rows=await api.prepare(session,input,m.request);await api.create(session,rows,{request:m.request});
  const row={albumId:'123',images:[input.images[0]],photoIds:[],stage:'planned'};
  await api.append(session,row,{request:m.request});assert.equal(m.album.photoCount,3);assert.equal(row.stage,'verified');
  await api.publish(session,{albumId:'123',stage:'planned'},{request:m.request});
  await api.publish(session,{albumId:'123',stage:'planned'},{request:m.request});
  assert.equal(m.calls.filter(c=>c.p==='/album/publish').length,1);
});
test('failed create checkpoints registered photo IDs and does not retry',async()=>{
  const m=mock(),rows=await api.prepare(session,input,m.request);let writes=0,checkpoint;
  await assert.rejects(api.create(session,rows,{checkpoint:()=>{checkpoint=structuredClone(rows);},request:async(s,meth,p,args)=>{
    if(p==='/album/addV2'){writes++;throw Error('timeout');}return m.request(s,meth,p,args);
  }}),/timeout/);
  assert.equal(writes,1);assert.equal(checkpoint[0].stage,'creating');assert.equal(checkpoint[0].photoIds.length,2);
});
test('readback mismatch is a failure, never a successful create',async()=>{
  const m=mock(),rows=await api.prepare(session,input,m.request);
  await assert.rejects(api.create(session,rows,{request:async(s,meth,p,args)=>{const r=await m.request(s,meth,p,args);if(p.endsWith('/detail'))r.data.album.shootingTime='wrong';return r;}}),/回查/);
  assert.equal(rows[0].stage,'created');
});
test('CLI validates scope/options and requires durable write report',()=>{
  assert.throws(()=>parse(['create','--input','a']),/sh-id/);
  assert.throws(()=>parse(['create','--sh-id','1','--input','a']),/out/);
  assert.throws(()=>parse(['detail','--sh-id','1','--album-id','1','--submit']),/无效/);
});
test('CLI preview is read-only and output overwrite fails before network',async t=>{
  const f=fixture(t),m=mock(),args=['create','--sh-id','1','--input',f.file,'--out',f.out];
  await main(args,{load:()=>session,request:m.request});assert(m.calls.every(c=>c.m==='get'));
  const count=m.calls.length;await assert.rejects(main([...args,'--submit'],{load:()=>session,request:m.request}),/EEXIST/);assert.equal(m.calls.length,count);
});
test('CLI persists partial progress on failure and validates selected identity',async t=>{
  const f=fixture(t),m=mock(),args=['create','--sh-id','1','--input',f.file,'--out',f.out,'--submit'];
  await assert.rejects(main(args,{load:()=>({...session,shId:'9'})}),/身份/);
  await assert.rejects(main(args,{load:()=>session,request:async(s,meth,p,a)=>{if(p==='/album/addV2')throw Error('timeout');return m.request(s,meth,p,a);}}),/timeout/);
  const r=JSON.parse(fs.readFileSync(f.out));assert.equal(r.status,'failed');assert.equal(r.records[0].photoIds.length,2);assert.equal(r.records[0].stage,'creating');
});
