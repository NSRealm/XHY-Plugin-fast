import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply, createRuntime } from 'shanghuiyi-admin-tools';
import { createMcpServer } from 'shanghuiyi-admin-tools/mcp';

test('C1 C6 C9 C24 C33 C34 T2: installed DSH selects Linux Web, reopens personal credentials and keeps MCP separate',
  { skip: process.platform !== 'linux' }, async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-installed-'));
    const keys = path.join(root, 'credentials');
    const data = path.join(root, 'data');
    fs.mkdirSync(keys, { mode: 0o700 });
    const key = path.join(keys, 'xhy-admin.key');
    fs.writeFileSync(key, randomBytes(32), { mode: 0o600 });
    const original = { XDG_DATA_HOME: process.env.XDG_DATA_HOME, CREDENTIALS_DIRECTORY: process.env.CREDENTIALS_DIRECTORY };
    process.env.XDG_DATA_HOME = data;
    process.env.CREDENTIALS_DIRECTORY = keys;
    const cleanup = [];
    t.after(async () => {
      for (const close of cleanup.reverse()) await close();
      for (const [name, previous] of Object.entries(original)) {
        if (previous === undefined) delete process.env[name];
        else process.env[name] = previous;
      }
      fs.rmSync(root, { recursive: true, force: true });
    });

    const standalone = createRuntime();
    const personal = path.join(data, 'XiehuiyiAdminTools');
    assert.equal(standalone.credStore.credRoot, personal);
    standalone.credStore.saveDefaultMobile('13900000001');
    standalone.credStore.saveSuperSession({ token: 'fixture-personal' });
    assert.equal(standalone.linuxWeb, false);
    const mcp = createMcpServer({ runtime: standalone });
    assert.ok(mcp.tools.some(tool => tool.name === 'xhy_find'));

    // C1, C26, C33, T2: exercise the installed plugin entry with the host's registration interfaces.
    const tools = [];
    let api;
    const host = {
      effect(start) {
        const close = start();
        if (typeof close === 'function') cleanup.push(close);
      },
      inject(names, register) {
        if (names.every(name => host[name])) register(host);
      },
      tools: { register(tool) { tools.push(tool); } },
      webServer: { register(options) { api = options; } },
    };
    apply(host);
    assert.equal(api.auth, 'required');
    assert.equal(api.path, '/api/xhy-admin');
    const auth = tools.find(tool => tool.name === 'xhy_auth');
    await assert.rejects(auth.execute({ action: 'open_admin' }), /不支持/);
    await assert.rejects(auth.execute({ action: 'login_mms' }), /不支持/);
    const server = createServer(api.handler);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    cleanup.push(() => server.close());
    const overview = () => fetch('http://127.0.0.1:' + server.address().port + api.path + '/overview');
    const dataView = await (await overview()).json();
    assert.equal(dataView.linuxWeb, true);
    assert.equal(dataView.maskedDefaultMobile, '139****0001');
    assert.equal(dataView.super.present, true);
    assert.doesNotMatch(JSON.stringify(dataView), /fixture-personal|13900000001/);
    const file = path.join(personal, 'super-session.dpapi');
    const before = fs.readFileSync(file);
    fs.chmodSync(key, 0o644);
    assert.equal((await (await overview()).json()).code, 'LINUX_CREDENTIAL_UNAVAILABLE');
    fs.unlinkSync(key);
    assert.throws(() => standalone.credStore.saveSuperSession({ token: 'fixture-other' }), { code: 'LINUX_CREDENTIAL_UNAVAILABLE' });
    assert.deepEqual(fs.readFileSync(file), before);
  });
