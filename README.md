# 协会易后台自动化工具与域插件框架（`shanghuiyi-admin-tools`）

面向“协会易”后台（普通协会会话、MMS 申请人会话、超管共享凭证）的 Windows 本地鉴权、契约校验与域插件化工具集。

- **运行环境** Windows 10/11，宿主 Node.js 22.13+。域框架使用 `framework/upstream.lock.json` 固定的 Windows x64 Node 26.13.0。DSH 或域 CLI 可通过 `XHY_FRAMEWORK_NODE` 选择该解释器。离线 Python 模块使用 `framework/python.lock.json` 对应的解释器。
- **快速入口**：先读 [功能清单.md](功能清单.md) 与 [AGENTS.md](AGENTS.md)
- **历史变更**：完整版本演进记录见 [CHANGELOG.md](CHANGELOG.md)

## 架构概览

项目采用 **“共享内核 + 11 个业务域插件 + Framework 宿主（Operation 级控制）”** 架构：

1. **业务域插件（`plugins/<domain>/` + `article-convert/`）**：将原 145 个 Node 单功能碎片模块聚合为 10 个 Node 标准业务域插件（`activity`、`album`、`article`、`cert`、`invoice`、`journal`、`member`、`person`、`questionnaire`、`site`，共 201 个操作），连同 1 个独立 Python 域插件（`article-convert`，1 个操作），原 146 个插件目录收敛为 **11 域 / 202 个操作（79 读 / 123 写）**，覆盖 catalog 185 项业务能力、16 项聚合层扩展操作（超管字段池、专家登记表、超管官网/SSL、证书单删、个人免冠寸照预检/上传/回查）与 1 项本地离线转换。
2. **两级渐进发现**：面向 Agent 与命令行提供低上下文开销发现流——先查域清单（`domains`），再查域内操作摘要（`ops`），按需展开单操作 Schema（`op-schema`）。
3. **Operation 级安全与限额控制（`framework/`）**：
   - 支持在 `module.json` 的单个 `operation` 上声明独立 `limits`（读操作并发 `maxParallel: 4`，写操作 `maxParallel: 1`）、`group` 与 `summary`；
   - 支持在 `profile.json` 中通过 `allowEffects: ["externalRead"]`、`allowOperations`、`denyOperations` 在 prepare 阶段硬拦截未授权写入；
   - 统一由 `packages/core/domain-cli.cjs` 要求所有 `externalWrite` 提交显式携带 `--submit`，并对报告导出强制 SHA-256 校验。
4. **底层执行与安全基座**：`shy-api.cjs`、`website-api.cjs`、`mms-api.cjs` 统一采用无损 JSON 解析保护 64 位长 ID、严格 `errno === 0` 校验、Windows DPAPI 本地加密存储（`protect.ps1` UTF-8）与 `packages/core/write-guard.cjs` 写前 `--out` 预占。
5. **DeepSeek Harness 原生 `.dsh-plugin` 适配壳与 Web 任务台（`dsh-plugin/`）**：遵循 DeepSeek Harness 0.2.x 插件协议（`package.json#dsh`、`dsh-plugin/cordis.patch.yml`、`index.mjs` + `client.js`），提供 6 个渐进式 Agent 工具（`xhy_domains`、`xhy_ops`、`xhy_op_schema`、`xhy_sessions`、`xhy_task_submit`、`xhy_task_status`）、同源 `/api/xhy-admin` + SSE 实时事件流，以及接入 `settings.section` 与 `tool.call.toolview` 的可视化工作台（零重复业务逻辑，直连 `@xhy/framework`）。
6. **旧版根 CLI 兼容层冻结**：根目录既有 106 个 `*-cli.cjs` 业务脚本已冻结为向后兼容层（受 `contracts/legacy-cli-freeze.json`、`tests/legacy-cli-freeze.test.cjs` 与 `tests/cli-compatibility.test.cjs` 守护），仅维护兼容与关键安全修复；新增业务能力统一落在 `plugins/<domain>/`。

## 常用命令

```powershell
# 1. 域插件两级渐进发现
node xhy.cjs domains
node xhy.cjs ops activity --effect read
node xhy.cjs op-schema activity create

# 2. 域插件安装与执行（写操作须加 --submit）
node plugins/activity/cli.cjs help
node xhy.cjs domain member ops --effect write

# 3. DeepSeek Harness 安装与本地任务控制台预览
$env:XHY_FRAMEWORK_NODE = 'C:\Toolchains\node-v26.13.0-win-x64\node.exe'
dsh plugin --profile web add 'D:\Releases\xhy-dsh'
npm run dsh:ui           # 启动 127.0.0.1:18910 独立任务控制台预览（详见 dsh-plugin/README.md）

# 4. 会话登录与核验
node shy-api.cjs sessions --verify
node shy-api.cjs status

# 5. 离线校验与测试
npm run sign:check
npm run catalog:check
npm run dependencies:check
npm run test:dsh-plugin  # DeepSeek Harness 原生适配壳 + Web UI + SSE 离线测试
npm run dsh:benchmark -- --repo . --out outputs/dsh-benchmark --version local
npm test                 # 全量 CJS + 子项目测试（scripts/run-tests.cjs）
npm run test:unit        # 仅无浏览器单元测试
npm run test:browser     # 仅 Edge/Patchright 浏览器测试
npm run test:framework   # @xhy/framework TS + Win32 Job Object 测试
npm run test:wechat      # wechat-article Python 测试
```

已构建分发目录生成、源码安装与回退流程见 [DSH 安装与使用说明](dsh-plugin/README.md)。

## 目录结构

| 目录 | 说明 |
| --- | --- |
| `dsh-plugin/` | DeepSeek Harness 原生插件适配壳（`index.mjs`、`client.js`、`cordis.patch.yml`、6 工具、`/api/xhy-admin` + SSE、独立预览服务） |
| `plugins/` | 10 个聚合后的标准业务域插件（每域含 `cli.cjs`、`profile*.example.json`、`README.md`、`module/`） |
| `framework/` | `@xhy/framework` 插件宿主（Cordis 平台组合、NDJSON 总线、Win32 Job Object 守护进程、DAG 工作流） |
| `packages/` | 共享 CJS 核心层（`core/domain-cli.cjs`、`core/write-guard.cjs`、`core/values.cjs`、`core/transport/`）与领域库 |
| `contracts/` | 接口契约、目录清单（`catalog.json`）与依赖域登记（`dependency-domains.json`） |
| `skills/` | 面向 Agent 的 5 个分发 Skill 入口 |
| `article-convert/` | 独立 Python 离线文章转换插件 |
| `wechat-article/` | Python 微信公众号抓取、媒体转存 COS 与发布流水线 |
| `declare/`、`offer-import/`、`cert-image-update/` | 独立专项业务子项目 |
| `scripts/`、`tests/` | 构建、校验、统一测试执行器与离线测试套件 |
| `docs/` | 设计文档、验收矩阵与实测记录 |
