const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createSuperStore}=require('./super-session.cjs');
const {superRequest}=require('./super-api.cjs');
test('shared migration, locking, expiration races and forgetting',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'shy-super-')),legacy=path.join(dir,'old.dpapi');
 const protect=(op,s)=>op==='acl'?'OK':s;
 const a=createSuperStore({directory:dir,legacy,protect}),b=createSuperStore({directory:dir,protect});
 try{
  fs.writeFileSync(legacy,Buffer.from(JSON.stringify({schema:1,token:'old',zToken:'z'})).toString('base64'));
  assert.equal(a.load().token,'old');assert.equal(fs.existsSync(legacy),false);
  const old=a.load();b.save({token:'Bearer new',zToken:'z2'});a.expire(old);assert.equal(a.load().token,'new');
  fs.writeFileSync(path.join(dir,'super-session.lock'),'');assert.throws(()=>a.save({token:'x',zToken:'z'}),/正在更新/);fs.unlinkSync(path.join(dir,'super-session.lock'));
  a.expire(a.load());assert.throws(()=>b.load(),/已过期/);
  b.save({token:'fresh',zToken:'fresh-z'});a.forget();assert.throws(()=>b.load(),/先运行/);
 }finally{for(const f of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,f));fs.rmdirSync(dir);}
});
test('super requests require explicit target and preserve super credential identity',async()=>{
 const store={load:()=>({token:'super',zToken:'z'}),expire:()=>{}};
 await assert.rejects(superRequest('get','/form/pageWithAnswer',{}, {store}),/shId/);
 await superRequest('get','/form/pageWithAnswer',{shId:'979',formId:'123'},{store,request:async(s,m,p,args)=>{assert.equal(s.token,'super');assert.equal(s.shId,'979');assert.equal(args.formId,'123');return {errno:0};}});
});
