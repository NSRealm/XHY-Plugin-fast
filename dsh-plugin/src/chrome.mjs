import { createRequire } from 'node:module';
import { launchAdminChrome } from './admin-chrome.mjs';

const require = createRequire(import.meta.url);
const launchInstalled = options => require('patchright').chromium.launch(options);

// C1, C6, C23, C32: keep native downloads in interactive Chrome and keep launch logs private.
export async function launchChrome({ headless, nativeDownloads = !headless }, launchBrowser = nativeDownloads ? launchAdminChrome : launchInstalled) {
  try {
    return await launchBrowser({ channel: 'chrome', headless });
  } catch (error) {
    if (error?.code === 'CHROME_NOT_FOUND' || /Chromium distribution 'chrome' is not found|executable doesn't exist/i.test(error?.message)) {
      const action = process.platform === 'darwin'
        ? '请安装 Google Chrome 并将它移入“应用程序”文件夹后重试。'
        : '请先安装 Google Chrome 正式版，再重试。';
      throw Object.assign(new Error('未找到 Google Chrome 浏览器。' + action), { code: 'CHROME_NOT_FOUND' });
    }
    throw Object.assign(new Error('Google Chrome 启动失败。请检查本机能否正常打开 Chrome 后重试。'), {
      code: 'CHROME_LAUNCH_FAILED',
    });
  }
}
