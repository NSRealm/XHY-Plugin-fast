import { randomBytes } from 'node:crypto';

const brand = '<span class="brand"><svg width="34" height="34" viewBox="0 0 36 36" fill="none" aria-hidden="true"><rect width="36" height="36" rx="11" fill="#2158df"/><path d="M7 19l7-10 7 10-7 9z" fill="#fff"/><path d="m15 19 7-10 7 10-7 9z" fill="#83eddf"/><path d="m15 19 3-4 3 4-3 4z" fill="#2158df"/></svg>协会易</span>';
const styles = `
*{box-sizing:border-box}body{margin:0;color:#122443;background:#eff4fb;font:15px/1.55 system-ui,"PingFang SC","Microsoft YaHei",sans-serif}
button,input{font:inherit}button{cursor:pointer}button:disabled{opacity:.65;cursor:wait}button:focus-visible,input:focus-visible{outline:3px solid #78a6ff;outline-offset:2px}
.brand{display:inline-flex;gap:10px;align-items:center;font-size:21px;font-weight:700;letter-spacing:.03em}
.stage{min-height:100vh;min-height:100dvh;display:grid;place-items:center;padding:32px 16px;background:radial-gradient(ellipse at 10% 0,#dbe9ff,transparent 58%),radial-gradient(ellipse at 98% 98%,#d4f3f0,transparent 50%)}
main{width:min(900px,100%);background:white;border-radius:24px;overflow:hidden;box-shadow:0 24px 80px #18386b1a;display:grid;grid-template-columns:44% 1fr}
aside{position:relative;isolation:isolate;background:linear-gradient(151deg,#0b2c74,#1655ce 55%,#217bc6);color:white;padding:44px 36px;overflow:hidden}
aside .brand svg{border:1px solid #ffffff47;border-radius:11px}aside h2{font-size:31px;letter-spacing:.03em;margin:72px 0 8px}aside p{color:#deebff;margin:0}.landscape{width:100%;position:absolute;left:0;bottom:0;z-index:-1}
form{padding:49px clamp(28px,5vw,60px) 38px}h1{font-size:28px;letter-spacing:.02em;margin:0 0 4px}
.sub,.hint{color:#53657e;margin:0;font-size:14px}.sub{margin-bottom:26px}
.field{display:block;font-weight:550;font-size:14px;margin:16px 0 6px}
input:not([type=checkbox]){width:100%;border:1px solid #cdd7e5;border-radius:10px;padding:0 14px;height:48px;color:#132542;background:#fcfdff;font-size:16px}
input::placeholder{font-size:14px;color:#78879b}.secret{position:relative}.secret input{padding-right:62px!important}.toggle{position:absolute;right:3px;top:3px;height:42px;background:transparent;border:none;color:#2154be;padding:0 12px;font-size:14px}
.remember{display:flex;align-items:center;gap:8px;font-size:14px;margin:20px 0;color:#324765}
input[type=checkbox]{width:17px;height:17px;margin:0;accent-color:#2158df}
.primary{width:100%;height:50px;background:#2158df;color:white;border:0;border-radius:10px;font-size:16px;font-weight:600;box-shadow:0 5px 13px #2158df26}
.primary:hover{background:#194ac5}#error{margin:10px 0 0;min-height:22px;color:#ae3030;font-size:14px}
.cancel{background:none;color:#2154be;border:0;float:right;padding:10px 0;font-size:14px}
header{height:46px;display:flex;align-items:center;gap:13px;background:#fff;border-bottom:1px solid #dee5ee;padding:0 16px}
header .brand{font-size:16px;gap:7px}header svg{width:26px;height:26px}header button{margin-left:auto;border:0;background:#eef3ff;color:#1b4ea9;padding:6px 12px;border-radius:7px;font-size:14px}
iframe{display:block;width:100%;height:calc(100vh - 46px);height:calc(100dvh - 46px);border:none;background:white}
@media(max-width:720px){main{display:block;max-width:440px;border-radius:19px}aside{padding:19px 24px;display:flex;align-items:center;gap:14px}aside h2{font-size:15px;margin:0;font-weight:500;border-left:1px solid #ffffff50;padding-left:14px}aside p,.landscape{display:none}.brand{font-size:19px}form{padding:26px 24px 16px}.stage{padding:16px}.sub{margin-bottom:20px}h1{font-size:24px}header{padding:0 10px;gap:8px}}
`;

