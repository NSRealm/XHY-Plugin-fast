# DeepSeek Harness 原生 `.dsh-plugin` 适配壳与任务界面（P6）

本目录为 `shanghuiyi-admin-tools` 提供 **DeepSeek Harness (`dsh` 0.2.x)** 原生插件适配壳与 Web UI 任务控制台，遵循“复用同一套 `@xhy/framework` 与 11 个原生隔离域插件、零业务代码复制”原则。

## 一、在 DeepSeek Harness 中安装

由于 `dsh-plugin/index.mjs` 与 `dsh-plugin/client.js` 均为纯 JS 零编译入口，无需 `prepare` 构建脚本，不会触发 pnpm 的 `allowBuilds` 阻断。

### 方式 1：从 GitHub 直接安装到 `dsh` Profile

```powershell
# 1. 在目标 profile（如 web）中添加本仓库组合包
dsh plugin --profile web add "github:remingtonuha54768-web/XHY-plugin-v1#main"

# 2. 在本机执行一次框架构建（生成 framework/dist 与原生 Win32 JobHost）
#    进入已安装目录（或本地 clone 目录）：
npm --prefix framework ci --ignore-scripts --no-audit --no-fund
npm --prefix framework run build

# 3. 重启 dsh web
dsh web
```

### 方式 2：从本地克隆目录链接安装（推荐本地开发与使用）

```powershell
git clone https://github.com/remingtonuha54768-web/XHY-plugin-v1.git D:\XHY-plugin-v1
cd D:\XHY-plugin-v1
npm ci --no-audit --no-fund
npm --prefix framework ci --ignore-scripts --no-audit --no-fund
npm --prefix framework run build

# 链接进 DSH web profile 并启动
dsh plugin --profile web add D:\XHY-plugin-v1
dsh web
```

> 也可以用独立预览服务器在浏览器直接体验同一套任务控制台（仅监听 `127.0.0.1:18910`）：
> `npm run dsh:ui`

---

## 二、向模型暴露的 6 个渐进发现工具（`ctx.tools`）

避免把 202 个操作一次性塞爆模型上下文，Host 半身（[index.mjs](index.mjs)）通过 6 个渐进式元工具代理全部 11 域 / 202 项操作：

| 工具名 | 并发安全 | 作用 |
| --- | :---: | --- |
| `xhy_domains` | ✅ | 第 0 级：列出 11 个业务域与 `@xhy/framework` 就绪状态 |
| `xhy_ops` | ✅ | 第 1 级：按域、读/写、分组或关键词筛选操作摘要 |
| `xhy_op_schema` | ✅ | 第 2 级：展开单操作的输入/输出 JSON Schema 与限额 |
| `xhy_sessions` | ✅ | 只读查看本机 DPAPI 会话元数据与超管/SSL 凭据存在性（绝不输出令牌） |
| `xhy_task_submit` | ❌ | 提交任务至 `@xhy/framework`；写操作默认仅预览阻断，须显式 `submit: true` |
| `xhy_task_status` | 视动作 | 查询 `status`、协作取消 `cancel`、或只读核验恢复 `reconcile`（绝不重发写入） |

---

## 三、Web UI 任务控制台（`client.js` + `/api/xhy-admin`）

浏览器半身（[client.js](client.js)）通过 DSH 标准 `window.__ModuleLoader__.load` 加载，挂载到：
- `settings.section`（id：`xhy-admin`，导航名：**协会易工作台**）：
  1. **总览与会话**：`@xhy/framework` 构建状态、11 域 / 202 操作统计、旧根 CLI 冻结状态、本机协会会话与超管凭据元数据；
  2. **域与操作浏览器**：按读/写与关键词筛选，查看完整 Schema 并一键生成任务输入模板；
  3. **提交任务**：内置只读锁（`allowEffects: ["externalRead"]`）与写操作二次勾选确认（`--submit`）；
  4. **任务监控与回执**：经 SSE（`/api/xhy-admin/events`）实时刷新任务状态、醒目展示 `businessWriteAccepted: true`（写后失败防重发警告）与 `acceptedWrites` 回执，支持一键取消与只读 `reconcile`。
- `tool.call.toolview`（`xhy_task_submit`、`xhy_task_status`）：在对话流中直接渲染结构化任务状态与未决回执警告卡片。
