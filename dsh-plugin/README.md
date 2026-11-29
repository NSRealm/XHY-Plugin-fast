# DeepSeek Harness 原生 `.dsh-plugin` 适配壳与任务界面（P6）

本目录为 `shanghuiyi-admin-tools` 提供 **DeepSeek Harness (`dsh` 0.2.x)** 原生插件适配壳与 Web UI 任务控制台，遵循“复用同一套 `@xhy/framework` 与 11 个原生隔离域插件、零业务代码复制”原则。

## 一、在 DeepSeek Harness 中安装

DSH 通过 PATH 使用电脑已安装的 Windows x64 Node 24 或更新版本。离线文章转换通过 PATH 或 Windows Python Launcher 选择兼容的 64 位 Python 3.10–3.x。其余业务域使用 Node。`xhy_domains` 显示实际选择的 Node 路径与版本。

### 在桌面版按包名或 GitHub 地址安装

打开 **插件 → 添加插件**。对应版本发布后，可填写 npm 包名 `shanghuiyi-admin-tools@0.1.1`，也可填写 GitHub 地址 `https://github.com/remingtonuha54768-web/XHY-plugin-v1.git#dsh-v0.1.1`。安装完成后选择 **立即启用**，再用 `xhy_domains` 核对执行就绪状态。

发布包已包含 Windows x64 框架、JobHost 和框架锁定依赖。Harness 安装包所声明的其余 npm 依赖。业务请求沿用电脑本地的协会会话，写操作默认预览。

### 安装已构建的分发目录

```powershell
dsh plugin --profile web add 'D:\Releases\xhy-dsh'
dsh web
```

分发目录包含构建产物、原生 JobHost、锁定 npm 依赖及版本核验所需的源码和契约。桌面版可用 Windows 安装包完成链接和启用。系统 PATH 更新后，完整退出并重新启动 DSH。

### 从源码安装或构建分发目录

```powershell
git clone https://github.com/remingtonuha54768-web/XHY-plugin-v1.git D:\XHY-plugin-v1
cd D:\XHY-plugin-v1
npm ci --no-audit --no-fund
npm --prefix framework ci --ignore-scripts --no-audit --no-fund
npm --prefix framework run build

# 链接已构建的源码目录
dsh plugin --profile web add 'D:\XHY-plugin-v1'
dsh web
```

构建独立分发目录时，保留 npm 安装缓存，使用系统 Node 创建 DSH 安装目录。框架的独立解包验收使用单独命令。

```powershell
$frameworkEvidence = Join-Path (Get-Location).Path 'outputs/framework-package'
$dshRelease = Join-Path (Get-Location).Path 'outputs/xhy-dsh'
New-Item -ItemType Directory -Force -Path 'outputs' | Out-Null
npm run dsh:package -- --out $dshRelease
npm --prefix framework run test:package -- --out $frameworkEvidence
```

两个输出目录都使用新路径。可通过 `dsh:package -- --framework-evidence <已通过验收的目录> --out <新目录>` 复用独立框架包。`dsh-release.json` 记录插件文件和实际框架摘要。

### 构建发布包

完成前面的依赖安装和构建后，可生成供 npm 和 GitHub 共用的发布目录。

```powershell
$output = Join-Path (Get-Location).Path 'outputs'
$publish = Join-Path $output 'dsh-publish-0.1.1'
npm run dsh:package -- --out $publish --publish-version 0.1.1
Push-Location $publish
npm pack --ignore-scripts --pack-destination $output
Pop-Location
```

可加 `--framework-evidence $frameworkEvidence` 使用同一次构建对应的验收产物。发布目录包含可发布的清单，打包时会核对框架、锁文件、JobHost 和依赖在归档中均可读取。维护者可将生成的 `.tgz` 发布到 npm，或将该目录完整写入 Git 发布快照，并将 `dsh-v0.1.1` 标签指向该快照。标签版本与 npm 版本一致。GitHub 地址需指向包含构建产物的发布标签。

> 也可以用独立预览服务器在浏览器直接体验同一套任务控制台（仅监听 `127.0.0.1:18910`）：
> `npm run dsh:ui`

---

## 二、向模型暴露的 6 个渐进发现工具（`ctx.tools`）

避免把 202 个操作一次性塞爆模型上下文，Host 半身（[index.mjs](index.mjs)）通过 6 个渐进式元工具代理全部 11 域 / 202 项操作：

| 工具名 | 并发安全 | 作用 |
| --- | :---: | --- |
| `xhy_domains` | ✅ | 第 0 级：列出 11 个业务域与 `@xhy/framework` 就绪状态 |
| `xhy_ops` | ✅ | 第 1 级：按域、读/写、分组或关键词筛选操作摘要 |
| `xhy_op_schema` | ✅ | 第 2 级：展开单操作的输入/输出 JSON Schema 与限额 |
| `xhy_sessions` | ✅ | 只读查看本机 DPAPI 会话元数据与超管/SSL 凭据存在性（绝不输出令牌） |
| `xhy_task_submit` | ❌ | 提交任务至 `@xhy/framework`；写操作默认仅预览阻断，须显式 `submit: true` |
| `xhy_task_status` | 视动作 | 查询 `status`、协作取消 `cancel`、或只读核验恢复 `reconcile`（绝不重发写入） |

`xhy_domains.framework.distReady` 表示 CLI 文件可读。`executionReady` 汇总系统 Node、运行依赖、JobHost 和框架文件的核验。缺件和错配见 `issues`。写操作的默认本地预览在检查框架或模块之前返回。

离线验收可用 [合成文章输入](../test-fixtures/dsh-article-convert.json) 调 `xhy_task_submit`，设置 `domain=article-convert`、`operation=convert`、`waitMs=0`。用回执的任务 ID 调 `xhy_task_status`，等待 `completed`，按对应回执核对 `articles.json` 与正文 HTML 的 SHA-256。

已安装域运行前只核对对应 ID 和精确版本。模块仓库按所选系统解释器区分，升级解释器后新任务会安装到对应仓库。已有任务沿用其原仓库与解释器绑定。任务受理未知或已有写入回执时，用原任务 ID 和运行目录查询或核验。框架也支持 `task submission-status --store <仓库> --submission-id <原键> --run-dir <原目录>`。

升级或回退时保留已验收的安装目录和任务数据。让新任务使用所选发布版，已有任务的恢复由原框架摘要对应的安装目录处理。框架的 `--runtime` 仍指定模块工作进程解释器。

---

## 三、Web UI 任务控制台（`client.js` + `/api/xhy-admin`）

浏览器半身（[client.js](client.js)）通过 DSH 标准 `window.__ModuleLoader__.load` 加载，挂载到：
- `settings.section`（id：`xhy-admin`，导航名：**协会易工作台**）：
  1. **总览与会话**：`@xhy/framework` 构建状态、11 域 / 202 操作统计、旧根 CLI 冻结状态、本机协会会话与超管凭据元数据；
  2. **域与操作浏览器**：按读/写与关键词筛选，查看完整 Schema 并一键生成任务输入模板；
  3. **提交任务**：内置只读锁（`allowEffects: ["externalRead"]`）与写操作二次勾选确认（`--submit`）；
  4. **任务监控与回执**：经 SSE（`/api/xhy-admin/events`）实时刷新任务状态、醒目展示 `businessWriteAccepted: true`（写后失败防重发警告）与 `acceptedWrites` 回执，支持一键取消与只读 `reconcile`。
- `tool.call.toolview`（`xhy_task_submit`、`xhy_task_status`）：在对话流中直接渲染结构化任务状态与未决回执警告卡片。
