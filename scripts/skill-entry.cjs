'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
function verifySourcePackage(root){
  const crypto=require('node:crypto'),base=fs.realpathSync(root),file=path.join(base,'package-manifest.json');
  if(fs.lstatSync(file).isSymbolicLink())throw Error('源码清单不能是链接');
  const manifest=JSON.parse(fs.readFileSync(file)),pkg=JSON.parse(fs.readFileSync(path.join(base,'package.json')));
  if(manifest.schemaVersion!==1||manifest.name!=='xiehuiyi-automatic'||manifest.version!==pkg.version||!Array.isArray(manifest.files))throw Error('源码包来源清单无效');
  const seen=new Set();
  for(const item of manifest.files){
    if(typeof item.path!=='string'||path.isAbsolute(item.path)||item.path.includes('\\')||item.path.includes(':')||item.path.split('/').some(p=>['..','.',''].includes(p))||seen.has(item.path)||!Number.isSafeInteger(item.bytes)||item.bytes<0)throw Error('源码清单路径无效');
    const target=path.join(base,item.path);let cursor=target;
    while(cursor!==base){if(fs.lstatSync(cursor).isSymbolicLink())throw Error('源码路径不能是链接');cursor=path.dirname(cursor);}
    const bytes=fs.readFileSync(target);if(bytes.length!==item.bytes||crypto.createHash('sha256').update(bytes).digest('hex')!==item.sha256)throw Error('源码文件与清单不符');seen.add(item.path);
  }
  const allowlist=JSON.parse(fs.readFileSync(path.join(base,'packaging/skill-files.json'))).files;
  if(!Array.isArray(allowlist)||seen.size!==allowlist.length||allowlist.some(f=>!seen.has(f))||['package.json','package-lock.json','xhy.cjs','distribution/files.json'].some(f=>!seen.has(f)))throw Error('源码清单不完整');
  return {root:base,mode:'source-package',coreVersion:pkg.version,contentHash:crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')};
}
function locate(skillDirectory){
  const embedded=path.join(skillDirectory,'runtime');
  const root=fs.existsSync(embedded)?embedded:path.resolve(skillDirectory,'../..'),pkg=require(path.join(root,'package.json'));
  const pin=JSON.parse(fs.readFileSync(path.join(skillDirectory,'runtime.json')));
  if(pin.coreVersion!==pkg.version||pin.cliVersion!==1)throw Error('VERSION_MISMATCH：Skill与核心版本不符');
  const manifest=path.join(root,'distribution.manifest.json');
  if(fs.existsSync(manifest)){
    const m=JSON.parse(fs.readFileSync(manifest));
    require('./distribution.cjs').verify(root,m.contentHash);
    if(/^[a-f0-9]{64}$/.test(path.basename(root))&&path.basename(root)!==m.contentHash)throw Error('VERSION_MISMATCH：安装目录摘要不符');
    return {root,mode:'standalone',coreVersion:pkg.version,contentHash:m.contentHash};
  }
  if(fs.existsSync(path.join(root,'package-manifest.json')))return verifySourcePackage(root);
  if(!fs.existsSync(path.join(root,'.git'))||!fs.existsSync(path.join(root,'distribution/files.json')))throw Error('不完整安装；没有仓库或分发来源清单');
  return {root,mode:'repository',coreVersion:pkg.version,contentHash:null};
}
async function run(skillDirectory,args){
 return require('./distribution.cjs').withVerification(async()=>{
  try{
    const info=locate(skillDirectory),mode=args.shift();
    if(mode==='where'){console.log(JSON.stringify(info));return;}
    const skill=JSON.parse(fs.readFileSync(path.join(skillDirectory,'runtime.json'))).skillId||path.basename(skillDirectory);
    const allowed={'association-session':{session:'shy-api.cjs'},'association-person':{xhy:'xhy.cjs'},'association-article':{article:'article-cli.cjs',xhy:'xhy.cjs'},'association-homepage':{site:'site-cli.cjs',xhy:'xhy.cjs'},'interface-maintenance':{xhy:'xhy.cjs',discover:'api-discovery.cjs','console-api':'console-api-index.cjs'}}[skill];
    const entry=allowed?.[mode];if(!entry)throw Error('入口不属于本Skill；先运行where核对安装');
    if(skill==='association-homepage'){
      if(mode==='xhy')await require(path.join(info.root,'packages/core/cli-result.cjs')).run(require(path.join(info.root,entry)).main,args);
      else await require(path.join(info.root,entry)).runCli(args);
      return;
    }
    const result=spawnSync(process.execPath,[path.join(info.root,entry),...args],{stdio:'inherit',windowsHide:true,env:{...process.env,NODE_PATH:info.mode==='standalone'?'':process.env.NODE_PATH,NODE_OPTIONS:''}});
    if(result.error)throw result.error;process.exitCode=result.status??1;
  }catch(e){console.error(JSON.stringify({code:'VERSION_MISMATCH',message:e.message}));process.exitCode=5;}
 });
}
module.exports={locate,run,verifySourcePackage};
