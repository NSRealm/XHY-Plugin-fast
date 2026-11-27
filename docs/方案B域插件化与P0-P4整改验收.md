# 方案 B 域插件化重构与 P0–P4 整改验收记录

- **日期**：2026-11-26
- **覆盖范围**：方案 B 架构重构（Phase 0–4）、Code Review 报告（`outputs/project-review.md`）P0–P4 剩余问题清零、契约目录 `catalog 0.6.86` 证据回填与 `member.depart` 契约补齐。
- **验证口径**：严格区分 **线上真实读写核验（仅授权 `shId: 225`）** 与 **离线单元测试 / 静态门禁**，不将离线验证冒充生产实测。

---

## 一、架构收敛结果（方案 B）

| 指标 | 重构前 | 重构后 | 依据 |
| --- | --- | --- | --- |
| 插件目录形态 | 145 个 Node 碎片目录 + 1 个 Python 插件（共 146） | **11 个业务域插件**（`plugins/` 下 10 个 Node 域 + `article-convert/`） | `node xhy.cjs domains` |
| 纳管操作总数 | 186（69 读 / 117 写） | **202（79 读 / 123 写）** | 覆盖 catalog 185 项业务能力 + 16 项聚合层操作 + 1 项 Python 离线转换 |
| CLI 包装器 | 137 份重复 `*/cli.cjs`（含 28 份错配 `HELP`） | 1 份共享 `packages/core/domain-cli.cjs` + 10 份薄入口 | 动态读取 `module.json` 生成帮助与写操作 `--submit` 拦截 |
| `@xhy/framework` 能力 | 模块级固定 limits、无操作级策略 | Operation 级 `limits`/`group`/`summary`、Profile `allowEffects`/`allowOperations`/`denyOperations`、两级渐进发现（`domains` → `ops` → `op-schema`） | `framework/tests/operation-controls.test.mjs` |
| 契约目录 | `catalog 0.6.85`（191 契约、222 证据、87 契约缺证据、`member.depart` 空契约） | **`catalog 0.6.86`（192 契约、349 证据、0 契约缺证据、188/192 含生产实测）** | `npm run catalog:check` |

---

## 二、P0–P4 审查问题清零明细

### P0：安全与并发锁加固
- **H-05 / M-11（`wechat-article`）**：`run_wechat_mp_article_crawl.py` 移除子进程命令行 `argv` 敏感参数，改经环境变量与临时 token 文件传递；`wechat_mp_publish_records.py` / `wechat_article_crawler.py` / `process_wechat_videos.py` 补齐环境变量与文件读取；`push_category_articles.py` 移除误导性单次循环、校验 `dict` 响应与严格 `errno in (0, "0")` 并统一 `categoryIds` 优先级。
- **H-09 / M-07（锁与 PID 复用）**：`session-store.cjs`、`super-session.cjs`、`mobile-store.cjs`、`mms-session.cjs`（及 `declare/scripts/mms/` 同步副本）记录持锁元信息、增加短退避重试与死进程自动回收；`framework/packages/registry/storage.ts` 与 `packages/core/runs/locks.cjs` 接入 Windows 进程启动 `ticks` 校验防 PID 复用。
- **本机环境**：损坏的 `Microsoft.PowerShell_profile.ps1` 已备份并恢复干净启动。

### P1：剩余业务模块迁入与请求层统一
- 新增迁入 **13 个操作**至现有域插件：
  - `plugins/member`（33 → 40）：超管字段池 `pool.read` / `pool.create` / `pool.delete`、专家登记表 `expert.inspect` / `expert.check` / `expert.apply` / `expert.verify`。
  - `plugins/site`（24 → 29）：超管官网/SSL `website.list` / `website.baidu-code.get` / `website.config.update` / `website.ssl.deploy` / `website.ssl.verify`。
  - `plugins/cert`（23 → 24）：持证单条删除 `records.remove`，并将 `templates.list.output.json` 的 `maxItems` 上调至 `5000`。
  - `plugins/person`（3 → 6）：迁入 `person-cli.cjs` 免冠寸照批量预检 `photos.preview`、批量上传 `photos.upload`（`externalWrite` + `--submit` 拦截）与只读回查 `photos.verify`；其余 4 个独立专项子系统（`declare/`、`offer-import/`、`cert-image-update/`、`wechat-article/`）按决策暂维持独立 Skill 形态。
  - `xhy.cjs`：`domains` / 域加载统一纳管 `article-convert`（Python 域）。
- **M-04 / 动态版本**：`super-api.cjs` 改为从本地有效会话动态解析控制台前端版本；`website-cli.cjs` 与 `site-cli.cjs` 补齐脱敏错误原因与退出码；`shy-api.cjs` 与 `website-api.cjs` 导出无损 `parseJson`。

### P2：旧版根 CLI 安全加固与长 ID 精度
- **H-03**：`person-cli.cjs`、`album-cli.cjs` 及 6 个涉及长 ID 强转/排序的根 CLI 升级为无损 `parseJson` 与 `BigInt`。
- **H-02 / M-01**：11 个高危删除/批量根写 CLI 统一补齐默认预览（须 `--submit`）、写前归属核对与 `reserveOutput` 预占（并同步对应 12 个域 handler worker）；额外 65 个根 `*-cli.cjs`（共 75 个）统一改为发请求前 `reserveOutput` 预占 `--out`；修复 `activity-delete-cli.cjs` 与 `member-offer-delete-cli.cjs` 的回查策略并清除硬编码默认备注。

