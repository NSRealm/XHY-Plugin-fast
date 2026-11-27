'use strict';
const {run}=require('./super-field-tool.cjs');
if(require.main===module)run(['create',...process.argv.slice(2)],{automation:true}).catch(e=>{console.error(e.message);process.exitCode=1;});
