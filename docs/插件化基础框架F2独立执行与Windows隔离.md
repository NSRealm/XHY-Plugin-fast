# F2 本地独立执行与 Windows 隔离

日期：2026-11-06。框架版本：**0.4.0**。本批交付已安装 Node/Python 模块的统一本地执行入口、每任务独立监护、可信引导和 Windows Job 进程提供者。仅支持 `effect=none/local`、`identityType=none`、无服务依赖和资源作用域的操作。没有登录、生产请求、现有业务迁移或旧任务重绑。

这是 **F2 的本地执行范围**；完整 I/C 矩阵仍有跨阶段条件，不能把本批通过写成 F1—F4 全部通过。F3 的持久日志、外部效果收据、恢复以及 F4 工作流尚未实现。

## 1. 实现落点

| 文件/目录 | 责任 |
|---|---|
| `framework/packages/supervisor/tasks.ts` | 校验 Profile、输入、操作范围及工具链；固定引用、复制精确模块包、建立新任务目录；提交、查询、取消 |
| `framework/apps/supervisor/main.ts`、`packages/supervisor/provider.ts` | 每任务独立 Node 监护，经真实 Cordis/Loader 加载平台服务；业务入口不进入宿主 Loader |
| `framework/packages/supervisor/run.ts` | 握手、输入输出 schema、协议预算、进度、局部产物快照与终态判定 |
| `framework/packages/supervisor/bootstrap-node.ts`、`bootstrap-python.py` | 固定解释器与包核对、握手后导入业务操作；共享 SDK 和受限环境 |
| `framework/packages/windows-process/JobHost.cs` | Windows 原生 Job、创建时归属、进程数/内存/CPU 限制、截止时间、父进程存活监督、进程树清理证据 |
| `framework/packages/windows-process/index.ts` | 原生制品摘要、当前用户任务目录 ACL、受控环境和有限 stdio 转接 |
| `framework/tests/execution.test.mjs`、`examples/execution/` | 实际 Windows 故障、并发、取消、进程树及打包入口验收 |

`task submit/status/cancel` 是现有独立框架 CLI 的实际命令，具体参数见 [framework README](../framework/README.md)。根 `xhy.cjs` 尚未接入新的任务执行器。

## 2. 进程所有权

守护进程持有不可继承的匿名 Job 句柄。通过 `PROC_THREAD_ATTRIBUTE_JOB_LIST` 在 `CreateProcess` 内完成 Job 归属，主线程保持 suspended；归属核对通过后才恢复执行。继承白名单仅包含三条标准流，不包含 Job 或监护进程句柄。未启用 breakaway；缺少所需 API、配额或归属能力时返回 `isolationUnavailable`，不降级为普通进程后重跑。

