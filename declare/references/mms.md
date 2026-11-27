# MMS 默认测试流程与独立使用

创建配置使用后台普通会话；测试答卷使用 MMS 申请人会话。超管仅用于登录取验证码，不用于申报业务。整个 declare 文件夹可复制到另一环境：运行时不引用原仓库或历史任务目录，数据、兼容后台缓存和申请人缓存由调用方提供。

## 创建后的默认测试

先完成 `project apply/resume` 和 `project verify`。按用户设定，助手随后默认复用或登录 MMS，填写并正式提交一条虚构测试主答卷，再核验答案与提交状态，不再询问是否测试或保存方式；必要的登录短信及主答卷测试内容上传包含在该默认中。用户要求不测试、仅创建或保存草稿时覆盖默认。解释、预览、仅回查、修改既有项目及独立测试任务不据此自动提交。此默认由助手编排，`project` CLI 本身不会串联登录或提交，底层写命令仍需 `--submit`。

同次创建只提交一条测试记录。恢复任务先检查已有测试输入、run-dir和执行报告，已提交则复用并核验，不因再次执行创建恢复而新增记录；提交结果未知先 reconcile/verify，不重放。签章上传节点仍需明确选择。默认正式测试使用 scaffold 时，核对生成样例后显式将输入的 `mode:draft` 改为 `mode:submit`，再执行 preview/apply/verify；scaffold 的命令默认值保持为草稿。

默认测试一条记录，可包含多个重复人员/单位组和子表行。助手按当前表单设计虚构样例，标明内部测试，使用虚构姓名/单位和测试邮箱，避免真实身份、真实科研成果及真实推荐意见。不会自动改项目发布日期或上线状态。

当前固定提交编码支持集体类 `declarationSubject=1`、人才类 `2` 与项目类 `3`；类型来自实时详情，不能强改为3。2026-10-07重新读取官网5.8.0.0909.1105的申报页 chunk-6789a50e.2624a209.js：buildSubmitParams调用统一Ne函数，直接保留declaration.declarationSubject，答案收集和提交路由没有人才类专用分支；正式提交另补auditCompany。人才类新增保留主体2、页面flag29、子表答案及恢复不重放的离线回归；线上范围以能力矩阵和执行报告为准。

## 登录及复用

2026-10-20：独立包同步会话更新锁、批量 DPAPI、只读校验 TTL 和滑块比例校准/落点修正。`mms sessions --verify [--force]` 对选中范围最多并行两条核验，普通结果缓存 5 分钟、496 版本要求缓存 30 分钟；缓存命中不声称本次在线有效。`mms verify` 始终强制单身份核验，已标记过期则停止。`--keep-open` 保留浏览器时登录锁已释放。后台缓存仍只读不迁移，并同时识别同一目录的平铺及 `sessions/` 布局，重复身份报错。此轮无生产短信验证。

Windows 同一用户、Node 22.13+、已安装 Edge；浏览器登录或上传前在 `$skillDir` 执行 `npm ci --ignore-scripts`。驱动锁定 Patchright 1.63.0，无需下载浏览器。MMS 的 Vue 组件方法、倒计时及会话采集明确运行在主上下文，默认页面/滑块读取仍隔离；已通过本地合成组件测试，未重新执行生产短信登录。

```powershell
$entry = Join-Path $skillDir 'scripts/declare.cjs'
node $entry mms sessions --mms-session-dir $mmsDir
node $entry mms verify --sh-id $shId --user-id $userId --mms-session-dir $mmsDir
# 无有效缓存时才登录；这是实际短信发送和申请人登录。
node $entry mms preflight --sh-id $shId --branch-id $branchId --admin-id $adminId --admin-session-dir $adminDir --mms-session-dir $mmsDir
node $entry mms login --sh-id $shId --branch-id $branchId --admin-id $adminId --admin-session-dir $adminDir --mms-session-dir $mmsDir
```

`$adminDir` 可指 `.private` 或其中的 `sessions`，只读不迁移后台缓存。手机号首先来自该后台身份的 `loginMobile`；旧缓存无该字段时使用当前 Windows 用户已保存的默认手机号。必须核对脱敏来源，不能用管理员 ID 或另一协会号码代替。超管共享缓存位于当前用户 `%LOCALAPPDATA%/XiehuiyiAdminTools`。已有凭证直接复用；缺失/过期停止，不自动升级身份或重发短信。界面有验证码时等待人工；`--auto-slider` 可选尝试一次，`--keep-open` 登录成功后保留窗口。

缓存为空先核对目录和解密权限；DPAPI 失败不代表未登录。MMS 身份歧义时补 `--member-id/--offer-id/--company-id/--level`。`status` 仅本地，`verify` 才只读在线检查。默认 MMS 缓存在 `declare/.private/mms-sessions`，也可设置 `DECLARE_MMS_SESSION_DIR`；迁移环境不复制任何 `.private` 或执行输出。

