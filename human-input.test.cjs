const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createRandom,humanTrack,approachTrack,playTrack,humanDrag,humanApproach,trustedPointer,samePoint}=require('./human-input.cjs');
test('negative drag and feedback corrections settle at the corrected point and release on errors',async()=>{
 const positions=[];let released=0;
 const pointer={down:async()=>{},up:async()=>released++,move:async(x,y)=>positions.push({x,y})};
 const result=await humanDrag(pointer,{startX:200,startY:40,distance:-80,random:createRandom(8),wait:async()=>{},
  correct:async({move})=>move(-5)});
 assert.equal(result.travelled,-85);
 assert.ok(Math.abs(positions.at(-1).x-115)<0.3);assert.equal(released,1);
 await assert.rejects(humanDrag(pointer,{startX:0,startY:0,distance:50,random:createRandom(3),wait:async()=>{},
  correct:async()=>{throw Error('lost piece');}}),/lost piece/);
 assert.equal(released,2);
});
test('拖动轨迹是非对称人类曲线：单调、精确落点、非均匀时序、纵向抖动',()=>{
 const track=humanTrack({distance:140,startX:50,startY:90,random:createRandom(11)});
 const points=track.points;
 assert.ok(track.samples>=8&&track.samples<=44);
 assert.deepEqual(humanTrack({distance:140,startX:50,startY:90,random:createRandom(11)}).points,points,'同一随机源必须得到逐点一致的轨迹');
 assert.ok(points.every((point,index)=>index===0||point.x>=points[index-1].x-1e-9),'位移必须单调前进');
 assert.equal(points.at(-1).x,50+140,'最后一点必须精确落在目标位移上');
 assert.ok(points.every(point=>point.y>=86&&point.y<=94));
 const durations=points.map(point=>Math.round(point.dt));
 assert.ok(Math.min(...durations)>=16,'低于定时器分辨率的间隔会被量化成固定步长');
 assert.ok(new Set(durations).size>=6,'时序必须非均匀');
 assert.ok(new Set(points.map(point=>Math.round(point.y*10)/10)).size>=5,'纵向必须抖动');
 assert.ok(points.every((point,index)=>index===0||!samePoint(points[index-1],point)),'不得出现连续重合的坐标');
 const speed=points.map((point,index)=>index?Math.abs(point.x-points[index-1].x):0).slice(1);
 assert.ok(Math.max(...speed)>Math.min(...speed)*1.8,'速度曲线必须有形状，而不是匀速');
});
test('长距离出现超过目标的过冲并回落修正到精确位移',()=>{
 let observed=null;
 for(let seed=1;seed<60&&!observed;seed++){
  const track=humanTrack({distance:160,startX:0,startY:0,random:createRandom(seed)});
  if(track.overshoot>0)observed={seed,track};
 }
 assert.ok(observed,'至少一个种子里应当出现人手式的过冲');
 const {track}=observed,points=track.points;
 assert.ok(Math.max(...points.map(point=>point.x))>160,'必须先越过目标');
 assert.equal(points.at(-1).x,160,'修正后必须回到精确位移');
 assert.ok(points.length>track.samples,'过冲后应当有额外的修正点');
});
test('靠近路径是多点曲线，不是一次瞬移',()=>{
 const points=approachTrack({from:{x:20,y:20},to:{x:200,y:180},random:createRandom(5)});
 assert.ok(points.length>=4);
 assert.equal(points.at(-1).x,200);
 assert.ok(points.slice(0,-1).every(point=>point.y!==20),'路径应当带弧度而非直线');
});
test('playTrack 保住每一个中间点，并按目标耗时补偿 RPC 延迟',async()=>{
 const points=humanTrack({distance:120,startX:10,startY:30,random:createRandom(3)}).points;
 for(const latency of [2,60]){
  let clock=0;const positions=[],waits=[];
  const pointer={move:async(x,y)=>{positions.push({x,y});clock+=latency;}};
  const result=await playTrack(pointer,points,{wait:async ms=>{assert.ok(ms>0,'不得请求零长度等待');waits.push(ms);clock+=ms;},now:()=>clock});
  assert.equal(result.played,positions.length);
  assert.equal(positions.length,points.length,'完整轨迹不得丢点');
  assert.deepEqual(positions.at(-1),{x:points.at(-1).x,y:points.at(-1).y});
  if(latency===2)assert.ok(waits.length>=points.length-1,'快 RPC 时必须补睡，避免轨迹被压缩成瞬移');
  else assert.ok(waits.length<points.length,'慢 RPC 已经吃掉预算时不得再补睡');
 }
});
test('按下期间始终保持按键掩码，并且任何失败都一定抬手',async()=>{
 const released=[];
 const pointer={move:async()=>{},down:async()=>{},up:async()=>{released.push(true);}};
 assert.throws(()=>trustedPointer({}),/输入通道/);
 assert.throws(()=>trustedPointer({mouse:{move:()=>{},down:()=>{}}}),/输入通道/);
 assert.equal(typeof trustedPointer({mouse:{move:()=>{},down:()=>{},up:()=>{}}}).move,'function');
 await assert.rejects(humanDrag(pointer,{startX:0,startY:0,distance:100,random:createRandom(9),
  wait:async()=>{},now:()=>0,calibrate:async()=>{throw Error('movement-scale');}}),/movement-scale/);
 assert.equal(released.length,1,'校准失败也必须松开按键');
 await humanDrag(pointer,{startX:0,startY:0,distance:100,random:createRandom(9),wait:async()=>{},now:()=>0,
  calibrate:async({probe,travelled})=>{await probe(12);assert.equal(travelled(),12);return 100;}});
 assert.equal(released.length,2);
});
