export async function mainWorldRead(page, expression) {
  const session = await page.context().newCDPSession(page);
  try {
    const result = await session.send('Runtime.evaluate', { expression, returnByValue: true });
    if (result.exceptionDetails)
      throw Error(String(result.exceptionDetails.exception?.description || result.exceptionDetails.text || '主世界读取失败。').split('\n')[0]);
    return result.result?.value;
  } finally { await session.detach().catch(() => {}); }
}

export async function evaluationWorld(page) {
  const sentinel = 'xhy-read-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
  const mainFrame = page.mainFrame();
  try {
    const written = await mainFrame.evaluate(name => { globalThis[name] = 1; return true; }, sentinel);
    if (written !== true) return 'unknown';
    const visible = await mainWorldRead(page, `typeof window[${JSON.stringify(sentinel)}]`);
    return visible === 'undefined' ? 'isolated' : 'main';
  } finally {
    await mainFrame.evaluate(name => { delete globalThis[name]; return true; }, sentinel).catch(() => {});
  }
}
