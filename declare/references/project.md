# 固定项目业务脚本

完整新建项目优先使用`project`入口。助手只负责把文档解释为业务配置，脚本固定执行会话检查、同名检查、创建、默认字段复用、重复页和子表、隐藏多余字段、排序、模板绑定、签章流程及验收。无需编写接口路径、参数体、业务ID或临时JavaScript。

```powershell
node "$skillDir/scripts/declare.cjs" project preview --plan $businessPlan
node "$skillDir/scripts/declare.cjs" project preflight --plan $businessPlan --run-dir $preflightDir --python $python
node "$skillDir/scripts/declare.cjs" project apply --plan $businessPlan --run-dir $runDir --session-dir $sessionDir --python $python --submit
node "$skillDir/scripts/declare.cjs" project status --plan $businessPlan --run-dir $runDir
node "$skillDir/scripts/declare.cjs" project resume --plan $businessPlan --run-dir $runDir --session-dir $sessionDir --python $python --submit
node "$skillDir/scripts/declare.cjs" project verify --plan $businessPlan --run-dir $runDir --session-dir $sessionDir
```

`preview`及不带`--submit`的`apply/resume`只校验本地业务定义和源文件哈希，返回页面、字段、子表和模板数量。实际执行在所有业务请求前预检Python和全部Word槽位，随后验证在线会话及同名项目。重复执行同一`apply`会恢复已有进度；已完成步骤先回查，不再次创建。

`preflight`不读取会话、不发网络请求，在本地检查上传SDK与Python、模板包及全部语义槽位，输出preflight-report.json；缺SDK时ready=false且CLI非零退出。正式apply仍重做槽位检查。建议预检使用独立目录。

`verify`只读接口和已上传资源，结果保存到`project-verification.json`，明确配置、模板哈希与版式/真实导出验证的边界。项目settings逐项验收，不能仅凭创建响应宣布保存。初始业务页中未列入计划的页会保留，报告列出`retainedDefaultPages`；其默认字段按unusedDefaults处理，不静默删除业务页。

## 业务计划

以下是结构示例。协会身份、日期、文件哈希、槽位序号与原文必须来自本次任务，不直接执行示例占位值。

```json
{
  "version": 1,
  "target": {"shId": "本次协会ID", "branchId": "本次分会ID", "adminId": "本次管理员ID", "chamberName": "本次协会名称"},
  "project": {
    "title": "本次项目申报名称",
    "subject": 3,
    "publishTime": "本次确认的yyyy-MM-dd HH:mm:ss",
    "endTime": "本次确认的yyyy-MM-dd HH:mm:ss",
    "publishStatus": false,
    "introduction": {"file": "填报说明.txt", "sha256": "该文件SHA256"}
  },
  "unusedDefaults": "hide",
  "pages": [
    {
      "key": "basic", "name": "基本信息", "role": "project",
      "fields": [
        {"key": "project-name", "name": "项目名称", "type": "input", "required": true, "reuse": {"property": "projectName"}},
        {"key": "summary", "name": "项目简介", "type": "textarea", "limits": {"maxLimitLength": 1200}, "reuse": {"name": "项目介绍"}},
        {"key": "applications", "name": "应用单位目录", "type": "subForm", "repeat": 10, "columns": [
          {"key": "app-name", "name": "应用单位名称", "type": "input"},
          {"key": "app-date", "name": "应用日期", "type": "date"}
        ]}
      ]
    },
    {
      "key": "people", "name": "主要完成人", "role": "person", "repeat": 15,
      "fields": [
        {"key": "person-name", "name": "姓名", "type": "input", "reuse": {"property": "username"}},
        {"key": "contribution", "name": "个人贡献", "type": "textarea", "limits": {"maxLimitLength": 300}}
      ]
    },
    {
      "key": "companies", "name": "主要完成单位", "role": "company", "repeat": 3,
      "fields": [{"key": "company-name", "name": "单位名称", "type": "input", "reuse": {"property": "companyName"}}]
    }
  ],
  "category": {"name": "本次奖项类型"},
  "templates": [],
  "signoff": null
}
```

