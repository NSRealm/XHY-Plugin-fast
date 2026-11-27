# F5c 文章 Skill 交付与原任务恢复验收

日期：2026-11-15。文章 Skill 增加离线转换指引，使用既有 `xhy article-convert` 分组；本批不改变框架 0.10.0、article.wechat-input 1.0.0 或两层 CLI 的执行代码。源码、完整工具安装和导出的 Skill 通过同一适配器执行本地转换。

## 入口与范围

[文章 Skill](../skills/association-article/SKILL.md) 按请求区分本地转换与后台迁移。只有本地转换时读取 [转换与恢复指引](../skills/association-article/references/local-conversion.md)，无需登录；后台迁移仍使用原 article inspect/preview/apply/verify 流程和已有授权，不自动衔接外部写入。

```powershell
node skills/association-article/scripts/tool.cjs where
node skills/association-article/scripts/tool.cjs xhy article-convert help
```

独立 Skill 包保留自己的 runtime；目录改名、从其他工作目录启动均通过本身的脚本定位。framework 是另行显式指定并保留的精确安装，未嵌入 Skill；Python 解释器也须保持任务原绑定。没有修改本机已安装 Skill、生产会话或业务数据。

## 新增验证

| 场景 | 验证范围 |
|---|---|
| Skill 实际转换 | 仓库入口与改名后的独立导出包分别执行 where、prepare、install、submit、status、reconcile、export；原正文、长 ID 和部分抓取标记保留 |
| 原版本停用及合成升级 | 原任务完成后停用 1.0.0，另安装仅供测试的 1.0.1；新提交不自动换版本，原任务仍按固定计划核验与导出，卸载旧版本被引用保护拒绝 |
| 监护进程硬退出 | 测试副本提交首份真实产物后暂停，只终止核对 PID 和创建标识的该任务监护进程；Windows 清理回执确认进程数为 0，原任务核验为失败、不导出半份结果，也不重启 worker |
| 并行调用隔离 | 故障发生时另外两个调用仍运行，之后各自完成并交付验证过的正文与清单 |
| 导出包完整性 | 修改自建导出 runtime 的文件，Skill 启动器在执行前拒绝，恢复原字节后重新核对完整分发摘要 |

暂停和 1.0.1 都只存在于可丢弃测试副本，未发布新业务模块版本。监护进程中断不等于整机掉电。

停用行为有一个已核实的限制：submit 在 submissionId 去重之前检查当前依赖，因此停用后用同一 ID 再次 submit 也会返回 dependencyUnavailable。应通过原 run-dir 的 status/reconcile 查询，不能把重新提交当成查询。测试保留这项实际行为，没有放宽框架依赖规则。

## 一次性复核命令

```powershell
node scripts/check-article-skill.cjs --baseline outputs/framework-f4f-20261108/release-evidence.json --module-evidence outputs/framework-f5a-20261113/module-v3/module-evidence.json --supplement outputs/framework-matrix-host-20261116/cross-stage/runtime-evidence.json --volume outputs/framework-i20-20261113/volume-v6/volume-evidence.json --host outputs/framework-host-powerloss-20261116-01/verification-summary-v2.json --out outputs/新的Skill验证 --require-complete
```

该命令在新目录离线构建完整工具分发、幂等安装并运行根 CLI 验证，然后导出 Skill，分别运行源码和包外三项场景；它会启动及中断自建合成任务。已有输出不覆盖。产出 skill-evidence.json、根 CLI 证据、日志与独立 Skill ZIP。

报告分开记录 localDeliveryPassed 和 formalF5Complete。前者仅表示首个本地模块、统一 CLI、独立 Skill 和本批版本/恢复验证通过；后者还要求原阶段矩阵 fullGatePassed。默认验证成功退出 0；加 --require-complete 时，局部交付通过但完整门槛未通过退出 2，验证错误或用例失败退出 1。

2026-11-16 按原条款收口：用户明确排除额外硬件故障认证。I20 原条件均有证据，当前正式矩阵 fullGatePassed=true。首个本地文章模块的独立包、薄适配入口、旧入口兼容、版本保留和中断恢复均按原 F5 条款核验。严格模式同时要求 localDeliveryPassed 和矩阵通过，成功时 formalF5Complete=true、releaseStatus=local-module-accepted、退出码 0。当前报告为 outputs/framework-original-acceptance-20261116/skill/skill-evidence.json。该结论范围为首个本地模块，后续业务迁移按新任务推进。

最终汇总为 `outputs/framework-f5c-20261115/verification-summary.json`，真实验证目录为 `verification-v1/`。原模块 10/10、框架 239/239、跨阶段 8/8 与整卷故障证据在文件和日志摘要重新匹配后复用；本批实际重跑根 CLI、完整工具分发及 Skill 恢复用例。
