# JSON计划执行器

这是高级底层入口。根据文档新建项目优先使用 [project固定业务脚本](project.md)，由它生成并管理这些步骤；需要修改已有配置或实现已证实但业务入口尚未编码的组合时才手写本格式。

根据本次文档形成语义字段计划后，将接口步骤写为JSON，使用同一个执行器创建、恢复和验收。不要再复制历史 `create/configure/bind/resume` 脚本。执行器不替代文档语义判断，也不自动创建未知审批流程。

## 命令与状态

```powershell
node "$skillDir/scripts/declare.cjs" workflow preview --plan $plan
node "$skillDir/scripts/declare.cjs" workflow run --plan $plan --run-dir $runDir --session-dir $sessionDir --python $python --submit
node "$skillDir/scripts/declare.cjs" workflow status --plan $plan --run-dir $runDir
node "$skillDir/scripts/declare.cjs" workflow resume --plan $plan --run-dir $runDir --session-dir $sessionDir --python $python --submit
node "$skillDir/scripts/declare.cjs" workflow verify --plan $plan --run-dir $runDir --session-dir $sessionDir
```

`preview`完全离线；`run/resume`不带`--submit`也只预览。`verify`只读取业务接口与已上传资源，写本地验收记录。`run-dir`每个任务一个，保存planHash、目标身份、步骤阶段、动态结果、请求证据和模板；移植skill不复制这些业务文件。相对源文件路径基于计划文件目录。

含template步骤的实际执行会在所有业务请求前预检Python。Windows的`python`可能只是商店别名，应使用宿主提供的可执行文件完整路径传入`--python`；不要把本机路径写入共享计划。

执行目录互斥锁防止两个进程同时恢复。进程异常退出后，确认原进程结束可加`--recover-lock`，工具只移除本机已退出进程的锁。恢复必须使用原计划；修改业务需求时另写修改计划，不能通过改旧计划、删状态文件或更换输出路径规避回查。

## 结构和引用

```json
{
  "version": 1,
  "target": {"shId": "本次协会ID", "branchId": "本次分会ID", "adminId": "本次管理员ID", "chamberName": "本次协会名称"},
  "steps": []
}
```

步骤key用小写字母开头，只含字母、数字、下划线、短横线。`{"$ref":"project.id"}`引用前序步骤的结果，保持ID为字符串。引用本身须是独立对象，不能写在普通字符串中；不支持向后引用、表达式或执行任意脚本。目标中的shId必填，其他身份字段按已核对身份填入。

### 请求步骤

`action:request`使用已编码接口。查询立即执行；写入需要`effect:create/update`、本次项目`target`（创建项目除外）和独立只读`verify`。

以下是结构示意，其中`intro`为前序上传步骤，日期和标题须换成本次输入：

```json
{
  "key": "project", "action": "request", "method": "json", "path": "/declaration/create", "effect": "create",
  "params": {
    "title": "本次申报名称", "declarationSubject": 3,
    "publishTime": "本次确认的开始时间", "endTime": "本次确认的结束时间",
    "contentUrl": {"$ref": "intro.url"}, "publishStatus": false
  },
  "verify": {
    "method": "get", "path": "/declaration/list",
    "params": {"page": 1, "size": 100, "title": "本次申报名称"},
    "at": "list", "match": {"title": "本次申报名称"},
    "expect": {"declarationSubject": 3, "publishStatus": false, "publishTime": "本次确认的开始时间", "endTime": "本次确认的结束时间"}
  }
}
```

写步骤结果是回查唯一匹配的对象，因此后续可直接引用`project.id`、`project.formId`。项目列表若不含所需字段，增加详情查询，再引用详情结果。列表匹配必须查询完整候选范围：`create`底层额外查前100条并在结果未查全时停止，其他分页接口由计划编写者确保范围，不把一页当全部。

查询默认输出接口的`data`。要选择一个对象，给`at`和`match`；`at`为空表示data本身，`*`展开数组，`match`按部分属性匹配且必须恰好一项。`expect`核对字段、限制、选项等保存结果，支持嵌套对象的部分匹配；数组按长度和顺序比较。`id/shId/formId/pageId`等身份属性允许数字与等值字符串比较，其余值按类型比较。

```json
{
  "key": "basic-page", "action": "request", "method": "form", "path": "/declaration/form/pageWithAnswer",
  "params": {"declareId": {"$ref": "project.id"}, "formId": {"$ref": "project.formId"}, "recordId": ""},
  "match": {"flag": 6}, "pin": ["id", "formId"]
}
```

`pin`指定恢复时必须保持不变的查询属性。单对象查询默认固定`id`；查询结果为数组或包含后续要复用的其他ID时明确写`pin`路径。恢复时发现对象被替换或已完成的保存结果变化，会停止并报告，不自动修补。

