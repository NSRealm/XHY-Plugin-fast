# 协会易 CLI / Skills 0.1.0

需要 Windows、Node.js 22.13+；本次包还绑定构建时的 Node 主版本和系统架构，详见 distribution.manifest.json。交互登录使用系统 Edge；现有 DPAPI 会话留在当前 Windows 用户的共享缓存中。包内已含锁定依赖，无需联网 npm install。

## 核验与安装

先从交付记录取得 contentHash，替换以下摘要占位符：

```powershell
node scripts/distribution.cjs verify --directory . --digest <contentHash>
node scripts/distribution.cjs install --directory . --digest <contentHash>
node scripts/distribution.cjs resolve --digest <contentHash>
```

默认安装到 `%LOCALAPPDATA%\XiehuiyiAdminTools\versions\xhy-tools\<contentHash>`；可通过 `--store` 指定另一版本仓库。安装不覆盖旧版本，不自动下载或选择latest。文件缺失、修改、额外文件、依赖缺失或平台不符时停止。摘要用于完整性与版本选择，不是发布者数字签名。

来源包与版本仓库可以位于不同盘符。安装仓库不得等于来源包目录或位于其内部，目录归属按完整路径段判断。

## 五个 Skills

整体使用时入口在 skills/association-session、skills/association-person、skills/interface-maintenance、skills/association-article、skills/association-homepage。每个入口先运行 `node scripts/tool.cjs where`；路径相对于所选Skill目录，工作目录可以不同。独立复制单个Skill前，导出含runtime的自包含目录：

```powershell
node scripts/distribution.cjs skill-pack --directory . --digest <contentHash> --skill association-person --out <新Skill目录>
```

上述五个名称均支持。首页包通过 `node scripts/tool.cjs site help` 或 `node scripts/tool.cjs xhy site help` 调用同一核心。导出的完整目录可作为宿主的Skill安装源；保留runtime子目录。直接只复制整体包的skills子目录会缺核心依赖，应使用skill-pack。全局发现/启用由宿主的Skill安装方式处理，本工具不替换已有同名Skills。

`--out` 支持其他盘符的新目录；目标不能等于来源包或位于其内部。

升级前先将旧核心install到版本仓库，保留旧任务对应的摘要；不能覆盖含在途任务的唯一旧副本。

## CLI

```powershell
node xhy.cjs version
node xhy.cjs capability list
node xhy.cjs capability show person.list
node xhy.cjs evidence show <证据ID>
node xhy.cjs catalog validate
node xhy.cjs site help
```

person.list 使用 `operation read person.list --input <输入绝对路径> --out <新报告绝对路径>`。相册使用 `operation preview album.create --input <输入> --run-dir <新目录>`；预览完成后 `operation apply --run-dir <目录> --submit`。恢复命令为 `run status/verify/reconcile/resume/cancel`，resume实际执行需submit。完整参数见 `node xhy.cjs help` 与能力schema。

业务文件保存在安装目录外。安装版preview追加distribution.ref.json绑定当前分发摘要；后续执行必须使用原摘要目录。status仅本地读取，能查看旧任务；verify/reconcile会只读联网，未知写入不重放。仓库中未绑定分发摘要的旧任务使用原P0–P3快照，不自动认领到新安装版。

官网通过 `xhy site` 使用原site-cli全部命令；`operation preview site.build`映射prepare，额外需要完整snapshot。官网apply/resume默认只读核验，submit才写入；不支持cancel。安装版官网status也校验精确版本绑定，历史未绑定任务用原运行环境检查。参数与历史证据复核见[W7说明](docs/协会官网W7统一入口与发布验收.md)。

stdout稳定为schemaVersion=1 JSON，定义见 contracts/cli-result.schema.json。data是查询摘要或能力数据；完整个人数据仅在本地报告。writeOutcome、verification及逐步骤steps区分已发送与已验证。退出码：0命令成功，1参数/业务/验收失败，3会话过期，4未知结果待回查，5契约或版本不兼容。`run status`查询成功时返回0，即使任务状态unknown。

旧shy-api及其他旧入口保留原语义，特别是shy-api request没有预览保护，GET也可能写入。初版能力目录只有person.list/album.create；member-fields-cli是动态名称/等级更新独立试点。其他动态字段不因被查询到就视为已支持写入。

## P5 同契约跨版本只读恢复

本包新增 `scripts/analyze-impact.cjs`、`scripts/recovery.cjs` 和 `scripts/version-references.cjs`，分别运行 help 查看完整参数。生产恢复使用相册 v1；另有隔离的 v1→v2 跨协议转换夹具，未获得生产 v2 证据，CLI 禁止向生产发送该协议。原写入绑定不变。

