# F1b 跨语言协议与 SDK

日期：2026-11-05。框架包版本：**0.3.0**。本批在 0.2.0 的安装登记与引用保护上，补齐 `xhy-bus/1` 服务、产物、错误和取消契约，提供 Node/Python SDK 及真实 stdio 合成演示。**协议层已实现；通用业务执行、Windows Job 隔离、持久化收据和工作流仍属 F2—F4。** 命令见 [framework 使用说明](../framework/README.md)，前批范围见 [安装登记记录](插件化基础框架F1b安装登记与版本管理.md)。

## 1. 交付与工具链

| 位置 | 本批责任 |
|---|---|
| `framework/contracts/message.schema.json` | 14 种消息、服务句柄、产物引用、错误与效果收据结构 |
| `framework/contracts/protocol-vectors.json` | Node/Python 共用的 17 个编解码向量、46 个会话场景 |
| `framework/packages/protocol/session.ts` | 协商、关联/顺序、请求预算、撤销、产物匹配及未决效果保留 |
| `framework/packages/protocol/json.ts`、`paths.ts` | JSON 完整性、重复键/Unicode 检查、产物相对路径词法边界 |
| `framework/packages/sdk-node/channel.ts`、`client.ts` | 有背压的流适配、异常/关闭处理、异步服务和产物代理、AbortSignal |
| `framework/packages/sdk-python/xhy_bus.py` | 仅使用标准库的编解码、消息校验、会话状态机和顺序代理 |
| `framework/packages/testkit/protocol-demo.ts`、`examples/protocol/` | 固定合成 Node/Python 进程、假服务及临时文件演示 |
| `framework/scripts/python-lock.mjs`、`python.lock.json` | 精确 Python 解释器与隔离启动参数核对 |

上游仍固定 Cordis Core **4.1.0**、Loader/Include **1.1.0**、Cosmokit **1.9.0**、Schemastery **3.19.0**，没有新增 npm 依赖。框架版本变更后的 npm lock SHA-256 为 `6765f3b0bf8857d961663577c3153a1bb979fe56eca447a201996aad1af1ebb6`，已更新 `upstream.lock.json`。

验证环境是 Node **26.13.0** / npm **11.20.0** / Windows x64，另使用本机现有 **CPython 3.14.7 64 位**。未升级或向全局 Python 安装任何包。Python 以 `-I -S -B` 启动，SDK 不依赖 site-packages、PYTHONPATH 或源码根目录导入；解释器 SHA-256 为 `4942b86a6597e5aee0128daa00050ed79bc21f6e709a78eb19cbfeb0c2f39ac9`。锁文件没有开发机绝对路径，解释器本身不打入框架包。

## 2. 协议约束

协议标识为 `xhy-bus/1`；消息携带 `runId/invocationId/attemptId/sequence/type/payload`。两端序号各从 1 开始，错误方向、旧 attempt、外来运行、重复或缺失序号均在派发前拒绝。拒绝不推进会话状态；流收到坏帧则关闭本通道，不再派发后续帧。

| 消息 | 方向与用途 |
|---|---|
| `hello` / `ready` | worker 声明固定包/运行时及能力，host 确认协商结果 |
| `invoke` / `result` | host 下发本次输入及服务句柄；worker 返回候选结果 |
| `progress` | worker 报告有界整数进度 |
| `error` | 任一端报告稳定错误并结束通道，可覆盖 hello 前失败 |
| `cancel` / `cancelled` | host 请求协作取消，worker 确认本地取消 |
| `service.request` / `service.response` | 仅对本次授予的服务句柄请求及关联应答 |
| `service.revoked` | host 撤销句柄，阻止后续请求，保留在途应答通路 |
| `artifact.propose` / `artifact.committed` / `artifact.rejected` | worker 提议暂存文件，host 返回确认引用或明确拒绝 |

`services/1`、`artifacts/1`、`effects/1` 显式协商；未知可选能力可以不选，必要能力缺失或 ready 选了未提供能力则失败。只有确认 ready 后才能 invoke。旧原型的空能力握手仍可做基础 echo，但不能使用新增消息。

同一 attempt 的服务/产物请求共用 ID 空间；ID 即使已应答也不可复用。上限为 16 个在途、1,024 个累计请求。写服务必须带唯一 `effectId`，非写服务禁止该字段；新请求只在 running 接受，取消后不再接受新请求。权限来自可信宿主授予的句柄，消息不携带可自行改绑的协会身份。真实 ServiceBroker 的身份和资源范围核对仍需 F4 接入。

写请求一经登记先保留 `unknown`，只有 host 的匹配收据可更新结果。收据的 `outcome` 与 `verification` 分开，accepted + failed 不会被改为未发送；unknown/not_sent 不能声称 passed。收据不带 retryable 授权，not_sent 也不能在本会话重用 effectId。取消、错误、断连和候选结果都不清除已保存的效果状态。这仅是会话内规则，尚未替代 F3 的跨任务 pending 和持久核验。

产物提议含相对路径、SHA-256、字节数和媒体类型；拒绝越界、绝对路径、反斜杠、NTFS 附加流、Windows 保留名称及尾点/空格。确认内容必须与提议一致，`result.artifacts` 只能引用本 attempt 已确认的引用。未应答请求阻止 result；error/cancelled 可以终止并保留未决状态。F3 仍须检查真实路径、冻结字节、提交 journal；协议里的 committed/receiptDigest 不能单独作为持久化证据。

