# P4 CLI / Skill 分发

> 历史验收记录。原 outputs/p4-release 目录目前缺失，不能据此复核历史包；本轮新产物与摘要见 [P4 发布复核](P4发布复核.md)，总体状态见 [实现进度](实现进度.md)。

日期：2026-10-21。首版范围：统一CLI v1、三个首期Skills和Windows本地自包含分发。原有declare、offer-import、cert-image-update继续独立维护，未并入本包。

## P4-01：统一 CLI

`xhy.cjs` 补齐 `evidence show` 与 `version`，并固定标准输出为schemaVersion=1 JSON。成功/失败均输出一个JSON对象；详细业务数据保留在本地报告。`contracts/cli-result.schema.json` 定义信封，具体命令结果在data中。

状态与结果分开：status表示执行状态，runtimeStatus保留原任务状态；writeOutcome为not-applicable/not-sent/unknown/partial/accepted；verification表示是否回查通过。多步骤提供stepId、contractId、sent、writeOutcome、verification及聚合数量，不能把HTTP返回成功当全部业务完成。

退出码0/1/3/4/5分别为成功、一般失败、认证过期、待回查未知、契约或版本不符。已有unknown优先反映待回查；`run status`成功查询unknown返回0。无submit的apply/resume只显示本地状态。

库导出main仍保留原返回结构。P0基线的45组旧命令输出保持不变，仅3组xhy预发布输出显式更新为v1，差异保存在outputs/p4-release/cli-intentional-change.json。不批量改变旧CLI退出码或报告格式。

## P4-02：三个首期 Skills

| Skill | 职责 | 入口 |
|---|---|---|
| association-session | 普通协会登录/缓存/在线核验；按需凭证导入 | [SKILL.md](../skills/association-session/SKILL.md) |
| association-person | person.list；个人与会员区分、分页及全量 | [SKILL.md](../skills/association-person/SKILL.md) |
| interface-maintenance | 本地源码/HAR提取、契约与证据维护 | [SKILL.md](../skills/interface-maintenance/SKILL.md) |

各Skill通过scripts/tool.cjs where解析安装位置及核心版本。repository模式使用仓库源码；standalone模式核验完整来源清单；单Skill包包含runtime。相同源码生成，不维护第二份业务逻辑。

Skills只含动态目标占位符，不内置真实账号或历史业务ID。已有用户授权持续有效，不为相同操作重复确认；界面限制不等于服务端拒绝。未知接口先取证，未知写入先对账，动态字段按当前协会查询。官方quick_validate通过，并测试了跨工作目录解析和实际本地命令。

## P4-03：构建、安装及任务版本

`distribution/files.json`是明确源码白名单，`distribution/package.json`定义包自身离线测试；包内锁文件和依赖版本来自仓库。构建只接受新目录，排除业务输出、凭证、私钥、备份、链接及开发机绝对路径。通过npm ci安装准确依赖，禁用安装脚本；本次使用完整本地缓存离线构建。

```powershell
node scripts/distribution.cjs build --out outputs/new-release --offline
node scripts/distribution.cjs verify --directory outputs/new-release --digest <返回的contentHash>
node scripts/distribution.cjs install --directory outputs/new-release --digest <相同摘要> --store outputs/versions
node scripts/distribution.cjs resolve --digest <相同摘要> --store outputs/versions
node scripts/distribution.cjs skill-pack --directory outputs/new-release --digest <相同摘要> --skill association-person --out outputs/new-person-skill
```

不传store时使用当前用户LOCALAPPDATA版本仓库。来源清单含gitCommit、dirty、sourceTreeSha256、来源文件哈希和输出映射，另记录全部安装文件哈希、Node主版本、平台、架构及依赖数量。内容摘要不是发布者签名。

安装先校验来源，复制到独占staging，校验通过才重命名为摘要目录。重复安装只核验已有版本；不覆盖旧版本、不自动清理。缺依赖、文件篡改、额外文件或原版本缺失停止，禁止latest回退。

安装版相册preview绑定distribution.ref.json，后续apply/resume/verify/reconcile/cancel核对原任务及摘要。直接运行xhy与通过Skill启动都校验安装完整性。status可本地读取旧任务，但不代表新版获准恢复。P0人工快照与已有未绑定生产任务继续使用原保留版本，不自动迁移。

分发使用说明随包提供[USAGE.md](../distribution/USAGE.md)。业务输入、日志与报告放在安装目录外，避免破坏完整性。

## 验收范围与边界

本轮验证使用合成数据和本地缓存；没有新增生产业务调用。安装版保留当前Windows用户DPAPI和系统Edge依赖，未重新执行短信登录。旧会话/业务语义沿用此前回归和有限生产证据。

已验证构建包的离线测试、安装幂等、跨目录Skill调用、任务摘要绑定、文件篡改/额外文件/依赖缺失拒绝及缺版本不回退。执行记录与可分发目录保存在outputs/p4-release，最终摘要以release-final.json为准。测试和摘要补充见本页最终验收记录。

P5自动跨版本只读映射、全域影响分析/版本引用清理及Harness未包含。当前任务状态日志仍有大批次增长限制；安装前后版本不同不会自动获得新增动态控件写能力。所有改动尚未提交或推送。

## 最终验收记录

- 根目录231项通过，declare109项通过，分发包自身82项通过；签名和MMS同步检查通过。
- 三个Skill官方quick_validate通过；每个自包含导出目录清空NODE_PATH/NODE_OPTIONS后，从其他工作目录运行where均解析到自身runtime与同一分发摘要。
- 四个ZIP均已验证解压产物：整体包完整文件摘要匹配，三个单Skill包独立启动成功；各ZIP的SHA-256保存于zip-checksums.json。136处文档本地链接检查通过。
- 新目录安装、重复安装、篡改拒绝、额外文件拒绝、缺依赖拒绝、原版本缺失不回退通过。版本仓库保留了前一个安装目录；本轮没有全局覆盖已有Skills。
- 最终包为Windows当前架构、Node主版本24，1,653个文件、74个准确依赖；最低Node约束仍为22.13，使用其他主版本需在该主版本重新构建和验收。
- contentHash：`82a15986ad30f4bd279e2a0b17ec279f345eb0f4821fccb35ac75c0cbb29e7af`；来源dirty=true，实际源码文件与映射摘要均已记录。

交付位于outputs/p4-release：整体包xhy-tools-0.1.0.zip，三个单Skill包association-session-0.1.0.zip、association-person-0.1.0.zip、interface-maintenance-0.1.0.zip。对应展开目录、release-final.json、install-final.json、skill-packs.json、测试日志和压缩包校验记录均保留在同一目录；不加入Git。

P4-01/02/03在上述限定范围内完成，可以推进P5。独立目录和本地分发已验证，尚未向外部仓库发布或替用户启用全局Skills。
