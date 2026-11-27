# F1b 安装登记与版本管理

日期：2026-11-05。框架包版本：**0.2.0**。本批交付本地模块仓库、不可变安装记录、Profile 引用、停用与卸载保护。F1b 的完整协议及 Python SDK 仍未完成；F2 业务进程隔离、F3 持久化任务和 F4 工作流尚未实现。实际命令与可运行示例见 [framework 使用说明](../framework/README.md)。

> 本文保留 0.2.0 的版本与验收范围；后续协议及 Python SDK 见 [0.3.0 跨语言记录](插件化基础框架F1b跨语言协议与SDK.md)。

## 1. 上游同步

按用户指定同步下列发布制品，并锁定关联基础依赖：

| npm 包 | 原版本 | 当前版本 |
|---|---|---|
| `@deepseek-ai/cordis` | 4.0.6-alpha.2 | **4.1.0** |
| `@deepseek-ai/cordis-plugin-loader` | 1.0.7-alpha.2 | **1.1.0** |
| `@deepseek-ai/cordis-plugin-include` | 1.0.11-alpha.2 | **1.1.0** |
| `@deepseek-ai/cosmokit` | 见首批锁文件 | **1.9.0** |
| `@deepseek-ai/schemastery` | 见首批锁文件 | **3.19.0** |

