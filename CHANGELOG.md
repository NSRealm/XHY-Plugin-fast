# 变更日志（历史归档）

> 本文件归档原 功能清单.md 与 README.md 顶部的历史变更记录；日常功能路由请直接查阅 [功能清单.md](功能清单.md)。

# 功能清单与自然语言分派

2026-11-27 完成最后 1 个业务域 `plugins/member`（`member@2.0.0`）全部 40 项操作（16 只读 / 24 写入；37 协会 + 3 超管）纯原生 `isolated` 迁移，彻底脱离全部旧 `member*-cli.cjs`、`create-member.cjs`、`fee-import-cli.cjs`、`field-api.cjs`、`expert-form-cli.cjs` 与 Python `expert_docx.py` 依赖；同时接入 `xhy-admin` 与 `xhy-super` 双受控提供者并实施严格最小权限隔离（支持双绑定或按需单绑定），`fees.import` / `import` 经 `xhy.admin.upload/v1` multipart 受控上传，`expert.apply` 内置零依赖纯 JS ZIP/OOXML 模板占位符回填并强制身份隔离（遇 `poolFill` 明确指引独立调用 `pool.create`）。至此 **F5 全量业务域原生迁移 100% 收官**：全部 11 个标准业务域（10 个 Node `@2.0.0` 域 + 1 个 Python 域 `article-convert`）、**202 / 202 项操作**均运行于纯原生 `isolated` 协议（零旧 CLI 包装、Worker 零凭据、零外部 npm 依赖）。

2026-11-27 完成 `plugins/site`（`site@2.0.0`）全部 29 项操作（6 只读 / 23 写入；24 协会 + 5 超管）纯原生 `isolated` 迁移，彻底脱离 `site-cli.cjs`、18 个 `site-*-cli.cjs` 与 `website-cli.cjs` 旧 CLI 壳；成为首个同时接入 `xhy-admin` 与 `xhy-super` 双受控提供者的混合身份原生域插件，按 `identityType` 与 `effect` 实施严格最小权限隔离（且支持按需仅绑定单一提供者）；`site.inspect` 与 `site.build` 零依赖原生实现盘点、计划编译、COS 上传/复用、回查与 artifact 提交，`website.ssl.deploy` 由宿主 `xhy-super` 隔离上传证书并注入 `XHY_DEPLOY_PASSWORD`、`website.ssl.verify` 通过 `node:tls` 核验线上指纹。至此原生 `isolated` 业务操作达 162 / 202 项（10 / 11 域），仅余 `plugins/member`（40 项）待完成 F5 收官。

2026-11-27 `@xhy/framework` `ServiceBroker` 正式接入超管受控提供者 `xhy-super`（`xhy.super.read/v1`、`xhy.super.write/v1`）：宿主侧 DPAPI 解密 `super-session.dpapi` 与宿主隔离 `XHY_DEPLOY_PASSWORD`，支持官网管理（`apiGroup: "superAdmin"`）、超管字段池（`apiGroup: "admin"`，严格白名单与目标 `shId` 作用域校验）及 SSL 证书 COS 上传部署（`apiGroup: "sslDeploy"`）；`executionServices` 支持 `association` + `super` 混合域按操作 `identityType` 与 `effect` 最小权限授权且严禁跨身份提权；新增 `framework/tests/super-services.test.mjs` 验证编译、最小权限、长 ID、脱敏、防重放与 SSL 部署链路。

2026-11-27 完成 `plugins/activity`（`activity@2.0.0`）全部 54 项操作（29 只读 / 25 写入）纯原生 `isolated` 迁移，彻底脱离 18 组 `activity*-cli.cjs` 旧 CLI 壳；29 项只读操作按最小权限仅获授 `xhy.identity/v1` + `xhy.admin.read/v1`，25 项写入操作经 `xhy.admin.write/v1` 记录持久化副作用回执、写后回查并提交框架 artifact，内建零依赖 64 位长 ID 无损解析与 canonical JSON 哈希校验。至此全部纯普通协会域均已完成原生迁移，原生 `isolated` 业务操作达 133 项（8 个原生 Node 域 `invoice` + `album` + `journal` + `person` + `questionnaire` + `article` + `cert` + `activity` 及 1 个 Python 域 `article-convert`），仅余 2 个含超管能力的 Node 域（`site` 29 + `member` 40 = 69 项）待按域迁移。

2026-11-27 完成 `plugins/cert`（`cert@2.0.0`）全部 24 项操作（6 只读 / 18 写入）纯原生 `isolated` 迁移，彻底脱离 `cert*-cli.cjs` 与 `cert-images.cjs` 旧 CLI 壳；6 项只读操作按最小权限仅获授 `xhy.identity/v1` + `xhy.admin.read/v1`，18 项写入操作经 `xhy.admin.write/v1` 记录持久化副作用回执、写后回查并提交框架 artifact（`images.preview` / `images.update` 原生内建快照比对与全量列表审计）。当前原生 `isolated` 业务操作达 79 项（7 个原生 Node 域 `invoice` + `album` + `journal` + `person` + `questionnaire` + `article` + `cert` 及 1 个 Python 域 `article-convert`），其余 3 个 Node 域（`site` / `member` / `activity`）共 123 项操作待按域分批迁移。

2026-11-27 完成 `plugins/article`（`article@2.0.0`）全部 21 项操作（4 只读 / 17 写入）纯原生 `isolated` 迁移，彻底脱离 `article*-cli.cjs`/`export-news-articles.cjs` 旧 CLI 壳；4 项只读操作按最小权限仅获授 `xhy.identity/v1` + `xhy.admin.read/v1`，17 项写入操作经 `xhy.admin.write/v1` 与 `xhy.admin.upload/v1` 记录持久化副作用回执、写后回查并提交框架 artifact（`body.upload` 改为直接上传 COS `fullInput` 并更新目标文章，不再创建/删除临时中转文章）。当前原生 `isolated` 业务操作达 55 项（6 个原生 Node 域 `invoice` + `album` + `journal` + `person` + `questionnaire` + `article` 及 1 个 Python 域 `article-convert`），其余 4 个 Node 域共 147 项操作待按域分批迁移。

2026-11-27 完成 `plugins/questionnaire`（`questionnaire@2.0.0`）全部 14 项操作（5 只读 / 9 写入）纯原生 `isolated` 迁移，彻底脱离 `questionnaire*-cli.cjs` 旧 CLI 壳；5 项只读操作按最小权限仅获授 `xhy.identity/v1` + `xhy.admin.read/v1`，9 项写入操作经 `xhy.admin.write/v1` 记录持久化副作用回执、写后回查并提交框架 artifact（`form.save` 完整保留单选项 ID/属性与输入框限额校验）。当前原生 `isolated` 业务操作达 34 项（5 个原生 Node 域 `invoice` + `album` + `journal` + `person` + `questionnaire` 及 1 个 Python 域 `article-convert`），其余 5 个 Node 域共 168 项操作待按域分批迁移。

2026-11-27 完成 `plugins/person`（`person@2.0.0`）全部 6 项操作（`list`、`detail`、`fields.list`、`photos.preview`、`photos.upload`、`photos.verify`）纯原生 `isolated` 迁移，彻底脱离 `person-cli.cjs`/`person-fields-cli.cjs` 旧 CLI 壳；5 项只读操作按最小权限仅获授 `xhy.identity/v1` + `xhy.admin.read/v1`，`photos.upload` 复用 `xhy.admin.upload/v1`（COS 上传与登记）+ `xhy.admin.write/v1`（`/form/updateSingleFieldAns`）并执行写后回查，同步新增只读示例配置 `profile.readonly.example.json`。当前原生 `isolated` 业务操作达 20 项（4 个原生 Node 域 `invoice@2.0.0` + `album@2.0.0` + `journal@2.0.0` + `person@2.0.0` 及 1 个 Python 域 `article-convert`），其余 6 个 Node 域共 182 项操作待按域分批迁移。

2026-11-27 `@xhy/framework` `xhy-admin` 服务提供者新增 `xhy.admin.upload/v1`（支持 `kind: "cos"` 零依赖腾讯 COS v5 签名上传与 `kind: "multipart"` 表单文件上传，云临时凭证完全不进入 Worker，沿用持久化副作用回执与 ETag/MD5 校验），并完成 `plugins/journal`（`journal@2.0.0`）全部 5 项操作（`list`、`categories`、`publish`、`edit`、`delete`）纯原生 `isolated` 迁移（彻底脱离 `journal*-cli.cjs`）。当前原生 `isolated` 业务操作达 14 项（3 个原生 Node 域 `invoice@2.0.0` + `album@2.0.0` + `journal@2.0.0` 与 1 个 Python 域 `article-convert`），其余 7 个 Node 域共 188 项操作待按域分批迁移。

2026-11-27 完成首个读写混合生产域插件原生迁移：`plugins/album` 升级为 `album@2.0.0`，全部 5 个操作（`list`、`detail`、`create`、`publish`、`unpublish`）脱离 `album-cli.cjs`/`xhy.cjs` 改写为纯原生 `isolated` 协议实现，经 `@xhy/framework` `ServiceBroker`（`xhy.identity/v1`、`xhy.admin.read/v1`、`xhy.admin.write/v1`）执行最小权限读写代理、持久化副作用回执与写后回查；框架层同步补齐混合读写域 `externalRead` 操作自动省略 `xhy.admin.write/v1` 的最小权限策略。当前原生 `isolated` 业务操作达 9 项（2 个完整原生 Node 域 `invoice@2.0.0` + `album@2.0.0` 及 1 个 Python 域 `article-convert`），其余 8 个 Node 域共 193 项操作待按域分批迁移。

