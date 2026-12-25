const DEFAULT_WAIT = ms => new Promise(resolve => setTimeout(resolve, Math.max(0, ms)));

function clamp(value, minimum, maximum) {
  return value < minimum ? minimum : value > maximum ? maximum : value;
}

export function createRandom(seed) {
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

function timing(random) {
  return { reactionMs: 130 + random() * 210, holdMs: 140 + random() * 300 };
}

export function progressCurve(u, { rise, fall }) {
  const head = Math.pow(u, rise), tail = Math.pow(1 - u, fall);
  return head / (head + tail);
}

export function humanTrack({ distance, startX = 0, startY = 0, random = Math.random }) {
  const magnitude = Math.abs(distance);
  if (!(magnitude > 0)) throw Error('拖动距离必须大于零。');
  const direction = distance < 0 ? -1 : 1;
  const samples = Math.round(clamp(2.2 + magnitude / 6.5 + random() * 4, 3, 44));
  const curve = { rise: 1.1 + random() * 0.4, fall: 1.9 + random() * 0.8 };
  const overshoot = magnitude > 30 && random() < 0.75 ? 2.5 + random() * 7 : 0;
  const travel = magnitude + overshoot;
  const duration = clamp(magnitude * 3.2 + 220, 260, 1700) * (0.9 + random() * 0.25);
  const hesitationAt = Math.round(samples * (0.25 + random() * 0.45));
  const hesitationMs = 45 + random() * 115;
  const points = [];
  let wobble = 0;
  for (let index = 1; index <= samples; index++) {
    const u = index / samples;
    wobble = clamp(wobble * 0.6 + gaussian(random) * 1.25, -3.4, 3.4);
    let dt = (duration / samples) * (0.5 + random());
    if (index === hesitationAt) dt += hesitationMs;
    points.push({ x: startX + direction * travel * progressCurve(u, curve), y: startY + wobble, dt: Math.max(dt, 16) });
  }
  const corrections = overshoot > 0 ? 2 + Math.round(random() * 2) : 0;
  for (let index = 1; index <= corrections; index++) {
    const remaining = overshoot * (1 - progressCurve(index / corrections, { rise: 0.8, fall: 1.2 }));
    points.push({ x: startX + direction * (magnitude + remaining),
      y: startY + clamp(wobble * 0.4 + gaussian(random) * 0.3, -0.8, 0.8), dt: 28 + random() * 70 });
  }
  return { points, samples, duration, overshoot, hesitationAt, hesitationMs, ...timing(random) };
}

export function approachTrack({ from, to, random = Math.random }) {
  const samples = 4 + Math.round(random() * 5);
  const span = Math.hypot(to.x - from.x, to.y - from.y);
  const bow = span * 0.08 * (random() - 0.5), drift = span * 0.05 * (random() - 0.5);
  const points = [];
  for (let index = 1; index <= samples; index++) {
    const u = index / samples, arc = Math.sin(Math.PI * u);
    points.push({ x: from.x + (to.x - from.x) * u + arc * bow, y: from.y + (to.y - from.y) * u + arc * drift, dt: 14 + random() * 42 });
  }
  return points;
}

export function samePoint(first, second) {
  return Math.abs(first.x - second.x) < 0.001 && Math.abs(first.y - second.y) < 0.001;
}

export async function playTrack(pointer, points, { wait = DEFAULT_WAIT, now = () => performance.now(), onSample } = {}) {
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

export async function humanDrag(pointer, { startX, startY, distance, calibrate, correct, random = Math.random, wait = DEFAULT_WAIT, now = () => performance.now() }) {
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
    const slideBy = async px => {
      if (!Math.abs(px)) return null;
      const track = humanTrack({ distance: px, startX: startX + travelled, startY, random });
      const playback = await playTrack(pointer, track.points, { wait, now });
      travelled += px;
      return { track, playback };
    };
    const probe = async px => {
      await slideBy(px);
      await wait(80 + random() * 60);
    };
    const total = typeof calibrate === 'function' ? await calibrate({ probe, travelled: () => travelled }) : Math.abs(distance);
    const main = await slideBy(total - travelled);
    if (typeof correct === 'function') await correct({ move: slideBy, travelled: () => travelled });
    const settles = [];
    const settleCount = 1 + Math.round(random() * 2);
    const target = main?.track.points.at(-1) ?? { x: startX + travelled, y: startY };
    const settleMs = holdMs / settleCount;
    for (let index = 0; index < settleCount; index++) {
      const settle = { x: target.x + (random() - 0.5) * 0.5, y: target.y + (random() - 0.5) * 0.5 };
      await pointer.move(settle.x, settle.y);
      await wait(settleMs);
      settles.push(settle);
    }
    return { ...main?.track, ...main?.playback, points: main?.track.points ?? [], reactionMs, holdMs, travelled, tremors, settles,
      landedAt: { x: settles.at(-1)?.x ?? target.x, y: settles.at(-1)?.y ?? target.y } };
  } finally { await pointer.up(); }
}

export async function humanApproach(pointer, { from, to, random = Math.random, wait = DEFAULT_WAIT, now = () => performance.now() }) {
  const points = approachTrack({ from, to, random });
  await playTrack(pointer, points, { wait, now });
  return points;
}

export function trustedPointer(page) {
  const mouse = page?.mouse;
  if (!mouse || typeof mouse.move !== 'function' || typeof mouse.down !== 'function' || typeof mouse.up !== 'function')
    throw Error('浏览器输入通道不可用。');
  return { move: (x, y) => mouse.move(x, y), down: () => mouse.down(), up: () => mouse.up() };
}

export { DEFAULT_WAIT, timing };