没有仓库其他脚本时，也可通过独立入口导入共享超管凭证或默认手机号。仅从受保护的标准输入提供 JSON；超管为 `{"token":"…","zToken":"…"}`，手机号为 `{"mobile":"…"}`。不要把真实值放在命令参数、文件样例、聊天输出或 shell 历史中：

```powershell
node $entry mms credentials super-import
node $entry mms credentials mobile-import
```

这些命令读取 stdin 至 EOF，并用当前用户 DPAPI 保存，既不发短信也不提交答卷；可由隐藏输入的安全调用方传入。登录预检只证明本地凭证可读取，登录的取码响应与申请人在线核验才证明对应操作有效。

## 独立用于已经创建的项目

不需要 `project apply`。先建立目标 JSON，长 ID 全部用字符串；下面数字仅说明结构，应替换为当前查询结果：

```json
{"target":{"shId":"42","declarationId":"300","userId":"81000000000000001"}}
```

目标文件可不含答案。`inspect` 只读取得实时页面、字段、子表定义和空数据骨架；只有一个申报类型时自动选择，多个时需在 target 增加 `projectTypeId`：

```powershell
node $entry mms test inspect --input $targetJson --out $schemaJson --mms-session-dir $mmsDir
```


也可直接生成可编辑的虚构测试输入及富文本文件：

```powershell
node $entry mms test scaffold --input $targetJson --out $testJson --mms-session-dir $mmsDir
```

输出默认`mode:draft`、`testOnly:true`，重复页与子表通常生成两组（上限1时一组），选择项来自实时定义，多选为文字数组。日期使用明确的样例`2026-01-01`，不是推断的业务日期；提交前替换。图片和文件留空并列入`.coverage.json`，不会生成签章资料。`.assets`保存富文本txt。姓名一览/个人详情、单位唯一性等关系需要人工核对。输出路径必须是新路径；scaffold只联网读取定义，不上传、不提交。

以输出的 `rowsByPage` 为基础形成测试 JSON。键是本次页面 ID，行内键是该页当前字段全名。重复页填写多组，子表填写行数组。不会用某个旧协会模板替代当前定义。同名字段、无法准确区分的共享子表等本地未支持编码会明确停止，不能据此宣称服务端禁止。

```json
{
  "target":{"shId":"42","declarationId":"300","userId":"81000000000000001","projectTypeId":"400"},
  "testOnly":true,
  "mode":"submit",
  "rowsByPage":{
    "10":[{"项目名称":"【内部测试】虚构成果","项目简介":{"$upload":"summary"},"获奖情况":[{"奖励名称":"无真实获奖（测试行1）"},{"奖励名称":"无真实获奖（测试行2）"}]}],
    "11":[{"姓名":"测试人员甲"},{"姓名":"测试人员乙"}]
  },
  "uploads":{"summary":{"file":"测试简介.txt","typeName":"fullInput"}}
}
```

以上字段名也只是结构示例。每个实时页面必须提供至少一组数据，可将无答案字段留空，必填/数量等业务是否允许以服务端响应为准。radio/select 的值是当前选项文字。富文本是 HTML 内容保存的 UTF-8 `.txt` 文件，用 `fullInput` 上传后的 URL 作为答案；不能把 Word 的 `{{@字段ID}}` 标记当填写值。也可直接用已核对归属的 HTTPS 资源 URL；工具只接受 MMS/console/pcweb 资源域名下本协会的 `/shy/<shId>/` 路径。已有 URL 检查归属，本次上传另做下载哈希核验。上传模块仅支持 txt 富文本和 PDF 测试附件。

`mode:draft` 保存草稿，`mode:submit` 正式提交。所有相对路径基于输入 JSON 所在目录。不会依据模版里的签字说明自动提交或完成上传节点。

## 直接复用本次创建的语义映射

刚创建的项目可在测试 JSON 中写 `projectRun`（创建执行目录）和 `projectPlan`（原业务计划文件），用 `rowsByPageKey` 代替 `rowsByPage`。页面、字段、子表列键沿用业务计划语义 key；脚本核对创建状态、计划哈希及当前页面/字段映射。两种答案格式互斥，运行时仍读取实时主表和子表：

```json
{
  "target":{"shId":"42","declarationId":"300","userId":"81000000000000001"},
  "testOnly":true,"mode":"draft",
  "projectRun":"project-run","projectPlan":"business.json",
  "rowsByPageKey":{"basic":[{"project-name":"【内部测试】虚构成果"}],"people":[{"person-name":"测试人员甲"},{"person-name":"测试人员乙"}]}
}
```

示例只演示键映射，实际填写所有当前业务页面。每次仅编写任务数据 JSON 和必要样例文件，登录、上传、编码、提交及回查由固定模块执行。

## 预览、执行与验收

```powershell
node $entry mms test preview --input $testJson --out $previewJson --mms-session-dir $mmsDir
node $entry mms test apply --input $testJson --run-dir $testRun --mms-session-dir $mmsDir --submit
node $entry mms test verify --input $testJson --run-dir $testRun --out $verificationJson --mms-session-dir $mmsDir
```

