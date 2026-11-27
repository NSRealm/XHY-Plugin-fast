'use strict';
const path=require('node:path');

// The v1 envelope describes the command; data retains the framework result.
// Local task receipts must never be interpreted as legacy business write steps.
function result(argv,body,value,error){
  const state=value?.state||value, runtimeStatus=state?.status||(value?.cancellation==='requested'?'cancellation-requested':null);
  let status=body.status;
  if(!error){
    if(value?.acceptance==='unknown'||value?.startup==='unknown'||['unknown','acceptance-unknown'].includes(runtimeStatus))status='unknown';
    else if(['needsReview','failed','cancelled','rejected','blocked'].includes(runtimeStatus)||
      state?.unresolvedEffects||runtimeStatus==='completed'&&state?.cleanupStatus!=='verified')status='needs-attention';
    else status='completed';
  }
  const artifacts=[];
  if(!error){
    const index=argv.indexOf('--run-dir'),directory=value?.runDir||(state?.taskId&&index>=0?argv[index+1]:null);
    if(directory)artifacts.push({kind:'run',path:path.resolve(directory)});
    if(value?.status==='prepared'&&value.request)artifacts.push({kind:'report',path:path.join(value.request,'request.json')});
    if(value?.status==='exported'&&value.input)artifacts.push({kind:'report',path:value.input});
  }
  return {...body,status,runtimeStatus,effect:'none',writeOutcome:'not-applicable',verification:{status:'not-applicable'},
    steps:[],aggregation:{total:0,possiblySent:0,verified:0},artifacts};
}
module.exports={result};