示例中的15人、3家等仅演示字段位置，不是默认业务规则。数量按用户和文档确定。key必须是小写字母开头、只含小写字母/数字/下划线/短横线；页面key各自唯一，字段key包含子表列在内全局唯一。字段名在同一页或同一子表中不重复。

### 项目与页面

- subject：1集体、2人才、3项目；相应主业务页role为team、talent、project。
- role：project/person/company/talent/team复用本次新项目对应默认业务页，脚本动态取得ID；general新建普通页。
- 页面repeat：每条记录重复整页的上限；省略表示单页。required默认在重复页为true，普通页为false，可显式配置。
- unusedDefaults：默认hide，隐藏未复用的默认字段、取消必填并取消导出；keep保留。脚本不删除已有字段数据。
- introduction：HTML内容的UTF-8文本文件及SHA256；资源会上传到本次协会。
- project.settings：可配置已编码的会员检查、水印、重复申报等选项，键见project.cjs的白名单。未知配置报错，不能无声忽略。
- publishStatus默认false。设置true仍须符合用户已明确授权范围；该发布路径尚未作新版端到端验证。

固定入口面向**新建项目及同次创建的恢复**。同名旧项目不会自动接管；修改已有项目使用明确目标的workflow/request，或在补齐契约后扩展业务入口，不能换标题制造副本来绕过同名检查。

### 字段与子表

type支持input、textarea、fullInput、radio、select、selectMore、date、imgUpload、fileUpload、multiFileUpload、subForm。required默认false；editable/canExport默认true。`options`是选项文本数组；`limits`映射已知formParamLimit属性；`tip/fullTips/regEx/defaultValue`为本次填写提示或约束。

reuse可明确按property或name复用默认字段，两者选一。不写reuse时，仅在本页默认字段中按完全相同名称自动复用；找不到则新建。按属性复用后可以改名称，恢复始终使用已取得的字段ID。多个候选或两个语义字段指向同一实例会停止。固定字段元数据不阻止已授权接口保存。

subForm使用repeat和columns。脚本保存父字段、查询新refForm，再配置列；每个子表的0号页面均按formId一起识别。当前业务脚本不编码嵌套子表、字段池来源或选项跳转，遇到这些需求先补契约再扩展，不能声称服务端禁止。

### 模板与签章

`templates`中的每项只描述源文件和语义槽位，不传后台字段ID：

```json
{
  "key": "people-doc", "kind": "page", "page": "people",
  "file": "主要完成人.docx", "sha256": "源文件SHA256",
  "slots": [
    {"part": "word/document.xml", "paragraph": 5, "expectedText": "姓名：", "text": "姓名：{{field:person-name}}"},
    {"part": "word/document.xml", "paragraph": 8, "expectedText": "", "text": "{{field:contribution}}"}
  ]
}
```

主模板使用kind:main，可以指定name；分页模板使用kind:page和对应页面key。每页最多一份分页模板，固定流程最多一个默认主模板。完整的段落索引和expectedText来自`docx_slots.py inspect`，详见[Word处理](docx.md)。

固定脚本生成字段、子表父子关系和分页绑定：普通字段`{{field:key}}`、富文本/图片`{{rich:key}}`、子表列`{{column:key}}`、重复整页`{{page:page-key}}`。主模板必须含所有分页模板的page槽位。

默认要求每个页面的非文件上传字段都有模板槽位。已有分页模板的字段由对应分页承接，其余字段由主模板承接。fileUpload/multiFileUpload默认不要求进入Word；其他有意不进入模板的字段设`template:false`。模板coverage与后台canExport是两个不同属性。