2026-11-26 `@xhy/framework` `ServiceBroker` 正式接入真实生产身份与签名 HTTP 服务提供者（`xhy-admin`：`xhy.identity/v1`、`xhy.admin.read/v1`、`xhy.admin.write/v1`），并完成首个生产域插件原生迁移试点：`plugins/invoice` 升级为 `invoice@2.0.0`，全部 3 个操作（`orders.list`、`detail`、`orders.export`）彻底移除旧 CLI 包装，改由 `ServiceBroker` 受控协议执行并落盘框架 artifact，`domain-cli.cjs` 补齐 `--identity` 支持；在 `shId: 225` 通过真实原生 `isolated` 线上只读验证（`executionBoundary: "isolated"`、`cleanupStatus: "verified"`）。其余 9 个 Node 域共 198 项操作后续按域分批迁离 `legacy-*`。

2026-11-26 方案 B 域插件化重构与 P0–P4 审查整改收口（目录升级至 `catalog 0.6.86`，共 192 项接口契约、185 项业务能力、349 条证据）：将原 145 个 Node 单功能碎片目录收敛为 `plugins/` 下 10 个 Node 域插件（201 个操作），连同独立 Python 域 `article-convert/`（1 个操作），原 146 个插件目录收敛为 11 个业务域插件 / 202 个操作（79 读 / 123 写，额外纳管超管字段池、专家登记表、超管官网/SSL、证书单删与个人免冠寸照预检/上传/回查 16 项操作）；补建 `admin.member.depart.v1` 契约并在 `registry.cjs` 禁止 `ready` 能力空契约，回填 127 条可溯源生产实测证据（0 契约缺证据，188/192 含生产证据）；`@xhy/framework` 补齐 Operation 级限额/读写策略与两级渐进发现并解耦 `testkit/`，旧版高危写 CLI 补齐默认预览（`--submit`）、归属核对、`--out` 预占与 64 位长 ID 无损解析；`shId: 225` 真实核验 `member.pool.*`（已清理）、`member.expert.inspect`、`site.website.*` 与 `cert.templates.list`（267 条）。完整记录见 [方案 B 与 P0–P4 验收记录](docs/方案B域插件化与P0-P4整改验收.md)。注：201 个 Node 域操作仍经 `legacy-*` 隔离壳调用根 CLI，F5 原生退出与 P6 保持未完成。

2026-11-26 活动报名模块升级至 `activity.registrations.inspect@1.17.0`，新增桌席组顺序调整、预览及回查。225 在已结束的测试活动核验了从第 1 位移动到第 4 位并恢复。目录 0.6.85 共 191 项接口契约、185 项业务能力。[桌席组顺序实测](docs/活动桌席组顺序调整-实测.md)

2026-11-26 活动报名模块升级至 `activity.registrations.inspect@1.16.0`，新增排座资源定位的预览、保存、清除与回查。225 已在结束的测试活动核验设置和清除。目录 0.6.84 共 190 项接口契约、184 项业务能力。[资源定位实测](docs/活动资源定位-实测.md)

2026-11-26 活动报名模块升级至 `activity.registrations.inspect@1.15.0`，新增资源关联环节和引导文章的预览、保存与回查。225 在已结束的测试活动验证了两项关联的设置和恢复。目录 0.6.83 共 189 项接口契约、183 项业务能力。[资源关联实测](docs/活动资源关联调整-实测.md)

2026-11-26 活动报名模块升级至 `activity.registrations.inspect@1.14.0`，新增资源分配名称的预览、保存及回查。225 已在结束的测试活动验证改名并恢复原名。目录 0.6.82 共 188 项接口契约、182 项业务能力。[资源名称实测](docs/活动资源名称调整-实测.md)

2026-11-25 活动报名模块升级至 `activity.registrations.inspect@1.13.0`，新增组间可见和组内可见的预览、保存及回查。225 在已结束测试活动验证了两个开关的切换与恢复。目录 0.6.81 共 187 项接口契约、181 项业务能力。[分组可见实测](docs/活动资源分组可见设置-实测.md)

2026-11-25 活动报名模块升级至 `activity.registrations.inspect@1.12.0`，新增对外展示和隐藏序号的预览、保存及回查。225 在已结束测试活动验证了两个开关的切换与恢复。目录 0.6.80 共 186 项接口契约、180 项业务能力。[排座展示实测](docs/活动资源展示设置-实测.md)

2026-11-25 活动报名模块升级至 `activity.registrations.inspect@1.11.0`，新增设置、清空和回查活动资源的未分配提示。225 在已结束测试活动核验了写入、清空、桌席和分配名单。目录 0.6.79 共 185 项接口契约、179 项业务能力。[未分配提示实测](docs/活动资源未分配提示-实测.md)

2026-11-25 活动报名模块升级至 `activity.registrations.inspect@1.10.0`，新增桌席名称修改、清空、预览和回查。225 在已结束的测试活动核验了桌名清空、恢复及名单同步。目录 0.6.78 共 184 项接口契约、178 项业务能力。[桌席名称实测](docs/活动桌席名称调整-实测.md)

2026-11-25 活动报名模块升级至 `activity.registrations.inspect@1.9.0`，新增桌席容量调整、预览和回查。225 在已结束的测试活动完成容量调整与恢复。目录 0.6.77 共 184 项接口契约、177 项业务能力。[桌席容量实测](docs/活动桌席容量调整-实测.md)

2026-11-25 活动报名模块升级至 `activity.registrations.inspect@1.8.0`，新增单桌成员与待分配、已分配人员查询。225 核验了分页、空名单、关键词和会员等级筛选及归属拒绝。目录 0.6.76 共 183 项接口契约、176 项业务能力。[桌席成员与分配人员实测](docs/活动桌席成员与分配人员查询-实测.md)

2026-11-25 活动报名模块升级至 `activity.registrations.inspect@1.7.0`，新增资源详情和桌席分页查询。225 核验了桌席及成员、空资源、超出总页数和资源归属。目录 0.6.75 共 181 项接口契约、174 项业务能力。[资源详情与桌席实测](docs/活动资源详情与桌席查询-实测.md)

2026-11-25 活动报名模块升级至 `activity.registrations.inspect@1.6.0`，新增活动资源及参会者分配查询。225 核验了活动资源、有桌号、无桌号及已取消报名样本。目录 0.6.74 共 179 项接口契约、172 项业务能力。[资源分配实测](docs/活动资源分配查询-实测.md)

2026-11-25 活动报名模块升级至 `activity.registrations.inspect@1.5.0`，新增可打印字段和流程单查询。225 核验了单条、批量自定义字段、已取消报名和空费用明细。目录 0.6.73 共 177 项接口契约、170 项业务能力。[流程单实测](docs/活动流程单查询-实测.md)

2026-11-25 活动打印配置模块升级至 `activity.print.settings@1.2.0`，新增胸卡打印布局保存与回查。225 已在结束的测试活动修改并恢复一个布局项的字号。目录 0.6.72 共 175 项接口契约、168 项业务能力。[胸卡保存实测](docs/活动胸卡打印配置写入-实测.md)

2026-11-25 活动报名模块升级至 `activity.registrations.inspect@1.4.0`，新增通行证设置保存与回查。225 已在结束的测试活动修改并恢复主题颜色。目录 0.6.71 共 174 项接口契约、167 项业务能力。[通行证保存实测](docs/活动通行证设置写入-实测.md)

2026-11-25 活动报名辅助查询模块升级至 `activity.registrations.inspect@1.3.0`，新增活动通行证设置查询。225 核验了主题颜色、会费到期展示以及已保存和未保存的默认值。目录 0.6.70 共 173 项接口契约、166 项业务能力。[通行证设置实测](docs/活动通行证设置-实测.md)

2026-11-25 活动打印配置模块升级至 `activity.print.settings@1.1.0`，新增胸卡打印布局查询。225 核验了已保存布局、仅有打印设置、无打印设置三种状态。目录 0.6.69 共 173 项接口契约、165 项业务能力。[胸卡配置实测](docs/活动胸卡打印配置-实测.md)

2026-11-25 活动报名答案模块升级至 `activity.registrations.answers@1.1.0`，新增参会专家提交表单查询。225 核验了已提交答案、未提交模板和跨活动归属校验。目录 0.6.68 共 173 项接口契约、164 项业务能力。[专家表单实测](docs/活动参会专家提交表单-实测.md)

2026-11-25 活动报名辅助查询模块升级至 `activity.registrations.inspect@1.2.0`，新增分页读取参会专家。225 核验了分页、关键词筛选、提交状态和空结果。目录 0.6.67 共 173 项接口契约、163 项业务能力。[参会专家实测](docs/活动参会专家查询-实测.md)

2026-11-25 活动费用查询模块升级至 `activity.payment.inspect@1.1.0`，新增报名收费项目读取。225 核验了报名费、附加费用、会员价差异及空列表。目录 0.6.66 共 172 项接口契约、162 项业务能力。[收费项目实测](docs/活动报名收费项目-实测.md)

2026-11-25 活动报名辅助查询模块升级至 `activity.registrations.inspect@1.1.0`，新增分页读取报名修改日志。225 核验了跨页、报名人筛选和空结果。目录 0.6.65 共 171 项接口契约、161 项业务能力。[修改日志实测](docs/活动报名修改日志-实测.md)

2026-11-25 活动报名审核模块升级至 `activity.registrations.review@1.1.0`，新增单条审核预览。225 完成 9 个框架查询和 3 个审核预览。目录 0.6.64 共 170 项接口契约、160 项业务能力。[预览验证](docs/活动报名审核预览-验证.md)

2026-11-25 新增活动报名审核查询模块 `activity.registrations.review@1.0.0`。225 验证报名待审核、取消报名待审核、已驳回及跨页列表。目录 0.6.63 共 169 项接口契约、159 项业务能力。[报名审核查询实测](docs/活动报名审核查询-实测.md)

