'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const E=require('../scripts/export.cjs'),R=require('../scripts/evidence.cjs');
function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'declare-tooling-'));t.after(()=>{assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(root,{recursive:true,force:true});});const specFile=path.join(root,'spec.json');fs.writeFileSync(specFile,JSON.stringify({expectedText:['第二行','第二人']}));let runs=0,downloads=0;const opts={shId:'42',declarationId:'300',recordId:'900',templateId:'700',runDir:path.join(root,'run'),specFile};const deps={session:{shId:'42',adminId:'81',branchId:'0'},guard:async()=>{},run:async({out})=>{runs++;fs.writeFileSync(out,JSON.stringify({errno:0,data:'https://pcweb.shanghuiyidisk.com/shy/42/word/test.docx'}));},fetcher:async()=>{downloads++;return {ok:true,arrayBuffer:async()=>Buffer.from([0x50,0x4b,3,4,0,0])};},spawn:(p,args)=>{const index=args.indexOf('--output');if(index>=0)fs.writeFileSync(args[index+1],JSON.stringify({passed:true,textExportVerified:true}));return {status:0};}};return {root,opts,deps,get runs(){return runs;},get downloads(){return downloads;}};}
test('export reuses an existing record, saved URL and hash; never commits an answer',async t=>{
 const f=fixture(t),r=await E.execute(f.opts,f.deps);assert.equal(r.wordTextVerified,true);assert.equal(r.layoutVerified,false);
 await E.execute({...f.opts,resume:true},f.deps);assert.equal(f.runs,1);assert.equal(f.downloads,1);
 fs.appendFileSync(r.docx,'changed');await assert.rejects(E.execute({...f.opts,resume:true},f.deps),/哈希已变化/);assert.equal(f.runs,1);
});
test('export response loss is never regenerated on resume',async t=>{
 const f=fixture(t);let count=0;f.deps.run=async()=>{count++;throw Error('lost');};await assert.rejects(E.execute(f.opts,f.deps),/lost/);
 await assert.rejects(E.execute({...f.opts,resume:true},f.deps),/结果未知/);assert.equal(count,1);
});
test('export retry only downloads saved URL and does not conceal text verification failure',async t=>{
 const f=fixture(t),fetcher=f.deps.fetcher;f.deps.fetcher=async()=>{throw Error('download lost');};await assert.rejects(E.execute(f.opts,f.deps),/download lost/);
 f.deps.fetcher=fetcher;f.deps.spawn=(p,args)=>{if(args.includes('--output')){fs.writeFileSync(args.at(-1),JSON.stringify({passed:false}));return {status:1};}return {status:0};};
 await assert.rejects(E.execute({...f.opts,resume:true},f.deps),/文字验收未通过/);assert.equal(f.runs,1);
});
test('export preflight and ownership failures send no generation request',async t=>{
 const f=fixture(t),spawn=f.deps.spawn;f.deps.spawn=()=>({status:1});await assert.rejects(E.execute(f.opts,f.deps),/Python/);assert.equal(f.runs,0);
 f.deps.spawn=spawn;f.deps.guard=async()=>{throw Error('ownership');};await assert.rejects(E.execute(f.opts,f.deps),/ownership/);assert.equal(fs.existsSync(path.join(f.opts.runDir,'export.pending.json')),false);assert.equal(f.runs,0);
});
test('export runs the real Word text validator on a synthetic DOCX including failed expectations',async t=>{
 const f=fixture(t),{spawnSync}=require('node:child_process'),python=process.env.DECLARE_TEST_PYTHON||'python',source=path.join(f.root,'source.docx');
 const made=spawnSync(python,['-c','import zipfile,sys\nwith zipfile.ZipFile(sys.argv[1],"w") as z:z.writestr("word/document.xml",\'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>第二行 第二人</w:t></w:r></w:p></w:body></w:document>\')',source],{encoding:'utf8',windowsHide:true});assert.equal(made.status,0,made.stderr);
 delete f.deps.spawn;f.deps.fetcher=async()=>({ok:true,arrayBuffer:async()=>fs.readFileSync(source)});
 const r=await E.execute({...f.opts,python},f.deps);assert.equal(r.wordTextVerified,true);assert.equal(JSON.parse(fs.readFileSync(r.textReport)).checkedExpectedText,2);
 fs.writeFileSync(f.opts.specFile,JSON.stringify({expectedText:['缺失样例']}));await assert.rejects(E.execute({...f.opts,runDir:path.join(f.root,'negative-run'),python},f.deps),/文字验收未通过/);
});
test('export does not recover a live process lock',async t=>{
 const f=fixture(t);await E.execute(f.opts,f.deps);const lock=path.join(f.opts.runDir,'export.lock');fs.writeFileSync(lock,JSON.stringify({pid:process.pid,host:os.hostname()}));
 await assert.rejects(E.execute({...f.opts,resume:true,recoverLock:true},f.deps),/仍在运行/);assert.equal(f.runs,1);assert.ok(fs.existsSync(lock));
});
test('evidence archive deduplicates bytes without deleting pending or original files',t=>{
 const f=fixture(t),dir=f.opts.runDir;fs.mkdirSync(dir);fs.writeFileSync(path.join(dir,'test-state.json'),'{}');fs.writeFileSync(path.join(dir,'commit.pending.json'),'same');fs.writeFileSync(path.join(dir,'read.json'),'same');fs.writeFileSync(path.join(dir,'verification.json'),JSON.stringify({answersVerified:true,submissionStateVerified:false,verified:false,layoutVerified:false}));
 const out=path.join(f.root,'archive'),r=R.execute({runDir:dir,out,archive:true}),m=JSON.parse(fs.readFileSync(path.join(out,'manifest.json')));assert.equal(r.fileCount,4);assert.equal(r.duplicateBytes,4);assert.equal(m.reports[0].submissionStateVerified,false);
 assert.ok(fs.existsSync(path.join(dir,'commit.pending.json')));for(const f of m.files)assert.deepEqual(fs.readFileSync(path.join(out,'blobs',f.sha256)),fs.readFileSync(path.join(dir,f.path)));
 assert.throws(()=>R.execute({runDir:dir,out:path.join(dir,'index.json')}),/之外/);
});
test('capability matrix distinguishes MMS support from creation and actual export',()=>{
 const m=require('../scripts/capabilities.cjs').matrix();assert.equal(m.subjects.find(x=>x.id===2).fill,true);assert.equal(m.subjects.find(x=>x.id===2).liveSubmit,true);assert.equal(m.controls.find(x=>x.type==='selectMore').fill,true);assert.ok(m.controls.every(x=>x.visualLayoutVerified===false));
});
