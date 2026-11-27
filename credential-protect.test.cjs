const {test}=require('node:test'),assert=require('node:assert/strict');
const {createProtector}=require('./credential-protect.cjs');
const {spawnSync}=require('node:child_process'),path=require('node:path');
test('DPAPI batch is one process, failures redact diagnostics and never fall back',{skip:process.platform!=='win32'},()=>{
 let calls=0;
 const protect=createProtector({run:(file,args,options)=>{
  calls++;assert.equal(options.windowsHide,true);assert.ok(options.timeout>0);
  const input=JSON.parse(options.input);assert.equal(input.operations.length,2);
  return {status:0,stdout:JSON.stringify({schema:1,results:['one','two']})};
 }});
 assert.deepEqual(protect.batch([{action:'protect',input:'x'},{action:'unprotect',input:'y'}]),['one','two']);assert.equal(calls,1);
 for(const result of [{status:1,stderr:'sensitive'},{status:0,stdout:'sensitive'},{status:0,stdout:'{"schema":1,"results":[]}'}]){
  const broken=createProtector({run:()=>result});
  assert.throws(()=>broken('protect','secret'),e=>/未降级/.test(e.message)&&!/sensitive|secret/.test(e.message));
 }
});
test('PowerShell single and batch formats remain interoperable for Unicode synthetic credentials',{skip:process.platform!=='win32'},()=>{
 const protect=createProtector(),plain=Buffer.from('合成会话-测试🙂').toString('base64');
 const legacy=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(__dirname,'protect.ps1'),'-Action','protect'],{input:plain,encoding:'utf8',windowsHide:true});
 assert.equal(legacy.status,0);
 assert.equal(protect('unprotect',legacy.stdout.trim()),plain);
 const encrypted=protect.batch([{action:'protect',input:plain},{action:'protect',input:plain}]);
 assert.deepEqual(protect.batch(encrypted.map(input=>({action:'unprotect',input}))),[plain,plain]);
 const decoded=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(__dirname,'protect.ps1'),'-Action','unprotect'],{input:encrypted[0],encoding:'utf8',windowsHide:true});
 assert.equal(decoded.status,0);assert.equal(decoded.stdout.trim(),plain);
});
