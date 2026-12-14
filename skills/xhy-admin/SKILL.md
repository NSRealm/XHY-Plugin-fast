---
name: xhy-admin
description: 使用协会易 MCP 工具（xhy_find / xhy_read / xhy_write / xhy_auth / xhy_workflow）完成协会后台、超管、申请人（MMS）账号管理、日常读写查询、会员统计、证书部署与协会官网搭建预览。只要任务涉及协会易后台接口、协会账号登录、会员/活动/文章/审批运维或协会官网配置，立即使用本技能。
---

# 协会易后台 MCP 操作技能

本技能配合 `shanghuiyi-admin-tools`（`xhy-mcp`）MCP Server 使用，所有本机凭证、签名与写前快照均由 MCP 本地进程处理。

## 1. 接口发现（`xhy_find`）

1. **已知工作流直达**：参数齐全的已知工作流（如会员名单核对、会员统计、官网盘点）直接调用 `xhy_workflow`，不要先翻目录。
2. **按任务原话取紧凑用法**：不知道操作 ID 时先传 `query`（业务原话）和 `includeDetails: true`，一次拿到靠前候选的 ID、用途、必要参数、用法与执行限制；需要完整契约再用 `ops` + 选取时的 `catalogRev` 批量取详情。
3. **按域补查**：候选不够时按 `domain` 取全表（如 `{"domain":"activity"}`）；不清楚有哪些域时先无参调用 `xhy_find({})` 查看域概览。
4. **最后兜底**：仍缺项才显式用 `mode="index"`。标记为「仅供发现」的接口不可直接执行；标记为「已迁移」的接口按替代 ID 取详情。

## 2. 只读查询与写入（`xhy_read` / `xhy_write`）

- **自动绑定身份**：直接传 `chamber`（协会全称）或 `shId`（协会编号），无需先查全量会话列表；若当前会话持续处理同一协会，可先调用 `xhy_auth(action="set_default", shId/chamber)` 绑定默认协会。
- **取全数据**：`paginate` 会自动按接口契约限制每页条数并核对总数；返回的 `complete`（true/false/null）与 `stopReason` 说明是否取全，未取全时不得当作完整名单下结论。
- **保持上下文干净**：列表查询按需传 `pickFields`、`maxItems`；`steps` 可串联远程查询与本地表格步骤（`readTable`、`diff`、`deduplicate`、`groupBy`、`export`），中间全量数据留在插件内，只返回摘要和最终文件。后续步骤省略协会时继承已确认身份；引用其他身份的成员数据会在发出请求前停止。本地步骤默认不返回样本（`maxItems` 打开），密码/令牌/验证码等列自动遮盖；`diff`、`deduplicate`、`groupBy`、`export` 只接受已证明完整的数据（分页 `complete:true` 或 `readTable` 整表）。
- **写前快照与防重入**：`xhy_write` 执行前自动留存改前快照并校验幂等；优先复用刚才 `xhy_read` 返回的 `beforeReadId` 或传入 `snapshot` 查询定义，并提供简洁 `reason` 与必要的 `idempotencyKey`。

## 3. 凭证与登录管理（`xhy_auth`）

- `status`：查看本机有效会话（传 `query` 模糊过滤，避免刷屏）。
- `verify`：在线校验指定协会凭证是否仍有效。
- `prompt_super`：超管凭证过期时，弹本机密码框让技术支持输入并加密保存。
- `login_admin` / `login_mms`：打开可见浏览器自动填手机号并点击获取验证码，**停下来等技术支持亲手完成滑块验证**，通过后自动由超管取短信码并加密保存新凭证。
- `set_default` / `clear_default`：绑定或清除当前 MCP 会话默认协会。

## 4. 组合工作流（`xhy_workflow`）

