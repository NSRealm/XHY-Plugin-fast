'use strict';
// 可信指针输入 + 人类拖动轨迹。
//
// 关于“可信标记”本身：Event.prototype.isTrusted 是 [LegacyUnforgeable] 属性，浏览器把
// 它作为不可配置的自有属性装在每一个 Event 实例上，页面脚本（以及注入脚本）既不能改写、
// 也不能用代理拦截。因此 dispatchEvent(new MouseEvent(...)) 造出来的事件永远是
// isTrusted:false，事后补任何补丁都改不回来。唯一能得到 isTrusted:true 的途径是让浏览器
// 自己产生事件，也就是把输入推进 CDP 的 Input 域（page.mouse.* 正是这条管道）。
// 本模块因此不含任何“伪造事件”的代码路径，全部走真实输入管道，
// 由 human-input.test.cjs 里由页面自己安装的主世界记录器逐事件核对。

const DEFAULT_WAIT = ms => new Promise(resolve => setTimeout(resolve, Math.max(0, ms)));

function clamp(value, minimum, maximum) {
 return value < minimum ? minimum : value > maximum ? maximum : value;
}

// 小型 xorshift：生产环境不可预测，测试固定种子后能得到逐点一致的轨迹，
// 时序断言不会因为随机抖动而偶发失败。
function createRandom(seed) {
 let state = (seed === undefined ? (Date.now() ^ Math.round(Math.random() * 0xffffffff)) : seed) >>> 0;
 if (state === 0) state = 0x9e3779b9;
 return function random() {
  state ^= state << 13; state >>>= 0;
  state ^= state >>> 17;
  state ^= state << 5; state >>>= 0;
  return state / 0x100000000;
 };
}

function gaussian(random) {
 const first = Math.max(random(), Number.EPSILON);
 return Math.sqrt(-2 * Math.log(first)) * Math.cos(2 * Math.PI * random());
}

// 反应时间与松开前的保持时间。
function timing(random) {
 return { reactionMs: 130 + random() * 210, holdMs: 140 + random() * 300 };
}

// 非对称 S 曲线：真人先果断起步，接近缺口时减速微调。匀速直线（或对称缓动）
// 是最典型的机器特征，风险引擎看的就是速度曲线的形状。
function progressCurve(u, { rise, fall }) {
 const head = Math.pow(u, rise), tail = Math.pow(1 - u, fall);
 return head / (head + tail);
}

// 采样点用于拖动：先冲过目标一点，再回落修正到精确位移。
function humanTrack({ distance, startX = 0, startY = 0, random = Math.random }) {
 const magnitude = Math.abs(distance);
 if (!(magnitude > 0)) throw Error('拖动距离必须大于零。');
 const direction = distance < 0 ? -1 : 1;
 const samples = Math.round(clamp(2.2 + magnitude / 6.5 + random() * 4, 3, 44));
 const curve = { rise: 1.1 + random() * 0.4, fall: 1.9 + random() * 0.8 };
 // 短距离不冲过目标：小位移上的过冲不是人手的行为。
 const overshoot = magnitude > 30 && random() < 0.75 ? 2.5 + random() * 7 : 0;
 const travel = magnitude + overshoot;
 const duration = clamp(magnitude * 3.2 + 220, 260, 1700) * (0.9 + random() * 0.25);
 const hesitationAt = Math.round(samples * (0.25 + random() * 0.45));
 const hesitationMs = 45 + random() * 115;
 const points = [];
 let wobble = 0;
 for (let index = 1; index <= samples; index++) {
  const u = index / samples;
  // 纵向抖动走平滑随机游走，不是每帧独立噪声：手在拖动时手腕是连续带的。
  // clientY 是整数，因此幅度太小（<1px）的抖动在页面侧会被四舍五入抹平。
  wobble = clamp(wobble * 0.6 + gaussian(random) * 1.25, -3.4, 3.4);
  let dt = (duration / samples) * (0.5 + random());
  // 中途一次犹豫：真人常在中段停顿一下再继续。
  if (index === hesitationAt) dt += hesitationMs;
  // Windows 上 setTimeout 分辨率约 15.6ms，低于它的间隔会被量化成固定步长。
  points.push({ x: startX + direction * travel * progressCurve(u, curve), y: startY + wobble, dt: Math.max(dt, 16) });
 }
 // 冲过目标后的修正：2~4 步减速，最后一步正好落在精确位移上。
 const corrections = overshoot > 0 ? 2 + Math.round(random() * 2) : 0;
 for (let index = 1; index <= corrections; index++) {
  const remaining = overshoot * (1 - progressCurve(index / corrections, { rise: 0.8, fall: 1.2 }));
  points.push({ x: startX + direction * (magnitude + remaining),
   y: startY + clamp(wobble * 0.4 + gaussian(random) * 0.3, -0.8, 0.8), dt: 28 + random() * 70 });
 }
 return { points, samples, duration, overshoot, hesitationAt, hesitationMs, ...timing(random) };
}

