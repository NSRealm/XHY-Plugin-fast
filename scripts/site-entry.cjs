'use strict';
const fs=require('node:fs'),path=require('node:path');
function args(argv){
  if(argv[0]==='site')return argv.slice(1);
  if(argv[0]==='operation'&&argv[1]==='preview'&&argv[2]==='site.build')return ['prepare',...argv.slice(3)];
  if(!((argv[0]==='operation'&&argv[1]==='apply')||(argv[0]==='run'&&['status','verify','reconcile','resume','cancel'].includes(argv[1]))))return null;
  const i=argv.indexOf('--run-dir');if(i<0||!argv[i+1])return null;
  try{if(require('../packages/core/runs/capabilities.cjs').capability(argv[i+1])==='site.build')return [argv[1],...argv.slice(2)];}catch{/* Ordinary parser reports invalid or unreadable runs. */}
  return null;
}
function effect(argv){const a=args(argv);if(!a)return null;const [command='help']=a;if(['apply','resume'].includes(command))return a.includes('--submit')?'write':'read';return ['inspect','assets-inspect','page-audit','verify','reconcile','observe-run'].includes(command)?'read':'none';}
async function execute(root,command,opts,work,deps={}){
  const manifest=path.join(root,'distribution.manifest.json'),active=['apply','resume','verify','reconcile'].includes(command);let installed;
  if(fs.existsSync(manifest)){
    installed=JSON.parse(fs.readFileSync(manifest));require('./distribution.cjs').verify(root,installed.contentHash);
    if(active){require('../packages/core/cli-result.cjs').checkRunVersion(opts['run-dir'],installed.contentHash);require('../packages/core/runs/version-index.cjs').record(opts['run-dir'],deps.referenceIndex);}
  }
  let result;
  try{result=await work();}
  catch(error){if(active){try{error.run=require('../packages/domain/site/run.cjs').status(opts['run-dir']);}catch{/* Corrupt logs are not receipts. */}}throw error;}
  if(installed&&['prepare','restore-prepare'].includes(command)){
    const run=require('../packages/domain/site/run-storage.cjs').openRun(result.runDir);
    require('../packages/core/runs/storage.cjs').writeNew(path.join(run.dir,'distribution.ref.json'),{schemaVersion:1,contentHash:installed.contentHash,runId:run.plan.runId,planHash:run.plan.planHash});
    require('../packages/core/runs/version-index.cjs').record(run.dir,deps.referenceIndex);
  }else if(installed&&active)require('../packages/core/runs/version-index.cjs').record(opts['run-dir'],deps.referenceIndex);
  return result;
}
function contract(step){const id={create:'admin.site.create.v1','finalize-create':'admin.site.update.v1',update:'admin.site.update.v1','ensure-status':'admin.site.status.v1',delete:'admin.site.delete.v1','navigation-save':'admin.site.navigation-save.v1','asset-upload':'resource.cos.authorize.v1'};return step.operation==='public-patch'?'admin.site.public-'+step.section+'.v1':id[step.operation]||'';}
module.exports={args,effect,execute,contract};