- **会员名单核对**：`workflow.member.reconcile` 读取本机名单表（`inputFile`），按该协会会员字段定义与全量会员列表逐行比对，一次调用返回已匹配/未找到/待复核数量、可复核行号并生成遮盖证件号与手机号的本地明细表；会员数据未取全、身份/证据冲突时不给“查不到”结论。后台字段有歧义时返回 `FIELD_MAPPING_AMBIGUOUS`（含字段 ID），显式映射解析失败返回 `FIELD_MAPPING_INVALID`，用 `fieldMap` 指定字段 ID/名称后重试；`checkMemberNo:false` 时摘要与明细都显示未核对编号。
- **会员统计**：`workflow.member.stats` 一键按职务/分会统计会员人数。
- **协会官网搭建与调整**：
  1. 先运行 `workflow.site.inspect(view="design")` 盘点站点配置、精简导航、`moduleSelection`（原生/自定义模块选型指引）与带真实有图率/标题/封面样本及标准栏目路由 `listUrl` 的栏目树；
  2. **原生与自定义模块合理混排**，避免整页一刀切堆砌 `showType=100`：已实测原生模块包括容器（`0`）、首页轮播（`1`，配 `homeSlide` `slideType=1`）、日期块文章列表（`2`，左日期块右标题，须传 `moduleHeight`）、文字列表（`3`，支持 `categorySn` 逗号多栏目、`articleGroupStyle` 与必填 `moduleHeight`）、图文列表（`4`，左图右文含摘要与栏目角标，须传 `moduleHeight` 否则零高度）、图文轮播（`5`，四列横排图文轮播）、会刊（`8`，`journalStyle`/`branchShowType`/`showTitle`）、广告图（`9`，`adBanner`/`adLink`/`adModuleHeight`）、风采轮播（`10`，`selectType`/`categorySn` 可关联文章栏目/`articleIds`/`videoIds`/`showColumnsNum`）、快捷入口（`11`，`iconType`/`linkList`）；其余未覆盖原生模块须以站点 `existingModules` 或后台实测为准，禁止臆造。品牌主视觉、定制卡片和复杂排版区再用 `showType=100`，并按协会实际行业与正式素材自绘 SVG（不替代正式 Logo、真实活动或人物照；保持 `viewBox`、装饰图 `aria-hidden`、内容图 `title`、窄屏重构图、尊重减少动态效果偏好）。
  3. 先调用 `workflow.site.local_preview`。整页传 `siteId`、`publicSettings`、`navigation`、`modules`，默认整页替换，增量传 `mode="upsert"`。`modules[]` 支持混排：原生模块传 `showType` 与 `settings` 对象（新建容器 `showType=0` 可设 `slotKey`，子模块用 `parentSlotKey` 关联），自定义模块默认 `showType=100`，写 `html` 或 `htmlFile`。单改自定义模块直接传 `html`/`htmlFile`，公共配置传 `section` 和 `patch` 或 `navBars`。自定义模块中直接写 SVG 或放 `<!--xhy-art:hero-->` 并在同一模块传 `artwork: {hero: {svgFile: "绝对路径.svg"}}` 或 SVG 字符串（ID 自动隔离）；CSS 挂根类名，共享变量用 `:root` 的 `--xhy-*`；动态列表用 `x-for="item in dataSources.news"`，日期用 `{{ xhy$formatTime(item.publishTime) }}`，栏目链接复用 `listUrl`，详情链接将 `_0.html` 换为 `_{{ item.id }}.html`；外部数据源用 `previewData: {news: [...]}` 仅限预览。
  4. 亲自看本地桌面、窄屏截图和体检单。检查首屏焦点、行业辨识度、图文遮挡、人物比例、长标题、留白与裁切。改稿后反复调用 local_preview，改了本地文件可以只传原协会、siteId 和 `previousDraftId`（上一轮 draftId）复拍，对照上一轮看图，直到无明显问题。无法看图时说明原因并停在草稿。只看效果时交付本地网页和截图，不上传、不写后台。
  5. 看图通过才调用返回的 `applyWorkflow`（整页 compose_apply、单模块 custom_module_save、公共配置 public_update），只传原协会、siteId、最新 localPreviewId、visualReview（具体看图结论）和按需填写的写入原因。不要用直接接口跳过看图。核对 verified 和 orderVerified，写入失败先查现状，按需恢复快照。
  6. 本地预览仅模拟平台外框和原生模块。写后必须调用 `workflow.site.preview` 检查真实首页与内页、全部“更多”和详情链接；自行看图检查 P0/P1 问题，修正也要先本地预览，复拍通过后才交付预览链接和改动清单。
- **SSL 证书部署**：`workflow.ssl.deploy` 必须先 `dryRun: true` 校验预览；正式部署（`dryRun: false`）为不可逆操作，须由技术支持人工确认。
- **上传与回滚**：`workflow.cos.upload` 上传静态资源；`workflow.snapshot.list` / `workflow.snapshot.restore` 查看与还原改前快照。

## 5. 红线规则

- **防串号**：严禁猜测目标协会；若工具返回 `ASSOCIATION_CONFIRMATION_REQUIRED` 或多身份候选，立即停止并向用户确认唯一 `shId`/分会/管理员身份后再重试。
- **不绕滑块**：滑块人机验证必须由技术支持在可见窗口中手动完成，禁止尝试脚本绕过。
- **不泄密**：绝不向用户索要或打印 Token、密码、短信验证码、私钥或凭证文件路径。