`inspect/preview` 需要有效申请人缓存并联网只读，不上传、不新增答卷。`apply` 不加 `--submit` 等同 preview，需要 `--out`；预览 URL 只是本地占位，不能提交。正式执行需要新的空 run-dir，固定步骤是核验身份/目标及定义→上传资源和哈希核验→重新检查定义→提交主答卷→逐项回查→可选上传节点→最终回查。预览报告不是实际写入证明。

如用户明确选择验证签章回传节点，增加 PDF 上传和下列配置。PDF 必须明确标注虚构内部测试、未签名盖章；不生成或冒用真实签章：

```json
{
  "uploads":{"test-pdf":{"file":"未签章测试样例.pdf","typeName":"activity"}},
  "signoff":{"upload":"test-pdf","unsignedTestOnly":true}
}
```

合并到原测试 JSON，不覆盖已有富文本上传。仅 `mode:submit` 可配置 signoff。脚本只处理当前记录属于该申请人的 `uploadDeclareApplyDoc` 节点，实时查询节点字段，使用字段数组和顶层小写 `formid`、`curNodeId`；其他审核节点停止。没有 signoff 时正式提交只提交主答卷，返回当前流程状态，不假定已通过。节点上传后验证过程日志中的附件 URL，最终状态按服务端回查报告。

run-dir 保存定义快照、上传报告、主/节点 payload、写入 pending 和响应、`test-state.json`、`main-verification.json`、`verification.json`。逐项核对重复页组数、普通/富文本答案、radio bizValue 和子表行列。保持输入、创建计划、资源和执行目录不变；verify 不写业务，也不重传资源。

### 中断恢复

```powershell
node $entry mms test status --run-dir $testRun
node $entry mms test reconcile --input $testJson --run-dir $testRun --mms-session-dir $mmsDir
node $entry mms test resume --input $testJson --run-dir $testRun --mms-session-dir $mmsDir --submit
```

status仅本地，不需要input或会话。reconcile/verify只读服务端，可从已保存commit-result取记录ID；无响应时，独立查明ID后增加`--record-id`核对归属、所有答案和提交状态。reconcile不修改原state，也不写业务；之后resume在响应仍缺失时需带同一record-id。禁止按标题猜记录或另建目录重放。

resume不带submit等同preview，需要新out。实际恢复核对原输入、身份、实时定义及稳定创建映射；完整上传收据先下载验哈希后复用。没有上传pending或收据的本地失败可继续；不完整上传保持停止。主提交有pending且没有响应或明确ID时停止；已有响应或记录先回查，不再commit。主答卷成功、上传节点尚未发请求时可继续原signoff；节点有pending时仅查附件日志，无法确认则停止。

进程崩溃遗留锁可用`resume --recover-lock --submit`，只在同主机原进程已退出时解除；不删除pending。普通apply仍要求新空目录，不能覆盖原运行。旧v1状态保留原哈希兼容，新v2哈希不再纳入创建状态诊断和时间；真实映射、答案或资源变化仍会阻断。

报告单列`answersVerified`、`submissionStateVerified`、`nodeAttachmentVerified`。草稿以服务端明确“草稿”标签识别；正式提交需已建立流程和非start节点证据，信息不足或意图不符返回未验证。数字status=0不直接解释为草稿。未做的Word/PDF/版式验收明确为false。回查失败保留证据，后续报告使用新文件，不覆盖原有验收记录。

Word 导出是独立验收，使用后台普通会话与[固定export入口](verification.md)，动态核对记录、项目和主模板。`docx_slots.py verify-export` 至少覆盖普通字段、富文本、第二行子表和重复页第二条的专有文字，不以姓名一览表替代重复页验收。

## 验证范围与维护

当前主体、控件、恢复编排及线上证据统一见[能力与验证矩阵](capabilities.md)。新增恢复、scaffold、多选分支和状态验收仅离线验证，不重复写入线上记录来验证代码。

仓库维护时 `node declare/scripts/sync-mms.cjs` 同步已有根目录 MMS 模块和行为测试；运行不执行同步、不依赖根目录。`shy-api.cjs/session-store.cjs` 为 declare 内最小适配器，不复制后台通用 CLI。复制分发时只带代码、测试与参考资料，排除 `.private`、outputs、node_modules。维护检查 `--check` 只在原仓库有对应源文件时运行；分发到独立目录后跳过该来源一致性检查，仍执行其余行为测试。

2026-10-08人才类实测：协会易内部测试（225）的突出贡献奖完成配置回查463项，MMS正式提交一条虚构主答卷并通过100项答案及提交状态核验，5份普通测试附件上传并下载校验成功；固定export入口的Word导出、下载和9项文字检查通过。记录停在签章申报书回传节点，未执行该节点上传；不据此推定草稿、签章或所有控件组合通过。
