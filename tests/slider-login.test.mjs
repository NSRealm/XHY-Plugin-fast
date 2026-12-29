import test from 'node:test';
import assert from 'node:assert/strict';
import { launchChrome } from '../dsh-plugin/src/chrome.mjs';
import {
  findPuzzleOffset, attemptSlider, challengeFrame, imageHasContent,
  waitForChallengeImages, outlineFromSprite, decodeScreenshot, moveSlider,
} from '../dsh-plugin/src/captcha-slider.mjs';
import { loginSuperWithPassword } from '../dsh-plugin/src/super-login.mjs';
import { createRandom } from '../dsh-plugin/src/human-input.mjs';

function fixture(gaps = [165]) {
  const width = 340, height = 240, data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = 210; data[i * 4 + 1] = 210; data[i * 4 + 2] = 210; data[i * 4 + 3] = 255;
  }
  function patch(left) {
    for (let y = 90; y < 130; y++) for (let x = left + 10; x < left + 50; x++) {
      const i = (y * width + x) * 4, v = y < 92 || y >= 128 || x < left + 12 || x >= left + 48 ? 255 : 60;
      data[i] = v; data[i + 1] = v; data[i + 2] = v;
    }
  }
  patch(25); gaps.forEach(patch); return { width, height, data };
}

test('slider matching finds displacement and declines flat or ambiguous challenges', () => {
  const piece = { x: 25, y: 80, width: 60, height: 60 };
  assert.equal(findPuzzleOffset(fixture(), piece).distance, 140);
  assert.equal(findPuzzleOffset(fixture([120, 220]), piece), null);
  const flat = fixture(); flat.data.fill(120); assert.equal(findPuzzleOffset(flat, piece), null);
  assert.equal(findPuzzleOffset(fixture(), { ...piece, x: -1 }), null);
  assert.throws(() => findPuzzleOffset({ width: 1, height: 1, data: [] }, piece), /无效/);
});

test('slider matching restricts host and challenge type and ignores unrelated frames', async () => {
  const frames = ['https://evil.test/drag_ele.html', 'http://turing.captcha.gtimg.com/1/template/drag_ele.html'];
  assert.equal(challengeFrame({ frames: () => frames.map(url => ({ url: () => url })) }), undefined);
  assert.deepEqual(await attemptSlider({ url: () => 'https://evil.test' }), { status: 'unsupported' });
});

test('blank startup screenshot is not treated as a rendered challenge', () => {
  const blank = fixture(); blank.data.fill(255);
  assert.equal(imageHasContent(blank), false);
  assert.equal(imageHasContent(fixture()), true);
});

test('slider image readiness failure is distinct from an unsupported challenge', async () => {
  assert.equal(await waitForChallengeImages({ evaluate: async () => { throw Error('读取失败'); } }, { timeout: 120 }), false);
  assert.equal(await waitForChallengeImages({ evaluate: async () => false }, { timeout: 120 }), false);
  assert.equal(await waitForChallengeImages({ evaluate: async () => true }), true);
});

test('sprite transparency extracts the puzzle silhouette without source background texture', () => {
  const sprite = { width: 200, height: 160, data: new Uint8Array(200 * 160 * 4) };
  for (let y = 80; y < 120; y++) for (let x = 85; x < 125; x++) sprite.data[(y * 200 + x) * 4 + 3] = 255;
  const style = { width: 60, height: 60, backgroundSize: '200px 160px', backgroundPosition: '-75px -70px' };
  const outline = outlineFromSprite(sprite, style);
  assert.ok(outline.length >= 40);
  const image = fixture();
  for (let i = 0; i < image.width * image.height; i++) if (image.data[i * 4] === 255)
    image.data[i * 4] = image.data[i * 4 + 1] = image.data[i * 4 + 2] = 60;
  assert.equal(findPuzzleOffset(image, { x: 25, y: 80, width: 60, height: 60 }, { outline }).distance, 140);
  assert.equal(outlineFromSprite(sprite, { ...style, backgroundSize: '100% auto' }), null);
  sprite.data.fill(255); assert.equal(outlineFromSprite(sprite, style), null);
});