发布源码基线为 [60d811de43a819eb4317966845c9fc677c41b50d](https://github.com/deepseek-ai/deepseek-harness/commit/60d811de43a819eb4317966845c9fc677c41b50d)。已核对 npm 发布包和对应上游清单；使用发布制品，没有打补丁或复制整个 Harness 产品。设计研究引用的旧提交保留为历史来源，不冒充对新提交所有子系统的复核。

精确环境仍是 Node **26.13.0** / npm **11.20.0** / Windows x64。`framework/package-lock.json` SHA-256 为 `93c3a1ebf5a102fcb2069d06a9218d0dee6566185754750b119baaa791ff859d`，`framework/upstream.lock.json` 已同步。锁中 38 项依赖，本机安装 19 项；其余为其他平台可选 TypeScript 编译器。升级后原 42 项框架测试通过，再增加本批测试。

## 2. 职责与交付

| 代码位置 | 责任 |
|---|---|
| `packages/registry/storage.ts` | 目录边界、元数据原子替换、本机互斥锁及中断锁证据 |
| `packages/registry/runtime.ts` | 显式可信解释器探测、版本范围及可执行文件摘要固定 |
| `packages/registry/store.ts` | 安装、精确版本解析、停用、引用登记及受保护卸载 |
| `packages/registry/provider.ts` | 将仓库作为真实 Loader 管理的 `moduleRegistry` 平台服务提供 |
| `contracts/installation.schema.json` | 包文件与解释器的安装身份 |
| `contracts/registry-state.schema.json` | 已提交目录、版本状态及引用索引 |
| `contracts/registry-reference.schema.json` | 最终组合配置、提供者、包和安装记录摘要 |
| `apps/cli/main.ts` | 通过平台服务暴露仓库管理命令 |

这些是可信宿主组件。模块安装过程不加载业务入口；Registry 不替业务执行、重试或选择协会身份。源码清单新增的文件均纳入框架域与源码 ZIP；旧业务自包含分发仅附使用说明和阶段文档，不携带新框架运行时。

## 3. 数据与状态规则

仓库路径由调用方明确提供，初始化拒绝已存在目标。安装采用已准备好依赖的包，模式为 `prepacked`；不会执行 npm/pip 安装或业务生命周期脚本。包内容摘要不依赖来源目录，安装记录则包含固定解释器的绝对路径、版本及 SHA-256。同一模块 ID/版本只有一种安装身份，即使卸载也保留版本墓碑；不同内容或解释器必须发布新版本。

安装先检查来源，再复制到 `.staging`、逐文件核对、再次核对完整包及解释器，最后移动完整包并原子替换目录索引。只有目录索引提交后，模块才可被选择。崩溃留下的未登记完整包可在显式重试时核对复用，半成品不会变成可用版本。文件及元数据写入执行 fsync，但没有声称已验收突然断电或网络文件系统的事务保证。

`profile pin` 与卸载共用互斥锁，冻结最终计划和 `recordDigest` 列表。`ownerId` 不能改绑到另一计划，释放后也不能复用。新版本安装不会修改旧引用；停用阻止新组合选择，旧引用仍能定位停用版本。解释器或包内容变化会导致解析失败，不自动回退到其他版本。

所有活动 `task`/`pending` 引用都会阻止卸载。损坏的引用也保留保护，损坏共享目录直接报错。`task` 引用只可凭精确摘要释放，释放仅代表本地保留声明，不证明任务完成或取消；`pending` 没有手工释放入口，后续接 F3 核验协议。当前引用库不是生产任务日志。

卸载先提交不可见状态，再将版本目录移入 `.trash`，不物理删除；移动失败时保留文件并报告。当前没有 GC、自动回收临时目录或跨机器仓库管理。`store status/recover-lock` 只允许凭精确 token 回收同主机已确认退出进程的锁，保留 `.abandoned-lock-<token>` 证据；存活/未知进程、缺失所有者记录不按时间强制解锁。

## 4. 使用与身份

命令从 `node framework/dist/apps/cli/main.js help` 查看。只读入口为 `module inspect/list/resolve`、`profile explain`、`reference show`、`store status`；部分解析会短暂取得本地锁。修改入口为 `store init/recover-lock`、`module install/enable/disable/remove`、`profile pin`、`reference release`，均直接修改显式指定的本地仓库，不使用 `--submit`。

所有入口无需 appKey、协会登录或超管身份；本批不调用生产接口。`module resolve/enable/disable/remove` 需要 ID、精确版本、安装记录摘要；不能用包摘要替代。Python 安装必须指定可信 `--runtime`，当前只检测解释器，不提供 Python 协议执行能力。安装清单和运行时限额不能当成 OS 约束已生效。

## 5. 验证与证据

本轮使用合成包、临时目录和测试自行创建的进程。框架源目录 **61 项通过**，包含原 42 项、17 项仓库测试及 2 项 CLI 流程测试。新增验证覆盖安装不导入业务、内容及解释器漂移、版本并存、旧引用保留、pending 禁止释放、损坏元数据、Windows junction、并发安装、实际安装进程在目录提交前后退出、存活锁拒绝回收以及 Loader 服务卸载/重挂。

独立包验证、根项目回归和最终源码清单核验结果见本轮 `outputs/framework-f1b-20261105/verification-summary.json`；各步完整日志和包外测试目录保留供回查。该文件只在本轮验证完成后写入，不以旧日志替代当前验收。框架独立包的检查脚本直接使用打包入口完成安装、引用、停用、引用阻止卸载、释放和隔离保留文件，再在包外重建并执行全套框架测试。

本批补充 I17/C09 的安装与版本保留层验证，没有将完整场景判为通过：尚无真实业务任务 journal、运行中的 worker 及身份下发。安装进程退出试验只证明注册过程的可见性与锁恢复，不能替代 I01—I06 等业务 crash/进程树故障验收。根项目测试只证明兼容回归，不扩张线上验证范围。

## 6. 后续工作

1. 补齐 F1b 服务请求、产物消息及错误协议；Node/Python 共享正反例契约向量。
2. F2 实现每任务 supervisor、每调用 worker 与 Windows Job 资源所有权，验证异常退出、卡死及后代进程清理。
3. F3 将版本引用接入持久化任务和效果核验，只有核验后的状态迁移才能解除 pending 保留。
4. F4/F5 再接工作流和首个真实业务模块；当前文章等业务继续使用原命令。
