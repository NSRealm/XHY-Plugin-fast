'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {extract,main}=require('../api-discovery.cjs');
test('source candidates retain unknown method/effect and omit values/snippets',()=>{
 const r=extract('const a="/album/list?token=TOPSECRET";\nconst b="/form/delete";','source');
 assert.equal(r.candidates.length,2);assert.equal(r.candidates[1].line,2);
 assert.equal(r.candidates[1].effect,'unknown');assert.equal(r.candidates[0].method,null);
 assert.ok(!JSON.stringify(r).includes('TOPSECRET'));
});
function har(extra={}){return JSON.stringify({log:{entries:[{request:{method:'GET',url:'https://www.shanghuiyi.com/admin/form/delete?id=123&token=SECRET',headers:[{name:'Authorization',value:'SECRET'}],queryString:[{name:'id',value:'123'}],...extra},response:{status:200,content:{text:'{"errno":0,"data":{"id":9223372036854775806,"mobile":"SECRET","title":"PRIVATE_TITLE"}}'}}}]}});}
test('captured GET stays unknown and no sensitive payload values survive',()=>{
 const r=extract(har(),'har'),s=JSON.stringify(r),c=r.candidates[0];
 assert.equal(c.effect,'unknown');assert.equal(c.httpStatus,200);assert.deepEqual(c.queryKeys,['id']);
 assert.equal(c.responseShape.properties.data.properties.id.type,'number');
 for(const v of ['SECRET','PRIVATE_TITLE','9223372036854775806','Authorization'])assert.ok(!s.includes(v));
});
test('reject external origins and normalize opaque path IDs',()=>{
 assert.equal(extract(har({url:'https://evil.example/admin/list'}),'har').candidates.length,0);
 const r=extract(har({url:'https://www.shanghuiyi.com/admin/album/123456'}),'har');
 assert.equal(r.candidates[0].path,'/admin/album/{value}');
});
test('invalid or encoded bodies are unavailable, never echoed',()=>{
 const obj=JSON.parse(har());obj.log.entries[0].response.content={text:'SECRET',encoding:'base64'};
 const r=extract(JSON.stringify(obj),'har');assert.equal(r.candidates[0].responseShape.reason,'encoded-body');
 assert.throws(()=>extract('{broken','har'));assert.throws(()=>extract('{}','har'));assert.throws(()=>extract('','other'));
});
test('JSON shape bounds recursion and sampling, form values are omitted',()=>{
 const r=extract(har({method:'POST',postData:{mimeType:'application/x-www-form-urlencoded',params:[{name:'title',value:'SECRET'}],text:'title=SECRET'}}),'har');
 assert.deepEqual(r.candidates[0].formKeys,['title']);assert.equal(r.candidates[0].encoding,'form');assert.ok(!JSON.stringify(r).includes('SECRET'));
 const {shape}=require('../api-discovery.cjs');assert.equal(shape(Array.from({length:21},()=>1)).sampled,true);
 let value={};for(let i=0;i<15;i++)value={next:value};assert.ok(JSON.stringify(shape(value)).includes('truncated'));
});
test('console api index keeps method and encoding, drops values, and ignores comments',()=>{
 const {extractText}=require('../console-api-index.cjs');
 const sample=[
  "// http.get('/comment/should-not-count', {token: 'TOPSECRET'})",
  "const text = \"http.post('/string/no', {password: 'TOPSECRET'})\";",
  "/**",
  " * 个人列表",
  " * @param {Object} params",
  " * @param {string} params.keyword - 关键词",
  " */",
  "export function getPersonList(params) {",
  "  return http.json('/user/manage/getPersonList', params)",
  "}",
  "export function getAlbumDetail(params, id) {",
  "  return http.get('/album/' + id + '/detail', params)",
  "}",
  "export function snap(params) {",
  "  return http.post(config.resource_url + '/cos/snapshot?token=TOPSECRET', params)",
  "}",
  "export function remove(params) {",
  "  return http.get('/form/delete', params)",
  "}",
  "export function innerCert(params) {",
  "  return http.get('/cert/genCertQrCode', params, null, {}, {baseURL: config.inner_root_url})",
  "}",
  "export function saveLog(params) {",
  "  return http.resFn(http.post('/stage/init', params))",
  "}",
  "export function nodeCert(params) {",
  "  return http.get(certAutoForNodeApiUrl('/cert/certDetail'), params)",
  "}",
  "export function slide(id) {",
  "  let api = id ? '/infoApp/homeSlide/update' : '/infoApp/homeSlide/add';",
  "  this.$http.json(api, {shId: 'TOPSECRET', parentSn: 1})",
  "}",
 "export function dyn(url) {",
 "  return http.get(url, {shId: 1})",
 "}",
 "export function freshCode(params) {",
 "  return http.post('vote/freshVoteCode', params)",
 "}",
 "export function guideDetail(params) {",
 "  return http.get('/member_guide/' + params.id + '/detail', params)",
 "}",
 "export function qr(params) {",
 "  return http.get(`${process.env.VUE_APP_QR_URL}/qrCode`, params)",
 "}"
 ].join('\n');
 const ops=extractText(sample,'src/api/sample.js');
 const byName=Object.fromEntries(ops.map(item=>[item.name,item]));
 assert.equal(ops.some(item=>item.path&&item.path.includes('should-not-count')||item.path==='/string/no'),false);
 assert.equal(byName.getPersonList.method,'POST');
 assert.equal(byName.getPersonList.encoding,'json');
 assert.equal(byName.getPersonList.path,'/user/manage/getPersonList');
 assert.equal(byName.getPersonList.summary,'个人列表');
 assert.deepEqual(byName.getPersonList.paramNames,['keyword']);
 assert.equal(byName.getAlbumDetail.encoding,'query');
 assert.equal(byName.getAlbumDetail.path,'/album/{id}/detail');
 assert.equal(byName.snap.service,'resource');
 assert.equal(byName.snap.path,'/cos/snapshot');
 assert.deepEqual(byName.snap.paramNames,['token']);
 assert.equal(byName.remove.effect,'unknown');
 assert.equal(byName.innerCert.service,'inner-admin');
 assert.equal(byName.saveLog.callerUnwrap,'resFn');
 assert.equal(byName.saveLog.encoding,'form');
 assert.equal(byName.nodeCert.service,'cert-auto-node');
 assert.equal(byName.nodeCert.path,'/cert/certDetail');
 assert.deepEqual(byName.slide.paths,['/infoApp/homeSlide/update','/infoApp/homeSlide/add']);
 assert.deepEqual(byName.slide.paramNames,['parentSn','shId']);
 assert.equal(byName.dyn.pathKind,'dynamic');
 assert.equal(byName.dyn.path,null);
 assert.equal(byName.freshCode.path,'/vote/freshVoteCode');
 assert.equal(byName.guideDetail.path,'/member_guide/{id}/detail');
 assert.equal(byName.qr.service,'external');
 assert.equal(byName.qr.path,'/qrCode');
 assert.equal(byName.qr.pathKind,'static');
 assert.ok(!JSON.stringify(ops).includes('TOPSECRET'));
 assert.ok(!JSON.stringify(ops).includes('VUE_APP_QR_URL'));
});
test('console api tree skips axios wrapper and does not copy version secrets',()=>{
 const {extractTree,main}=require('../console-api-index.cjs');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'xhy-console-api-'));
 const src=path.join(dir,'src');
 fs.mkdirSync(path.join(src,'plugins'),{recursive:true});
 fs.mkdirSync(path.join(src,'api'),{recursive:true});
 fs.writeFileSync(path.join(src,'version.json'),JSON.stringify({version:'5.9.0',sign:'TOPSECRET'}));
 fs.writeFileSync(path.join(src,'plugins','axios.js'),"function post(url){return http.post(url, data)}\n");
 fs.writeFileSync(path.join(src,'api','album.js'),"export function getAlbumList(params){return http.get('/album/list', params)}\n");
 try{
  const catalog=extractTree(dir,'2026-10-27');
  assert.equal(catalog.frontend.version,'5.9.0');
  assert.equal(catalog.operations.length,1);
  assert.equal(catalog.operations[0].path,'/album/list');
  assert.equal(catalog.operations[0].effect,'unknown');
  assert.ok(!JSON.stringify(catalog).includes('TOPSECRET'));
  assert.ok(!JSON.stringify(catalog).includes(dir));
  const out=path.join(dir,'catalog.json');
  const result=main(['extract','--input',dir,'--out',out,'--observed-at','2026-10-27']);
  assert.equal(result.requestsSent,0);
  assert.throws(()=>main(['extract','--input',dir,'--out',out,'--observed-at','2026-10-27']));
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('bundled console snapshot stays static and lookup handles path, name, alternatives and truncation',()=>{
 const {lookup}=require('../console-api-index.cjs');
 const catalog=require('../skills/interface-maintenance/references/console-admin-api.json');
 assert.equal(catalog.evidence,'static-source');assert.equal(catalog.effect,'unknown');
 assert.equal(catalog.frontend.version,'5.9.0');assert.equal(catalog.observedAt,'2026-10-27');
 assert.equal(catalog.operations.length,1897);assert.equal(catalog.stats.operations,catalog.operations.length);
 assert.ok(catalog.operations.every(op=>op.effect==='unknown'&&op.source.startsWith('src/')&&!path.isAbsolute(op.source)));
 const album=lookup(catalog,{name:'getAlbumList',path:'/album/list'});
 assert.equal(album.matched,1);assert.equal(album.operations[0].method,'GET');assert.equal(album.operations[0].encoding,'query');
 assert.equal(lookup(catalog,{name:'missingFunction',path:'/album/list'}).matched,0);
 const alternative={name:'save',paths:['/item/add','/item/update'],effect:'unknown'};
 const many=lookup({operations:Array.from({length:51},()=>alternative)},{path:'/item/update'});
 assert.equal(many.matched,51);assert.equal(many.operations.length,50);assert.equal(many.truncated,true);
});
test('CLI does not fetch or load credentials and refuses overwriting reports',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'xhy-discovery-'));
 const before=global.fetch;global.fetch=()=>{throw Error('must not fetch');};
 try{const input=path.join(dir,'source.js'),out=path.join(dir,'report.json');fs.writeFileSync(input,'"/album/list"');
 const args=['extract','--format','source','--input',input,'--out',out];
 const result=main([...args]);assert.equal(result.requestsSent,0);assert.equal(result.candidateCount,1);
 const saved=fs.readFileSync(out,'utf8');assert.throws(()=>main([...args]));assert.equal(fs.readFileSync(out,'utf8'),saved);
 assert.throws(()=>main(['extract','--format','source','--format','har']));
 }finally{global.fetch=before;fs.rmSync(dir,{recursive:true,force:true});}
});
