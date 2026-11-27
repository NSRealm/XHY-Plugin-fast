# F5b 文章转换根 CLI 接入

日期：2026-11-14。根入口新增 `article-convert` 薄分组，调用既有 article-convert/cli.cjs；独立模块仍为 **article.wechat-input 1.0.0**，framework 仍为 **0.10.0**，两者字节不变。本批是本地试迁移的入口和分发补充。I20 宿主掉电、整机失效与硬件持久性仍缺证据，F5 正式退出保持未完成。

## 使用

```powershell
node xhy.cjs article-convert help
node xhy.cjs article-convert prepare --input 文章数组.json --sh-id 目标协会ID --category-id 已核对栏目ID --out-dir outputs/新请求
node xhy.cjs article-convert install --framework 精确框架目录 --store outputs/模块仓库 --python C:/明确路径/python.exe
node xhy.cjs article-convert submit --framework 精确框架目录 --store outputs/模块仓库 --request outputs/新请求 --run-dir outputs/新任务 --submission-id 唯一标识
node xhy.cjs article-convert status --framework 精确框架目录 --run-dir outputs/新任务
node xhy.cjs article-convert export --framework 精确框架目录 --run-dir outputs/新任务 --out-dir outputs/新文章输入
```

子命令及参数与 [独立入口说明](../article-convert/README.md) 相同，另有 reconcile/cancel。prepare 只冻结输入；submit 实际启动本地转换，publication=published 只保留意向；所有命令均不登录、不下载媒体、不请求生产服务。每批最多 15 篇、请求 512 KiB，ID 保留字符串。导出使用全新目录，适用本地 NTFS；业务输入与运行目录应放在安装目录之外。

## 公共结果与恢复

统一入口返回既有 CLI v1 JSON 包装，原适配器返回值保存在 data。status=completed 表示这次命令调用完成；提交后的实际任务状态看 runtimeStatus 和 data.state，不能据此认为转换完成。独立 article-convert-cli.cjs 继续直接返回原数据。

| 情况 | 公共 status | runtimeStatus | 退出码 |
|---|---|---|---|
| 提交已接受、任务运行中 | completed | running | 0 |
| 提交接收结果或监护启动未知 | unknown | 原任务状态 | 4 |
| status 查询失败、取消或待复核任务 | needs-attention | failed / cancelled / needsReview | 0，查询成功 |
| status 查询接收结果未知 | unknown | acceptance-unknown | 0，查询成功 |
| reconcile 仍失败、取消、待复核或清理未确认 | needs-attention | 原任务状态 | 1 |
| cancel 已接收取消请求 | completed | cancellation-requested | 0，后续仍须 status 核对 |
| cancel 查到已取消且清理确认 | needs-attention | cancelled | 0 |
| export 完成 | completed | exported | 0 |
| 分发完整性或精确版本错误 | blocked | null | 5 |

effect=none、writeOutcome=not-applicable 表示没有业务写请求；steps 不伪造旧业务收据。本地文件创建和任务取消仍按各命令实际执行。输入、文件或任务归属错误返回非零退出码；失败消息沿用公共脱敏规则，详细任务状态通过 status 查询。

根入口不把框架任务交给旧 run/operation 恢复器。任务保留原 frameworkDigest、安装版本、私有模块包和 journal；reconcile 不启动 worker。新旧文章入口可以查询同一原任务，重复 submissionId 返回原任务，输出经过相同的产物摘要与清理状态检查。原会员、相册、文章上传及官网流程不切换。

## 分发与证据

完整工具分发清单包含根入口、适配层、模块和说明，框架仍需显式指定独立安装目录。使用原分发器离线构建，校验摘要并安装到仓库外的新目录，再从其他工作目录运行实际 CLI。不得把项目内已有 node_modules 当作包外安装的依赖来源。

```powershell
node scripts/check-article-cli.cjs --baseline outputs/framework-f4f-20261108/release-evidence.json --module-evidence outputs/framework-f5a-20261113/module-v3/module-evidence.json --out outputs/新的根入口验证
```

该工具验证当前模块与上批证据字节一致，构建并幂等安装完整分发，分别运行源码与安装版的四项原生任务用例：新旧入口互通及旧脚本产物对照、真实取消、失败与产物损坏、错误框架拒绝。另在自建安装目录分别篡改和移除分组结果适配文件，验证入口在执行前返回结构化 VERSION_MISMATCH，再恢复原字节。安装校验出错后直接返回公共错误，不再加载可能缺失或变化的分组适配文件。测试数据均为合成输入。

公共包装测试覆盖部分输入接受、冻结字节、参数拒绝、未知状态、清理未确认与退出码；旧 CLI 基线只增加根 help 的一行入口提示，其余历史行为保持原样。前两次完整分发暴露随包测试需要的 packaging/skill-files.json 和 test-fixtures/runtime-files.json 未列入分发清单，已补齐并检查其余直接依赖；失败记录保留。native-v3 通过后补入分组适配文件缺失时的公共错误保障，最终代码以 native-v4 重跑。最终证据保存在 `outputs/framework-f5b-20261114/verification-summary.json`；原模块及框架回归仅在对应文件与日志重新核对后复用。

本批完成根 CLI 分组与完整分发安装验证后，F5 仍须结合 I20 剩余条件做正式退出审查。未接入生产身份、外部写服务或批量业务迁移。