新增字段示意（字段定义其他参数见api.md）：

```json
{
  "key": "project-summary", "action": "request", "method": "json", "path": "/form/save", "effect": "create",
  "target": {"$ref": "project.id"},
  "params": {
    "formId": {"$ref": "project.formId"}, "pageId": {"$ref": "basic-page.id"}, "pageNum": {"$ref": "basic-page.id"},
    "subjectType": 5, "fieldName": "本次新增字段名称", "paramType": "textarea", "refId": "-1",
    "required": false, "onShow": 1, "canExport": true, "option": [], "formParamLimit": {"maxLimitLength": 1200}
  },
  "verify": {
    "method": "form", "path": "/declaration/form/pageWithAnswer",
    "params": {"declareId": {"$ref": "project.id"}, "formId": {"$ref": "project.formId"}, "recordId": ""},
    "at": "*.pageFieldAnswers.*.fields.*",
    "match": {"pageId": {"$ref": "basic-page.id"}, "fieldName": "本次新增字段名称"},
    "expect": {"paramType": "textarea", "required": false, "onShow": 1, "formParamLimit": {"maxLimitLength": 1200}}
  }
}
```

复用默认字段时先按业务属性查询，再用`effect:update`和`params.id`；verify的match用稳定ID，expect核对新名称等属性。不要按旧名称恢复已改名字段。子表列先读取父字段的`refForm`，查询其页面，再引用该formId/pageId；不能把多个子表的0号页面当作同一个对象。

写步骤的verify应覆盖本次更改的持久业务属性。创建页时就用最终名称，避免后续步骤有意推翻早期验收条件；需要连续修改同一属性时，将其合并为一次最终修改。单次响应成功和宽泛的`expect:{id:...}`不足以证明配置正确。

### 上传和模板步骤

```json
{"key":"intro","action":"upload","file":"说明.txt","sha256":"本地文件SHA256","typeName":"fullInput"}
```

上传结果提供`url/key/sha256/stage`。本地源文件必须先记录SHA256；运行和恢复都会检查。只有前序模板步骤生成的文件才使用引用形式：

```json
{"key":"main-upload","action":"upload","file":{"$ref":"main-doc.file"},"sha256":{"$ref":"main-doc.sha256"},"typeName":"doc"}
```

`action:template`调用本包Python脚本，保存到run-dir/artifacts。file是原始DOCX，sha256是inspect结果，spec包含语义槽位和动态绑定；详见docx.md。

```json
{
  "key":"main-doc","action":"template","file":"申报书.docx","sha256":"原始DOCX的SHA256",
  "spec":{
    "bindings":{"fields":{"summary":{"$ref":"project-summary"}},"pages":{}},
    "requiredFields":["summary"],
    "edits":[{"part":"word/document.xml","paragraph":12,"expectedText":"","text":"{{field:summary}}"}]
  }
}
```

段落序号和expectedText取自当前inspect。此例的12不是通用位置。分页模板绑定可将`pageKey`设为bindings.pages中的对应键，工具同时核对字段的formId/pageId。

后续绑定页面模板、主模板、上传节点和开始跳转，仍使用request步骤和api.md的已知参数；全部ID通过查询或前序保存结果引用。主模板绑定成功的expect至少检查名称、类型行URL、导出类型；流程expect检查模板引用、passId、PDF限制和消息开关。

## 恢复的边界

- 新建步骤遇到已有同名对象会停下，不能静默认领。需修改既有项目时明确以查询加update计划处理。
- 写入前保存步骤阶段，底层归属检查通过后才创建.pending并发请求。恢复时有.pending先只读回查；完全符合预期才认领结果，否则停下，不重发。
- 没有.pending表示底层尚未发送请求，可在解决本地错误后继续；已完成步骤会重新检查。
- 上传未完成时保留stage/key/url。只有complete收据可恢复完成状态；registering不证明登记失败，不能重传。
- 上传完成状态在恢复与验收时通过下载哈希复核。本地模板也重新核对哈希。
- `verify`独立读取当前配置，返回passed以及逐项结果；它不提交答卷、调用导出或证明Word版式。

计划、源文档与收据共同决定执行，不需要把上次项目ID写进脚本。新执行器经过模拟服务端的中断恢复测试，尚未以新执行器再次创建线上项目；底层接口的真实验证范围见api.md。

`workflow resume --retry-upload-authorization --submit` 支持显式恢复未开始文件传输的授权阶段：要求原收据为authorizing、无key/url、哈希/协会/资源类型一致。保留原收据与恢复依据；不会重试已有上传对象或登记阶段。
