# P0 CLI 兼容矩阵

2026-10-21。登记已有入口的实际语义，作为后续 P4 改造前的基线。它不是将旧工具升级成统一 CLI，也不声明所有接口均已线上验证。

P4补充：48组采样中的45组旧入口维持原输出；3组xhy预发布输出已显式更新为JSON v1，见[P4记录](P4-CLI与Skill分发.md)。P0完整快照保留此前版本，不改写历史任务。

2026-11-16 只读迁移补充：xhy help 增加一行 `person-read` 入口提示，重新采样后仅该用例变化（其余 47 组逐字节不变）；`person-cli.cjs`、`article-convert` 等旧入口语义未改。新增模块见 [person-read](../person-read/README.md)。

## 输入、身份及副作用

业务 ID 均按字符串处理。表中“普通身份选择”指 `--sh-id`，同协会多身份补 `--branch-id/--admin-id`；个别旧命令允许省略选择器并使用当前缓存，此行为须保留，但助手业务调用仍显式选择目标。

| 入口 / 命令 | 身份、必需输入 | 预览与副作用 | 输出 / 退出约定 | 语义回归 |
|---|---|---|---|---|
| shy-api：help、sessions/status、verify | 普通身份选择；sessions 可 `--verify/--force` | 列表/状态读缓存；在线核验可能更新核验缓存或过期标记 | 文本/JSON；0 成功，1 一般错误，3 已过期 | shy-api、session-store、session-check 测试 |
| shy-api：login | 手机号或已保存手机号、协会名，身份选择 | 打开 Edge、可能发短信、保存会话；没有 `--submit` | 身份提示；1/3 错误 | sms-code、sms-form、patchright-login、captcha-slider 测试 |
| shy-api：use/forget/import-sessions | 身份选择；导入需 `--session-dir` | 修改本地缓存；导入不覆盖、保留来源 | 文本/JSON；0/1 | session-store 测试 |
| shy-api：mobile-import/status/forget、super-import/forget | import 从 stdin JSON；超管与普通会话分开 | 导入/清除修改 DPAPI 缓存；status 脱敏 | 文本；0/1 | super-session、shy-api 测试 |
| shy-api：request | 普通身份选择、`--method get/form/json --path`，可 `--params/--out/--timeout` | **立即发送，无预览**；GET 可能删除；缺缓存可能打开登录窗口 | 响应 JSON/文件；0/1/3；不自动重试 | shy-api 测试、contracts 筛选编码测试 |
| field-api：read/create/delete/delete-created | 超管；sh-id/form-id/pool；写需 field-name，删除另需 field-id | read 查询；写默认联网预览，`--submit` 写后回查；delete-created 是已有删除别名 | JSON；0/1 | super-field-tool 测试 |
| add-user-automation-field | 超管；sh-id/form-id，固定 userPool | 固定业务“是否可以自动化”字段；默认预览，submit 后回查 | JSON；0/1 | super-field-tool 测试 |
| create-member | 普通；`--input` 中 type/shId/jobId 等，必要时 `--admin-id` | 动态配置/等级；默认只读预览，submit 新增；需额外业务回查 | JSON；0 成功，2 本地 ready=false，1/3 错误 | create-member 测试 |
| person-cli：list/detail | 普通身份选择；detail 需 user-id；list 可 keyword/page/size/all | 只读；个人列表包括非会员；不可替换为会员列表 | JSON 或 out；0/1/3 | person-tools 测试 |
| person-cli：photos/verify | 普通；photos 需 dir/out；verify 需 report/out | photos 默认联网预检，submit 上传并改照片；verify 只读回查 | 新报告及摘要；0/1/3；失败不整批重放 | person-tools 测试 |
| album-cli：list/detail | 普通身份选择；detail 需 album-id | 只读 | JSON 或新 out；0/1/3 | album-tools 测试 |
| album-cli：create/add-images/publish | 普通；均需新 out；create/add-images 需 input；后两者需 album-id | 默认只读预览；submit 写后回查；create 默认草稿；旧入口没有新共享锁 | 报告及摘要；0/1/3 | album-tools 测试 |
| export-news-articles | 普通；sh-id、可选身份/out/page-size；旧解析允许省略 sh-id | POST 列表是只读；写本地导出；无 submit | JSON 文件及摘要；0/1/3 | export-news-articles 测试 |
| mms-cli：preflight/login/sessions/status/verify/forget | MMS 申请人；login/preflight 另选后台来源，sh-id 与申请人选择器 | preflight 本地；login 短信/缓存；verify 在线；forget 本地清除；不自动提交申报 | 文本/JSON；0/1/3（传递 exitCode） | mms-login 等测试 |
| website-cli：list/get-baidu-code | 超管官网；`--params`，列表分页或 siteId | 只读；不通过打开网页触发 HTTPS | JSON；0/1 | website-tools 测试 |
| website-cli：domain/https/baidu/push/set-baidu-code/set-baidu-stat | 超管官网；params 含 siteId 和对应配置 | 默认预览，submit 写；push 是收录请求，不是收录成功 | JSON；0/1 | website-tools 测试 |
| website-cli：ssl/verify-ssl | 超管；站点、域名、来源、证书/私钥路径；部署口令通过环境 | ssl 默认本地预览，submit 上传/部署；verify-ssl 只读 TLS | JSON；2 验证未通过或部署未完成，1 异常 | website-tools 测试 |
| declare/scripts/declare：request/check/upload、sessions/import-session | 普通后台或导入会话；sh-id/declaration-id 及路径/参数/文件 | request 读立即执行、写默认预览；upload 默认预览；check 在线；import 修改本地缓存 | JSON/报告；0/1/3 | declare 独立套件 |
| declare：project/workflow/export/report/archive/catalog/capabilities | 计划、run-dir 或明确项目/答卷/模板；多身份选择 | project/workflow 写需 submit；export 下载并生成本地文件；report/archive 本地产物；catalog/capabilities 本地只读 | 各命令报告；verify/preflight 不通过可为1 | declare 独立套件及 references |
| declare：mms、mms test、mms credentials | 申请人/后台来源；input/run-dir；凭证从 stdin | login 与凭证操作显式执行；test preview 只读，apply/resume 需 submit | JSON/报告；未知结果不重放 | declare MMS 独立测试 |
| cert-image-update/scripts/cert-images | 普通；extract/sessions/preview/apply/resume/reconcile/verify/status/report；input/run-dir/文件参数 | extract/report 本地；preview 读；apply/resume 需 submit；已有独立恢复协议 | JSON/CSV；按自身错误约定，不强制映射 xhy | 保留独立实现；本轮仅 CLI help 快照 |
| offer-import/scripts/offer | 普通；extract/sessions/check/preview/apply/resume/reconcile/verify/status/report | check/preview 读；apply/resume 需 submit；report 本地 | JSON/CSV；独立错误约定 | 保留独立实现；本轮仅 CLI help 快照 |
| xhy | 普通；capability/catalog、operation read/preview/apply、run status/verify/reconcile/resume/cancel | read 需新 out；preview 新 run-dir；apply/resume 需 submit；verify/reconcile 不写业务 | JSON；一般1、过期3、unknown4、版本不符5；status 查询自身成功为0 | contracts、album-run 测试 |
| member-fields-cli | 普通；inspect/preview/apply/status/verify/reconcile/resume；input/run-dir | 动态字段独立试点；apply/resume 需 submit，名称/等级两种写编码 | JSON/任务；unknown4、版本不符5，其余遵循现有实现 | member-fields 测试 |
| api-discovery | 无身份；extract 需 format/input/out | 本地源码/HAR 分析；不重放，候选不是已验证契约 | JSON；0/1 | api-discovery 测试 |
| summarize-form/extract-form-fields | 无身份；源 JSON；extract 另需目标路径 | 前者打印，后者写本地文件；extract 原样保留 data，可能含答卷 | 文本；缺参数1，正常0 | 用法快照；未改转换语义 |
| show-manifest/probe-candidates/build-form-mapping | 无身份；manifest；mapping 另需输出 | 前两者只读打印；mapping 按固定业务标签写本地文件，不是通用动态映射 | 文本/文件；0/1 | 合成 manifest/用法快照 |
| sign --self-test | 无身份 | 纯本地签名自检 | PASS 文本；0/1 | 签名快照及 root sign:check |
| import-super.ps1/import-mobile.ps1/protect.ps1 | 当前 Windows 用户；隐藏输入或 DPAPI 参数 | 显式本地凭证存取；不参与 CLI help 执行采样 | 保留原 PowerShell 约定 | 源码登记，credential-protect / super-session 测试 |

super-api、website-api、ssl-deploy、sms-code、session-store 等其余模块是库；嵌套备份仓库不是入口，不纳入改造范围。独立包内部同步的登录脚本以包入口为边界登记。

## 可复现基线

- `test-fixtures/cli-baseline.json` 保存 48 组真实进程调用的 argv、stdout、stderr、退出码。帮助、缺参数和本地合成输入均不使用业务缓存。
- `scripts/cli-baseline.cjs check` 精确比对输出，只归一化 CRLF；不将旧文本输出改成新 JSON。`person-cli --help` 原本报错，基线保留这一事实。
- `tests/helpers/offline-cli-guard.cjs` 阻断网络、浏览器/PowerShell 子进程。业务预览、submit、未知结果及错误分支由表列的依赖注入测试补充；48 个采样不是所有接口的端到端验证。
- 原帮助中的历史 ID 只作为字节兼容样本，不能作为新任务默认目标。P4 新公开接口应使用动态目标占位符。
- 更新基线只能显式 `capture 新文件` 后审阅差异；check 和 npm test 不自动接受变更。

共享锁仅覆盖新相册任务和动态会员字段任务。旧 `shy-api request`、旧 album-cli、declare 和独立业务 Skills 不自动获得新锁保护。
