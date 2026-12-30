import { createRequire } from 'node:module';
import { dpapiProtect } from '../dpapi.mjs';

const require = createRequire(import.meta.url);

// C1, C24, C33: the host selects the mode, never the connecting browser.
export function hostMode(entry, platform = process.platform) {
  return entry === 'dsh' && platform === 'linux' ? 'linux-web' : 'desktop';
}

export function loginScope(windowSignal) {
  return require('./linux-web.mjs').createLoginScope(windowSignal);
}

export function credentialProtection(root) {
  switch (process.platform) {
    case 'win32': return dpapiProtect;
    case 'darwin': return require('../macos.mjs').createMacProtection(root);
    case 'linux': return require('./linux-credentials.mjs').createLinuxProtection(root);
    default: throw new Error('当前系统不支持本机凭证保护。');
  }
}

// C33: reject unsupported direct calls as well as hiding them in discovery.
export const webServices = Object.freeze(['admin', 'super', 'super-admin-path']);

export function requireWebService(service = 'admin') {
  if (!webServices.includes(service)) {
    throw Object.assign(new Error('Linux Web 仅支持超管和协会后台接口。'), { code: 'WEB_SERVICE_UNAVAILABLE' });
  }
}