2026-11-24 新增活动报名订单与收费统计模块 `activity.payment.inspect@1.0.0`。225 完成四种订单样本与两个活动的收费统计查询。目录 0.6.62 共 167 项接口契约、157 项业务能力。[订单与收费统计实测](docs/活动报名订单与收费统计-实测.md)

2026-11-24 新增活动报名答案模块 `activity.registrations.answers@1.0.0`。225 测试活动完成报名答案查询及已有文本项的改值、清空、恢复。目录 0.6.61 共 164 项接口契约、155 项业务能力。[答案实测](docs/活动报名答案-实测.md)

2026-11-24 新增活动报名温馨提示模块 `activity.registrations.reminder.update@1.0.0`。225 测试活动验证单条写入、批量覆盖和清空恢复。目录 0.6.60 共 162 项接口契约、153 项业务能力。[温馨提示实测](docs/活动报名温馨提示-实测.md)

2026-11-24 新增活动打印配置模块 `activity.print.settings@1.0.0`。225 完成三种配置读取，并在测试活动切换和恢复显示房间开关。目录 0.6.59 共 161 项接口契约、152 项业务能力。[打印配置实测](docs/活动打印配置-实测.md)

2026-11-24 新增活动报名标签模块 `activity.registrations.tags@1.0.0`。225 测试活动验证标签读取、两条报名批量添加及移除。目录 0.6.58 共 159 项接口契约、150 项业务能力。[活动标签实测](docs/活动报名标签-实测.md)

2026-11-24 新增活动报名环节分配模块 `activity.registrations.agendas.update@1.0.0`。225 测试活动完成单条报名的环节替换、清空和恢复。目录 0.6.57 共 156 项接口契约、147 项业务能力。[环节分配实测](docs/活动报名环节分配-实测.md)

2026-11-24 新增活动报名辅助查询模块 `activity.registrations.inspect@1.0.0`，接入报名配置、可选环节和签到／签退记录。225 活动四个框架查询通过。目录 0.6.56 共 155 项接口契约、146 项业务能力。[辅助查询实测](docs/活动报名辅助查询-实测.md)

2026-11-24 活动签到模块升级至 `activity.checkin.update@1.1.0`，新增 `activity.checkin.batch.update`。225 测试活动的两条报名完成批量签到与状态恢复，签到历史留存。目录 0.6.55 共 152 项接口契约、143 项业务能力。[批量签到实测](docs/活动报名批量签到-实测.md)

2026-11-24 活动报名备注模块升级至 `activity.registrations.note.update@1.1.0`，新增 `activity.registrations.note.batch.update`。225 测试活动的两条报名完成批量备注写入和恢复。目录 0.6.54 共 151 项接口契约、142 项业务能力。[批量备注实测](docs/活动报名批量备注-实测.md)

2026-11-24 新增入会申请单节点审核 `member.applications.audit` 和活动报名备注 `activity.registrations.note.update`。225 完成入会列表、详情、审核预览，以及测试报名备注写入和恢复。目录 0.6.53 共 150 项接口契约、141 项业务能力。[入会审核验证](docs/入会申请审核-验证.md) · [报名备注实测](docs/活动报名备注-实测.md)

2026-11-24 入会申请只读迁移新增 `member.applications@1.0.0` 的列表和详情操作。目录 0.6.52 共 148 项接口契约、139 项业务能力。两项操作通过合成请求和实际框架的离线任务验证。[使用说明与验证范围](member-applications/README.md)

2026-11-24 会费/发票订单导出迁移：新增 `invoice.orders.export@1.0.0`（legacy-isolated 只读）。导出返回 COS Excel 地址；catalog 0.6.51。见 [实测记录](docs/会费发票订单导出-实测.md)。

2026-11-24 官网模块设置扩展迁移：新增 `site.module.settings@1.0.0`（legacy-write-isolated）。测试模块 13878 moduleWidth 90%/列数4 后删除；页面写入缺接口证据继续挂起；catalog 0.6.50。见 [实测记录](docs/官网功能模块设置扩展-实测.md)。

2026-11-24 活动报名名单导出迁移：新增 `activity.registrations.export@1.0.0`（legacy-write-isolated）。活动 18774 导出请求已接受；catalog 0.6.49。见 [实测记录](docs/活动报名名单导出-实测.md)。

2026-11-24 个人会员默认证书模板迁移：新增 `cert.template.default@1.0.0`（legacy-write-isolated）。测试模板 4647 切换后恢复 3088；catalog 0.6.48。见 [实测记录](docs/个人会员默认证书模板-实测.md)。

2026-11-24 证书模板页面改名迁移：新增 `cert.template.page.update@1.0.0`（legacy-write-isolated）。测试模板 4643 页面改名后删除；catalog 0.6.47。见 [实测记录](docs/证书模板页面改名-实测.md)。

2026-11-24 证书模板页面删除迁移：新增 `cert.template.page.remove@1.0.0`（legacy-write-isolated）。测试模板 4640 删除页面后清理；catalog 0.6.46。见 [实测记录](docs/证书模板页面删除-实测.md)。

2026-11-24 证书模板页面新增迁移：新增 `cert.template.page.add@1.0.0`（legacy-write-isolated）。测试模板 4636 新增页面后删除；catalog 0.6.45。见 [实测记录](docs/证书模板页面新增-实测.md)。

2026-11-24 问卷答卷导出迁移：新增 `questionnaire.answers.export@1.0.0`（legacy-write-isolated）。问卷 10501 导出请求已接受，文件由平台异步生成；catalog 0.6.44。见 [实测记录](docs/问卷答卷导出-实测.md)。

2026-11-24 官网功能模块编辑迁移：新增 `site.module.update@1.0.0`（legacy-write-isolated）。测试模块 13875 标题切换后删除；catalog 0.6.43。见 [实测记录](docs/官网功能模块编辑-实测.md)。

2026-11-24 官网功能模块删除迁移：新增 `site.module.remove@1.0.0`（legacy-write-isolated）。测试模块 13872 删除；catalog 0.6.42。见 [实测记录](docs/官网功能模块删除-实测.md)。

2026-11-24 官网功能模块新增迁移：新增 `site.module.create@1.0.0`（legacy-write-isolated）。克隆模块 9978 新增离线模块 13870 后删除；catalog 0.6.41。见 [实测记录](docs/官网功能模块新增-实测.md)。

2026-11-23 官网页尾二维码图片地址迁移：新增 `site.footer.qr-images@1.0.0`（legacy-write-isolated）。站点 869 四项图片地址设置后恢复为空；catalog 0.6.40。见 [实测记录](docs/官网页尾二维码图片-实测.md)。

2026-11-23 官网页尾二维码标题迁移：新增 `site.footer.qr@1.0.0`（legacy-write-isolated）。站点 869 四项标题设置后恢复为空；catalog 0.6.39。见 [实测记录](docs/官网页尾二维码标题-实测.md)。

2026-11-23 官网页尾备案号迁移：新增 `site.footer.meta@1.0.0`（legacy-write-isolated）。站点 869 两项备案号设置后恢复为空；catalog 0.6.38。见 [实测记录](docs/官网页尾备案号-实测.md)。

2026-11-23 证书模板编辑迁移：新增 `cert.template.update@1.0.0`（legacy-write-isolated）。测试模板 4633 改名后删除；catalog 0.6.37。见 [实测记录](docs/证书模板编辑-实测.md)。

2026-11-23 证书模板删除迁移：新增 `cert.template.remove@1.0.0`（legacy-write-isolated）。测试模板 4630 删除；catalog 0.6.36。见 [实测记录](docs/证书模板删除-实测.md)。

2026-11-23 证书模板创建迁移：新增 `cert.template.create@1.0.0`（legacy-write-isolated）。测试模板 4629 创建后删除；catalog 0.6.35。见 [实测记录](docs/证书模板创建-实测.md)。

2026-11-23 活动编辑迁移：新增 `activity.update@1.0.0`（legacy-write-isolated）。测试活动 22769 标题切换后删除；catalog 0.6.34。见 [实测记录](docs/活动编辑-实测.md)。

2026-11-23 活动删除迁移：新增 `activity.remove@1.0.0`（legacy-write-isolated）。测试活动 22766 删除，列表恢复 631；catalog 0.6.33。见 [实测记录](docs/活动删除-实测.md)。

2026-11-23 活动创建迁移：新增 `activity.create@1.0.0`（legacy-write-isolated）。测试活动 22763 创建后删除；catalog 0.6.32。见 [实测记录](docs/活动创建-实测.md)。

2026-11-23 官网页头导航样式迁移：新增 `site.head.nav@1.0.0`（legacy-write-isolated）。站点 869 navType/字号/宽度切换后恢复；catalog 0.6.31。见 [实测记录](docs/官网页头导航样式-实测.md)。

2026-11-23 官网功能模块上线状态迁移：新增 `site.module.online@1.0.0`（legacy-write-isolated）。模块 9978 online false→true→false；catalog 0.6.30。见 [实测记录](docs/官网功能模块上线状态-实测.md)。

2026-11-23 官网页头天气/会员数开关迁移：新增 `site.head.display@1.0.0`（legacy-write-isolated）。站点 869 两开关 false→true→false；catalog 0.6.29。见 [实测记录](docs/官网页头显示开关-实测.md)。

2026-11-23 官网页头 Logo 地址迁移：新增 `site.head.logo@1.0.0`（legacy-write-isolated）。站点 869 同值 Logo 保存并回查；catalog 0.6.28。见 [实测记录](docs/官网页头Logo-实测.md)。

2026-11-23 官网页头字体色/高度迁移：新增 `site.head.style@1.0.0`（legacy-write-isolated）。站点 869 字体色 #101010→#101011→#101010、高度 200→201→200；catalog 0.6.27。见 [实测记录](docs/官网页头字体色高度-实测.md)。

