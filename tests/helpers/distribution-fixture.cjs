'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const retained=require('../../scripts/retained-runtime.cjs');
const ROOT=path.resolve(__dirname,'../..');
function canonical(v){return Array.isArray(v)?'['+v.map(canonical).join(',')+']':v&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}':JSON.stringify(v);}
const sha=v=>crypto.createHash('sha256').update(v).digest('hex');
function seal(dir){
  const files=retained.inventory(dir);delete files['distribution.manifest.json'];
  const body={schemaVersion:1,distributionId:'xhy-tools',distributionVersion:'0.1.0',coreVersion:'0.1.0',catalogVersion:'0.3.0',
    runtime:{node:process.version,nodeMajor:process.versions.node.split('.')[0],platform:process.platform,arch:process.arch},
    source:{fixtureOnly:true},dependencyCount:retained.dependencies(dir),files};
  const contentHash=sha(canonical(body));fs.writeFileSync(path.join(dir,'distribution.manifest.json'),JSON.stringify({...body,contentHash},null,2));return contentHash;
}
function make(dir){
  fs.mkdirSync(dir);const mapping=JSON.parse(fs.readFileSync(path.join(ROOT,'distribution/files.json')));
  for(const [dest,src]of Object.entries(mapping)){const target=path.join(dir,dest);fs.mkdirSync(path.dirname(target),{recursive:true});fs.copyFileSync(fs.existsSync(path.join(ROOT,src))?path.join(ROOT,src):path.join(ROOT,dest),target);}
  fs.cpSync(path.join(ROOT,'node_modules'),path.join(dir,'node_modules'),{recursive:true});
  return seal(dir);
}
module.exports={make,seal};
