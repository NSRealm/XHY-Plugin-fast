'use strict';
const {evaluationWorld}=require('./frame-reader.cjs');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const {humanDrag,humanApproach,trustedPointer,createRandom}=require('./human-input.cjs');
function challengeFrame(page) {
 return page.frames().find(frame=>{
  try {const url=new URL(frame.url());return url.protocol==='https:'&&url.hostname==='turing.captcha.gtimg.com'&&url.pathname.endsWith('/drag_ele.html');}
  catch{return false;}
 });
}
// Match the visible piece outline against the same row of the rendered challenge.
// Low-confidence or unsupported images are left for manual completion.
function findPuzzleOffset(image, piece, {outline}={}) {
 const {width,height,data}=image;
 if(!Number.isInteger(width)||!Number.isInteger(height)||width<10||height<10||data.length!==width*height*4)
  throw Error('无效的验证码图像。');
 const box={x:Math.round(piece.x),y:Math.round(piece.y),width:Math.round(piece.width),height:Math.round(piece.height)};
 if(!Object.values(box).every(Number.isFinite)||box.width<20||box.height<20||box.x<2||box.y<2||box.x+box.width>=width-1||box.y+box.height>=height-1)
  return null;
 const gray=new Float32Array(width*height);
 for(let i=0;i<gray.length;i++)gray[i]=data[i*4]*.299+data[i*4+1]*.587+data[i*4+2]*.114;
 const edge=(x,y)=>Math.hypot(gray[y*width+x+1]-gray[y*width+x-1],gray[(y+1)*width+x]-gray[(y-1)*width+x]);
 const mask=outline||[];
 if(!outline)for(let y=2;y<box.height-2;y++)for(let x=2;x<box.width-2;x++)
  if(edge(box.x+x,box.y+y)>75)mask.push({x,y});
 if(mask.length<40)return null;
 const scores=[];
 for(let x=box.x+box.width+8;x<width-box.width-2;x++) {
  let sum=0,used=0;for(const point of mask) {
   const px=x+point.x,py=box.y+point.y;
   if(px<1||px>=width-1||py<1||py>=height-1)continue;
   sum+=point.nx===undefined?edge(px,py):Math.abs((gray[py*width+px+1]-gray[py*width+px-1])*point.nx+(gray[(py+1)*width+px]-gray[(py-1)*width+px])*point.ny);
   used++;
  }
  if(used>=40)scores.push({x,score:sum/used});
 }
 scores.sort((a,b)=>b.score-a.score);
 const best=scores[0],other=scores.find(score=>best&&Math.abs(score.x-best.x)>box.width/4);
 if(!best||!other||best.score<35||best.score<other.score*1.35)return null;
 return {distance:best.x-box.x,score:best.score,confidence:best.score/Math.max(other.score,1)};
}
function outlineFromSprite(sprite,{width,height,backgroundSize,backgroundPosition}) {
 const size=backgroundSize.split(/\s+/).map(value=>/^[-\d.]+px$/.test(value)?Number.parseFloat(value):NaN);
 const position=backgroundPosition.split(/\s+/).map(value=>/^[-\d.]+px$/.test(value)?Number.parseFloat(value):NaN);
 if(size.length!==2||position.length!==2||!size.every(value=>Number.isFinite(value)&&value>0)||!position.every(Number.isFinite))return null;
 const w=Math.round(width),h=Math.round(height),outline=[];
 const alpha=(x,y)=>{
  const sx=Math.floor((x-position[0])*sprite.width/size[0]),sy=Math.floor((y-position[1])*sprite.height/size[1]);
  return sx<0||sy<0||sx>=sprite.width||sy>=sprite.height?0:sprite.data[(sy*sprite.width+sx)*4+3];
 };
 for(let y=2;y<h-2;y++)for(let x=2;x<w-2;x++) {
  const dx=alpha(x+1,y)-alpha(x-1,y),dy=alpha(x,y+1)-alpha(x,y-1),length=Math.hypot(dx,dy);
  if(length>80)outline.push({x,y,nx:dx/length,ny:dy/length});
 }
 return outline.length>=40?outline:null;
}
async function pieceImageStyle(el) {
   // Geometry can precede CSS image assignment; preparing early must not skip it.
   const deadline=Date.now()+5000;
   while(!getComputedStyle(el).backgroundImage.startsWith('url(')) {
    if(!el.isConnected||Date.now()>=deadline)throw Error('拼图图片尚未就绪。');
    await new Promise(resolve=>setTimeout(resolve,50));
   }
   const css=getComputedStyle(el),r=el.getBoundingClientRect();
   return {url:css.backgroundImage.match(/^url\((["']?)(.*?)\1\)$/)?.[2],width:r.width,height:r.height,
    backgroundSize:css.backgroundSize,backgroundPosition:css.backgroundPosition};
}
async function readPieceSprite(frame,piece) {
 try {
  const style=await piece.evaluate(pieceImageStyle);
  const url=new URL(style.url);
  if(url.protocol!=='https:'||!['turing.captcha.gtimg.com','turing.captcha.qcloud.com'].includes(url.hostname))return null;
  const response=await frame.page().context().request.get(url.href,{timeout:5000,maxRedirects:0});
  if(!response.ok())return null;
  return {url:style.url,image:await decodeScreenshot(frame,await response.body())};
 }catch {return null;}
}
async function decodeScreenshot(frame, buffer) {
 const decoded=await frame.evaluate(encoded=>new Promise((resolve,reject)=>{
  const image=new Image();
  image.onload=()=>{
   try {const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;
    const context=canvas.getContext('2d');context.drawImage(image,0,0);
    const pixels=context.getImageData(0,0,image.width,image.height).data;
    // Transfer bytes as one string instead of hundreds of thousands of JSON numbers.
    // Chunking also keeps large sprite sheets below the function argument limit.
    const chunks=[];
    for(let i=0;i<pixels.length;i+=0x8000)chunks.push(String.fromCharCode(...pixels.subarray(i,i+0x8000)));
    resolve({width:image.width,height:image.height,encoded:btoa(chunks.join(''))});
   }catch{reject(Error('无法读取验证码图像。'));}
  };
  image.onerror=()=>reject(Error('无法解码验证码截图。'));
  image.src='data:image/png;base64,'+encoded;
 }),buffer.toString('base64'));
 return {width:decoded.width,height:decoded.height,data:Buffer.from(decoded.encoded,'base64')};
}
function imageHasContent(image) {
 // Ignore the footer/watermark: those appear even when the background is blank.
 let edges=0;
 const gray=(x,y)=>{const i=(y*image.width+x)*4;return image.data[i]*.299+image.data[i+1]*.587+image.data[i+2]*.114;};
 for(let y=2;y<image.height*.8;y+=4)for(let x=2;x<image.width-2;x+=4) {
  if(Math.abs(gray(x+1,y)-gray(x-1,y))+Math.abs(gray(x,y+1)-gray(x,y-1))>12&&++edges>=20)return true;
 }
 return false;
}
// Patchright 默认隔离上下文轮询 DOM；不使用主世界 waitForFunction 读取拼图。
async function challengeImageState(timeout) {
 const background=document.querySelector('#slideBg');
 const piece=Array.from(document.querySelectorAll('.tc-fg-item:not(.tc-slider-normal)')).find(el=>{
  const rect=el.getBoundingClientRect();return rect.width>20&&rect.height>20&&Math.abs(rect.width-rect.height)<3;
 });
 if(!background||!piece)return false;
 const urls=[background,piece].map(el=>getComputedStyle(el).backgroundImage.match(/^url\((["']?)(.*?)\1\)$/)?.[2]);
 if(urls.some(url=>!url))return false;
 let timer;
 try {
  return await Promise.race([
   Promise.all(urls.map(url=>new Promise(resolve=>{
    const image=new Image();image.onload=()=>resolve(image.naturalWidth>0&&image.naturalHeight>0);
    image.onerror=()=>resolve(false);image.src=url;
   }))).then(loaded=>loaded.every(Boolean)),
   new Promise(resolve=>{timer=setTimeout(()=>resolve(false),timeout);})
  ]);
 } finally {clearTimeout(timer);}
}
async function waitForChallengeImages(frame,{timeout=10000,wait=delay}={}) {
 const deadline=Date.now()+timeout;
 while(true) {
  let ready=false;
  try {ready=Boolean(await frame.evaluate(challengeImageState,Math.max(1,deadline-Date.now())));}
  catch {ready=false;}
  if(ready)return true;
  if(Date.now()>=deadline)return false;
  await wait(100);
 }
}
async function waitForChallengeVisibility(frame,background,{timeout=5000,wait=delay}={}) {
 const iframe=await frame.frameElement(),deadline=Date.now()+timeout;
 const fullyShown=el=>{
  for(let current=el;current;current=current.parentElement) {
   const css=getComputedStyle(current);
   if(Number(css.opacity)<.99||css.visibility!=='visible'||css.display==='none')return false;
   if(current.getAnimations().some(animation=>animation.playState==='running'&&Number.isFinite(animation.effect?.getTiming().iterations)))return false;
  }
  return true;
 };
 while(Date.now()<deadline) {
  if((await Promise.all([background.evaluate(fullyShown),iframe.evaluate(fullyShown)])).every(Boolean))return true;
  await wait(100);
 }
 return false;
}
// 兼容旧签名的人类拖动封装：等价于一次完整的按住—拖动—松开。
async function moveSlider(mouse,{fromX,toX,y,wait=delay,now=()=>performance.now(),random=createRandom()}={}) {
 return humanDrag(mouse,{startX:fromX,startY:y,distance:toX-fromX,random,wait,now});
}
async function attemptSlider(page,{discoveryTimeout=8000,wait=delay,onDiagnostic=()=>{},random=createRandom(),now=()=>performance.now(),isSmsSent}={}) {
 if(!['https://www.shanghuiyi.com','https://mms.xiehuiyi.com'].includes(new URL(page.url()).origin))return {status:'unsupported'};
 const hasSent=()=>isSmsSent?isSmsSent():page.getByText('验证码已发送！',{exact:false}).isVisible().catch(()=>false);
 const deadline=Date.now()+discoveryTimeout;let frame;
 while(Date.now()<deadline) {
  if(await hasSent())return {status:'sms-sent'};
  frame=challengeFrame(page);
  if(frame&&await frame.locator('.tc-slider-normal').isVisible().catch(()=>false))break;
  await wait(200);
 }
 if(!frame)return {status:'not-found'};
 const world=await evaluationWorld(page).catch(()=>'unknown');
 const instruction=await frame.locator('#instructionText').innerText({timeout:2000});
 if(instruction.trim()!=='拖动下方滑块完成拼图')return {status:'unsupported',reason:'instruction'};
 const bg=frame.locator('#slideBg'),handle=frame.locator('.tc-slider-normal');
 const pieces=frame.locator('.tc-fg-item:not(.tc-slider-normal)');
 let piece=null,pieceBox=null,bgBox=null,handleBox=null;
 // The handle appears before foreground sprites finish loading on the live page.
 const geometryDeadline=Date.now()+5000;
 while(Date.now()<geometryDeadline) {
  piece=null;pieceBox=null;
  for(let index=0;index<await pieces.count();index++) {
   const candidate=pieces.nth(index),box=await candidate.boundingBox();
   if(box&&box.width>20&&box.height>20&&Math.abs(box.width-box.height)<3) {
    if(piece)return {status:'unsupported',reason:'multiple-pieces'};
    piece=candidate;pieceBox=box;
   }
  }
  [bgBox,handleBox]=await Promise.all([bg.boundingBox(),handle.boundingBox()]);
  if(piece&&bgBox&&handleBox)break;
  await wait(100);
 }
 if(!piece||!bgBox||!handleBox)return {status:'unsupported',reason:'geometry'};
 // Prepare the outline while images and the popup become ready. Still require both
 // readiness checks before taking any screenshot or starting a drag.
 const spriteReady=readPieceSprite(frame,piece);
 const [imagesReady,visible]=await Promise.all([
  waitForChallengeImages(frame),waitForChallengeVisibility(frame,bg,{wait})
 ]);
 if(!imagesReady)return {status:'not-ready',reason:'images'};
 if(!visible)return {status:'not-ready',reason:'render'};
 let screenshot,image;
 const renderDeadline=Date.now()+5000;
 do {
  // Layout and CSS image URLs can be ready while the CDN image or fade-in is not.
  [bgBox,pieceBox,handleBox]=await Promise.all([bg.boundingBox(),piece.boundingBox(),handle.boundingBox()]);
  if(!bgBox||!pieceBox||!handleBox)return {status:'unsupported',reason:'geometry'};
  screenshot=await bg.screenshot({type:'png',scale:'css',timeout:3000});
  image=await decodeScreenshot(frame,screenshot);
  if(imageHasContent(image))break;
  await wait(150);
 }while(Date.now()<renderDeadline);
 if(!imageHasContent(image))return {status:'not-ready',reason:'render'};
 const scale=image.width/bgBox.width;
 const pieceRect={x:(pieceBox.x-bgBox.x)*scale,y:(pieceBox.y-bgBox.y)*scale,width:pieceBox.width*scale,height:pieceBox.height*scale};
 const sprite=await spriteReady;
 // Use the final CSS geometry, since loading can change layout after prefetching.
 const style=sprite?await piece.evaluate(pieceImageStyle):null;
 const rawOutline=sprite&&style.url===sprite.url?outlineFromSprite(sprite.image,style):null;
 const outline=rawOutline?(Math.abs(scale-1)<1e-3?rawOutline:rawOutline.map(p=>({...p,x:Math.round(p.x*scale),y:Math.round(p.y*scale)}))):null;
 const offset=findPuzzleOffset(image,pieceRect,{outline:outline||undefined});
 await onDiagnostic({stage:'match',screenshot,pieceRect,imageSize:{width:image.width,height:image.height},
  method:outline?'sprite-outline':'visible-edges',outline,offset,world});
 if(!offset)return {status:'uncertain',reason:'outline-confidence'};
 const x=handleBox.x+handleBox.width/2,y=handleBox.y+handleBox.height/2;
 const sent=isSmsSent?(async()=>{
  const until=Date.now()+10000;
  do{if(await hasSent())return true;await wait(100);}while(Date.now()<until);
  return false;
 })().catch(()=>false):page.getByText('验证码已发送！',{exact:false}).waitFor({state:'visible',timeout:10000}).then(()=>true,()=>false);
 const pointer=trustedPointer(page);
 // 拖动前让窗口拿到焦点：document.hasFocus() 为假时真人不会发生拖动。
 if(typeof page.bringToFront==='function')await page.bringToFront().catch(()=>{});
 // 先沿多点路径靠近滑块并悬停，而不是让指针直接出现在滑块上。
 // 起点必须落在验证码弹窗内部：外面的一段位移只会落给父页面，
 // 弹窗侧的遥测反而看不到连续轨迹。
 let frameBox=null;
 try{const fe=await frame.frameElement();frameBox=fe?await fe.boundingBox().catch(()=>null):null;}catch{frameBox=null;}
 const clamp=(value,minimum,maximum)=>minimum>maximum?value:Math.min(Math.max(value,minimum),maximum);
 const inset=frameBox?{left:frameBox.x+8,top:frameBox.y+8,right:frameBox.x+frameBox.width-8,bottom:frameBox.y+frameBox.height-8}:null;
 const approachFrom=inset
  ?{x:clamp(x-110-70*random(),inset.left,inset.right),y:clamp(y-70-50*random(),inset.top,inset.bottom)}
  :{x:Math.max(6,x-110-70*random()),y:Math.max(6,y-70-50*random())};
 const approach=await humanApproach(pointer,{from:approachFrom,to:{x,y},random,wait,now});
 await wait(60+random()*160);
 let input;
 let ratio=1;
 try {
  const estimate=offset.distance/scale;
  input=await humanDrag(pointer,{startX:x,startY:y,random,wait,now,
   // 按下之后先拖一小段并实测拼图位移。客户端事件坐标是整数，探测段太短会让
   // 比例误差被放大到落点上，因此这里按预估位移取一段够长的探测。
   calibrate:async ({probe,travelled})=>{
    await probe(Math.max(8,Math.min(45,estimate*.3)));
    const moved=await piece.boundingBox();
    const measured=Number.isFinite(moved?.x)?(moved.x-pieceBox.x)/travelled():NaN;
    if(!Number.isFinite(measured)||measured<.25||measured>4)throw Error('movement-scale');
    ratio=measured;
    const travel=estimate/measured;
    if(travel<=12||travel>bgBox.width)throw Error('uncertain');
    return travel;
   },
   // 闭环修正：按拼图实测位置补一到两次，落点不再依赖比例估算的精度。
   correct:async ({move})=>{
    for(let attempt=0;attempt<2;attempt++){
     const current=(await piece.boundingBox())?.x;
     if(!Number.isFinite(current))break;
     const error=pieceBox.x+offset.distance/scale-current;
     if(Math.abs(error)<=.8)break;
     await move(error/ratio);
    }
   }});
 } catch(error) {
  const reason=String(error?.message||'');
  if(reason==='movement-scale')return {status:'unsupported',reason:'movement-scale'};
  if(reason==='uncertain')return {status:'uncertain'};
  throw error;
 }
 const passed=await sent;
 await onDiagnostic({stage:'input',world,samples:input.points.length,played:input.played,duration:Math.round(input.duration),
  overshoot:Number(input.overshoot.toFixed(2)),approach:approach.length,tremors:input.tremors.length,settles:input.settles.length});
 return {status:passed?'sms-sent':'not-confirmed',distance:Number((offset.distance/scale).toFixed(2)),confidence:Number(offset.confidence.toFixed(2)),
  input:{world,samples:input.points.length,played:input.played,approach:approach.length,overshoot:Number(input.overshoot.toFixed(2)),
   tremors:input.tremors.length,settles:input.settles.length}};
}
module.exports={attemptSlider,findPuzzleOffset,challengeFrame,imageHasContent,waitForChallengeImages,waitForChallengeVisibility,outlineFromSprite,decodeScreenshot,moveSlider};
