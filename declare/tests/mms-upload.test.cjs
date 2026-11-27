const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {upload,hash}=require('../scripts/mms/mms-upload.cjs');
const session={schema:1,kind:'mms',shId:'225',userId:'12867433820659712',token:'test-only-token',zToken:'test-only-z',version:'test'};
test('明确授权拒绝保留HTTP及errno，不保留服务端密钥文本',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mms-upload-diagnostic-')),file=path.join(dir,'test.txt'),out=path.join(dir,'report.json');fs.writeFileSync(file,'test');let count=0;
 try{await assert.rejects(upload({session,file,typeName:'fullInput',out,submit:true,COSClass:class{},fetcher:async()=>{count++;return {ok:false,status:403,json:async()=>({errno:4403,errmsg:'PRIVATE_SECRET',token:'PRIVATE_SECRET'})};}}),/先回查/);
 const r=JSON.parse(fs.readFileSync(out));assert.equal(r.diagnostic.category,'authorization-rejected');assert.equal(r.diagnostic.httpStatus,403);assert.equal(r.diagnostic.errno,4403);assert.equal(count,1);assert.ok(!fs.readFileSync(out,'utf8').includes('PRIVATE_SECRET'));
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('上传下载不一致时停在uploaded，不登记、不重试、不保存临时密钥',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mms-upload-')),file=path.join(dir,'test.pdf'),out=path.join(dir,'report.json'),bytes=Buffer.from('test-only-pdf');fs.writeFileSync(file,bytes);
 let writes=0,registers=0,fetches=0;
 class COS{putObject(params,cb){writes++;cb(null,{statusCode:200,ETag:hash(bytes,'md5')});}}
 const fetcher=async url=>{fetches++;return url.includes('/resource/')?{ok:true,json:async()=>({errno:0,data:{key:'shy/225/activity/test.pdf',credentials:{tmpSecretId:'private-test-key',tmpSecretKey:'private-test-secret',sessionToken:'private-test-session'}}})}:{ok:true,arrayBuffer:async()=>Buffer.from('mismatch')};};
 try{
  await assert.rejects(upload({session,file,typeName:'activity',out,submit:true,fetcher,COSClass:COS,call:async()=>{registers++;}}),/先回查/);
  assert.equal(writes,1);assert.equal(registers,0);assert.equal(fetches,2);
  assert.equal(JSON.parse(fs.readFileSync(out)).stage,'uploaded');assert.ok(!fs.readFileSync(out,'utf8').includes('private-test'));
  await assert.rejects(upload({session,file,typeName:'activity',out,submit:true,fetcher,COSClass:COS}),/先回查/);assert.equal(writes,1);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
