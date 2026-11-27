'use strict';
const {run}=require('./super-field-tool.cjs');
if(require.main===module)run(process.argv.slice(2)).catch(e=>{console.error(e.message);process.exitCode=1;});
