# 插件化基础框架：写业务迁移（album.create / article.migrate / site.build）

日期：2026-11-16（Asia/Shanghai）。对象：**framework 0.12.0** + `album.create@1.0.0`、`article.migrate@1.0.0`、`site.build@1.0.2`。目标是把 catalog 剩余三项写能力接入插件框架，同时保留旧 CLI/执行器。

## 1. 执行边界

新增 `executor: "legacy-write-isolated"`：

- 只允许 `effect=externalWrite`、真实身份类型（非 none/synthetic）、非空 `resourceScopes`、`retryPolicy=never`、无服务依赖。
- 框架冻结任务计划、启动独立 worker、监督进程、保存日志、校验模块输入/输出；**不发放写许可、不保存框架级效果收据**。
- 会话、签名请求、预览、写入、COS 上传、写前收据、回查和恢复由旧执行器持有；`task status` 显示 `executionBoundary=legacy-write-isolated`、`writeTracking=legacy-executor`。
- `task submit` 拒绝 `--identity` 和合成写绑定；`status=completed` 只表示包装任务完成，业务写入结果看任务 `output` 和旧 `legacyRunDir`。
- 失败/未知不重试；包装任务失败时保留 `legacy-run-pointer.json` 指向旧 run 目录，用旧 CLI 的 `status/verify/reconcile` 核验。

这不是 `isolated` 级实现；不能宣称框架已接管业务写入事实，也不能由框架 writeOutcome 推断写入成功。

## 2. 模块

| 模块 | 操作 | 旧执行器 | 入口 |
|---|---|---|---|
| `album.create@1.0.0` | `create` | `xhy operation preview/apply album.create` | [album-write](../album-write/README.md) |
| `article.migrate@1.0.0` | `migrate` | `article-cli preview/apply/verify` | [article-write](../article-write/README.md) |
| `site.build@1.0.2` | `build` | `site-cli plan/prepare/apply/verify` | [site-write](../site-write/README.md) |

每个模块包含自包含清单、输入/输出/配置 schema、worker、自检、薄 CLI（`install/submit/status/export`）和 `profile.example.json`。旧入口未修改。

## 3. 225 真实写入验证

使用本机已保存的 225 总会身份（branch 0，admin `6730324780572664537`），未执行登录。

- **album.create**：框架任务 `edc80f96-815e-4003-b3fc-dec76bb096a3` 完成，创建草稿相册 **19167**，`writeCount=2`（图片登记 + 相册创建），`albumId=19167`、`status=verified`；旧 `album-cli detail` 回查标题、`publishStatus=0`、`photoCount=1` 一致。任务目录 `outputs/album-write-20261116/real-225-v2/`。`album.create` 本身只创建草稿，发布未包含在本模块。
- **article.migrate**：框架任务 `3e472d73-472a-4405-a5c3-0cb0f08446c1` 完成，在 225 的 `(勿动)自动化测试栏目 → 自动化测试文章列表1`（`categoryId=106666`）创建**已发布**文章 **2498735**；`requestAccepted=1`、`recordVerified=1`、`contentVerified=1`；独立 `article-cli verify` 再次通过。任务目录 `outputs/article-write-20261116/real-225/`。正文为本地合成 HTML，无外部媒体。
- **site.build**：修复 225 栏目重复后完成。经用户授权，使用已证实的前端契约 `POST /infoApp/category/delete`（form：shId/id/parentSn/orderSort）删除重复顶层栏目 **90185**（“专题”），保留导航引用的 **88880**（“1123”）；删除返回 errno=0，回查 `categorySn=98` 仅剩 88880。修复后完整盘点 `status=verified`、`complete=true`（snapshotDigest `916e6d1a…`）。模块 `site.build@1.0.2` 将离线文字模块 **9979** 标题从 `商会要闻` 改为 `框架迁移验证_20261116_193245`：任务 `a83dd28e-a671-4850-b407-7b0800854049` 完成，`progress=4/4`、`planHash=d9273a42…`、`snapshotDigest=92d10e4f…`、`legacyStatus=completed`、`cleanup=verified`；完整盘点确认标题变化。随后反向任务 `3771c321-63cb-4fa1-aef3-a7cd4f61d5d4` 把标题恢复为 `商会要闻`：`planHash=22aca116…`、`snapshotDigest=28135175…`、`progress=4/4`。恢复后完整盘点与写入前在排除时间/摘要/calls 后 `deepStrictEqual=true`。证据：`outputs/site-write-20261116/real-225-v5/`、`site-869-full-after-repair.json`、`site-869-after-update.json`、`site-869-after-restore.json`、`category-delete-90185-result.json`、`site-restore-compare.json`。

## 4. 离线验证

- `node album-write/module/selftest.mjs`、`article-write/module/selftest.mjs`、`site-write/module/selftest.mjs`：通过（成功/边界/失败指针）。
- 框架 `legacy-executor` 测试：3/3 通过（只读边界、写边界清单校验、真实监督任务、身份/模拟绑定拒绝）。
- 框架离线冒烟：三个模块分别以固定夹具 CLI 通过 `task submit/status`，边界标注和输出 schema 正确。
- `npm --prefix framework test`：**242/242** 通过（0.10.0 的 239 项 + 只读边界 2 项 + 写边界 1 项），exit 0。
- 根 `npm test`：645 项，**643 通过**；2 项失败仅因本副本无 `.git`/来源清单，Skill 启动器无法解析安装来源，不是产品回归。
- 0.10.0、0.11.0 的矩阵证据分别绑定各自闭包，0.12.0 需另批正式验收。<br>证据汇总：`outputs/write-modules-20261116/verification-summary.json`。

## 5. 命令与配置

```powershell
node album-write/cli.cjs install --framework framework --store outputs/album-store
node album-write/cli.cjs submit --framework framework --store outputs/album-store --profile album-write/profile.example.json --input album-input.json --run-dir outputs/album-task
node album-write/cli.cjs status --framework framework --run-dir outputs/album-task
```

`article-write/cli.cjs`、`site-write/cli.cjs` 同形。配置中的 `legacy` 指向已安装的旧 CLI；`legacy.env` 只允许 `LOCALAPPDATA/APPDATA/USERPROFILE/HOMEDRIVE/HOMEPATH/PATH`，用于旧执行器解密 DPAPI 会话和调用 PowerShell；不得放入令牌、Cookie 或验证码。

## 6. 边界与后续

- 三个模块都是 `legacy-write-isolated` 兼容级，不是服务端口隔离；框架无法替代旧执行器的写入恢复。
- album 仅草稿；article 已验证已发布单篇正文；site 已验证可逆的文字模块标题更新与恢复，未覆盖公共配置/导航/容器/资源上传等全量 site.build 范围。
- 未接入真实身份提供者、HTTP 写服务、框架级效果收据或自动恢复。
- 0.12.0 的正式阶段验收需以新闭包重新生成证据链。
