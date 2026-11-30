# DeepSeek Harness 原生 `.dsh-plugin` 适配壳与任务界面（P6）

本目录为 `shanghuiyi-admin-tools` 提供 **DeepSeek Harness (`dsh` 0.2.x)** 原生插件适配壳与 Web UI 任务控制台，复用 `@xhy/framework` 和 12 个隔离域插件。

## 一、在 DeepSeek Harness 中安装

DSH 通过 PATH 使用电脑已安装的 Windows x64 Node 24 或更新版本。离线文章转换通过 PATH 或 Windows Python Launcher 选择兼容的 64 位 Python 3.10–3.x。其余业务域使用 Node。`xhy_domains` 显示实际选择的 Node 路径与版本。

### 在桌面版按包名或 GitHub 地址安装

打开 **插件 → 添加插件**，填写 GitHub 地址 `https://github.com/remingtonuha54768-web/XHY-plugin-v1.git#dsh-v0.1.2`。该标签指向包含构建产物的完整发行快照。npm 尚未发布此包，因此请使用 GitHub 地址。安装完成后选择 **立即启用**，再用 `xhy_domains` 核对执行就绪状态。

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
$publish = Join-Path $output 'dsh-publish-0.1.2'
npm run dsh:package -- --out $publish --publish-version 0.1.2
Push-Location $publish
npm pack --ignore-scripts --pack-destination $output
Pop-Location
```

可加 `--framework-evidence $frameworkEvidence` 使用同一次构建对应的验收产物。打包会收集发布范围内的 Git 跟踪文件和依赖快照已登记的新增文件，并校验新增文件摘要。归档检查涵盖框架、锁文件、JobHost 和依赖。GitHub 安装标签必须指向包含构建产物的完整发行快照；同时可把 `.tgz` 附加到 GitHub Release。npm 发布需另行发布同版本包，当前安装说明不依赖 npm 包。

> 也可以用独立预览服务器在浏览器直接体验同一套任务控制台（仅监听 `127.0.0.1:18910`）：
> `npm run dsh:ui`

---

## 二、模型可用的 10 个工具

先选域和操作，再按需展开 Schema。工具内置覆盖 12 域的 205 项操作，宿主配置的本地扩展另行列出。

| 工具名 | 并发安全 | 作用 |
| --- | :---: | --- |
| `xhy_domains` | ✅ | 列出业务域与 `@xhy/framework` 就绪状态 |
| `xhy_ops` | ✅ | 第 1 级：按域、读/写、分组或关键词筛选操作摘要 |
| `xhy_op_schema` | ✅ | 第 2 级：展开单操作的输入/输出 JSON Schema 与限额 |
| `xhy_sessions` | ✅ | 只读查看本机 DPAPI 会话元数据与超管/SSL 凭据存在性（绝不输出令牌） |
| `xhy_task_submit` | ❌ | 向框架提交任务。实际写入须显式设置 `submit: true`，并在当前对话取得宿主一次性授权 |
| `xhy_task_status` | 视动作 | 查询 `status`、协作取消 `cancel`、或只读核验恢复 `reconcile`（绝不重发写入） |
| `xhy_api_search` | ✅ | 离线搜索 1,897 条前端接口记录，查看证据状态和对应域操作 |
| `xhy_verified_read` | ✅ | 以普通协会身份执行已纳入试点的精确只读契约 |
| `xhy_task_batch_read` | ✅ | 为同一身份和目标异步提交同一只读操作，返回批次 ID |
| `xhy_batch_status` | 视动作 | 分页查询子任务、取消整批及查看取消回执 |

`xhy_domains.framework.distReady` 表示 CLI 文件可读。`executionReady` 汇总系统 Node、运行依赖、JobHost 和框架文件的核验。缺件和错配见 `issues`。发票标记默认提交只读逐单预检，需要框架就绪和普通协会会话。实际标记同时要求 `submit: true` 和 `input.args.dryRun: false`。含无需开票订单的批次还需用户在当前对话的 Harness 授权卡片核对并选择「允许一次」。详情见 [发票域使用说明](../plugins/invoice/README.md)。

开票授权由宿主保存到插件数据目录，有效期 5 分钟，和原提交、协会身份、已核对的目标及参数绑定。对话与 HTTP 提交都使用同一预检和派发保护。开票任务的写入受理与业务核验各有回执。通过原任务 ID 执行 `reconcile` 时，`invoiceReadback` 展示只读核验结果，`recovery.sentRequests` 记录复核期间的写请求数。已登记通用回查的操作使用同样的读取方式，结果显示在 `writeReadback`。

所有 `externalWrite` 操作共用同一道宿主授权闸门。工具入口在 `submit: true` 时向当前对话请求一次性授权；授权卡片列出协会/分支/管理员、域与操作、模块版本和输入摘要。宿主随后写入 `dataDir/approvals/` 授权记录，绑定提交 ID、任务输入摘要、身份摘要、模块与操作摘要、规范化参数摘要和目标摘要。框架在 `task prepare` 阶段按冻结的模块包和输入重新计算并核对每个字段，broker 在本任务第一次写入派发前再次核对并一次性消费。拒绝、取消、授权服务不可用或绑定不匹配都不会派发写入。授权不进入模型输出，模型无法自签。HTTP 任务控制台没有人类审批通道，因此真实写入会返回 `XHY_APPROVAL_REQUIRED`；写任务须从对话工具入口提交。

这道闸门不改变框架本地 CLI 的既有运维入口，也不替代各业务 worker 自己的写后回读。宿主可选择把已核验写操作登记到 `contracts/write-bindings.json`：框架在提交时冻结只读回查契约（写与读端点摘要、目标 ID、断言值和分页规则），在首次派发前核对实际写请求，受理后独立回查同一业务行；写入结果未知时任务保持 `needsReview`，`reconcile` 只按冻结契约回读并记录 `writeReadback`，不会猜测业务状态或重发写入。未登记的操作仍只有传输回执，通用只读恢复尚未覆盖。当前登记的单条活动报名备注（`activity@2.0.2`）同时使用宿主账本对报名 ID 加锁；批量备注不在该范围内。准入复核见 [跨机交接](../docs/未收录能力扩展与逃生舱-交接.md#p3-a-准入复核)。

接口搜索支持关键词、路径前缀、服务、编码、路径类型和契约状态筛选，最多每页 50 条。服务、HTTP 方法、编码和路径共同匹配契约。历史在线证据记录决定 `verified-read` 与 `verified-write`，静态发现用 `static-candidate-only` 表示。返回的 `domainOpRefs` 可以直接用于查操作 Schema。

结果带有 `verifiedReadPilot` 时，可把该对象中的契约 ID、方法和路径用于 `xhy_verified_read`。再通过 `xhy_op_schema` 查看 `verified-read.query` 的参数要求。首批契约和结果产物格式见 [只读试点说明](../plugins/verified-read/README.md)。

只读批次接收 1–100 项 `items`，每项包含 `input` 和可选 `key`。`sharedInput` 可提供共同的目标、身份和参数，单项可以补充 `args`。并发上限为 4，调用最多短等 15 秒。结果可用 `pickFields` 按路径裁剪。导出使用插件数据目录 `batch-exports` 下绝对路径指定的新 JSON 文件。

通过 `xhy_batch_status` 的 `action: "cancel"` 停止继续派发，并按原任务记录向已受理、受理待核对和运行中的子任务请求取消。遇到受理未确认或控制通道暂时不可用时，调度器继续回查原任务并重试取消，确认终止前显示 `cancelling`。宿主重启后可用原批次 ID 查询已派发任务，尚未派发的任务记为 `interrupted`。关键词查询返回的记录需要结合业务明细核对归属。

离线验收可用 [合成文章输入](../test-fixtures/dsh-article-convert.json) 调 `xhy_task_submit`，设置 `domain=article-convert`、`operation=convert`、`waitMs=0`。用回执的任务 ID 调 `xhy_task_status`，等待 `completed`，按对应回执核对 `articles.json` 与正文 HTML 的 SHA-256。

写授权闸门可用 `node --test tests/dsh-write-approval.test.cjs` 离线验收，覆盖拒绝/取消/不可用不派发、绑定字段、HTTP 入口拒绝和只读任务不受影响。框架侧的绑定核对与一次性消费另由 `framework/tests/production-services.test.mjs` 的同名用例覆盖。

已安装域运行前只核对对应 ID 和精确版本。模块仓库按所选系统解释器区分，升级解释器后新任务会安装到对应仓库。已有任务沿用其原仓库与解释器绑定。任务受理未知或已有写入回执时，用原任务 ID 和运行目录查询或核验。框架也支持 `task submission-status --store <仓库> --submission-id <原键> --run-dir <原目录>`。

操作浏览地址支持模块和操作 ID 中的点号。标准域之外，宿主可显式配置已评审的 `local.*` 本地单任务；配置方法见下节。

升级或回退时保留已验收的安装目录和任务数据。让新任务使用所选发布版，已有任务的恢复由原框架摘要对应的安装目录处理。框架的 `--runtime` 仍指定模块工作进程解释器。

### 可信本地扩展单任务

默认 `localExtensions: []`，不扫描或加载开发目录。宿主先按 [框架离线评审流程](../framework/README.md#本地扩展离线评审) 冻结 `local.*` 包，并在指定仓库精确安装和启用同一包。批准来源固定为该仓库根目录的 `trusted-extensions.json`；适配器不生成批准、不安装扩展，也不恢复已停用的扩展。

在 DSH 插件的宿主 `config` 中指定以下对象，路径须为本机绝对路径。示例假定宿主已准备好 `local.echo` 的评审与安装。

```json
{
  "localExtensions": [{
    "id": "local.echo",
    "reviewDir": "D:/Review/echo-snapshot",
    "storeDir": "D:/Host/xhy-store",
    "config": { "prefix": "已核验 " }
  }]
}
```

同一 ID 只能配置一次，最多 32 项。ID、精确版本、模块及端点摘要须与评审快照和当前批准一致。模块全部操作须为 `isolated`、`effect=none|local`、`identityType=none`、空 `resourceScopes`、`retryPolicy=never`，且模块无 `requires`。端点副本只保留为评审资料，不授予平台服务。JobHost 负责进程和资源隔离；可信扩展仍拥有同一 Windows 用户的文件与网络权限。

通过现有 `xhy_domains` → `xhy_ops` → `xhy_op_schema` 发现，随后用 `xhy_task_submit` 提交符合操作 Schema 的 `input`。发现不执行扩展入口；`reviewed` 表示当前评审通过，提交前还会查询精确安装、启用状态与系统解释器。模块 `config`、评审路径和仓库来自宿主配置，任务工具及 HTTP 请求不能指定或覆盖。身份、上传授权及 `xhy_task_batch_read` 均不适用于本地扩展。

工具与 HTTP 共用同一任务存储和 `--extension-review` 提交路径。任务准备冻结私有副本，启动前再次核对当前批准。撤销批准、修改快照或停用安装会阻止新任务；旧任务使用原任务 ID 查询、取消或 `reconcile`，恢复不依赖当前扩展配置或外部评审目录，并核对任务私有副本。解释器变化不会替换原安装，需由宿主重新准备和批准。独立预览服务器的 `createStandaloneServer({ localExtensions })` 使用同一配置结构。

离线验收：`node --test tests/dsh-local-extensions.test.cjs`，覆盖真实 Cordis 宿主、工具、HTTP、Node/Python JobHost 执行、长 ID、批准撤回、端点篡改、预安装/解释器错配以及原任务只读恢复。该验收不代表已在生产 Harness 桌面安装或完成外部独立安全评审。

---

## 三、Web UI 任务控制台（`client.js` + `/api/xhy-admin`）

浏览器半身（[client.js](client.js)）通过 DSH 标准 `window.__ModuleLoader__.load` 加载，挂载到：
- `settings.section`（id：`xhy-admin`，导航名：**协会易工作台**）：
  1. **总览与会话**展示框架就绪状态、操作统计及本机会话；
  2. **域与操作浏览器**：按读/写与关键词筛选，查看完整 Schema 并一键生成任务输入模板；
  3. **提交任务**：内置只读锁（`allowEffects: ["externalRead"]`）；真实写入须先从对话工具入口取得宿主授权，此控制台会以 `XHY_APPROVAL_REQUIRED` 拒绝未授权的写提交；
  4. **任务监控与回执**：经 SSE（`/api/xhy-admin/events`）实时刷新任务状态、醒目展示 `businessWriteAccepted: true`（写后失败防重发警告）与 `acceptedWrites` 回执，支持一键取消与只读 `reconcile`。
  5. **接口搜索**支持查询接口快照和对应域操作。
  6. **只读批次**按批次 ID 查询进度、分页查看子项或请求取消。
- `tool.call.toolview`（`xhy_task_submit`、`xhy_task_status`）：在对话流中直接渲染结构化任务状态与未决回执警告卡片。
