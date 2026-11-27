'use strict';
// Minimal standalone adapter; MMS does not expose the backend request/login CLI.
const {encodeParams, redact} = require('../transport.cjs');
const {protect}=require('./credential-protect.cjs');
async function runLoginBrowser(browser, action, {keepOpen = false, log = console.error} = {}) {
  try {
    const result = await action();
    if (keepOpen && browser.isConnected()) {
      log('会话已保存，窗口保持开启；关闭窗口结束。后续网页身份变化不会更新缓存。');
      await new Promise(resolve => {
        const disconnected = () => {browser.off('disconnected', disconnected); resolve();};
        browser.once('disconnected', disconnected);
        if (!browser.isConnected()) disconnected();
      });
    }
    return result;
  } finally {await browser.close();}
}
module.exports = {protect, encodeParams, redact, runLoginBrowser};
