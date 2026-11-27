const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createSessionStore,sessionKey}=require('./session-store.cjs');
const {apiRequest,buildRequest}=require('./shy-api.cjs');
const fixture=(shId='225',branchId='0',adminId='123')=>({schema:1,shId,branchId,adminId,token:`token-${shId}-${branchId}-${adminId}`,zToken:'fixture-z',version:'test'});
// 模拟加解密只测试存储行为；真实DPAPI由既有测试覆盖。
const codec=(action,input)=>action==='acl'?'OK':action==='protect'?'cipher:'+input:input.slice(7);
function setup(t){
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'shy-sessions-test-'));
 t.after(()=>{for(const dir of [path.join(directory,'sessions'),directory])if(fs.existsSync(dir)){for(const f of fs.readdirSync(dir)){const p=path.join(dir,f);if(fs.statSync(p).isFile())fs.unlinkSync(p);}fs.rmdirSync(dir);}});
 return {directory,store:createSessionStore({directory,protect:codec})};
}
test('separate chambers and identities coexist; ambiguous selection stops',t=>{
 const {store}=setup(t),a=fixture(),b=fixture('975'),c=fixture('225','12'),d=fixture('225','0','456');
 for(const s of [a,b,c,d])store.save(s);
 assert.equal(store.list().length,4);
 assert.throws(()=>store.load({shId:'225'}),/多个/);
 assert.throws(()=>store.load({shId:'225',branchId:'0'}),/多个/);
 assert.deepEqual(store.load({shId:'225',branchId:'12'}),c);
 assert.deepEqual(store.load({shId:'975'}),b);
 assert.deepEqual(store.load(),d);
 store.use({shId:'975'});assert.deepEqual(store.load(),b);
 assert.equal(store.list().filter(x=>x.active).length,1);
});
test('refresh overwrites only the same identity; targeted load leaves active untouched',t=>{
 const {store}=setup(t);store.save(fixture());store.save(fixture('975'));
 store.save({...fixture(),token:'renewed'},{activate:false});
 assert.equal(store.load({shId:'225'}).token,'renewed');
 assert.equal(store.load().shId,'975');assert.equal(store.list().length,2);
 assert.throws(()=>buildRequest(store.load({shId:'225'}),'json','/user/memberList',{shId:'975'}),/不一致/);
});
test('expiration affects only used identity, does not switch active or overwrite refreshed token',async t=>{
 const {store}=setup(t),a=fixture();store.save(a);store.save(fixture('975'));
 await assert.rejects(apiRequest(a,'get','/test',{}, {fetcher:async()=>({status:401}),expire:()=>store.expire(a)}),e=>e.exitCode===3);
 assert.equal(store.load({shId:'225'}).expired,true);
 assert.equal(store.load().shId,'975');assert.equal(store.load().expired,undefined);
 store.save({...fixture(),token:'new'},{activate:false});store.expire(a);
 assert.equal(store.load({shId:'225'}).token,'new');assert.equal(store.load({shId:'225'}).expired,undefined);
 store.forget({shId:'225'});store.expire(a);assert.equal(store.load({shId:'225'}),null);
});
test('forget removes only selected identity; never silently selects another one',t=>{
 const {store}=setup(t);store.save(fixture());store.save(fixture('975'));
 assert.equal(store.forget(),true);assert.equal(store.load(),null);
 assert.equal(store.list().length,1);store.use({shId:'225'});assert.equal(store.load().shId,'225');
 assert.equal(store.forget({shId:'999'}),false);
});
test('legacy migration preserves credentials and runs once without resurrection',t=>{
 const {store,directory}=setup(t),s=fixture();
 fs.writeFileSync(path.join(directory,'session.dpapi'),codec('protect',Buffer.from(JSON.stringify(s)).toString('base64')));
 assert.deepEqual(store.load(),s);assert.equal(fs.existsSync(path.join(directory,'session.dpapi')),false);
 assert.equal(fs.existsSync(path.join(directory,'sessions',sessionKey(s)+'.dpapi')),true);
 store.forget();assert.equal(store.load(),null);assert.deepEqual(store.list(),[]);
});
test('migration never replaces newer same-identity record or current selection',t=>{
 const {store,directory}=setup(t);store.save({...fixture(),token:'new'});store.save(fixture('975'));
 fs.writeFileSync(path.join(directory,'session.dpapi'),codec('protect',Buffer.from(JSON.stringify(fixture())).toString('base64')));
 assert.equal(store.load({shId:'225'}).token,'new');assert.equal(store.load().shId,'975');
});
test('failed migration preserves legacy; selectors and record identity are validated',t=>{
 const {directory,store}=setup(t),legacy=path.join(directory,'session.dpapi');
 assert.throws(()=>store.load({shId:'../bad'}),/数字/);
 assert.throws(()=>store.save({...fixture(),currentIdentity:{branchId:9}}),/不一致/);
 fs.writeFileSync(legacy,codec('protect',Buffer.from(JSON.stringify(fixture())).toString('base64')));
 const broken=createSessionStore({directory,protect:(a,i)=>{if(a==='protect')throw Error('encryption unavailable');return codec(a,i);}});
 assert.throws(()=>broken.load(),/encryption unavailable/);assert.equal(fs.existsSync(legacy),true);
 assert.deepEqual(store.load(),fixture());
});