test('slider drag keeps every intermediate position and always releases', async () => {
  for (const latency of [5, 50]) {
    let clock = 0; const positions = [], released = [];
    const mouse = { move: async (x, y) => { positions.push({ x, y }); clock += latency; }, down: async () => {}, up: async () => { released.push(true); } };
    const track = await moveSlider(mouse, { fromX: 12, toX: 180, y: 40, wait: async ms => { assert.ok(ms > 0); clock += ms; }, now: () => clock, random: createRandom(21) });
    assert.equal(released.length, 1, '每次拖动都必须抬手');
    assert.ok(positions.length >= 8, '慢速鼠标 API 也必须走完中间位置');
    assert.ok(positions.every(position => position.y >= 36.5 && position.y <= 43.5), '横向拖动应当只带小幅纵向抖动');
    assert.ok(positions.every(position => position.x >= 11.5 && position.x <= 12 + 168 + 10.5), '中间位置不得越过过冲上限');
    assert.ok(Math.abs(positions.at(-1).x - 180) <= 0.3, '落点必须精确到目标位移');
    assert.ok(track.played > 0 && track.tremors.length >= 0 && track.settles.length >= 1);
  }
});

test('C23: rendered slider fixture exercises iframe coordinates, screenshot decoding, calibration and verified result in Chrome', async () => {
  const browser = await launchChrome({ headless: true });
  try {
    const context = await browser.newContext();
    const main = '<style>@keyframes reveal{to{opacity:1}}iframe{opacity:.1;animation:reveal 1800ms forwards}</style><body><iframe src="https://turing.captcha.gtimg.com/1/template/drag_ele.html" style="margin:40px;width:360px;height:360px"></iframe><script>addEventListener("message",e=>{if(e.data==="fixture-passed"){const p=document.createElement("p");p.textContent="验证码已发送！";document.body.append(p);}});</script></body>';
    const challenge = '<style>body{margin:0}.area{position:relative;width:340px;height:240px}#slideBg{position:absolute;width:340px;height:240px;background:rgb(210,210,210)}.shape{position:absolute;left:10px;top:10px;width:36px;height:36px;border:2px solid white;background:rgb(60,60,60)}.tc-fg-item{position:absolute;left:25px;top:80px;width:60px;height:60px}.tc-slider-normal{top:250px;width:60px;height:30px;background:blue}</style><span id="instructionText">拖动下方滑块完成拼图</span><div class="area"><div id="slideBg"></div><div style="position:absolute;left:165px;top:80px;width:60px;height:60px"><div class="shape"></div></div><div class="tc-fg-item" id="piece"><div class="shape"></div></div><div class="tc-fg-item tc-slider-normal" id="handle"></div></div><script>let start=null;handle.addEventListener("mousedown",e=>{start=e.clientX;});addEventListener("mousemove",e=>{if(start!==null){foreground.style.left=(25+(e.clientX-start)*1.1)+"px";}});const foreground=piece;foreground.remove();setTimeout(()=>document.querySelector(".area").append(foreground),300);addEventListener("mouseup",()=>{if(start!==null&&Math.abs(parseFloat(foreground.style.left)-165)<3)parent.postMessage("fixture-passed","*");start=null;});</script>';
    let imagesLoaded = 0;
    const transparent = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==', 'base64');
    const withImages = challenge.replace('background:rgb(210,210,210)}.shape', 'background:rgb(210,210,210);background-image:url("https://turing.captcha.gtimg.com/background.png")}.shape')
      .replace('.tc-fg-item{', '.tc-fg-item{background-size:60px 60px;background-position:0px 0px;')
      .replace('const foreground=piece;', 'const foreground=piece;setTimeout(()=>{foreground.style.backgroundImage="url(\\"https://turing.captcha.gtimg.com/piece.png\\")";},600);');
    const page = await context.newPage();
    const sprite = Buffer.from(await page.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 60;
      const ctx = canvas.getContext('2d'); ctx.fillStyle = 'white'; ctx.fillRect(10, 10, 40, 40);
      return canvas.toDataURL('image/png').split(',')[1];
    }), 'base64');
    let outlineReads = 0;
    context.request.get = async url => {
      assert.equal(url, 'https://turing.captcha.gtimg.com/piece.png'); outlineReads++;
      await new Promise(resolve => setTimeout(resolve, 800));
      return { ok: () => true, body: async () => sprite };
    };
    await context.route('**/*', async route => {
      if (route.request().url().endsWith('.png')) {
        await new Promise(resolve => setTimeout(resolve, 800));
        imagesLoaded++; await route.fulfill({ contentType: 'image/png', body: route.request().url().endsWith('/piece.png') ? sprite : transparent }); return;
      }
      await route.fulfill({ contentType: 'text/html; charset=utf-8', body: route.request().url().includes('drag_ele') ? withImages : main });
    });
    await page.goto('https://www.shanghuiyi.com/console/', { waitUntil: 'domcontentloaded' });
    assert.equal(imagesLoaded, 0, 'the test must start before images have loaded');
    const result = await attemptSlider(page, { onDiagnostic: async diagnostic => {
      if (diagnostic.stage !== 'match') return;
      assert.equal(diagnostic.world, 'isolated', '页面读取必须走隔离世界');
      assert.ok(imagesLoaded >= 2, 'matching cannot start before both images load');
      assert.equal(await page.locator('iframe').evaluate(el => getComputedStyle(el).opacity), '1', 'matching cannot start during fade-in');
      assert.equal(diagnostic.method, 'sprite-outline', 'early preparation must wait for late CSS image assignment');
    } });
    assert.equal(result.status, 'sms-sent', JSON.stringify(result)); assert.equal(result.distance, 140);
    assert.ok(result.input.samples >= 15 && result.input.approach >= 4 && result.input.world === 'isolated');
    assert.equal(outlineReads, 1, 'preparation must not retry the resource');
    const encoded = await page.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = 180; canvas.height = 140;
      const ctx = canvas.getContext('2d'), pixels = ctx.createImageData(180, 140);
      for (let y = 0; y < 140; y++) for (let x = 0; x < 180; x++) {
        const i = (y * 180 + x) * 4; pixels.data.set([x, y, (x * y) % 256, 255], i);
      }
      pixels.data.set([0, 0, 0, 0], 0); ctx.putImageData(pixels, 0, 0);
      return canvas.toDataURL('image/png').split(',')[1];
    });
    const decoded = await decodeScreenshot(page.mainFrame(), Buffer.from(encoded, 'base64'));
    const expected = Buffer.alloc(180 * 140 * 4);
    for (let y = 0; y < 140; y++) for (let x = 0; x < 180; x++) expected.set([x, y, (x * y) % 256, 255], (y * 180 + x) * 4);
    expected.fill(0, 0, 4);
    assert.equal(decoded.width, 180); assert.equal(decoded.height, 140);
    assert.deepEqual(decoded.data, expected, 'chunked byte transfer preserves every pixel and transparency');
  } finally { await browser.close(); }
});