```powershell
node scripts/recovery.cjs prepare --from <原分发> --from-digest <原摘要> --to <本分发> --to-digest <本摘要> --run-dir <原任务> --out <新映射.json>
node scripts/recovery.cjs bind --from <原分发> --from-digest <原摘要> --to <本分发> --to-digest <本摘要> --run-dir <原任务> --mapping <映射.json> --index <引用索引> --submit
node scripts/recovery.cjs verify --from <原分发> --from-digest <原摘要> --to <本分发> --to-digest <本摘要> --run-dir <原任务> --index <引用索引>
node scripts/version-references.cjs plan --index <引用索引> --store <版本仓库> --out <新保留报告.json>
```

prepare 不联网；bind 默认本地预览，submit 仅追加只读映射；verify 按原任务普通协会身份只读回查。原计划、写绑定和原事件保留，新版不能据此续写。bind/verify 自动登记原版和所有恢复版；完成任务也保留这些版本。引用索引未覆盖所有旧入口，plan 只给出保留清单，始终不允许自动删除版本。索引默认在当前用户 LOCALAPPDATA 下，可显式指定。

此分发延续 P4 的业务范围，未合并 declare、offer-import、cert-image-update；统一源码 Skill 包是另一种分发方式。

## 验证范围

包内 `npm test` 为离线合成测试，包括会话、动态字段、逐步收据、未知不重放及三个Skill入口；不发送生产短信或业务写入。真实业务证据范围在能力目录中登记，sourceRef是维护仓库的来源索引，不表示包内携带原始生产响应。source.files与source.mapping记录来源哈希和生成对应关系，dirty=true表示使用未提交工作树。

## P5 全域登记与自动清理

contracts/dependency-inventory.json 携带全仓 9 域来源摘要；analyze-impact 的 globalImpact 按双版本反向依赖给出域、工作流与测试影响。不是全部旧接口已迁移或全部生产验证。源码仓库用 scripts/dependency-registry.cjs write/check 刷新并核对。

维护仓库的 `.gitattributes` 固定源码 LF 换行，避免 Git 检出改变依赖快照的原始字节摘要。构建前须通过已保存快照检查；分发与安装后的文件继续按完整 manifest 校验实际字节，不忽略换行变化。

scripts/version-cleanup.cjs help 提供 init/install/exec/pin/unpin/plan/clean。仅在新空仓库 init，策略显式提供已存在的 runRoots、resourceRoots；keepLatest 默认2，minAgeHours默认168。用 install 安装精确摘要，以 exec --store ... --digest ... --entry xhy.cjs -- ... 运行托管版本，执行全程持锁并创建持久 pin。clean 默认预览，--submit 在锁内重新扫描任务和待核验记录，核验摘要及路径后只删除未引用且超过保留期的版本，写审计。支持 --plan 校验预览快照；不传则每次自动生成新候选。

原版、所有恢复版、已完成任务、持久 pin 和 pending 关联版本继续保留；缺失/损坏/未知引用阻断清理。旧格式由 exec 持久 pin 保护，未登记的旧任务阻断扫描。不能绕过托管入口运行后声称受执行锁保护；外部/直接使用应保留普通仓库或显式 pin。unpin 仅显式解除持久引用，不解除任务引用。历史普通仓库及安装包不自动清理。


## 文章离线转换统一入口

`node xhy.cjs article-convert help` 使用同一文章转换适配器，提供 prepare/install/submit/status/reconcile/cancel/export。模块为 article.wechat-input 1.0.0，另行显式指定保留的 framework 0.10.0 目录；框架运行文件不包含在工具分发内。输入与任务目录放在安装目录之外。

prepare 仅冻结输入，submit 启动本地转换；不登录或发布。公共结果的 runtimeStatus 和 data.state 保留实际任务状态；status 查询成功退出 0 不代表任务成功。具体参数、退出码和恢复边界见 [根 CLI 接入说明](docs/插件化基础框架F5根CLI接入.md)。I20 与 F5 正式阶段验收仍未完成。


文章 Skill 的 `scripts/tool.cjs xhy article-convert` 也提供同一离线转换入口。导出包保留 runtime，并另外指定原 framework 安装；仅本地转换时不登录或接续发布。模块停用后使用原 run-dir 的 status/reconcile，重复 submit 会先被依赖检查拒绝。详见 [Skill 交付与恢复](docs/插件化基础框架F5Skill交付与恢复验收.md)。
