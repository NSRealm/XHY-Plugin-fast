const {test}=require('node:test'),assert=require('node:assert/strict');
const {serializePages,serializeField}=require('../scripts/mms/mms-answers.cjs');
const {buildRequest,request}=require('../scripts/mms/mms-api.cjs');
const session={schema:1,kind:'mms',shId:'225',userId:'12867433820659712',token:'test-only-token',zToken:'test-only-z',version:'test'};
test('日期图片文件及多选在子表内保留实际编码',()=>{
 const defs=[{id:'101',fieldName:'日期',paramType:'date'},{id:'102',fieldName:'图片',paramType:'imgUpload'},{id:'103',fieldName:'文件',paramType:'multiFileUpload'},{id:'104',fieldName:'类型',paramType:'selectMore',option:[{t:'甲'},{t:'乙'}]}];
 const r=serializeField({id:'100',paramType:'subForm',fieldName:'明细'},[{'日期':'2026-10-04','图片':['https://example.invalid/a.png'],'文件':['https://example.invalid/a.pdf'],'类型':['甲','乙']}],{'100':defs});
 assert.equal(r.subFieldAnswers[0].fields[0].answerItems[0].answer,'2026-10-04');assert.equal(r.subFieldAnswers[0].fields[1].answerItems[0].answer,'https://example.invalid/a.png');assert.equal(r.subFieldAnswers[0].fields[3].answerItems.length,2);
});
test('多选按当前选项顺序编码，拒绝未知值、重复值与字符串降级',()=>{
 const f={fieldName:'多选',paramType:'selectMore',option:[{t:'甲',bizValue:'a'},{t:'乙',selectNum:2}]};
 assert.deepEqual(serializeField(f,['乙','甲']).answerItems,[{answer:'甲',bizValue:'a',otherOption:'',selectNum:1},{answer:'乙',bizValue:'',otherOption:'',selectNum:2}]);
 for(const value of ['甲',['丙'],['甲','甲']])assert.throws(()=>serializeField(f,value));
 assert.throws(()=>serializeField({paramType:'unknown',fieldName:'未知'},'text'),/尚未编码/);
});
test('拒绝身份冲突和未经证实路径；JSON保留长ID',()=>{
 assert.throws(()=>buildRequest(session,'json','/mms/declaration/commit',{userId:'2'}),/申请人/);
 assert.throws(()=>buildRequest(session,'get','/mms/form/delete',{}),/未经/);
 const r=buildRequest(session,'json','/mms/declaration/commit',{declarationId:'13977960581529600'});
 assert.equal(JSON.parse(r.init.body).declarationId,'13977960581529600');assert.equal(r.init.redirect,'error');
});
test('网络结果未知时仅调用一次，不重放提交',async()=>{
 let calls=0;await assert.rejects(request(session,'json','/mms/declaration/commit',{}, {fetcher:async()=>{calls++;throw Error('timeout');}}),/未知/);assert.equal(calls,1);
});
test('重复组及子表索引保留，选项不将ID当bizValue，性别特殊映射',()=>{
 const text={id:'10000000000000001',fieldName:'姓名',paramType:'input',onShow:1};
 const sub={id:'10000000000000002',fieldName:'清单',paramType:'subForm',onShow:1};
 const page={id:'10000000000000000',multiAble:true,pageFieldAnswers:[{fields:[text,sub]}]};
 const r=serializePages([page],{[page.id]:[{姓名:'甲',清单:[{姓名:'A'},{姓名:'B'}]},{姓名:'乙',清单:[]}]},{[sub.id]:[text]});
 assert.equal(r[0].pageFieldAnswers[1].idx,2);assert.equal(r[0].pageFieldAnswers[0].fields[1].subFieldAnswers[1].fields[0].answerItems[0].answer,'B');
 assert.equal(serializeField({paramType:'radio',option:[{id:123,t:'无'}]},'无').answerItems[0].bizValue,'');
 assert.equal(serializeField({paramType:'radio',fieldProperty:'gender',option:[{t:'女'}]},'女').answerItems[0].bizValue,'2');
 assert.throws(()=>serializeField({paramType:'fullInput'},'<p>未上传</p>'),/URL/);
});
test('当前表单已变更或同名字段不猜测映射',()=>{
 const f={fieldName:'姓名',onShow:1,paramType:'input'};
 assert.throws(()=>serializePages([{id:'1',pageFieldAnswers:[{fields:[f,f]}]}],{'1':[{姓名:'测试'}]}),/同名/);
 assert.throws(()=>serializePages([{id:'1',pageFieldAnswers:[{fields:[f]}]}],{'1':[{旧字段:'测试'}]}),/当前表单/);
});
