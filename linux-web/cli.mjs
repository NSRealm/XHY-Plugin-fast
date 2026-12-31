#!/usr/bin/env node
import fs from 'node:fs';
import { once } from 'node:events';

const usage = `协会易 Linux Web
  xhy-web instance <超管编号> <个人运行目录>   以对应 Linux 用户启动个人 DSH
  xhy-web serve <入口配置.json>               启动独立 HTTPS 登录服务
  xhy-web check <入口配置.json>               检查配置和个人实例，不监听端口

入口配置示例
{
  "origin": "https://dsh.example.com:8443",
  "listen": "0.0.0.0",
  "cert": "/etc/xhy/fullchain.pem",
  "key": "/etc/xhy/privkey.pem",
  "people": [{ "id": "123", "uid": 1001, "dir": "/run/xhy/person1" }]
}
临时明文 HTTP 入口仅用于测试：配置中显式加 "allowHttp": true，且 origin 使用 http://；
会明文传输登录密码，不要长期开启，也不要用于公网。
个人实例需安装 DSH Web 插件并配置本人的 xhy-admin.key。
运行目录由本人持有，属组仅供入口服务使用，推荐权限 2750。
修改人员清单后向入口服务发送 SIGHUP，移除的账号立即退出。其他配置变更须重启。`;

async function main([command, file, dir, ...extra]) {
  if (!command || command === '--help' || command === '-h') return console.log(usage);
  if (process.platform !== 'linux' || process.arch !== 'x64') throw Error('仅支持 Linux x64。');
  if (!process.getuid()) throw Error('请使用独立的非 root 服务账号启动。');
  if (!file || extra.length) throw Error(usage);
  process.umask(0o077);
  const { checkDirectory, runInstance } = await import('./instance.mjs');
  const abort = new AbortController();
  const stop = () => abort.abort();
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  if (command === 'instance' && dir) return runInstance(file, dir, abort.signal);
  if (!['serve', 'check'].includes(command) || dir) throw Error(usage);
  const { createGateway } = await import('./gateway.mjs');
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  const secure = new URL(config.origin).protocol === 'https:';
  const tls = secure ? { cert: fs.readFileSync(config.cert), key: fs.readFileSync(config.key) } : undefined;
  const gateway = createGateway(config, tls);
  if (command === 'check') {
    for (const person of config.people) checkDirectory(person, true);
    gateway.stop();
    console.log(secure ? '入口配置、证书和个人实例套接字检查通过。' : '临时 HTTP 入口配置和个人实例套接字检查通过。');
    return;
  }
  abort.signal.addEventListener('abort', gateway.stop, { once: true });
  // C34, C36, C37: a broken replacement file must never leave former staff signed in.
  process.on('SIGHUP', () => {
    try {
      gateway.reloadPeople(JSON.parse(fs.readFileSync(file, 'utf8')).people);
      console.log('已重新加载人员清单。');
    } catch {
      gateway.reloadPeople([]);
      console.error('人员清单无效，已暂停全部访问。请核对后重新加载。');
    }
  });
  gateway.server.listen(gateway.port, config.listen ?? '127.0.0.1');
  await once(gateway.server, 'listening');
  console.log((secure ? '协会易登录入口已启动 ' : '临时 HTTP 登录入口已启动（明文传输，仅限测试） ') + config.origin + '/');
}

main(process.argv.slice(2)).catch(err => {
  const message = err.message === usage || /^[\u4e00-\u9fff]/.test(err.message) ? err.message
    : '启动失败，请检查配置、证书、运行目录、DSH 命令和端口。运行 xhy-web --help 查看说明。';
  console.error(message);
  process.exitCode = 1;
});