2026-11-23 官网页头背景色迁移：新增 `site.head.bgcolor@1.0.0`（legacy-write-isolated）。站点 869 背景色 #F9F9FA→#F9F9FB→#F9F9FA；catalog 0.6.26。见 [实测记录](docs/官网页头背景色-实测.md)。

2026-11-23 官网导航栏写入迁移：新增 `site.nav.update@1.0.0`（legacy-write-isolated）。站点 869 以同值 3 项导航验证 FORM 保存与结构回查；catalog 0.6.25。见 [实测记录](docs/官网导航栏更新-实测.md)。

2026-11-23 官网页尾联系方式内容迁移：新增 `site.footer.contact-info@1.0.0`（legacy-write-isolated）。站点 869 mobile/email/address 切换后恢复；catalog 0.6.24。见 [实测记录](docs/官网页尾联系方式内容-实测.md)。

2026-11-23 官网页尾背景色迁移：新增 `site.footer.bgcolor@1.0.0`（legacy-write-isolated）。站点 869 背景色 #0D0E0D→#0D0E0E→#0D0E0D；catalog 0.6.23。见 [实测记录](docs/官网页尾背景色-实测.md)。

2026-11-23 官网页尾联系方式开关迁移：新增 `site.footer.contact@1.0.0`（legacy-write-isolated）。站点 869 showContact true→false→true；catalog 0.6.22。见 [实测记录](docs/官网页尾联系方式开关-实测.md)。

2026-11-23 官网页头搜索开关写入迁移：新增 `site.head.update@1.0.0`（legacy-write-isolated）。站点 869 搜索 true→false→true；catalog 0.6.21。见 [实测记录](docs/官网页头搜索开关-实测.md)。

2026-11-23 官网页尾版权写入迁移：新增 `site.footer.update@1.0.0`（legacy-write-isolated）。站点 869 版权 xiehuiyi.com→xiehuiyi.com-test→xiehuiyi.com；catalog 0.6.20。见 [实测记录](docs/官网页尾版权更新-实测.md)。

2026-11-23 官网全局主题色写入迁移：新增 `site.global.update@1.0.0`（legacy-write-isolated）。站点 869 主题色 #0099ff→#0098fe→#0099ff；catalog 0.6.19。见 [实测记录](docs/官网全局主题色更新-实测.md)。

2026-11-23 文章栏目设置迁移：新增 `article.category.settings@1.0.0`（legacy-write-isolated）。测试栏目 121049 列表样式 1→2、显示时间 true→false 后恢复并删除；catalog 0.6.18。见 [实测记录](docs/文章栏目设置-实测.md)。

2026-11-23 文章栏目排序迁移：新增 `article.category.sort@1.0.0`（legacy-write-isolated）。测试栏目 121047 排序 51→1 后删除；该接口会重排同级整表；catalog 0.6.17。见 [实测记录](docs/文章栏目排序-实测.md)。

2026-11-23 文章栏目上线/下线迁移：新增 `article.category.online@1.0.0`（legacy-write-isolated）。测试栏目 121045 online 1→0→1 后删除；catalog 0.6.16。见 [实测记录](docs/文章栏目上线下线-实测.md)。

2026-11-23 文章栏目删除迁移：新增 `article.category.remove@1.0.0`（legacy-write-isolated）。测试栏目 121034 删除；catalog 0.6.15。见 [实测记录](docs/文章栏目删除-实测.md)。

2026-11-23 文章栏目编辑迁移：新增 `article.category.update@1.0.0`（legacy-write-isolated）。测试栏目 121033 改名后删除；catalog 0.6.14。见 [实测记录](docs/文章栏目编辑-实测.md)。

2026-11-23 文章栏目新增迁移：新增 `article.category.create@1.0.0`（legacy-write-isolated）。225 测试栏目 121031 创建后删除；catalog 0.6.13。见 [实测记录](docs/文章栏目新增-实测.md)。

2026-11-23 证书模板字段删除迁移：新增 `cert.template.field.remove@1.0.0`（legacy-write-isolated）。模板 4617 测试字段 14260250672570368 删除，字段数恢复 7；catalog 0.6.12。见 [实测记录](docs/证书模板字段删除-实测.md)。

2026-11-23 证书模板字段编辑迁移：新增 `cert.template.field.update@1.0.0`（legacy-write-isolated）。模板 4617 测试字段改名后删除，字段数恢复 7；catalog 0.6.11。见 [实测记录](docs/证书模板字段编辑-实测.md)。

2026-11-23 证书模板字段新增迁移：新增 `cert.template.field.save@1.0.0`（legacy-write-isolated）。模板 4617 新增输入框 14260160326619136 后删除，字段数恢复 7；catalog 0.6.10。见 [实测记录](docs/证书模板字段新增-实测.md)。

2026-11-20 活动列表只读迁移：新增 `activity.list@1.0.0`（legacy-isolated）。真实框架任务 6fdfcea9-eb99-4a68-9a7e-6466abc2b3af 返回 631 个活动；catalog 0.6.9。见 [验证边界](docs/活动列表只读-验证边界.md)。

2026-11-20 问卷迁移新增答卷分页、答卷统计和输入框／单选题保存，三个操作由 `questionnaire.form@1.0.0` 提供。必填与排序模块升级到 1.0.1，修正问卷资源域与分会身份。目录 0.6.8 共有 103 项接口契约、94 项业务能力。本批通过真实框架的离线任务验证。[模块用法与验证范围](questionnaire-form/README.md)

2026-11-20 问卷编辑/题目排序迁移：新增 `questionnaire.update@1.0.0`、`questionnaire.field.sort@1.0.0`（legacy-write-isolated）。问卷 10501 标题与题目“1”排序均切换后恢复；catalog 0.6.7。见 [编辑实测](docs/问卷编辑-实测.md)、[排序实测](docs/问卷题目排序-实测.md)。

2026-11-20 问卷题目必填迁移：新增 `questionnaire.field.required@1.0.0`（legacy-write-isolated）。问卷 10501 题目“1” required true→false→true；catalog 0.6.5。见 [实测记录](docs/问卷题目必填-实测.md)。

2026-11-20 问卷复制迁移：新增 `questionnaire.copy@1.0.0`（legacy-write-isolated）。源 10501 复制 10674 后全部清理，问卷总数恢复 179；catalog 0.6.4。见 [实测记录](docs/问卷复制-实测.md)。

2026-11-20 证书模板字段必填迁移：新增 `cert.template.field.required@1.0.0`（legacy-write-isolated）。模板 4617 证书编号 required false→true→false；catalog 0.6.3。见 [实测记录](docs/证书模板字段必填-实测.md)。

2026-11-20 证书模板字段配置只读迁移：新增 `cert.template.fields.inspect@1.0.0`（legacy-isolated）。模板 4617 的 formId 读取 1 页/7 字段；catalog 0.6.2。见 [实测记录](docs/证书模板字段只读-实测.md)。

2026-11-20 持证记录批量上线/下线迁移：新增 `cert.records.batch.online@1.0.0`（legacy-write-isolated）。模板 4116 两条记录 online true→false→true；catalog 0.6.1。见 [实测记录](docs/证书批量上线-实测.md)。

2026-11-20 问卷发布状态写迁移：新增 `questionnaire.publish@1.0.0`（legacy-write-isolated）。测试问卷 10501 状态 1→0→1；catalog 0.6.0。见 [实测记录](docs/问卷发布状态写-实测.md)。

2026-11-20 活动签到状态写迁移：新增 `activity.checkin.update@1.0.0`（legacy-write-isolated）。活动 18774 报名 14148535940943872 签到 1→0→1；catalog 0.5.99。见 [实测记录](docs/活动签到写-实测.md)。

2026-11-20 问卷新增草稿迁移：新增 `questionnaire.create@1.0.0`（legacy-write-isolated）。创建测试问卷 10668 后删除，总数恢复 179；catalog 0.5.98。见 [实测记录](docs/问卷新增草稿-实测.md)。

2026-11-20 活动签到统计只读迁移：新增 `activity.stats.inspect@1.0.0`（legacy-isolated）。活动 18774 报名 41、签到 5；catalog 0.5.97。见 [实测记录](docs/活动统计只读-实测.md)。

2026-11-20 发票详情只读迁移：新增 `invoice.detail.inspect@1.0.0`（legacy-isolated）。225 invoiceId 14231848098942976/notifyId 552651 详情读取；catalog 0.5.96。见 [实测记录](docs/发票详情只读-实测.md)。

2026-11-19 服务订单/开票状态只读迁移：新增 `invoice.orders.list@1.0.0`（legacy-isolated）。225 total=2877、totalFee=1643814.95；catalog 0.5.95。见 [实测记录](docs/发票订单只读-实测.md)。

2026-11-19 活动参会者列表只读迁移：新增 `activity.participants.list@1.0.0`（legacy-isolated）。225 活动 18774 total=41、首页 20 行；catalog 0.5.94。见 [实测记录](docs/活动参会者只读-实测.md)。

2026-11-19 活动详情只读迁移：新增 `activity.detail.inspect@1.0.0`（legacy-isolated）。225 活动 18774/5.14活动测试详情读取；catalog 0.5.93。见 [实测记录](docs/活动详情只读-实测.md)。

2026-11-19 问卷删除迁移：新增 `questionnaire.delete@1.0.0`（legacy-write-isolated）。新建测试问卷 10667 后删除，总数恢复 179；catalog 0.5.92。见 [实测记录](docs/问卷删除-实测.md)。

2026-11-19 问卷题目只读迁移：新增 `questionnaire.questions.inspect@1.0.0`（legacy-isolated）。formId 14159611721031680 读取 1 页/2 题；catalog 0.5.91。见 [实测记录](docs/问卷题目只读-实测.md)。

2026-11-19 问卷详情只读迁移：新增 `questionnaire.detail@1.0.0`（legacy-isolated）。225 问卷 10501/测试11.5 详情读取；catalog 0.5.90。见 [实测记录](docs/问卷详情只读-实测.md)。

