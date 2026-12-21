---
name: xhy-admin
description: 使用协会易 MCP 工具（xhy_find / xhy_read / xhy_write / xhy_auth / xhy_workflow）完成协会后台、超管、申请人（MMS）账号管理、日常读写查询、会员统计、证书部署与协会官网搭建预览。只要任务涉及协会易后台接口、协会账号登录、会员/活动/文章/审批运维或协会官网配置，立即使用本技能。
---

# 协会易后台 MCP 操作技能

本技能配合 `shanghuiyi-admin-tools`（`xhy-mcp`）MCP Server 使用，所有本机凭证、签名与写前快照均由 MCP 本地进程处理。

## 1. 接口发现（`xhy_find`）

1. **已知工作流直达**：参数齐全的已知工作流（如会员名单核对、会员统计、官网盘点）直接调用 `xhy_workflow`，不要先翻目录。
2. **按任务原话或结构化条件取紧凑用法**：不知道操作 ID 时传 `query`（业务原话）和 `includeDetails: true`，也可直接附带结构化筛选条件 `page`（后台菜单页面）、`entity`（规范业务对象）、`action`（操作方向）、`channel`（`miniapp`/`web`）精确定位，一次拿到靠前候选的 ID、用途、必要参数、易混区分 `distinguishFrom` 与执行限制；需要完整契约再用 `ops` + 选取时的 `catalogRev` 批量取详情。
3. **按后台页面树或细粒度域补查**：按后台真实菜单页面浏览传 `mode="pages"`（可选附 `page`，把范围从 2,000+ 直接缩窄到该页面实际调用的 3～20 个接口）；也可按细分域名 `domain` 取全表（如 `activity`、`member`、`expert`、`training`、`exam`、`approval`、`message`），无参调用 `xhy_find({})` 查看域概览。
4. **最后兜底**：仍缺项才显式用 `mode="index"`。标记为「仅供发现」的接口不可直接执行；标记为「已迁移」的接口按替代 ID 取详情。
5. **字段池与后端未匹配入口**：
   - 涉及超管/会员/个人/单位字段池或业务表单字段时，严格按 `fieldGuide` 区分源池（`memberPool` / `userPool` / `companyPool`）与业务表单引用；删除前先只读核对 `refId` 影响范围并列明未查范围，不得凭名称或候选列表断言无影响。
   - 后端未匹配入口会返回 `frontendUsage`（`reachable`/`conditional`/`untriggered`/`detached`/`import-only`/`definition-only`）与 `alternative`：`current` 为当前页面实际做法，须按说明组装参数（如专家保存用 `expert.save`、审批组整组保存用 `process.saveGroupUser`、商会指南排序用 `infoApp.category.move` 传 `categoryId`、问卷答案占比用 `form.answerStat` 传 `formId` 和 `subjectType=7`）；`related` 仅供分辨相近功能不可互换；无匹配入口（如问卷题目分值）禁止改用其他业务的同名接口。

## 2. 只读查询与写入（`xhy_read` / `xhy_write`）

- **自动绑定身份**：直接传 `chamber`（协会全称）或 `shId`（协会编号），无需先查全量会话列表；若当前会话持续处理同一协会，可先调用 `xhy_auth(action="set_default", shId/chamber)` 绑定默认协会。
- **取全数据**：`paginate` 会自动按接口契约限制每页条数并核对总数；返回的 `complete`（true/false/null）与 `stopReason` 说明是否取全，未取全时不得当作完整名单下结论。
- **保持上下文干净**：列表查询按需传 `pickFields`、`maxItems`；`steps` 可串联远程查询与本地表格步骤（`readTable`、`diff`、`deduplicate`、`groupBy`、`export`），中间全量数据留在插件内，只返回摘要和最终文件。后续步骤省略协会时继承已确认身份；引用其他身份的成员数据会在发出请求前停止。本地步骤默认不返回样本（`maxItems` 打开），密码/令牌/验证码等列自动遮盖；`diff`、`deduplicate`、`groupBy`、`export` 只接受已证明完整的数据（分页 `complete:true` 或 `readTable` 整表）。
- **写前快照、带类型对象句柄、单义安全工作流与防重入**：`xhy_read` 对字段池/业务表单/申请字段/管理员/人员/会员/单位/审批组/轮播等高危对象会自动签发**带类型对象句柄**（`handles`，如 `h:rr_...:business_form_field:...`、`person_user`、`assoc_admin`、`miniapp_home_slide`），句柄绑定当次身份与跨实例对象版本。针对 5 类高危多义业务，**优先直接调用 `xhy_workflow` 单义安全工作流**（字段删除 `workflow.field.remove_from_business_form` / `remove_apply_field` / `delete_from_source_pool`；管理员 `workflow.admin.grant_branches` / `revoke_branches` / `revoke_all` 与单位管理员 `workflow.company_admin.transfer`；审批组增量 `workflow.approval_group.add_members` / `remove_members` / `create`；轮播 `workflow.carousel.publish` / `set_status` / `delete`；线下支付单义审核 `workflow.offline_pay.confirm` / `reject_for_edit` / `terminate`），由插件在锁内完成增量计算、句柄类型校验、线上状态无变化自检、Before→After Diff 确认及提交前防外部漂移二次核对。若直调底层 `xhy_write`，仍按 `writeCheck` 传 `beforeReadId`（或 `targetHandle`/`personHandle`、`intentSpec`）和业务原话 `task`；仅经源码核实存在外发通知/短信/公众号推送副作用或含否定/保留约束的写操作须经宿主确认。
- **文章媒体自动转存 COS**：调用 `infoApp.article.add` / `update` 迁移源站文章时，传入正文 HTML、封面和 `params.sourceUrl`（用于解析相对路径），插件自动将外站媒体上传至目标协会 COS 并替换原链接，转存失败的资源自动保留原链接，返回 `media.uploaded` 与 `media.retained`。