// 真人是从页面别处移动到滑块的。直接在滑块上“出现”会让遥测里出现一段不可能的位移，
// 所以沿一条略微弯曲的多点路径靠近，并在按住前先悬停一下。
function approachTrack({ from, to, random = Math.random }) {
 const samples = 4 + Math.round(random() * 5);
 // 弧度随路径长度缩放：短距离上摆出几十像素的弧线不是人手，也会把点甩出弹窗。
 const span = Math.hypot(to.x - from.x, to.y - from.y);
 const bow = span * 0.08 * (random() - 0.5), drift = span * 0.05 * (random() - 0.5);
 const points = [];
 for (let index = 1; index <= samples; index++) {
  const u = index / samples, arc = Math.sin(Math.PI * u);
  points.push({ x: from.x + (to.x - from.x) * u + arc * bow, y: from.y + (to.y - from.y) * u + arc * drift, dt: 14 + random() * 42 });
 }
 return points;
}

function samePoint(first, second) {
 return Math.abs(first.x - second.x) < 0.001 && Math.abs(first.y - second.y) < 0.001;
}

// 按采样点推进，并守住整条轨迹的目标耗时：RPC 慢的时候不补睡（否则总时长被拉长），
// 快的时候补齐等待（否则轨迹被压缩成一次瞬移）。绝不为省时间跳掉中间点；
// 完全重合的连续坐标会被吸收，因为重复的相同坐标本身就是机器特征。
async function playTrack(pointer, points, { wait = DEFAULT_WAIT, now = () => performance.now(), onSample } = {}) {
 const started = now();
 let elapsed = 0, previous = null, played = 0;
 for (const point of points) {
  elapsed += point.dt;
  if (previous && samePoint(previous, point)) continue;
  await pointer.move(point.x, point.y);
  previous = point; played++;
  const remaining = elapsed - (now() - started);
  if (remaining > 0) await wait(remaining);
  onSample?.(point, elapsed);
 }
 return { played, elapsed: now() - started };
}

// 完整的一次按下—拖动—松开：
// 按下 → 反应时间（偶发指尖抖动）→ 可选校准小段 → 主轨迹 → 可选闭环修正
// → 保持按住并微调 → 松开。无论中途发生什么都在 finally 里抬手，
// 绝不把按下的按键留在页面上。
async function humanDrag(pointer, { startX, startY, distance, calibrate, correct, random = Math.random, wait = DEFAULT_WAIT, now = () => performance.now() }) {
 const { reactionMs, holdMs } = timing(random);
 await pointer.down();
 try {
  await wait(reactionMs);
  const tremors = [];
  const tremorCount = random() < 0.45 ? 1 + Math.round(random()) : 0;
  for (let index = 0; index < tremorCount; index++) {
   const tremor = { x: startX + (random() - 0.5) * 1.6, y: startY + (random() - 0.5) * 1.6, dt: 16 + random() * 34 };
   await pointer.move(tremor.x, tremor.y);
   await wait(tremor.dt);
   tremors.push(tremor);
  }
  let travelled = 0;
  // 分段位移：校准段、主轨迹、闭环修正段都走同一条可信输入管道。
  const slideBy = async px => {
   if (!Math.abs(px)) return null;
   const track = humanTrack({ distance: px, startX: startX + travelled, startY, random });
   const playback = await playTrack(pointer, track.points, { wait, now });
   travelled += px;
   return { track, playback };
  };
  // 校准段：按下之后、主轨迹之前先走一小段，供调用方实测真实位移比例。
  const probe = async px => {
   await slideBy(px);
   await wait(80 + random() * 60);
  };
  const total = typeof calibrate === 'function' ? await calibrate({ probe, travelled: () => travelled }) : distance;
  const main = await slideBy(total - travelled);
  // 闭环修正：真人是看一眼拼图落点再补一下，而不是一次算准就松手。
  if (typeof correct === 'function') await correct({ move: slideBy, travelled: () => travelled });
  // 松开前继续按住并做小幅微调：真人是确认拼图落位后才抬手的。
  const settles = [];
  const settleCount = 1 + Math.round(random() * 2);
  const target = { x: startX + travelled, y: startY };
  const settleMs = holdMs / settleCount;
  for (let index = 0; index < settleCount; index++) {
   const settle = { x: target.x + (random() - 0.5) * 0.5, y: target.y + (random() - 0.5) * 0.5 };
   await pointer.move(settle.x, settle.y);
   await wait(settleMs);
   settles.push(settle);
  }
  return {...main?.track, ...main?.playback, points: main?.track.points ?? [], reactionMs, holdMs, travelled, tremors, settles,
   landedAt: { x: settles.at(-1)?.x ?? target.x, y: settles.at(-1)?.y ?? target.y } };
 } finally { await pointer.up(); }
}

async function humanApproach(pointer, { from, to, random = Math.random, wait = DEFAULT_WAIT, now = () => performance.now() }) {
 const points = approachTrack({ from, to, random });
 await playTrack(pointer, points, { wait, now });
 return points;
}

// page.mouse 直接落到 Input.dispatchMouseEvent：Patchright 会把按下的按键掩码
// 带进每一个 mouseMoved，拖动中的 event.buttons 才会一直是 1
// （按下期间 buttons 为 0 的移动是极强的合成信号）。
function trustedPointer(page) {
 const mouse = page?.mouse;
 if (!mouse || typeof mouse.move !== 'function' || typeof mouse.down !== 'function' || typeof mouse.up !== 'function')
  throw Error('浏览器输入通道不可用。');
 return { move: (x, y) => mouse.move(x, y), down: () => mouse.down(), up: () => mouse.up() };
}

module.exports = { DEFAULT_WAIT, createRandom, timing, humanTrack, approachTrack, playTrack, humanDrag, humanApproach, trustedPointer, progressCurve, samePoint };