2026-11-19 问卷列表只读迁移：新增 `questionnaire.list@1.0.0`（legacy-isolated）。225 问卷 count=179、首页 20 行；catalog 0.5.89。见 [实测记录](docs/问卷列表只读-实测.md)。

2026-11-19 官网页尾配置只读迁移：新增 `site.footer.inspect@1.0.0`（legacy-isolated）。225/869 读取 copyright=xiehuiyi.com、mobile=021-65607535；catalog 0.5.88。见 [实测记录](docs/官网页尾配置只读-实测.md)。

2026-11-19 官网全局配置只读迁移：新增 `site.global.inspect@1.0.0`（legacy-isolated）。225/869 读取 themeColor=#0099ff、menuStyleType=3；catalog 0.5.87。见 [实测记录](docs/官网全局配置只读-实测.md)。

2026-11-19 持证记录批量删除迁移：新增 cert.records.batch.delete@1.0.0（legacy-write-isolated）。测试模板 4617 的两条记录删除，total 2→0；catalog 0.5.86。见 [实测记录](docs/证书批量删除-实测.md)。

2026-11-19 会员批量分配管理员迁移：新增 member.batch.allocate-admin@1.0.0（legacy-write-isolated）。测试会员 12477514702462977 代表人↔聂硕并恢复；catalog 0.5.85。见 [实测记录](docs/会员批量分配管理员-实测.md)。

2026-11-19 会员批量生成编号迁移：新增 member.batch.member-no@1.0.0（legacy-write-isolated）。测试会员 12477514702462977 生成编号 03520260016Q；catalog 0.5.84。见 [实测记录](docs/会员批量生成编号-实测.md)。

2026-11-19 会员批量已缴费至迁移：新增 member.batch.payed-to@1.0.0（legacy-write-isolated）。测试会员 12477514702462977 已缴费至 2026-06-01→2028-06-01→恢复；catalog 0.5.83。见 [实测记录](docs/会员批量已缴费至-实测.md)。

2026-11-19 会员批量到期时间迁移：新增 `member.batch.expire@1.0.0`（legacy-write-isolated）。测试会员 12477514702462977 到期时间设为 2027-06-01 并回查；catalog 0.5.82。见 [实测记录](docs/会员批量到期时间-实测.md)。

2026-11-19 会员批量退会迁移：新增 member.batch.depart@1.0.0（legacy-write-isolated）。两个测试会员批量退会并逐项回查，会员总数 600；catalog 0.5.81。见 [实测记录](docs/会员批量退会-实测.md)。

2026-11-19 会员任职机构/职务修改迁移：新增 member.offers.transfer@1.0.0（legacy-write-isolated）。测试 offer 14238931307925504 改任秘书长并清理；catalog 0.5.80。见 [实测记录](docs/任职离任-实测.md)。

2026-11-19 会员任职批量离任迁移：新增 member.offers.batch.depart@1.0.0（legacy-write-isolated）。两个测试 offer 批量离任并清理，offer 总数 57；catalog 0.5.79。见 [实测记录](docs/任职离任-实测.md)。

2026-11-19 会员任职快速添加迁移：新增 member.offers.quick.create@1.0.0（legacy-write-isolated）。个人测试会员 14226370150223872 职务 49547 创建 offer 14238823020503040，随后删除；catalog 0.5.78。见 [实测记录](docs/任职离任-实测.md)。

2026-11-19 会员任职离任/删除迁移：新增 `member.offers.depart@1.0.0` 与 `member.offers.delete@1.0.0`（legacy-write-isolated）。离任 offer 14238726148268032（1→0），删除测试 offer 14238738664673280（total 58→57）；catalog 0.5.77。见 [实测记录](docs/任职离任-实测.md)。

2026-11-19 会员跟进更新迁移：新增 `member.follows.update@1.0.0`（legacy-write-isolated）。测试记录 14238433811316736 发布时间 14:45→14:50，随后删除；catalog 0.5.75。见 [实测记录](docs/会员跟进新建与删除-实测.md)。

2026-11-19 会员跟进新建/删除迁移：新增 `member.follows.create@1.0.0` 与 `member.follows.delete@1.0.0`（legacy-write-isolated）。测试会员新建 follow 14238129834299392，total 129→130→129；catalog 0.5.74。见 [实测记录](docs/会员跟进新建与删除-实测.md)。

2026-11-19 会员区域树只读迁移：新增 `member.regions.list@1.0.0`（legacy-isolated）。225 返回 34 省级 / 4091 节点；catalog 0.5.72。见 [迁移记录](docs/插件化基础框架-业务迁移-会员区域树.md)。

2026-11-18 会员跟进记录只读迁移：新增 `member.follows.list@1.0.0`（legacy-isolated）。225 第一页 total=129、20 条；catalog 0.5.71。见 [迁移记录](docs/插件化基础框架-业务迁移-会员跟进记录.md)。

2026-11-18 会员跟进类型只读迁移：新增 `member.follows.types.list@1.0.0`（legacy-isolated）。225 读取 7 个启用类型；catalog 0.5.70。见 [迁移记录](docs/插件化基础框架-业务迁移-会员跟进类型.md)。

2026-11-18 文章批量取消定时迁移：新增 `article.schedules.cancel@1.0.0`（legacy-write-isolated）。测试文章 2500298 先定时后取消，回查 status=0，随后删除；catalog 0.5.69。见 [迁移记录](docs/插件化基础框架-业务迁移-文章批量取消定时.md)。

2026-11-18 文章批量定时发布迁移：新增 `article.schedules.create@1.0.0`（legacy-write-isolated）。两篇测试文章 2500290/2500291 设置未来发布时间并回查，随后删除；catalog 0.5.68。见 [迁移记录](docs/插件化基础框架-业务迁移-文章批量定时发布.md)。

2026-11-18 文章定时发布扩展：`article.edit@1.2.0` 支持未来 `publishTime` + `publishStatus=1`。测试文章 2500278 设置 2026-11-19 10:00:00 并回查，随后删除；catalog 0.5.67。见 [迁移记录](docs/插件化基础框架-业务迁移-文章定时发布.md)。

2026-11-18 文章复制写迁移：新增 `article.copy@1.0.0`（legacy-write-isolated）。源 2500268 复制出 2500274，随后源与全部副本删除，列表剩余 0；catalog 0.5.66。见 [迁移记录](docs/插件化基础框架-业务迁移-文章复制.md)。

2026-11-18 持证记录图片清除迁移：新增 `cert.records.image.clear@1.0.0`（legacy-write-isolated）。测试记录 14192461275729921 清除图片后回查为空，再用 cert.images.update 恢复原图；catalog 0.5.65。见 [迁移记录](docs/插件化基础框架-业务迁移-持证记录图片清除.md)。

2026-11-18 持证记录单字段更新迁移：新增 `cert.records.field.update@1.0.0`（legacy-write-isolated）。测试记录 14192461275729921 证书编号 G010→G010-MODULE→G010；catalog 0.5.64。见 [迁移记录](docs/插件化基础框架-业务迁移-持证记录单字段更新.md)。

2026-11-18 持证记录颁发状态迁移：新增 `cert.records.status.update@1.0.0`（legacy-write-isolated）。测试记录 14192461275729921（模板 3591）1→0→1，两次回查一致；catalog 0.5.63。见 [迁移记录](docs/插件化基础框架-业务迁移-持证记录颁发状态.md)。

2026-11-18 会员退会写迁移：新增 `member.depart@1.0.0`（legacy-write-isolated）。按授权测试会员：单位 12296714303705088（测试手机11111）、个人 14232250511151104（测试6号）先后退会，回查 absent；会员数 607→605；catalog 0.5.62。见 [迁移记录](docs/插件化基础框架-业务迁移-会员退会.md)。

2026-11-18 多篇文章草稿创建写迁移：新增 `article.drafts.create@1.0.0`（legacy-write-isolated）。225 创建草稿 2500225/2500226 并核验，随后删除；catalog 0.5.61。见 [迁移记录](docs/插件化基础框架-业务迁移-多篇草稿创建.md)。

2026-11-18 文章正文上传写迁移：新增 `article.body.upload@1.0.0`（legacy-write-isolated）。225 测试文章 2500222 上传新正文并回查，临时文章 2500224 删除，目标随后删除；catalog 0.5.60。见 [迁移记录](docs/插件化基础框架-业务迁移-文章正文上传.md)。

2026-11-18 文章正文替换写迁移：新增 `article.body.edit@1.0.0`（legacy-write-isolated）。225 测试文章 2500135 正文替换并回查，恢复原 URL 后删除；catalog 0.5.59。见 [迁移记录](docs/插件化基础框架-业务迁移-文章正文替换.md)。

2026-11-18 会员任职详情只读迁移：新增 `member.offers.detail@1.0.0`（legacy-isolated）。225 任职 13320338086264832 详情完成；catalog 0.5.57。见 [迁移记录](docs/插件化基础框架-业务迁移-会员任职详情.md)。

2026-11-18 文章标题/摘要/栏目编辑写迁移：新增 `article.edit@1.1.0`（legacy-write-isolated）。225 测试文章 2500089 标题编辑、2500106 栏目切换并恢复，随后删除；catalog 0.5.58。见 [迁移记录](docs/插件化基础框架-业务迁移-文章编辑.md)。

2026-11-18 文章上线/下线写迁移：新增 `article.publish@1.0.0`（legacy-write-isolated）。225 草稿 2500002 上线/下线均核验，随后删除；catalog 0.5.55。见 [迁移记录](docs/插件化基础框架-业务迁移-文章上线下线.md)。

2026-11-18 文章删除写迁移：新增 `article.delete@1.0.0`（legacy-write-isolated）。225 删除测试草稿 2499984，errno=0，回查 count=0；catalog 0.5.54。见 [迁移记录](docs/插件化基础框架-业务迁移-文章删除.md)。