签章流程可写`"signoff":{"fieldName":"签章申报书（PDF）"}`，需有主模板。支持name、fieldName、tip、required、fileSize；默认申请人上传PDF、消息关闭，连接开始→上传→结束。不凭模板内签名要求虚构专家、审批组或代签章。复杂既有流程不在本入口的固定流程范围内。

## 恢复与验收证据

run-dir包含：

- `project-state.json`：业务计划哈希、动态对象映射和阶段清单。
- `initial.snapshot.json`、`sub-*.snapshot.json`：本次创建的默认对象，供确定复用及隐藏范围。
- `stages/`：固定脚本生成的底层计划、请求标记和回查结果。
- `preflight/`：使用合成ID验证过的槽位配置与报告，不代表真实模板已经绑定。
- `project-verification.json`：独立读取后台配置的验收结果，包含完整页面/字段/类型/主模板集合及签章连接检查。

不要手改生成的stage计划和状态。只有在尚未开始任何业务阶段、例如Word预检失败时，才允许修正业务计划后再次apply同一目录；开始上传或写入后计划固定，原计划恢复或另行制定明确的修改任务。结果未知时保留目录，恢复先查，不重传、不重建。

服务端新增字段可能忽略请求中的sortOrder而放到末尾。固定脚本仅在本次创建已有pending证据、唯一回查对象除顺序外均符合计划时，通过独立field-sort阶段按新字段ID调整顺序，再只读认领原创建阶段。其他属性不一致、无本次写入证据或已完成配置发生变化仍停止。排序更新中断也恢复其原阶段，不重复创建字段。

`project verify`发现配置不一致时会保存验收报告，并以非零状态退出，便于自动化调用判断失败；底层`workflow verify`同样如此。

创建及回查成功后，按 SKILL.md 默认使用[MMS 测试模块](mms.md)复用或登录申请人身份，填写并正式提交一条虚构测试主答卷，随后回查；用户要求不测试、仅创建或保存草稿时覆盖默认。该模块不会由 project 命令自动执行，也不改变原业务计划或创建状态。保留 plan/run-dir，可通过 rowsByPageKey 复用本次语义映射；既有项目没有创建计划时按实时页面 ID 和字段名独立填写。


授权阶段恢复：仅当上传报告为 `authorizing`、没有 key/url、源哈希与目标协会一致，并确认未开始文件上传时，可在原计划和原执行目录使用 `project resume --retry-upload-authorization --submit`。工具保留失败收据并新建下一次调用记录；uploading/uploaded/registering 状态仍禁止重传。介绍源文件可为 HTML，上传授权时使用同名 .txt，正文与哈希不变。

集体类默认页差异：业务角色页若在新项目初始快照中不存在，固定project入口按已知flag新建并记录该页快照；人员username及单位companyName名称字段支持在新业务页中创建映射。已有多候选页仍停止，按名称指定但不存在的复用字段仍停止。新增路径需以具体项目回查确认，不推定所有主体都具有相同默认页面。


历史实测与本地支持范围统一见[能力矩阵](capabilities.md)；导出、摘要与归档见[验收说明](verification.md)。

## 失败字段的提示修复

`project repair-tips --plan 原计划 --run-dir 原目录 --params 修复JSON --submit` 仅只读核对后登记本地修复，业务写入仍由随后的 `project resume --submit` 执行。JSON为 `{"key":"字段语义键","tip":"简短提示","fullTips":"完整原提示"}`。仅支持末尾失败的新建主表字段：必须有完整请求哈希及明确HTTP 200/errno=534错误证据，实时回查同名字段不存在，完整说明保留全部原提示；不适用于未知响应、已存在字段、子表列或其他错误。534本身不证明提示长度超限，修复是否有效仍以实际保存和回查为准。

原业务计划、失败阶段文件与pending全部保留；状态中记录fieldTipRepairs，新编码使用独立阶段，后续resume/verify自动应用登记的提示映射。不手工修改原计划或阶段状态。该恢复入口有离线成功/拒绝回归，本次实际验证范围见任务报告。
