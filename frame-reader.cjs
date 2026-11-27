'use strict';
// 页面读取的隔离保证（把结论固定成可测的事实，而不是文档承诺）。
//
// 实测结论（见 outputs/probe-injection-traces.cjs 与 human-input.test.cjs）：
//   Patchright 1.63.0 的 frame.evaluate / locator evaluate 在隔离世界里执行，
//   隔离世界与主世界共享 DOM，因此 computed style、canvas 解码、DOM 就绪判断全都照常可用；
//   但主世界既看不到求值函数、也看不到它写入的全局、更收不到它的异常堆栈。
//   同一次测量里 Runtime.enable 泄漏标记为假、主世界新增键为空，
//   而裸 CDP 在主世界执行并抛出时能留下堆栈（证明探测器是活的）。
//
//   注意 waitForFunction 仍然跑在主世界（实测：谓词能读到页面全局，写入会出现在
//   主世界新增键里），因此求解路径不使用它，页面就绪判断改为隔离世界轮询。
//
// 因此这里不自己造隔离通道：求解器直接用框架求值，并把这份保证测出来。
// 跨域验证码框架是独立的 OOPIF，父页面的 Page.getFrameTree 看不到它，
// 框架自身的隔离世界只能由驱动侧创建——自己重建通道反而会在这里出错。
//
// 本模块只提供两个用于验证与诊断的能力：
//   1) evaluationWorld()：用哨兵确认读取确实落在隔离世界；
//   2) mainWorldRead()：裸 CDP 在主世界读取（不带 contextId），供验证与测试使用。

async function mainWorldRead(page, expression) {
 const session = await page.context().newCDPSession(page);
 try {
  const result = await session.send('Runtime.evaluate', { expression, returnByValue: true });
  if (result.exceptionDetails)
   throw Error(String(result.exceptionDetails.exception?.description || result.exceptionDetails.text || '主世界读取失败。').split('\n')[0]);
  return result.result?.value;
 } finally { await session.detach().catch(()=>{}); }
}

// 哨兵写在“求值所处的世界”里：主世界读不到，就说明读取路径确实隔离。
// 返回值 'isolated' 表示求值与页面主世界互不可见，'main' 表示求值落回了主世界。
async function evaluationWorld(page) {
 const sentinel = 'xhy-read-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
 const mainFrame = page.mainFrame();
 try {
  const written = await mainFrame.evaluate(name => { globalThis[name] = 1; return true; }, sentinel);
  if (written !== true) return 'unknown';
  const visible = await mainWorldRead(page, `typeof window[${JSON.stringify(sentinel)}]`);
  return visible === 'undefined' ? 'isolated' : 'main';
 } finally {
  await mainFrame.evaluate(name => { delete globalThis[name]; return true; }, sentinel).catch(()=>{});
 }
}

module.exports = { evaluationWorld, mainWorldRead };