2026-11-18 文章草稿创建写迁移：新增 `article.draft.create@1.0.0`（legacy-write-isolated）。225 创建草稿 2499962 并核验，随后删除回查 count=0；catalog 0.5.53。见 [迁移记录](docs/插件化基础框架-业务迁移-文章草稿创建.md)。

2026-11-18 新闻文章摘要导出只读迁移：新增 `article.news.export@1.0.0`（legacy-isolated）。225 导出 2782 篇、56 栏目；catalog 0.5.52。见 [迁移记录](docs/插件化基础框架-业务迁移-文章摘要导出.md)。

2026-11-17 证书模板详情与个人字段只读迁移：新增 `cert.templates.detail@1.0.0`、`person.fields.list@1.0.0`（legacy-isolated）。225 模板 4307 详情与用户 12991920638873600 字段页面完成；catalog 0.5.51。见 [迁移记录](docs/插件化基础框架-业务迁移-证书模板详情与个人字段.md)。

2026-11-17 会员任职列表只读迁移：新增 `member.offers.list@1.0.0`（legacy-isolated）。225 任职 total=7；catalog 0.5.50。见 [迁移记录](docs/插件化基础框架-业务迁移-会员任职列表.md)。

2026-11-17 会员导出任务写迁移：新增 `member.export@1.0.0`（legacy-write-isolated）。225 单字段导出任务请求 errno=0，验证级别 request-only；catalog 0.5.49。见 [迁移记录](docs/插件化基础框架-业务迁移-会员导出.md)。

2026-11-17 证书图片更新迁移：新增 `cert.images.preview@1.0.0`（legacy-isolated）与 `cert.images.update@1.0.0`（legacy-write-isolated）。225 证书 `000001` 经预览、替换、恢复原图，两个写任务 verified/audit passed，净变化 0。catalog 0.5.48。见 [迁移记录](docs/插件化基础框架-业务迁移-证书图片预览.md)。

2026-11-17 会员缴费记录导入写迁移：新增 `member.fees.import@1.0.0`（legacy-write-isolated）。225 单行单位会员缴费记录导入成功，errno=0/totalError=0，回查 total=1；catalog 0.5.46。见 [迁移记录](docs/插件化基础框架-业务迁移-会员缴费记录.md)。

2026-11-17 证书模板只读迁移：新增 `cert.templates.list@1.0.0`（legacy-isolated）。225 人员模板 178 个；catalog 0.5.45。见 [迁移记录](docs/插件化基础框架-业务迁移-持证记录列表.md)。

2026-11-17 持证记录详情只读迁移：新增 `cert.records.detail@1.0.0`（legacy-isolated）。225 记录 14041077844938753 详情完成，certId=4307；catalog 0.5.44。见 [迁移记录](docs/插件化基础框架-业务迁移-持证记录列表.md)。

2026-11-17 持证记录只读迁移：新增 `cert.records.list@1.0.0`（legacy-isolated）。225 证书模板 4307 前 5 条记录，total=5。catalog 0.5.43。见 [迁移记录](docs/插件化基础框架-业务迁移-持证记录列表.md)。

2026-11-17 官网公共配置/导航写验证：`site.build` 完成 225/site 869 导航顺序写入与恢复（98,70,99 → 恢复 70,98,99），并完成 head `navFontSize` 14→15→14；四次 verify 均通过；公共 global 写入因缺少 floatImage 契约被阻止。证据见 [导航迁移记录](docs/插件化基础框架-业务迁移-官网导航写.md)。

2026-11-17 电子会刊分类只读迁移：新增 `journal.categories@1.0.0`（legacy-isolated）。225 会刊分类 6 项。catalog 0.5.42。见 [迁移记录](docs/插件化基础框架-业务迁移-电子会刊分类.md)。

2026-11-17 电子会刊编辑写迁移：新增 `journal.edit@1.0.0`（legacy-write-isolated）。225 测试草稿 14227324657143808 标题编辑并回查，随后删除，会刊总数恢复 44。catalog 0.5.41。见 [迁移记录](docs/插件化基础框架-业务迁移-电子会刊编辑.md)。

2026-11-17 电子会刊删除写迁移：新增 `journal.delete@1.0.0`（legacy-write-isolated）。225 删除测试草稿 14227296714039296，会刊总数 45→44，列表回查目标消失。catalog 0.5.40。见 [迁移记录](docs/插件化基础框架-业务迁移-电子会刊删除.md)。

2026-11-17 会员缴费记录只读迁移：新增 `member.fees.inspect@1.0.0`（legacy-isolated）。225 测试会员缴费记录 total=0，完整报告留任务 work。catalog 0.5.39。见 [迁移记录](docs/插件化基础框架-业务迁移-会员缴费记录.md)。

2026-11-17 电子会刊新增写迁移：新增 `journal.publish@1.0.0`（legacy-write-isolated）。225 单 PDF 草稿新增任务 `3e36e118-4483-4c30-a274-7328b3c3c513` 完成，会刊 **14227117550751744** 草稿，总数 44→45。catalog 0.5.38。见 [迁移记录](docs/插件化基础框架-业务迁移-电子会刊新增.md)。

2026-11-17 会员标签组只读迁移：新增 `member.tags.list@1.0.0`（legacy-isolated）。225 标签组 5 个 / 标签 10 个。catalog 0.5.37。见 [迁移记录](docs/插件化基础框架-业务迁移-会员标签组.md)。

2026-11-17 会员标签写迁移：新增 `member.tags.update@1.0.0`（legacy-write-isolated）与 `member-tags-cli.cjs`。225 测试会员完成 add/remove 标签 10602 恢复闭环，各 writeCount=1，最终无标签。catalog 0.5.36。见 [迁移记录](docs/插件化基础框架-业务迁移-会员标签.md)。

2026-11-17 会员字段元数据只读迁移：新增 `member.fields.list@1.0.0`（legacy-isolated）与 `member-meta-cli.cjs`。225 个人会员 2 页面 / 75 字段，完整报告留任务 work。catalog 0.5.35。见 [迁移记录](docs/插件化基础框架-业务迁移-会员字段元数据.md)。

2026-11-17 会员 Excel 导入写迁移：新增 `member.import@1.0.0`（legacy-write-isolated）。225 单行单位会员导入任务 `c7665641-7d63-430d-9aa8-6bd45b08ff50` 完成，预检 1 行、确认成功、回查会员 **14226973756051457**（`单位会员`）。catalog 0.5.34。见 [迁移记录](docs/插件化基础框架-业务迁移-会员导入.md)。

2026-11-17 文章栏目树只读迁移：新增 `article.categories@1.0.0`（legacy-isolated），225 栏目树 64 项。catalog 0.5.33。见 [迁移记录](docs/插件化基础框架-业务迁移-文章列表与详情.md)。

2026-11-17 文章列表/详情只读迁移：新增 `article.list@1.0.0`、`article.detail@1.0.0`（legacy-isolated）与只读 `article-read-cli.cjs`。225 列表 count=2758（当前页 2 条）、文章 2498735 详情均完成。catalog 0.5.32。见 [迁移记录](docs/插件化基础框架-业务迁移-文章列表与详情.md)。

2026-11-17 电子会刊列表只读迁移：新增 `journal.list@1.0.0`（legacy-isolated），包装 `journal-cli.cjs list`。225 任务 `da3c4204-7cd5-49e2-8344-98103ec810c0` 完成，44 条会刊、`hasUnKnownTag=false`。catalog 0.5.31。见 [迁移记录](docs/插件化基础框架-业务迁移-电子会刊列表.md)。

2026-11-17 会员列表只读迁移：新增 `member.list@1.0.0`（legacy-isolated）与只读 `member-list-cli.cjs`。225 `page=1,size=2` 任务 `0d13d385-6dbf-4806-b9e3-70a8db954389` 完成，`count=606`、当前页 2 条。catalog 0.5.30。见 [迁移记录](docs/插件化基础框架-业务迁移-会员列表.md)。

2026-11-17 会员字段更新写迁移：新增 `member.fields.update@1.0.0`（legacy-write-isolated）。225 测试会员 **14226370150223872** 的单位名称已从空改为测试值并恢复为空；更新/恢复任务均 1/1 verified、各 writeCount=1。catalog 0.5.29。见 [迁移记录](docs/插件化基础框架-业务迁移-会员字段更新.md)。

2026-11-17 会员读写迁移：新增 `member.inspect@1.0.1`（legacy-isolated）与 `member.create@1.0.0`（legacy-write-isolated）。225 创建个人会员 **14226370150223872** 并由会员列表/`member.inspect` 回查；读模块 75 字段 / 66 等级 / 2 supported。catalog 0.5.28。测试会员未删除。见 [迁移记录](docs/插件化基础框架-业务迁移-会员读写.md)。

2026-11-17 相册下线写迁移：新增 `album.unpublish@1.0.0`（legacy-write-isolated），225 相册 **19167/19169** 均恢复为草稿（before 1/after 0、各 writeCount=1、detail 回查 publishStatus=0）。root `album-api` 的请求注入已补上 unpublish；旧 publish 保留。catalog 0.5.27。见 [迁移记录](docs/插件化基础框架-写业务迁移-相册下线.md)。

2026-11-17 相册发布写迁移：新增 `album.publish@1.0.1`（legacy-write-isolated），225 相册 **19169** 发布成功（`writeCount=1`、before 0/after 1、detail 回查 `publishStatus=1`）。首次 1.0.0 任务已实际发布 19167 但因解析缺陷被判 failed，1.0.1 修复；两个测试相册当前均已发布且无模块下线步骤。见 [迁移记录](docs/插件化基础框架-写业务迁移-相册发布.md)。