### P3：Framework 解耦与工程化修复
- **H-11**：新增 `framework/packages/runtime/simulation-contract.ts`，彻底解除 `framework/packages/`（`testkit/` 之外）对 `testkit/` 的静态依赖，在 `testkit/fake-write.ts`、`testkit/fake-transport.ts` 与 3 个 app 入口注册仿真驱动。
- **M-06 / M-08 / M-09**：`framework/packages/composition/host.ts` 失败清理 `entries` 允许重试并保留失败状态供 `host.state()` 查询；3 个 `scripts/check-article-*.cjs` 动态读取框架版本；`scripts/install-skill.ps1` 增加祖先目录重解析点检查与 `framework` 构建步骤；`captcha-slider.cjs` 补齐边界与缩放校验并同步至 `declare/scripts/mms/`。

### P4：文档、测试稳定性、审计与契约收口
- 清理 `.test-tmp/` 与 4 个未引用真实 ID 样本 JSON；修复 `pipeline_common.py` 临时文件竞态与 `skills/association-homepage/SKILL.md` 断链。
- 拆分 `tests/activity-registration-inspect.test.cjs` 读路径为两组各 7 项（实测各约 81–104s，远低于 180s 上限），写路径上限提至 240s；`scripts/run-tests.cjs` 为 `sequential-framework` 增加逐文件 600s 超时护栏，并行套件增加 900s 超时护栏。
- 补建 `contracts/endpoints/admin.member.depart.v1.json` 与 `contracts/schemas/member-depart.input.json`，绑定 `member.depart` 能力并在 `packages/core/registry.cjs` 强制 `ready` 能力不可为空 `contractIds`；`contracts/catalog.json` 升级至 **`0.6.86`**，回填 127 条可溯源生产实测证据（含 `member.depart`），消除 87 个零证据契约。
- 更新 `outputs/migration-audit/audit.mjs`、`report.mjs`，重跑 11 个域插件 `module inspect` 并刷新 `audit.json`、`framework-inspect.json`、`迁移进度报告.md`、`plugins-by-domain.md`。

---

## 三、核验记录（线上实测 vs 离线门禁）

### 1. 线上真实读写验证（仅授权 `shId: 225`，无残留测试数据）
- 证据目录：`outputs/p1-verify-225-1795664976382/`（位于 gitignore 的 `outputs/` 下）。
- `member.pool.read`：真实读取 `shId: 225` `userPool`（`formId: 9280444818726912`）通过。
- `member.pool.create`：未带 `--submit` 被 `domain-cli.cjs` 拦截；携带 `--submit` 真实创建测试字段 `P1域插件迁移验证_995656`（`id: 14277477152018432`）并经 `member.pool.read` 回查确认。
- `member.pool.delete`：携带 `--submit` 真实删除 `14277477152018432` 并经 `member.pool.read` 回查确认已消失。
- `member.expert.inspect`、`site.website.list`、`site.website.baidu-code.get`、`cert.templates.list`（267 条模板）：均真实读取通过，全部任务 `cleanupStatus: verified`。

### 2. 离线测试与静态门禁
- `npm run sign:check`：**PASS**
- `npm run catalog:check`：**PASS**（`catalog 0.6.86`，192 契约 / 185 能力 / 349 证据）
- `npm run dependencies:check`：**PASS**（依赖登记与 `package-manifest.json` 完整对齐）
- `npm run test:wechat`：**48 / 48 PASS**
- `npm test`（`sequential-framework` + `parallel-root-and-tests` + `subprojects`）：全套绿灯（含拆分后 `activity-registration-inspect.test.cjs` 54/54 PASS、`subprojects` 165/165 PASS）
- `npm run test:framework`：**244 / 244 PASS**

---

## 四、明确保留的既有长期边界（未宣称完成）

1. **F5 原生业务迁移未正式退出**：201 个 Node 域操作仍经 `legacy-isolated` / `legacy-write-isolated` 隔离壳调用根目录 `*-cli.cjs`，仅 `article.wechat-input`（Python）为无旧 CLI 壳的本地迁移模块。
2. **P6（Harness SDK 与任务界面）**：尚未开始。
3. **I20 宿主物理拔电**：`framework 0.12.0` 仍按 reviewed carry-forward 沿用 `0.10.0` 物理拔电证据，未对 `0.12.0` 重做现场拔电。
4. **官网既有边界**：`site.module.settings` 页面写入仍缺接口证据挂起；`resource.cos.authorize.v1` 保留 989 站点 SVG `PERMISSION_DENIED` 唯一失败证据；W5 维持不支持已删对象重建、资源删除与未绑定原 HTML 的自定义页尾恢复。
5. **4 个非生产实测契约**：`admin.questionnaire.answers.list.v1`、`admin.questionnaire.answers.stats.v1`、`admin.questionnaire.field.save.v1`、`admin.activity.registrations.review.audit.v1` 诚实保留现有 `static-source` / `offline-fixture` 证据，不伪造生产实测。