Job 启用 `KILL_ON_JOB_CLOSE`、整棵进程树的提交内存上限、active-process 上限，以及固定 50% CPU hard cap；设置后回查参数。CPU 值是 Job 配置，不是吞吐承诺，父 Job 仍可能施加更紧限制。[Windows Job 说明](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects)、[创建属性](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-updateprocthreadattribute)、[CPU 控制](https://learn.microsoft.com/en-us/windows/win32/api/winnt/ns-winnt-jobobject_cpu_rate_control_information)。

守护进程以 detached 方式脱离 Node/libuv 的父进程 Job，使用监护进程句柄和控制管道观察所有者退出；监护硬退出时仍可终止 Job 并落下 `job-exit.json`。守护本身硬退出时，OS 关闭最后一个 Job 句柄并清理后代；测试另外检查实际 PID 消失，但任务报告保留 `cleanupStatus=unknown`，不伪造已丢失的原生确认。

正常结果后同样终止该调用的残留后代；`QueryInformationJobObject` 回查 activeProcesses=0 才报告清理 verified。测试包括普通子进程、孙进程和 detached 子进程。仅处理所拥有的 Job，不按进程名清理。

同安装包、同本地仓库、同 Windows 会话的并发额度由命名 mutex 槽约束，监护/守护退出不会留下不可恢复的 semaphore 计数。当前不提供跨 Windows 会话的全机总任务额度。

## 3. 协议、任务与产物边界

- 任务目录新建后限制为当前 Windows 用户访问；取消使用随机命名管道和一次性任务令牌。工作进程环境只保留明确的系统项，TEMP/HOME/用户目录指向私有工作目录，不继承凭证、NODE_OPTIONS、NODE_PATH 或 PYTHONPATH。
- 任务接受后 CLI 退出不取消监护进程；可用原运行目录独立查询。监护身份包含 PID 和进程创建时间，避免 PID 回收误判；查询在观察到退出后重读最终快照，避免完成竞态。
- 无自动重试、resume 或未知任务重建。同目录拒绝再次提交；接受超时保留 unknown 和原计划。版本引用不自动释放；F3 尚未建立跨任务 pending 与持久恢复协议。
- 模块入口按操作 ID 导出函数：Node `async operation(input, config, context)`；Python `operation(input, config, context)`。context 提供 progress/artifact；Node 另有 AbortSignal。Python 在协议接收点观察取消，卡死由 Job 截止时间/强制取消处理。
- `invoke` 增加可选 object `config`，来自已编译 Profile，经 schema 检查；旧消息兼容。只协商 artifacts，不授予外部请求服务。
- 单帧 1 MiB，整次 stdout 8 MiB、stderr 64 KiB、消息 2,048 条；产物最多 16 个，每个 1 MiB、总计 8 MiB。错误、退出码、输出 schema 和清理结果分别判断；退出码 0 不能单独使任务成功。
- 产物只接受工作目录内普通文件，核对路径、字节数、SHA-256，复制到任务快照后再确认。最终再次核对副本。当前 `artifact.committed` 是 F2 本地快照确认，**不是 F3 journal 提交**；没有断电/磁盘故障的原子发布保证，也没有工作流下游交付。
- 状态、计划及报告是本地快照。崩溃后可观察，但没有重放、重建投影或重新发送业务请求的实现。

这里隔离的是受信任本地模块的进程故障和资源使用；不是防御恶意同用户代码的安全沙箱，不限制模块自行访问文件或网络。生产身份服务和外部写入尚未接入。

## 4. 测试与证据

当前最终验证统一写入 `outputs/framework-f2-20261106/verification-summary.json`，以该报告及对应日志为准。源码、包外独立安装、根项目回归分别记账；不把生产历史记录算作本轮验证。开发中发现并修复了状态查询完成竞态、守护进程受 libuv 父 Job 连带退出、detached .NET 控制台编码异常及 Job 内存通知分类问题。

最终结果：框架源码 **150/150**、仓库外独立包 **150/150**、根项目限并发完整回归 **578/578**，均无失败或跳过。独立包在重新构建测试前已通过真实 CLI 的 Node/Python 任务；两种语言产物 SHA-256 一致，Job activeProcesses=0。包外重建后原生 exe 摘要保持不变。独立包为 `outputs/framework-f2-20261106/package/xhy-framework-0.4.0.tgz`；源码 ZIP、日志、文件摘要与验证边界在同一证据目录留档。

| 条件 | 本批范围 |
|---|---|
| I01/I02/I04/I08 | A 的异常、非零退出、原生 abort、卡死、非法/超长帧、stderr 超量、错误输出/产物；并发 B（同模块）和 C（Python 另一任务）的输出、进度、产物摘要和清理结果均检查 |
| I03 | 64 MiB Python Job 内存限制，测试分配总量封顶 128 MiB；进程数 1 的 Node Job 拒绝创建子进程；采集实际 OS 配额通知，独立调用仍完成 |
| I05 | worker 原生 abort 后，子/孙及 detached 后代消失，额外已有合成进程存活；未启动真实浏览器进行此项测试 |
| I12 | 杀死精确测试监护进程或原生守护进程；后代清理，B/C 完成；守护被杀时确认缺失明确为 unknown |
| I13 | 实际 CLI 接受后退出，独立监护完成任务，另一次 CLI 查询结果；不等于持久任务恢复验收 |
| C03/C06/C10/C13 | 同一真实平台服务/引导/协议及 Job 入口，包外 Node/Python 同产物、并发配额回收、协作/强制取消；多节点工作流和身份服务尚待后续 |
| I06/I09—I11/I14/I20、C11/C12 | F3 完整持久化故障条件尚未验收，本批本地文件快照不能替代 |

Windows Job 的限制通知不是所有情况下都保证送达。报告记录实际收到的事件；没有通知时不推断资源错误，更不以缺少通知推断限制无效。[通知语义](https://learn.microsoft.com/en-us/windows/win32/api/winnt/ns-winnt-jobobject_associate_completion_port)。

## 5. 工具链与分发

仍为 Node 26.13.0 / Windows x64、Python 3.14.7 标准库；Cordis 4.1.0、Loader/Include 1.1.0 未升级。原生适配器用本机 .NET Framework 编译器，文件版本 14.8.10001.0，精确摘要见 `native.lock.json`。没有新增 npm/Python 依赖或全局安装。

`build` 核对编译器锁，生成 exe 与源码/编译器/构建脚本/二进制摘要记录。已有制品摘要一致且输入未变时保留相同 native bytes；输入变更则重新构建并重新登记，不承诺老编译器从零构建的逐字节可复现性。`package-check` 在重建前通过打包的真实 CLI 执行 Node/Python 本地任务，再在包外复跑完整测试，并核对复跑未替换已验证的 native 制品。

源码分发包含 C# 源码、原生锁和测试，不包含 dist。框架独立 `.tgz` 包含原生 exe；原业务自包含包继续只附框架说明，不迁入新执行器。模块/框架仍按精确摘要使用；不要在执行任务期间重建其框架目录。

后续推进 F3：持久 journal、产物冻结和提交协议、外部写前收据、未知效果核验及资源互斥。F4 再补跨调用工作流、作用域服务和全局调度；F5 才开始真实业务迁移。
