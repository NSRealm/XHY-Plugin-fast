'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {fetchAll,buildArticle,main}=require('./export-news-articles.cjs');
function pages(data){let index=0;return async(s,m,p,args)=>{assert.equal(args.page,++index);return {data:data[index-1]};};}
test('exports all pages, accepts numeric string totals and zero records',async()=>{
  const r=await fetchAll({},2,pages([{count:'3',list:[{id:'1'},{id:'2'}]},{count:3,list:[{id:'3'}]}]));
  assert.equal(r.count,3);assert.equal(r.all.length,3);
  assert.deepEqual(await fetchAll({},2,pages([{count:0,list:[]}])),{count:0,all:[]});
});
test('rejects missing/malformed totals and malformed list',async()=>{
  for(const count of [undefined,null,'',false,-1,1.5,'NaN'])await assert.rejects(fetchAll({},2,pages([{count,list:[{id:1}]}])),/总数/);
  await assert.rejects(fetchAll({},2,pages([{count:1}])),/响应格式/);
});
test('detects early empty pages, changed totals, duplicates and excess rows',async()=>{
  await assert.rejects(fetchAll({},1,pages([{count:2,list:[{id:1}]},{count:2,list:[]}])),/提前结束/);
  await assert.rejects(fetchAll({},1,pages([{count:2,list:[{id:1}]},{count:3,list:[{id:2}]}])),/发生变化/);
  await assert.rejects(fetchAll({},1,pages([{count:2,list:[{id:1}]},{count:2,list:[{id:'01'}]}])),/重复/);
  await assert.rejects(fetchAll({},2,pages([{count:1,list:[{id:1},{id:2}]}])),/超过/);
});
test('rejects missing and unsafe IDs; retains long string IDs',async()=>{
  for(const id of [undefined,Number.MAX_SAFE_INTEGER+1,{},''])await assert.rejects(fetchAll({},1,pages([{count:1,list:[{id}]}])),/文章ID/);
  const id='13909973215444992';assert.equal((await fetchAll({},1,pages([{count:1,list:[{id}]}]))).all[0].id,id);
});
test('missing category names are explicit instead of falsely unclassified',()=>{
  assert.match(buildArticle({categorySn:'5'}).所属栏目,/名称未知/);
  assert.equal(buildArticle({}).所属栏目,'栏目信息缺失');
  assert.equal(buildArticle({categoryName:' ',category:' 新闻 '}).所属栏目,'新闻');
});
test('output conflicts fail before network; failures clean reservation; valid output handles special category names',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'shy-news-test-'));
  const file=path.join(dir,'export.json');
  const load=()=>({shId:'225',chamberName:'测试'});
  let calls=0;
  const request=async()=>{calls++;return {data:{count:1,list:[{id:'1',categoryName:'__proto__'}]}};};
  try{
    fs.writeFileSync(file,'existing');
    await assert.rejects(main(['--out',file],{load,request}),/已存在/);assert.equal(calls,0);assert.equal(fs.readFileSync(file,'utf8'),'existing');
    await assert.rejects(main(['--out',path.join(dir,'missing','x.json')],{load,request}),/目录不存在/);assert.equal(calls,0);
    fs.unlinkSync(file);
    await assert.rejects(main(['--out',file],{load,request:async()=>{throw Error('network failure');}}),/network failure/);assert.equal(fs.existsSync(file),false);
    await main(['--out',file],{load,request});
    const r=JSON.parse(fs.readFileSync(file,'utf8'));assert.equal(r.exportedCount,1);assert.deepEqual(r.categories,[{name:'__proto__',count:1}]);
  }finally{if(fs.existsSync(file))fs.unlinkSync(file);fs.rmdirSync(dir);}
});
