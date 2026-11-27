#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),os=require('node:os');
const {spawnSync}=require('node:child_process');
const retained=require('./retained-runtime.cjs');
const verificationContext=new (require('node:async_hooks').AsyncLocalStorage)();
function withVerification(work){return verificationContext.run(new Map(),work);}
const ROOT=path.resolve(__dirname,'..'),FILE='distribution.manifest.json',ID='xhy-tools';
function fail(message){throw Object.assign(Error(message),{code:'VERSION_MISMATCH',exitCode:5});}
function canonical(v){return Array.isArray(v)?'['+v.map(canonical).join(',')+']':v&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}':JSON.stringify(v);}
const sha=v=>crypto.createHash('sha256').update(v).digest('hex');
function files(root){
  const all=retained.inventory(root);delete all[FILE];
  // The manual-snapshot helper excludes its own manifest; it is an ordinary file here.
  const manual=path.join(root,'runtime.manifest.json');if(fs.existsSync(manual))all['runtime.manifest.json']=sha(fs.readFileSync(manual));
  return all;
}
function run(command,args,cwd){const r=spawnSync(command,args,{cwd,encoding:'utf8',windowsHide:true,maxBuffer:16*1024*1024,env:{...process.env,NODE_PATH:'',NODE_OPTIONS:''}});if(r.error||r.status!==0)throw Error('离线构建/校验失败：'+(r.stderr||r.stdout||r.error));return r.stdout;}
function verify(directory,expected){
  const context=verificationContext.getStore(),cacheKey=path.resolve(directory)+'@'+expected;
  if(context?.has(cacheKey))return context.get(cacheKey);
  if(!/^[a-f0-9]{64}$/.test(expected||''))fail('需要精确内容摘要');
  if(fs.lstatSync(directory).isSymbolicLink())fail('安装目录不能是链接');
  const root=fs.realpathSync(directory),manifestFile=path.join(root,FILE);
  if(fs.lstatSync(manifestFile).isSymbolicLink())fail('清单不能是链接');
  const {contentHash,...m}=JSON.parse(fs.readFileSync(manifestFile));
  if(m.schemaVersion!==1||m.distributionId!==ID||contentHash!==expected||sha(canonical(m))!==expected)fail('来源清单摘要不符');
  if(m.runtime.nodeMajor!==process.versions.node.split('.')[0]||m.runtime.platform!==process.platform||m.runtime.arch!==process.arch)fail('运行平台或Node主版本不符');
  if(canonical(files(root))!==canonical(m.files))fail('安装文件缺失、变化或有额外文件');
  if(retained.dependencies(root)!==m.dependencyCount)fail('依赖不完整');
  const result={directory:root,contentHash,distributionId:ID,coreVersion:m.coreVersion,source:m.source,files:Object.keys(m.files).length};
  context?.set(cacheKey,result);return result;
}
function sourceInfo(root,sources,mapping){
  let gitCommit=null,dirty=true;
  const g=args=>spawnSync('git',['-c','safe.directory='+root,...args],{cwd:root,encoding:'utf8',windowsHide:true});
  const rev=g(['rev-parse','HEAD']),status=g(['status','--porcelain','--untracked-files=normal']);
  if(rev.status===0)gitCommit=rev.stdout.trim();if(status.status===0)dirty=!!status.stdout.trim();
  return {gitCommit,dirty,sourceTreeSha256:sha(canonical({files:sources,mapping})),files:sources,mapping};
}
function build(directory,{source=ROOT,offline=false,npmCli}={}){
  const mapping=JSON.parse(fs.readFileSync(path.join(source,'distribution/files.json')));
  const sources={};fs.mkdirSync(directory); // Fresh staging only; never overwrite a release.
  require('./dependency-registry.cjs').verifySource(source);
  for(const [dest,src] of Object.entries(mapping)){
    for(const p of [dest,src])if(path.isAbsolute(p)||p.includes('\\')||p.split('/').some(v=>['..','.git','.private','outputs','xhy-admin-bk','node_modules'].includes(v))||/\.(dpapi|pem|key|log|zip)$/i.test(p))fail('分发白名单含禁用路径');
    const origin=path.join(source,src),stat=fs.lstatSync(origin);
    if(!stat.isFile()||stat.isSymbolicLink()||!fs.realpathSync(origin).startsWith(fs.realpathSync(source)+path.sep))fail('源码不是内部普通文件');
    const bytes=fs.readFileSync(origin),text=bytes.toString('utf8');
    if(/-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/.test(text)||text.includes(source)||text.includes(source.replace(/\\/g,'/')))fail('源码含私钥或开发机绝对路径');
    sources[src]=sha(bytes);const out=path.join(directory,dest);fs.mkdirSync(path.dirname(out),{recursive:true});fs.writeFileSync(out,bytes,{flag:'wx'});
  }
  npmCli=npmCli||path.join(path.dirname(process.execPath),'node_modules/npm/bin/npm-cli.js');
  if(!fs.existsSync(npmCli))fail('找不到npm-cli.js；使用--npm-cli明确提供');
  run(process.execPath,[npmCli,'ci','--ignore-scripts','--no-audit','--no-fund',...(offline?['--offline']:[])],directory);
  const pkg=JSON.parse(fs.readFileSync(path.join(directory,'package.json'))),catalog=JSON.parse(fs.readFileSync(path.join(directory,'contracts/catalog.json')));
  const body={schemaVersion:1,distributionId:ID,distributionVersion:pkg.version,coreVersion:pkg.version,catalogVersion:catalog.catalogVersion,
    runtime:{node:pkg.engines.node,nodeMajor:process.versions.node.split('.')[0],platform:process.platform,arch:process.arch},
    source:sourceInfo(source,sources,mapping),dependencyCount:retained.dependencies(directory),files:files(directory)};
  const contentHash=sha(canonical(body));fs.writeFileSync(path.join(directory,FILE),JSON.stringify({...body,contentHash},null,2)+'\n',{flag:'wx'});
  const testOutput=run(process.execPath,[npmCli,'test'],directory);
  return {...verify(directory,contentHash),testOutput};
}
function defaultStore(){return path.join(process.env.LOCALAPPDATA||path.join(os.homedir(),'AppData','Local'),'XiehuiyiAdminTools','versions');}
function containsPath(parent,child,paths=path){
  const relative=paths.relative(paths.resolve(parent),paths.resolve(child));
  return relative===''||(!paths.isAbsolute(relative)&&relative!=='..'&&!relative.startsWith('..'+paths.sep));
}
function install(directory,expected,store=defaultStore()){
  verify(directory,expected);
  const parent=path.resolve(store,ID),target=path.join(parent,expected);
  if(containsPath(directory,parent))fail('安装仓库不能位于来源包内部');
  fs.mkdirSync(parent,{recursive:true});
  if(fs.existsSync(target))return {...verify(target,expected),alreadyInstalled:true};
  // A failed copy stays under a staging name, never a resolvable version.
  const stage=path.join(parent,'.staging-'+crypto.randomUUID());fs.cpSync(directory,stage,{recursive:true,errorOnExist:true,force:false});
  verify(stage,expected);fs.renameSync(stage,target);return {...verify(target,expected),alreadyInstalled:false};
}
function resolve(expected,store=defaultStore()){
  if(!/^[a-f0-9]{64}$/.test(expected||''))fail('不支持latest；必须提供精确摘要');
  const dir=path.resolve(store,ID,expected);if(!fs.existsSync(dir))fail('所需版本未安装，未自动下载或回退');return verify(dir,expected);
}
function skillPack(directory,expected,name,out){
  verify(directory,expected);
  if(!['association-session','association-person','interface-maintenance','association-article','association-homepage'].includes(name))fail('未知Skill');
  if(containsPath(directory,out))fail('Skill输出不能位于来源包内部');
  fs.mkdirSync(out);
  // Reserve the destination once, then copy into fresh children. Node 26 also
  // applies errorOnExist to directory roots, including our own reservation.
  for(const entry of fs.readdirSync(path.join(directory,'skills',name)))fs.cpSync(path.join(directory,'skills',name,entry),path.join(out,entry),{recursive:true,errorOnExist:true,force:false});
  fs.cpSync(directory,path.join(out,'runtime'),{recursive:true,errorOnExist:true,force:false});
  verify(path.join(out,'runtime'),expected);
  return {directory:path.resolve(out),skill:name,contentHash:expected,selfContained:true};
}
function main(argv){
  const cmd=argv.shift();if(!cmd||cmd==='help')return {help:'build --out 新目录 [--offline] [--npm-cli 路径]；verify --directory 目录 --digest 摘要；install --directory 目录 --digest 摘要 [--store 版本仓库]；resolve --digest 摘要 [--store 版本仓库]；skill-pack --directory 目录 --digest 摘要 --skill 名称 --out 新目录。安装保留已有版本，不写业务。'};
  const allowed={build:['out','offline','npm-cli'],verify:['directory','digest'],install:['directory','digest','store'],resolve:['digest','store'],'skill-pack':['directory','digest','skill','out']}[cmd],o={};if(!allowed)fail('未知命令');
  while(argv.length){const raw=argv.shift(),k=raw.slice(2);if(!raw.startsWith('--')||!allowed.includes(k)||Object.hasOwn(o,k))fail('参数无效');if(k==='offline')o[k]=true;else{if(!argv[0]||argv[0].startsWith('--'))fail('参数缺值');o[k]=argv.shift();}}
  if(cmd==='build'){if(!o.out)fail('需要out');return build(path.resolve(o.out),{offline:o.offline,npmCli:o['npm-cli']});}
  if(cmd==='resolve')return resolve(o.digest,o.store);
  if(cmd==='skill-pack'){if(!o.directory||!o.skill||!o.out)fail('需要directory/skill/out');return skillPack(o.directory,o.digest,o.skill,o.out);}
  if(!o.directory)fail('需要directory');return cmd==='verify'?verify(o.directory,o.digest):install(o.directory,o.digest,o.store);
}
if(require.main===module){try{console.log(JSON.stringify(main(process.argv.slice(2)),null,2));}catch(e){console.error(JSON.stringify({code:e.code||'BUILD_FAILED',message:e.message}));process.exitCode=e.exitCode||1;}}
module.exports={build,verify,install,resolve,skillPack,main,containsPath,withVerification};