## 3. 凭证与登录管理（`xhy_auth`）

- `status`：查看本机有效会话（传 `query` 模糊过滤，避免刷屏）。
- `verify`：在线校验指定协会凭证是否仍有效。
- `prompt_super`：超管凭证过期时，弹本机密码框让技术支持输入并加密保存。
- `login_admin` / `login_mms`：打开可见浏览器自动填手机号并点击获取验证码，**停下来等技术支持亲手完成滑块验证**，通过后自动由超管取短信码并加密保存新凭证。
- `set_default` / `clear_default`：绑定或清除当前 MCP 会话默认协会。

## 4. 组合工作流（`xhy_workflow`）

- 任职名单用 `workflow.offer.import`，按证书编号批量换图用 `workflow.cert.update_images`。`stage=help` 返回计划示例。可用 `rosterPath` 直接传 XLSX 或 CSV，配合 `plan` 指定机构类型与会籍策略或证书模板与图片位置。`extract` 只在本地读取名单。证书图片、证书内证件照、个人免冠寸照分别对应 `cert-image`、`cert-photo`、`person-photo`，位置不明先问清。`report` 导出逐行 CSV，任职另有新增个人名单。
- 用 `workflow.declaration.project` 的 `inspect` 检查 Word 段落，按申报书拟好业务计划，`preflight` 校验模板。slots 每项含 part、从零开始的 paragraph、expectedText 和 text，文字、富文本、子表列、分页标记分别用 `{{field:key}}`、`{{rich:key}}`、`{{column:key}}`、`{{page:key}}`。保持下线，除非明确要求发布。`workflow.declaration.test` 使用独立申请人身份，先 `scaffold` 生成虚构答卷，核对后再预览。正式提交与签章节点按授权范围执行。`workflow.declaration.export` 按已提交答卷生成 Word 并检查文字，版式另验。
- 以上流程通过 `params.stage` 分阶段执行，用 `plan` 或 `inputFile` 传业务 JSON，文件路径相对该 JSON。`preview` 不写后台，授权后以 `stage=apply, runId=原任务编号, submit=true` 执行。中断先 `status`，按支持的阶段用 `verify` 或 `reconcile` 回查，`resume` 仅继续未发送步骤，禁止换任务重发。名单文件和 Word 处理需要 Python 3。

- **高危单义安全工作流（推荐优先使用）**：
  - 字段删除：`workflow.field.remove_from_business_form`（物理拒绝源字段池）、`workflow.field.remove_apply_field`（`applyType="expert"|"offer"`）、`workflow.field.delete_from_source_pool`（须 `confirmGlobalCascade: true` 并自动扫描受影响固定表单）。
  - 管理员与单位管理员：`workflow.admin.grant_branches` / `revoke_branches` / `revoke_all`、`workflow.company_admin.transfer`（只认 `company` 与 `person_user` 句柄，拒绝 `member` 句柄）。
  - 审批组增量维护：`workflow.approval_group.add_members` / `remove_members` / `create`（按组 `type` 严格区分个人用户组与单位审批组句柄，自动保留原组员，提交前二次实时防外部漂移复核，拒绝误清空或漏传 `groupId`）。
  - 轮播图渠道操作：`workflow.carousel.publish` / `set_status` / `delete`（按 `channel` 枚举路由，自动校验线上当前 `publishStatus` 防方向写反）。
  - 线下支付单义审核：`workflow.offline_pay.confirm`（固定 `payStatus=1` 确认到账）、`workflow.offline_pay.reject_for_edit`（固定 `payStatus=-4` 驳回修改）、`workflow.offline_pay.terminate`（固定 `payStatus=-3` 终止订单）。