2026-11-17 第二批只读业务迁移：新增 `person.detail`、`album.list`、`album.detail`、`site.inspect` 四个 `legacy-isolated` 模块；旧入口不变。225 真实只读与旧入口逐字段/摘要一致：个人详情 userId 14221423798800384、相册列表 count=92、相册 19167 详情、site869 完整盘点 digest e4377d9e…。catalog 升至 0.5.25。见 [迁移记录](docs/插件化基础框架-只读业务迁移-个人详情相册官网.md)。

2026-11-17 0.12.0 正式验收：发布闭包 273 文件（contentHash `8e165c4e…`），源码/独立包各 **242/242**，跨阶段各 **8/8**，VHDX 整卷两侧 verified；矩阵 **33 covered / 0 partial**，`--require-complete` 通过；I20 宿主拔电边界按 reviewed carry-forward 沿用 0.10.0 真实拔电证据（未重跑）。见 [0.12.0 验收记录](docs/插件化基础框架0.12.0验收.md)。

2026-11-16 写业务迁移：framework **0.12.0** 新增 `legacy-write-isolated` 边界，`album.create`、`article.migrate`、`site.build` 模块接入，旧入口不变。225 真实写入：album 草稿 **19167**（writeCount=2）、article 已发布 **2498735**（categoryId 106666，contentVerified）均回查通过；site 在删除重复栏目 90185（保留导航引用的 88880）后完成模块 9979 标题写入与恢复（两份任务均 4/4，恢复后盘点语义一致）。写入事实由旧执行器持有，`status` 显示 `executionBoundary=legacy-write-isolated`、`writeTracking=legacy-executor`。见 [写业务迁移记录](docs/插件化基础框架-写业务迁移-album-article-site.md)。

2026-11-16 首个只读业务迁移：framework **0.11.0** 新增 `legacy-isolated` 只读执行边界；`person.list@1.0.2` 模块与 `node xhy.cjs person-read` 薄入口可用，旧 `person-cli.cjs` 不变。`status` 显示 `executionBoundary=legacy-isolated`，凭据和网络仍由原执行器持有；225 单页真实只读与旧入口结果一致。0.10.0 的 33 项矩阵仍绑定 0.10.0 闭包。见 [迁移记录](docs/插件化基础框架-只读业务迁移-个人列表.md)。

2026-11-16 原条款验收收口：按用户明确范围，不将额外硬件故障认证纳入验收；I01—I20、C01—C13 原要求均保持不变。I20 的共享磁盘/宿主/后端故障、受影响状态、收据保留及不误报其他任务正常均已有证据，现标为 covered，矩阵 33 项范围内覆盖、无剩余条款缺口。F5 按首个纯本地文章模块的独立交付、旧入口兼容和原任务恢复验收；严格模式结果与交付报告见 outputs/framework-original-acceptance-20261116/。以下为历史记录，旧报告保留不改。

2026-11-16 正式矩阵整合：framework-acceptance 新增 --host，I20 正式引用本机真实拔电后的 completed、artifact、after-send 三类原任务证据；源码/独立包与两轮恢复分别绑定，不重跑任务或重发写入。矩阵保持 32 项范围内覆盖、1 项局部覆盖，剩余仅为其他硬件持久化边界，已删除“宿主未实测”的旧缺口。F5 Skill 验收传递同一宿主证据，局部交付与完整门槛仍分开报告。当前报告目录：outputs/framework-matrix-host-20261116/。以下记录保留历史范围。

2026-11-16 掉电证据复核：新增只读 framework-host-audit 入口，绑定现场拔电说明、原检查点、两轮恢复证据、原任务文件和当前进程状态；不重新提交或核验任务。宿主拔电恢复已实测，剩余范围为其他硬件持久边界及宿主证据正式纳入阶段矩阵。原 I20/F5 门槛仍分别报告，详见宿主核验说明。

2026-11-16 宿主跨启动实测：用户报告已现场断电并开机，系统记录 09:30:35（北京时间）新启动及 Kernel-Power 41。源码/独立包 6 个原任务完成两轮、共 24 次核验，写入各保持 1 次、零重发；原计划、产物和版本引用完整，写任务 needsReview/pending 保留。现场操作者确认直接拔掉台式机电源插头，且无 UPS 或电池供电；确切断电时刻未提供。现场说明与系统非正常启动记录共同支持本轮真实掉电恢复验证，不推广为全部硬件持久性保证。I20/F5 正式门槛保持未完成。证据：outputs/framework-host-powerloss-20261116-01/verification-summary-v2.json。以下记录保留各批次当时范围。

2026-11-16 I20 试验清理修复：短时限复现合成 after-send 暂停在 worker 超时后仍保留监护进程，宿主试验现增加独立到期清理。窗口到期、准备命令中断和显式停止均检查原进程归属；清理不重发写入、不退役未决引用。框架 0.10.0 与业务模块保持原字节，真实掉电仍按用户安排暂缓。见 [操作与验证](docs/插件化基础框架I20跨启动核验工具.md)；汇总：outputs/framework-host-expiry-20261116/verification-summary.json。

2026-11-15 I20 宿主核验准备：新增 prepare/status/recover 和独立进程演练入口，保存跨启动检查点并核对原任务、日志、产物、收据和版本引用。源码及独立包各 3 个任务通过进程中断后重复核验，缺少清理凭据保持待复核，写入不重发。本批未执行真实重启或掉电，I20 与 F5 正式门槛不变。见 [操作与证据边界](docs/插件化基础框架I20跨启动核验工具.md)；汇总：outputs/framework-host-20261115/verification-summary.json。

2026-11-15 F5c Skill 与恢复：文章 Skill 增加离线转换指引，沿用同一适配器及固定的 framework 0.10.0 / article.wechat-input 1.0.0。补充源码/独立导出包的版本停用、合成升级、监护进程中断与并行任务产物验证；本地交付和全阶段门槛分别报告。I20 宿主掉电与硬件持久性仍未验收，F5 正式退出保持未完成。见 [交付及恢复范围](docs/插件化基础框架F5Skill交付与恢复验收.md)；最终证据：outputs/framework-f5c-20261115/verification-summary.json。以下保留历史记录。

2026-11-14 F5b 统一入口：新增 **xhy article-convert** 薄分组，复用原适配器、article.wechat-input 1.0.0 和 framework 0.10.0。公共结果保留原任务状态、接收未知与待复核条件；完整分发增加入口与模块，从仓库外独立安装验证。旧 CLI 基线仅增加 help 提示；I20 宿主掉电/硬件持久性及 F5 正式退出仍未完成。见 [本批命令与结果语义](docs/插件化基础框架F5根CLI接入.md)，最终证据为 outputs/framework-f5b-20261114/verification-summary.json。以下保留历史记录。

2026-11-13 F5a 离线试迁移：新增 **article.wechat-input 1.0.0** 独立模块与 article-convert-cli.cjs，复用保持原字节的 framework 0.10.0。真实隔离任务、跨语言工作流及旧 CLI 产物对照均已验证；原任务固定执行器，失败/取消/损坏产物不导出。每批最多 15 篇、请求 512 KiB，无登录或生产请求。I20 缺口及正式阶段门槛保持未完成，根 CLI 正式接入尚未执行。见 [本批交付与边界](docs/插件化基础框架F5本地文章模块试迁移.md)；最终证据：outputs/framework-f5a-20261113/verification-summary.json。以下保留历史记录。

2026-11-13 框架保持 **0.10.0**：源码与包外独立安装各完成真实 VHDX 整卷只读、写入后整卷离线两项故障演练；恢复只核验原任务，写调用保持 1 次，缺少清理凭据时 pending 不释放。验收器新增 --volume 并检查探针、收据、脚本摘要及卸载结果。I20 尚缺宿主掉电/整机失效/硬件持久性证据，完整门槛仍为 false。F5 已选出纯标准库的文章输入转换候选并完成原入口/单文件迁出对照，尚未迁移为框架模块。见 [本批范围与命令](docs/插件化基础框架I20整卷故障与迁移准备.md)；最终证据：outputs/framework-i20-20261113/verification-summary.json。以下保留历史记录。

2026-11-08 框架 **0.10.0**：workflow prepare 新增 --simulation，按节点固定独立假服务的合成写绑定；未知写入阻止后处理，resume 只核验原任务且不重发。节点状态返回 effects/unresolvedEffects，观察写未决仍使整体 needsReview，普通观察失败保留主结果。内部计划升为 v3；无生产身份或业务请求，旧任务使用原执行器。C07 的合成端到端范围已实现，最终矩阵和测试数量以本批验证报告为准；I20 系统级故障及 F5 仍待完成。 见 [操作与范围](docs/插件化基础框架F4合成写工作流与后处理.md)；最终证据：outputs/framework-f4f-20261108/verification-summary.json。以下保留历史记录。

2026-11-08 跨阶段补测：框架保持 **0.9.0**，新增真实交互 Edge 保留和同调用两个真实 worker attempt 的隔离演练。矩阵更新为 **31 项范围内证据齐全、2 项局部覆盖**，剩余 I20 系统级故障与 C07 外部写工作流后处理；完整阶段门槛和 F5 仍未完成。执行器未新增自动重试，本轮没有生产请求。 见 [矩阵与边界](docs/插件化基础框架跨阶段验收矩阵.md)；最终证据：outputs/framework-f4e-20261107/verification-summary.json。以下保留历史记录。

2026-11-07 跨阶段验收补充：框架运行版本保持 **0.9.0**，完成 33 项 I/C 证据矩阵及自动核对，补充坏模块与未声明依赖的源码/包外负向演练。29 项在声明范围内证据齐全，I05/I11/I20/C07 保持局部覆盖，完整阶段门槛与 F5 迁移尚未完成。 详见 [矩阵与命令](docs/插件化基础框架跨阶段验收矩阵.md)；最终证据位于 outputs/framework-f4d-20261107/verification-summary.json。以下保留历史范围。