test('slider confirmation follows a caller completion signal without SMS text', async () => {
  let confirmed = false;
  const result = await attemptSlider({
    url: () => 'https://www.shanghuiyi.com/super/#/login',
    frames: () => [],
  }, {
    discoveryTimeout: 1000,
    wait: async () => { confirmed = true; },
    isConfirmed: () => confirmed,
    confirmedStatus: 'confirmed',
  });
  assert.deepEqual(result, { status: 'confirmed' });
});

test('C27 C28: super password login attempts the shared slider once and waits for the login request', { timeout: 30000 }, async t => {
  const browser = await launchChrome({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext();
  t.after(() => context.close().catch(() => {}));
  const sketch = await context.newPage();
  const sprite = Buffer.from(await sketch.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 60;
    const ctx = canvas.getContext('2d'); ctx.fillStyle = 'white'; ctx.fillRect(10, 10, 40, 40);
    return canvas.toDataURL('image/png').split(',')[1];
  }), 'base64');
  await sketch.close();
  const transparent = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==', 'base64');
  const form = { username: 'fixture-user', mobile: '13900000001', password: 'fixture-pw & +' };
  const main = '<body><input placeholder="请输入用户名"><input placeholder="请输入手机号"><input type="password"><button id="login" type="button">登录</button><iframe src="https://turing.captcha.gtimg.com/1/template/drag_ele.html" style="margin:40px;width:360px;height:360px"></iframe><script>let clicked=false,passed=false;setTimeout(()=>{window.TencentCaptcha=function(){}},500);function submitLogin(){if(!clicked||!passed)return;const [user,phone,secret]=document.querySelectorAll("input");fetch("/superAdmin/chamber/login",{method:"POST",body:new URLSearchParams({shId:"0",username:user.value,mobile:phone.value,password:secret.value,ticket:"fixture-ticket",randStr:"fixture-rand"})});}document.querySelector("#login").onclick=()=>{if(typeof window.TencentCaptcha!=="function")return;clicked=true;submitLogin();};addEventListener("message",e=>{if(e.data==="fixture-passed"){passed=true;submitLogin();}});</script></body>';
  const challenge = '<style>body{margin:0}.area{position:relative;width:340px;height:240px}#slideBg{position:absolute;width:340px;height:240px;background:rgb(210,210,210)}.shape{position:absolute;left:10px;top:10px;width:36px;height:36px;border:2px solid white;background:rgb(60,60,60)}.tc-fg-item{position:absolute;left:25px;top:80px;width:60px;height:60px}.tc-slider-normal{top:250px;width:60px;height:30px;background:blue}</style><span id="instructionText">拖动下方滑块完成拼图</span><div class="area"><div id="slideBg"></div><div style="position:absolute;left:165px;top:80px;width:60px;height:60px"><div class="shape"></div></div><div class="tc-fg-item" id="piece"><div class="shape"></div></div><div class="tc-fg-item tc-slider-normal" id="handle"></div></div><script>let start=null;handle.addEventListener("mousedown",e=>{start=e.clientX;});addEventListener("mousemove",e=>{if(start!==null){foreground.style.left=(25+(e.clientX-start)*1.1)+"px";}});const foreground=piece;foreground.remove();setTimeout(()=>document.querySelector(".area").append(foreground),300);addEventListener("mouseup",()=>{if(start!==null&&Math.abs(parseFloat(foreground.style.left)-165)<3)parent.postMessage("fixture-passed","*");start=null;});</script>';
  const withImages = challenge.replace('background:rgb(210,210,210)}.shape', 'background:rgb(210,210,210);background-image:url("https://turing.captcha.gtimg.com/background.png")}.shape')
    .replace('.tc-fg-item{', '.tc-fg-item{background-size:60px 60px;background-position:0px 0px;')
    .replace('const foreground=piece;', 'const foreground=piece;setTimeout(()=>{foreground.style.backgroundImage="url(\\"https://turing.captcha.gtimg.com/piece.png\\")";},600);');
  const records = [];
  let imagesLoaded = 0;
  context.request.get = async url => {
    assert.equal(url, 'https://turing.captcha.gtimg.com/piece.png');
    return { ok: () => true, body: async () => sprite };
  };
  await context.route('**/*', async route => {
    const req = route.request(), url = req.url();
    if (url.endsWith('.png')) {
      await new Promise(resolve => setTimeout(resolve, 400));
      imagesLoaded++;
      return route.fulfill({ contentType: 'image/png', body: url.endsWith('/piece.png') ? sprite : transparent });
    }
    if (url === 'https://www.shanghuiyi.com/super/') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: main });
    if (url === 'https://turing.captcha.gtimg.com/1/template/drag_ele.html') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: withImages });
    if (url === 'https://www.shanghuiyi.com/superAdmin/chamber/login') {
      records.push(Object.fromEntries(new URLSearchParams(req.postData())));
      return route.fulfill({ json: { errno: 0, data: { token: 'fixture-super-slider',
        chamber: { username: form.username, mobile: form.mobile } } } });
    }
    return route.abort();
  });
  const result = await loginSuperWithPassword(form, {
    signal: new AbortController().signal,
    launchBrowser: async () => ({
      newContext: async () => context,
      close: async () => { await context.close(); },
    }),
  });
  assert.equal(result.token, 'fixture-super-slider');
  assert.equal(result.slider.status, 'confirmed', JSON.stringify(result.slider));
  assert.ok(imagesLoaded >= 2);
  assert.deepEqual(records, [{ shId: '0', ...form, ticket: 'fixture-ticket', randStr: 'fixture-rand' }]);
});