function page(res, content, script) {
  const nonce = randomBytes(18).toString('base64');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; connect-src 'self'; frame-src 'self'; script-src 'nonce-" + nonce + "'; style-src 'nonce-" + nonce + "'");
  res.end(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>协会易 · 技术支持工作台</title><style nonce="${nonce}">${styles}</style></head><body>${content}<script nonce="${nonce}">${script}</script></body></html>`);
}

// C6, C36: passwords stay in the current form until submission, never in a location or saved state.
function bindLogin(ticket) {
  const form = document.querySelector('form');
  const submit = form.querySelector('.primary');
  const cancel = form.querySelector('.cancel');
  const password = form.elements.password;
  const toggle = form.querySelector('.toggle');
  const error = document.getElementById('error');
  toggle.onclick = () => {
    password.type = password.type === 'password' ? 'text' : 'password';
    toggle.textContent = password.type === 'password' ? '显示' : '隐藏';
  };
  let pending;
  cancel.onclick = () => { pending?.abort(); location.replace('/'); };
  window.addEventListener('pagehide', () => pending?.abort());
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled) return;
    if (!ticket) { location.replace('/'); return; }
    submit.disabled = true;
    pending = new AbortController();
    cancel.hidden = false;
    submit.textContent = '正在登录…';
    error.textContent = '';
    try {
      const request = fetch('/_entry/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, redirect: 'error', signal: pending.signal,
        body: JSON.stringify({ ticket, username: form.elements.username.value.trim(),
          mobile: form.elements.mobile.value.trim(), password: password.value, keep: form.elements.keep.checked }),
      });
      ticket = '';
      password.value = '';
      password.type = 'password';
      toggle.textContent = '显示';
      const response = await request;
      const data = await response.json();
      if (pending.signal.aborted) return;
      if (response.ok && data.ok) {
        localStorage.clear();
        sessionStorage.clear();
        location.replace('/');
        return;
      }
      ticket = data.ticket;
      error.textContent = data.error || '登录未完成，请刷新后重试。';
    } catch {
      if (pending.signal.aborted) return;
      error.textContent = '连接中断，请刷新后重试。';
    } finally {
      pending = undefined;
      cancel.hidden = true;
    }
    submit.textContent = ticket ? '登录' : '刷新登录页';
    submit.formNoValidate = !ticket;
    submit.disabled = false;
  };
}

export function loginPage(res, ticket) {
  const waves = Array.from({ length: 23 }, (_, i) =>
    '<path transform="translate(0,' + i * 5 + ')" d="M-30 128 Q72 16 192 106 T440 36"/>').join('');
  page(res, `<div class="stage"><main><aside>${brand}<h2>技术支持工作台</h2><p>管理协会登录，继续个人会话。</p>
    <svg class="landscape" aria-hidden="true" viewBox="0 0 400 300" fill="none"><circle cx="291" cy="104" r="54" fill="#a6f4ea" opacity=".85"/>
    <path d="M0 157 Q90 224 210 123 T420 105 V320 H0" fill="#5edede" opacity=".38"/>
    <path d="M0 115 Q98 45 224 174 T405 93 V310 H0" fill="#102e8c" opacity=".62"/>
    <g stroke="#afebff" stroke-width=".9" opacity=".48">${waves}</g></svg></aside>
    <form method="post" action="/_entry/login">
      <h1>超管登录</h1><p class="sub">请使用本人的超管账号进入工作台</p>
      <label class="field" for="username">超管账号</label><input name="username" id="username" autocomplete="username" required maxlength="128" placeholder="请输入超管账号">
      <label class="field" for="mobile">手机号</label><input type="tel" inputmode="numeric" name="mobile" id="mobile" autocomplete="tel" required pattern="1[0-9]{10}" maxlength="11" placeholder="请输入绑定的手机号">
      <label class="field" for="password">密码</label><div class="secret"><input type="password" name="password" id="password" autocomplete="current-password" required maxlength="512" placeholder="请输入密码"><button type="button" class="toggle">显示</button></div>
      <label class="remember"><input type="checkbox" name="keep">保持登录状态</label>
      <button class="primary" type="submit">登录</button><button class="cancel" type="button" hidden>取消登录</button><p role="alert" id="error"></p>
    </form></main></div>`, '(' + bindLogin + ')(' + JSON.stringify(ticket) + ')');
}

function workspace(view) {
  const frame = document.querySelector('iframe');
  const base = '/w/' + view + '/';
  let leaving = false;
  function leave() {
    if (leaving) return;
    leaving = true;
    frame.remove();
    watch.close();
    location.replace('/');
  }
  const watch = new EventSource(base + '_entry/watch');
  watch.addEventListener('expired', leave);
  watch.onerror = leave;
  window.addEventListener('pagehide', () => { frame.remove(); watch.close(); });
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
  document.querySelector('button').onclick = async function () {
    this.disabled = true;
    try {
      const r = await fetch(base + '_entry/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' } });
      if (r.ok || r.status === 401) { leave(); return; }
    } catch {}
    this.textContent = '退出失败，请重试';
    this.disabled = false;
  };
  frame.src = base;
}

export function workspacePage(res, view) {
  page(res, `<header>${brand}<span class="hint">技术支持工作台</span><button type="button">退出登录</button></header><iframe title="DeepSeek Harness" allow="clipboard-read; clipboard-write"></iframe>`,
    '(' + workspace + ')(' + JSON.stringify(view) + ')');
}
