---
name: xhy-admin
description: 使用协会易 MCP 工具（xhy_find / xhy_read / xhy_write / xhy_auth / xhy_workflow）完成协会后台、超管、申请人（MMS）账号管理、日常读写查询、会员统计、证书部署与协会官网搭建预览。只要任务涉及协会易后台接口、协会账号登录、会员/活动/文章/审批运维或协会官网配置，立即使用本技能。
---

# 协会易后台 MCP 操作技能

本技能配合 `shanghuiyi-admin-tools`（`xhy-mcp`）MCP Server 使用，所有本机凭证、签名与写前快照均由 MCP 本地进程处理。

## 1. 接口发现（`xhy_find`）

1. **先按域取全表**：明确业务域时只传 `domain`（如 `{"domain":"activity"}`），复合任务可并行读取多个域表；不清楚有哪些域时先无参调用 `xhy_find({})` 查看域概览。
2. **批量取详情**：选定操作 ID 后，用 `ops` 数组并带上选取时的 `catalogRev` 批量读取参数契约。
3. **补查兜底**：域不明或域内缺项时，用任务原话传 `query` 跨域补查。
4. 标记为「仅供发现」的接口不可直接执行；标记为「已迁移」的接口按替代 ID 取详情。

## 2. 只读查询与写入（`xhy_read` / `xhy_write`）

- **自动绑定身份**：直接传 `chamber`（协会全称）或 `shId`（协会编号），无需先查全量会话列表；若当前会话持续处理同一协会，可先调用 `xhy_auth(action="set_default", shId/chamber)` 绑定默认协会。
- **保持上下文干净**：列表查询按需传 `pickFields`、`maxItems`、`paginate` 或 `steps`（多步只读串联）。
- **写前快照与防重入**：`xhy_write` 执行前自动留存改前快照并校验幂等；优先复用刚才 `xhy_read` 返回的 `beforeReadId` 或传入 `snapshot` 查询定义，并提供简洁 `reason` 与必要的 `idempotencyKey`。

## 3. 凭证与登录管理（`xhy_auth`）

- `status`：查看本机有效会话（传 `query` 模糊过滤，避免刷屏）。
- `verify`：在线校验指定协会凭证是否仍有效。
- `prompt_super`：超管凭证过期时，弹本机密码框让技术支持输入并加密保存。
- `login_admin` / `login_mms`：打开可见浏览器自动填手机号并点击获取验证码，**停下来等技术支持亲手完成滑块验证**，通过后自动由超管取短信码并加密保存新凭证。
- `set_default` / `clear_default`：绑定或清除当前 MCP 会话默认协会。

## 4. 组合工作流（`xhy_workflow`）

- **会员统计**：`workflow.member.stats` 一键按职务/分会统计会员人数。
- **协会官网搭建与调整**：
  1. 先运行 `workflow.site.inspect(view="design")` 盘点站点配置、精简导航与带真实有图率/标题/封面样本的栏目树；
  2. 整页搭建或大幅改版使用 `workflow.site.compose_apply`（支持 `htmlFile` 本地草稿直传、`:root` `--xhy-*` 共享变量、前置 CSS 隔离与数据源栏目可达性校验、基线快照留底及批量落盘）；局部小改仍可用 `workflow.site.public_update` / `workflow.site.custom_module_save`；
  3. 修改核对后，必须运行 `workflow.site.preview` 自动截取首页与内页预览图并查看 `auditSummary`（P0/P1 网络与 DOM 体检），**先自行看图把关并修掉问题复拍确认**，再交付预览链接。
- **SSL 证书部署**：`workflow.ssl.deploy` 必须先 `dryRun: true` 校验预览；正式部署（`dryRun: false`）为不可逆操作，须由技术支持人工确认。
- **上传与回滚**：`workflow.cos.upload` 上传静态资源；`workflow.snapshot.list` / `workflow.snapshot.restore` 查看与还原改前快照。

## 5. 红线规则

- **防串号**：严禁猜测目标协会；若工具返回 `ASSOCIATION_CONFIRMATION_REQUIRED` 或多身份候选，立即停止并向用户确认唯一 `shId`/分会/管理员身份后再重试。
- **不绕滑块**：滑块人机验证必须由技术支持在可见窗口中手动完成，禁止尝试脚本绕过。
- **不泄密**：绝不向用户索要或打印 Token、密码、短信验证码、私钥或凭证文件路径。