单帧包括换行最多 1 MiB，无换行累积同样受限；JSON 最多 64 层、100,000 个值。拒绝重复键、非有限数、不安全整数、不完整 Unicode 和非 JSON 对象。长 ID 保持字符串。错误使用稳定 code、阶段和最长 256 字符的公开摘要；未知异常转为通用错误，不复制 stack 或异常正文。公开 FrameworkError 摘要由调用方负责，不能放入凭证。

## 3. SDK 与演示入口

Node `WorkerClient` 提供 `start/service/artifact/progress/result/cancelled/error/close`，通过 `signal` 观察取消。服务/产物请求没有自动重试；传输背压尚未释放时拒绝新的同时发送，调用方顺序 await 即可。挂起发送在流关闭时拒绝；流由调用方拥有，在途写入的错误守卫保留至回调或流关闭，再清理监听器。

Python 提供同等消息能力的 `ProtocolSession/Channel/WorkerClient`，服务和产物代理顺序执行，在协议接收点观察取消。它不能中断 CPU 密集或永久阻塞的业务代码；该职责归 F2 的进程监护。Python 校验器只支持随包 wire schema 所用的有限关键字，遇到新增不支持关键字立即失败，未冒充通用业务 JSON Schema 实现。宿主已有 `validateOperation`/Ajv 校验接口，通用业务执行层尚未把它与 worker 调度串联。

```powershell
npm.cmd --prefix framework run python:check
npm.cmd --prefix framework run build
node framework/dist/apps/cli/main.js protocol demo --python 'C:\Python314\python.exe'
npm.cmd --prefix framework test
```

Python 路径使用本机实际且与锁记录一致的可信解释器。测试默认探测 `python`，可用 `XHY_PYTHON` 显式指定；工具链缺失或不一致会失败，不跳过。

演示用两种语言的固定夹具依次执行 hello/ready、纯本地字符串转换服务、UTF-8 文件提议、合成确认和候选结果；保留长 ID，比较最终输出及文件摘要。host 实际读取并核对临时文件，但未实现持久 ArtifactStore；退出后清理演示临时文件。模式为无业务身份、无 appKey、无 submit、无网络。它不接受任意插件入口，不调用现有文章/会员工具，也不为生产任务生成持久引用。

## 4. 验证范围

源码框架 **132 项测试通过**，包含此前的静态目录、Loader、版本仓库测试，以及本批共享向量、请求预算、Python SDK 自检、真实进程和 CLI 验证。共享场景在 Node/Python 上分别执行，并逐项比较双方状态；检查布尔值不能充当整数、重复键、非法 UTF-8/Unicode、错误 schema 关键字、流短写、写失败不重放、无 end 的输入关闭和背压期间关闭。

实际进程覆盖两种语言各自的正常路径、协作取消、假服务响应未知、公开异常转换、坏帧和旧 attempt。另并行运行坏 Node 通道与正常 Python 夹具，后者仍交付结果。Node/Python 的正常文件摘要一致，未知与取消场景中假服务请求次数均为 1。这里的未知是假服务返回的测试状态，不是生产写入回查证据。

独立包检查从仓库外新目录离线 npm ci，运行打包后的组合、跨语言 CLI 和版本仓库流程，再重建并执行全套框架测试。完整结果、摘要、根项目回归和源码包核验统一保存在 `outputs/framework-protocol-20261105/verification-summary.json`；该报告在验证结束后写入，各步骤日志保留。

根项目首次回归为 578 项、576 通过、2 失败，其中一个轮播子测试及其父测试计为失败。合成页面原先在加载 650 ms 后切换，首帧取证较慢时看不到变化。已仅调整 `tests/site-carousel.test.cjs` 的时间边界：主动延迟导航后取证 800 ms，保留真实 DOM/截图采样，在首帧截图完成后启动并等待合成定时切换；原业务身份与变化断言不变。生产审核器和轮播实现未改动。专项与修正后的完整回归分别保留到 `carousel-timing-test.log`、`project-tests-final.log`，首次失败日志不覆盖。

| 验收项 | 本批证据与限制 |
|---|---|
| C09 | 包/解释器握手、旧 attempt 及消息顺序验证；未验证真实业务身份下发和旧任务 journal |
| C10/C13 | Node/Python 共用契约、隔离标准库、实际 stdio 和包外入口；无新 OS 隔离声明 |
| I04/I11 | 坏帧、字节/请求预算、旧 attempt；stderr 只有合成演示预算，业务执行层限额尚未落实 |
| I06 | 合成文件字节核对及协议引用匹配；尚无持久 ArtifactStore 和半文件 crash 提交验收 |
| I09/I10/I14 | 传输层未知状态及取消不抹除；没有持久发送许可/写前收据，不标完整场景通过 |

## 5. 下一阶段

下一步进入 F2：实现每任务 supervisor、每调用 worker、可信引导和实际 Node/Python 模块调用，补齐 Windows Job 的内存/进程数限制、后代归属和异常退出/卡死清理。合成演示目前只负责自己创建的直接进程，其固定夹具不创建后代，不能代替这一验收。

F3 再将产物、效果收据和注册引用连入持久化日志与核验；现有 pending 引用仍不允许手工释放。之后才接 F4 工作流和 F5 真实业务迁移。没有新增生产请求、修改已有任务绑定或切换现有业务入口。