- **会员名单核对**：`workflow.member.reconcile` 读取本机名单表（`inputFile`），按该协会会员字段定义与全量会员列表逐行比对，一次调用返回已匹配/未找到/待复核数量、可复核行号并生成遮盖证件号与手机号的本地明细表；会员数据未取全、身份/证据冲突时不给“查不到”结论。后台字段有歧义时返回 `FIELD_MAPPING_AMBIGUOUS`（含字段 ID），显式映射解析失败返回 `FIELD_MAPPING_INVALID`，用 `fieldMap` 指定字段 ID/名称后重试；`checkMemberNo:false` 时摘要与明细都显示未核对编号。
- **会员统计**：`workflow.member.stats` 一键按职务/分会统计会员人数。
- **协会官网搭建与调整**：
  1. 先运行 `workflow.site.inspect(view="design")` 盘点站点配置、精简导航、`moduleSelection`（原生/自定义模块选型指引）与带真实有图率/标题/封面样本及标准栏目路由 `listUrl` 的栏目树；
  2. **文字列表类统一用自定义模块**，日期块公告、纯文字新闻和多栏目文字列表均用 `showType=100`，通过 `xhyDataSources` 绑定文章栏目。原生日期块列表（`2`）和文字列表（`3`）仅供维护存量模块。其他区块优先混排原生模块，包括容器（`0`）、首页轮播（`1`，配 `homeSlide` `slideType=1`）、图文列表（`4`，左图右文含摘要与栏目角标，须传 `moduleHeight` 否则零高度）、图文轮播（`5`，四列横排图文轮播）、会刊（`8`，`journalStyle`/`branchShowType`/`showTitle`）、广告图（`9`，`adBanner`/`adLink`/`adModuleHeight`）、风采轮播（`10`，`selectType`/`categorySn` 可关联文章栏目/`articleIds`/`videoIds`/`showColumnsNum`）、快捷入口（`11`，`iconType`/`linkList`）；其余未覆盖原生模块须以站点 `existingModules` 或后台实测为准，禁止臆造。品牌主视觉、定制卡片和复杂排版区也用 `showType=100`，并按协会实际行业与正式素材自绘 SVG（不替代正式 Logo、真实活动或人物照；保持 `viewBox`、装饰图 `aria-hidden`、内容图 `title`、窄屏重构图、尊重减少动态效果偏好）。
  3. 先调用 `workflow.site.local_preview`。整页传 `siteId`、`publicSettings`、`navigation`、`modules`，默认整页替换，增量传 `mode="upsert"`。`modules[]` 支持混排：原生模块传 `showType` 与 `settings` 对象（新建容器 `showType=0` 可设 `slotKey`，子模块用 `parentSlotKey` 关联），自定义模块默认 `showType=100`，写 `html` 或 `htmlFile`。单改自定义模块直接传 `html`/`htmlFile`，公共配置传 `section` 和 `patch` 或 `navBars`。自定义模块中直接写 SVG 或放 `<!--xhy-art:hero-->` 并在同一模块传 `artwork: {hero: {svgFile: "绝对路径.svg"}}` 或 SVG 字符串（ID 自动隔离）；CSS 挂根类名，共享变量用 `:root` 的 `--xhy-*`；动态列表用 `x-for="item in dataSources.news"`，日期用 `{{ xhy$formatTime(item.publishTime) }}`，栏目链接复用 `listUrl`，详情链接将 `_0.html` 换为 `_{{ item.id }}.html`；外部数据源用 `previewData: {news: [...]}` 仅限预览。
  4. 亲自看本地桌面、窄屏截图和体检单。检查首屏焦点、行业辨识度、图文遮挡、人物比例、长标题、留白与裁切。改稿后反复调用 local_preview，改了本地文件可以只传原协会、siteId 和 `previousDraftId`（上一轮 draftId）复拍，对照上一轮看图，直到无明显问题。无法看图时说明原因并停在草稿。只看效果时交付本地网页和截图，不上传、不写后台。
  5. 看图通过才调用返回的 `applyWorkflow`（整页 compose_apply、单模块 custom_module_save、公共配置 public_update），只传原协会、siteId、最新 localPreviewId、visualReview（具体看图结论）和按需填写的写入原因；调整模块顺序传 `moduleOrder: [{id, sortOrder}]`，切换模块上下线传 `moduleStatusChanges: [{id, online}]`（先 `local_preview` 再 `compose_apply`）。禁止通过 `xhy_write` 直接调用底层 `infoApp.web.*` 公共配置、模块、排序或上下线接口（会被 `LOCAL_PREVIEW_REQUIRED` 拦截）。核对 verified 和 orderVerified，写入失败先查现状，按需恢复快照。
  6. 本地预览仅模拟平台外框和原生模块。写后必须调用 `workflow.site.preview` 检查真实首页与内页、全部“更多”和详情链接；自行看图检查 P0/P1 问题，修正也要先本地预览，复拍通过后才交付预览链接和改动清单。
- **SSL 证书部署**：`workflow.ssl.deploy` 必须先 `dryRun: true` 校验预览；正式部署（`dryRun: false`）为不可逆操作，须由技术支持人工确认。
- **上传与回滚**：`workflow.cos.upload` 上传静态资源；`workflow.snapshot.list` / `workflow.snapshot.restore` 查看与还原改前快照。

## 5. 红线规则

- **防串号**：严禁猜测目标协会；若工具返回 `ASSOCIATION_CONFIRMATION_REQUIRED` 或多身份候选，立即停止并向用户确认唯一 `shId`/分会/管理员身份后再重试。
- **不绕滑块**：滑块人机验证必须由技术支持在可见窗口中手动完成，禁止尝试脚本绕过。
- **不泄密**：绝不向用户索要或打印 Token、密码、短信验证码、私钥或凭证文件路径。
