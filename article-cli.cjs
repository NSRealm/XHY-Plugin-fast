#!/usr/bin/env node
'use strict';
const {fs,path,read,error}=require('./packages/domain/article/common.cjs');
const HELP=`文章迁移（普通协会身份）\nimport-manifest --input 清单 --sh-id ID --out 新文件 [--run-dir 来源目录] [--accept-partial] [--publication draft|published]\ninspect --input 标准清单 --out 新报告\npreview --input 标准清单 --run-dir 新目录 [--offline]\napply|resume --run-dir 目录 [--submit]\nstatus|verify|reconcile --run-dir 目录\nreconcile --run-dir 目录 --source-key 来源摘要 --article-id 已核对ID\nreport --run-dir 目录 --out 新报告\npreview不上传；未知写入先reconcile；重复执行复用已有记录。`;
function parse(argv){const [command='help',...rest]=argv,o={};const values=['input','out','run-dir','sh-id','branch-id','admin-id','publication','source-key','article-id','select-manifest'],flags=['submit','offline','accept-partial','retry-upload-authorization'];
 while(rest.length){const raw=rest.shift(),k=raw.replace(/^--/,'');if(raw!=='--'+k||Object.hasOwn(o,k))throw error('INVALID_INPUT','参数无效或重复');if(flags.includes(k))o[k]=true;else if(values.includes(k)&&rest.length&&!rest[0].startsWith('--'))o[k]=rest.shift();else throw error('INVALID_INPUT','未知或缺失参数');}return {command,o};}
async function main(argv=process.argv.slice(2),deps={}){
 const {command,o}=parse(argv);if(['help','--help'].includes(command))return {help:HELP};
 const modes={inspect:['input','out','sh-id','branch-id','admin-id'],preview:['input','run-dir','offline'],apply:['run-dir','submit'],resume:['run-dir','submit','retry-upload-authorization'],status:['run-dir'],verify:['run-dir'],reconcile:['run-dir','source-key','article-id'],report:['run-dir','out'],'import-manifest':['input','out','run-dir','sh-id','branch-id','admin-id','publication','accept-partial','select-manifest']};
 if(!modes[command]||Object.keys(o).some(k=>!modes[command].includes(k)))throw error('INVALID_INPUT','命令或选项不支持');
 if(['preview','import-manifest'].includes(command)&&!o.input)throw error('INVALID_INPUT','需要--input');
 if(!['inspect','import-manifest'].includes(command)&&!o['run-dir'])throw error('INVALID_INPUT','需要--run-dir');
 if(['inspect','report','import-manifest'].includes(command)&&!o.out)throw error('INVALID_INPUT','需要新--out');
 const runner=require('./packages/domain/article/run.cjs');
 if(command==='import-manifest')return require('./packages/domain/article/import-manifest.cjs').importManifest(o.input,o.out,{target:{shId:o['sh-id']},identity:{...(o['branch-id']?{branchId:o['branch-id']}:{}),...(o['admin-id']?{adminId:o['admin-id']}: {})},publication:o.publication,runDir:o['run-dir'],acceptPartial:!!o['accept-partial'],selectManifest:o['select-manifest']});
 if(command==='inspect'){
  let v;
  if(o.input){if(o['sh-id']||o['branch-id']||o['admin-id'])throw error('INVALID_INPUT','inspect的input与身份选项不能混用');v=await require('./packages/domain/article/plan.cjs').inspect(read(o.input),deps);}
  else{const input={target:{shId:o['sh-id']},identity:{...(o['branch-id']?{branchId:o['branch-id']}:{}),...(o['admin-id']?{adminId:o['admin-id']}: {})}};const {session,identity}=require('./packages/domain/article/common.cjs').select(input,deps);v={status:'completed',identity,categories:await require('./packages/domain/article/api.cjs').categories(session,deps)};}
  require('./packages/domain/article/common.cjs').newJson(o.out,v);return {...v,out:path.resolve(o.out)};
 }
 if(command==='preview')return require('./packages/domain/article/plan.cjs').preview(read(o.input),o['run-dir'],{...deps,baseDir:path.dirname(path.resolve(o.input)),offline:!!o.offline});
 if(command==='report')return require('./packages/domain/article/report.cjs').report(o['run-dir'],o.out);
 if(command==='status'||(['apply','resume'].includes(command)&&!o.submit))return runner.status(o['run-dir']);
 return runner.operate(o['run-dir'],command,{...deps,articleId:o['article-id'],sourceKey:o['source-key'],retryUploadAuthorization:!!o['retry-upload-authorization']});
}
// Canonical argv lets both entry points share CLI v1 effect/version/retention semantics.
function canonical(argv){const c=argv[0]||'help';return c==='preview'?['operation','preview','article.migrate',...argv.slice(1)]:['apply','resume','status','verify','reconcile'].includes(c)?[c==='apply'?'operation':'run',c,...argv.slice(1)]:['article',...argv];}
if(require.main===module){const args=process.argv.slice(2);require('./packages/core/cli-result.cjs').run((_a,d)=>main(args,d),canonical(args));}
module.exports={main,parse,canonical};