test('missing cache is empty, access failures never become an empty session list',t=>{
 const {directory,store}=setup(t);
 assert.deepEqual(store.list(),[]);
 for(const operation of ['statSync','readdirSync','readFileSync']) {
  store.save(fixture());
  for(const code of ['EACCES','EPERM']) {
   const filesystem=Object.create(fs);
   filesystem[operation]=()=>{throw Object.assign(Error('sensitive details'),{code});};
   const broken=createSessionStore({directory,protect:codec,filesystem});
   assert.throws(()=>broken.list(),e=>e.message.includes(code)&&e.message.includes('不能据此判断未登录')&&!e.message.includes('sensitive'));
  }
 }
});

test('DPAPI failures are distinguished from missing cache and do not expose secrets',t=>{
 const {directory,store}=setup(t);store.save(fixture());
 const broken=createSessionStore({directory,protect:()=>{throw Error('sensitive credentials');}});
 assert.throws(()=>broken.list(),e=>e.message.includes('DPAPI')&&!e.message.includes('sensitive'));
 assert.deepEqual(store.load(),fixture());
});


test('shared chamber directory stores identities and active pointer directly and supports the declare reader',t=>{
 const {directory}=setup(t),store=createSessionStore({directory,protect:codec,flat:true}),a=fixture(),b=fixture('975');
 store.save(a);store.save(b);
 assert.equal(fs.existsSync(path.join(directory,sessionKey(a)+'.dpapi')),true);
 assert.equal(fs.existsSync(path.join(directory,'active-session.dpapi')),true);
 assert.equal(fs.existsSync(path.join(directory,'sessions')),false);
 assert.equal(store.load().shId,'975');
 assert.deepEqual(require('./declare/scripts/session.cjs').load(directory,{shId:'225'},codec),a);
 store.use({shId:'225'});assert.equal(store.load().shId,'225');
 store.forget({shId:'975'});assert.equal(store.list().length,1);
});
test('shared chamber location honors LOCALAPPDATA and standalone bundle agrees',()=>{
 const env={LOCALAPPDATA:path.join(os.tmpdir(),'synthetic-local-appdata')};
 const expected=path.join(env.LOCALAPPDATA,'XiehuiyiAdminTools','chamber-sessions');
 assert.equal(require('./chamber-session-path.cjs').chamberSessionDirectory(env),expected);
 assert.equal(require('./declare/scripts/mms/chamber-session-path.cjs').chamberSessionDirectory(env),expected);
});
test('shared flat reader also uses autoLogin nested records without moving or restoring them',t=>{
 const {directory,store:desktop}=setup(t),cli=createSessionStore({directory,protect:codec,flat:true});
 desktop.save(fixture());cli.save(fixture('975'));
 assert.equal(cli.list().length,2);assert.equal(cli.load({shId:'225'}).token,fixture().token);
 cli.markVerified(fixture(),'2026-10-20T00:00:00Z');
 assert.equal(desktop.load({shId:'225'}).lastCheckStatus,'valid');
 cli.forget({shId:'225'});assert.equal(desktop.load({shId:'225'}),null);
 assert.equal(cli.list().length,1);
});
test('same identity in both layouts is an explicit conflict, not an arbitrary choice',t=>{
 const {directory,store}=setup(t);store.save(fixture());
 fs.writeFileSync(path.join(directory,sessionKey(fixture())+'.dpapi'),codec('protect',Buffer.from(JSON.stringify(fixture())).toString('base64')));
 const cli=createSessionStore({directory,protect:codec,flat:true});
 assert.throws(()=>cli.load({shId:'225'}),/两份/);
 assert.throws(()=>cli.save(fixture()),/两份/);
});
test('validation cannot overwrite new credentials; usage survives successful verification and deletion tombstones block reimport',t=>{
 const source=setup(t),target=setup(t),s=fixture();
 source.store.save(s);assert.equal(target.store.importFrom(source.directory).imported,1);
 const used={...s,savedAt:'2026-10-20T00:00:00Z'};
 assert.equal(target.store.save(used,{successfulUse:true}).usageCount,1);
 assert.equal(target.store.save({...used,token:'renewed'},{successfulUse:true}).usageCount,2);
 assert.equal(target.store.markVerified(s),false);
 const current=target.store.load({shId:s.shId});
 assert.equal(target.store.markChecked(current,'version-required'),true);
 assert.equal(target.store.load({shId:s.shId}).usageCount,2);
 target.store.forget({shId:s.shId});
 assert.equal(target.store.importFrom(source.directory).imported,0);
 assert.equal(target.store.list().length,0);assert.equal(source.store.list().length,1);
});
test('store lock prevents concurrent mutations without changing existing data',t=>{
 const {directory,store}=setup(t);store.save(fixture());
 const lock=path.join(directory,'sessions','store.lock');fs.writeFileSync(lock,'');
 for(const op of [()=>store.save({...fixture(),token:'new'}),()=>store.forget(),()=>store.markVerified(fixture())])assert.throws(op,/正在更新/);
 assert.equal(store.load().token,fixture().token);fs.unlinkSync(lock);
});
test('batch decode is bounded and unsafe numeric identifiers are rejected',t=>{
 const {directory,store}=setup(t);for(let n=1;n<=33;n++)store.save(fixture(String(n)));
 const batches=[],batched=(a,i)=>codec(a,i);
 batched.batch=ops=>{batches.push(ops.length);return ops.map(o=>codec(o.action,o.input));};
 const reader=createSessionStore({directory,protect:batched});
 assert.equal(reader.load({shId:'33'}).shId,'33');assert.deepEqual(batches,[32,1]);
 assert.throws(()=>reader.load({shId:9007199254740992}),/字符串/);
});