2026-11-07 插件框架 **0.9.0**：workflow 节点新增 select.extension/properties/mode，按已验证上游结果选择唯一贡献者；required 参与决定，observe 等待并隔离普通失败。prepare 冻结全部候选及身份/服务，start/resume 实际执行本地或合成只读任务；无生产身份和 --submit。未知不转成功，恢复不重选或重跑。完整跨阶段退出审查与 F5 仍待推进，见 [本批记录](docs/插件化基础框架F4动态扩展与结果隔离.md)。以下条目保留历史范围。

2026-11-07 插件框架 **0.8.0**：F4 增加作用域 ServiceBroker、合成身份与只读服务，task submit / workflow prepare 可加 --identity（仅 synthetic）；Profile 用 platformProviders 固定实例，simulation identities 写本地测试配置，simulation provider 只读导出元数据。错误、取消和服务重启均不重试或自动换身份。无生产身份与 --submit。动态扩展点、F5、完整跨阶段矩阵和系统级存储/掉电仍待推进，详见 [本批记录](docs/插件化基础框架F4作用域服务与合成身份.md)。以下日期条目保留历史范围。

2026-11-06 插件框架 **0.7.0**：F4 首批增加本地 DAG 的 prepare/start/status/cancel/resume、跨语言输入映射、有限并发及失败分支隔离。恢复认领原子任务，不自动重跑；状态未知保留待核验及并发占用。无生产身份与 --submit。作用域服务、动态扩展点、F5 迁移及系统级存储/掉电未验收，详见 [本批记录](docs/插件化基础框架F4本地工作流与断点调度.md)。以下日期条目保留历史范围。

2026-11-06 插件框架 **0.6.0**：F3 增加独立假服务进程 `simulation start/status/stop`、结清及清理已确认后的 pending 引用退役、真实共享目录禁写演练。仍无业务身份、生产请求或 --submit；未知效果、核验失败、清理未知继续保护原版本。F4/F5 尚未实施，系统级存储/掉电未验收，详见 [本批记录](docs/插件化基础框架F3独立服务与引用退役.md)。

2026-11-06 插件框架 **0.5.0**：F3 首批增加持久日志、产物提交、`--submission-id`、`task reconcile` 与显式本地假写服务。status 从日志重建，reconcile 只核验、不重启 worker 或重发写入；pending 阻止同资源新写及原版本卸载。无生产身份和 --submit 参数；完整 F3 验收、F4 工作流与 F5 业务迁移尚未完成，详见 [F3 记录](docs/插件化基础框架F3持久化与效果核验.md)。

2026-11-05 插件框架：**0.3.0** 已实现 F1b 静态契约、版本仓库及 Node/Python 协议 SDK，增加 `protocol demo --python <解释器>` 合成演示；框架源目录 132 项测试通过。Core 4.1.0、Loader/Include 1.1.0 保持精确锁定，Python 使用 3.14.7 标准库隔离模式。命令见 [framework 使用说明](framework/README.md)，本批范围见 [跨语言记录](docs/插件化基础框架F1b跨语言协议与SDK.md)。通用业务调用、Windows Job 隔离、持久化和工作流仍待 F2—F4；现有业务仍按下表入口使用。

2026-10-29 设计入口修正：默认依据目标协会自身品牌、真实内容和需求自由设计，不主动搜索或打开其他协会网站，也不为探索配置参数查询其他协会后台。只有用户指定设计参考对象时才进入参照设计；文章来源不自动成为视觉参考。保留“整体设计 → 公共配置接管 → 清理重复模块 → 跨页验收”，顶部背景依据本次整体风格自主设计。 这是Skill编排约定；发布与安装结果以对应分发验收记录为准。

2026-10-29 官网完整搭建编排：先用首页模块形成整体视觉，再按风格制作顶部背景图、通过global/head/navigation/foot接管公共部分；接管验证后另起运行清理重复顶部/底部，逐项核对内容去向及跨页效果。见[分阶段搭建](skills/association-homepage/references/staged-build.md)和[技术排障](skills/association-homepage/references/cases.md)。复用site-cli现有能力，普通身份、默认预览、--submit写入；本次仅文档与历史资料离线复核，无新增生产实测或安装包发布。

2026-10-28 官网公共配置：`site-cli.cjs plan/prepare/apply`支持方案中`initializePublicSettings`显式初始化null配置，普通身份、默认只读、`--submit`写入；已有配置支持allowCopy和空navSingleWidth。初始化不能自动恢复null。992变更已恢复，990初始化后按用户授权保留默认配置及120px导航项宽度例外；宣传语候选未回显、不视为可用。见[初始化与字段验证](docs/协会官网公共配置初始化与字段验证.md)。

2026-10-28 官网流程修复：`audit-template`从计划生成矩阵；`review-prepare`离线生成链头、摘要和报告（未评审保持partial）；`observe-run`独立只读观察旧任务，不清pending；`resolve-run`定位已保留原执行器，不自动续写。局部更新检查真实依赖，报告核对约定覆盖。当前参数统一见[操作手册](docs/协会官网工具使用说明.md)，验证边界见[修复记录](docs/协会官网流程审查修复.md)。

> 当前实现阶段与发布证据统一见 [实现进度](docs/实现进度.md)；历史阶段文档保留当时范围，不作为最新状态。

2026-10-28 W7：`xhy.cjs site <原site-cli命令及参数>`统一调用同一业务核心，`operation preview site.build`需input/snapshot/run-dir；官网apply/resume默认只读，submit才写。首页Skill支持独立runtime。`scripts/site-evidence-recheck.cjs --root 证据根 --input 显式路径映射 --out 新复核文件`完全离线，不续跑或改绑旧任务。见[W7说明](docs/协会官网W7统一入口与发布验收.md)。

2026-10-27 官网W6：参照源站、自由设计、调整已有官网统一使用[association-homepage](skills/association-homepage/SKILL.md)编排site-cli，普通身份，计划/准备离线、apply/resume默认只读且--submit写入；仅预览不进入写阶段。capabilities/v2区分29种知识条目与0/3/4/5/19实际适配。范围和证据见[W6验收](docs/协会官网W6三流程与端到端验收.md)。

2026-10-27 官网W5：`site-cli.cjs restore-plan/restore-prepare/report`已补混合公共配置/资源恢复验收，迭代报告汇总历史资源收据；visual-review/v2可凭用户指令精确排除指定视觉问题，返回completed-with-exclusions并保留原finding。报告完全离线，恢复执行仍需普通协会身份与--submit；不恢复已删对象或删除COS资源。详见[混合恢复与范围验收](docs/协会官网W5混合恢复与范围验收.md)。

专家工具已修复引用属性、同名字段标记、缺失子表列、行数限制和命令参数传递，增加写前意图与分阶段上传收据；默认预览、原身份要求与新运行目录约束不变。恢复和离线验证范围见 [审查修复说明](专家字段与申请表模板-使用说明.md#审查修复与恢复边界)。

专家流程补充修复：同计划共享新池字段仅创建一次；含模板的 verify 需原 run-dir、匹配的计划/身份报告和模板哈希，证据缺失不能通过。此轮仅离线验证。

更新：2026-09-28。用于助手选择工具，不是已经实现的自然语言路由程序。实际选型还需读取相应文档及当前代码。

状态含义：**专用工具**有对应命令；**通用请求**依赖参数文件和接口文档；**探查记录**不能视为可直接执行。离线测试通过不代表所有线上接口均已验证。

架构维护资料：[可复用工具设计文档](docs/可复用工具设计文档.md)、[可复用工具实现文档](docs/可复用工具实现文档.md)。已实现试点契约目录、个人查询、相册恢复及动态会员字段更新，业务实测见[修复与真实验证](docs/工具审查修复与真实验证.md)。最新[P4分发](docs/P4-CLI与Skill分发.md)提供CLI v1、三个Skills、精确版本安装及自包含包；P5跨协议只读恢复、全域登记与托管清理见[收口维护](docs/P5收口与维护.md)；插件框架首批见 [F1 记录](docs/插件化基础框架F1实施记录.md)。[首期记录](docs/可复用工具首期实现与验证.md)保留历史状态。

执行原则：网页菜单、按钮、固定字段、必填和其他前端限制不作为接口操作拒绝依据；业务是否允许以服务端实际返回为准。目标和编码不明确属于本地待解决问题，不等于服务端禁止。详见 AGENTS.md。

P0–P3 维护验收：[兼容矩阵](docs/CLI兼容基线.md)、[收口记录](docs/P0-P3收口验收.md)。`scripts/cli-baseline.cjs check` 离线检查旧命令；`scripts/retained-runtime.cjs capture/verify/register/resolve/bind-run/resolve-run` 人工保留原版试点；参数见[版本保留说明](docs/运行版本快照与恢复.md)。P4使用`scripts/distribution.cjs build/verify/install/resolve/skill-pack`构建、核验、安装与导出单Skill包，不调用业务接口；构建默认npm安装锁定依赖，--offline使用本地缓存，安装/解析需精确digest，见[分发说明](docs/P4-CLI与Skill分发.md)。

2026-10-22 分发维护：`.gitattributes` 固定源码 LF 换行；修改完成后执行 `dependency-registry.cjs write/check` 更新快照，`npm test` 检查已保存快照及 Git 检出一致性。分发安装和 Skill 导出支持不同盘符，来源目录本身及其内部目标仍拒绝；见[安装维护说明](docs/Skill安装与分发.md#源码快照与跨盘目录)。

审查修复：托管清理递归保留嵌套任务版本；文章 import-manifest 的 run-dir 按来源目录处理；恢复 prepare 默认 v1，可选 --adapter 显式选择已登记路线；依赖图覆盖根 CLI 与核心/业务/分发间的相互调用。范围与命令见 [P5维护](docs/P5收口与维护.md) 和 [文章说明](docs/文章搬运使用说明.md)。
