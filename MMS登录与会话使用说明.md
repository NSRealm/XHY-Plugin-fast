# MMS 申请人登录与独立会话

declare 已内置[MMS 登录与测试填报模块](declare/references/mms.md)，可复制整个 declare 文件夹独立使用，无需临时提交脚本。入口为 `declare.cjs mms login` 和 `mms test inspect/preview/apply/verify`；按用户设定，助手在项目创建核验后默认复用或登录 MMS 并正式提交一条虚构测试主答卷、回查结果；用户不测试、仅创建或草稿要求优先。该默认由助手编排，project CLI 不自动执行测试。下面的根目录模块继续可用，编排入口的完整输入与使用方法见上述链接。

`mms-cli.cjs` 是独立入口，`mms-login.cjs` 封装登录及只读核验，`mms-session.cjs` 保存申请人缓存。依赖现有后台手机号、超管取码、签名、Windows DPAPI 和可选滑块模块。MMS 申请人令牌与后台管理员令牌分别保存，不能用后台身份替代申请人身份。

## 2026-10-20 同步改进

参考项目没有独立 MMS 模块，本次将其会话锁、批量 DPAPI、校验状态缓存和滑块改进适配到 MMS，并同步到独立 declare 包。保留申请人六项身份键、长 ID 字符串及现有独立缓存位置。

后续同日按用户要求，将浏览器驱动同步为 `patchright@1.63.0`，运行要求 Node.js 22.13+。MMS 组件方法、倒计时和 `Vue.ls` 位于主上下文，现明确使用来源受限的主上下文读取/操作；其余页面和滑块保留 Patchright 默认隔离行为。真实 Edge 的本地合成组件测试验证发送、取码、提交、身份采集与失败不重试，不等同生产登录验收。

```powershell
node mms-cli.cjs sessions --verify --sh-id 目标协会ID
node mms-cli.cjs sessions --verify --force --sh-id 目标协会ID
node mms-cli.cjs verify --sh-id 目标协会ID --user-id 申请人ID
```

列表核验最多并发两个只读 `/mms/my/userInfo` 请求；有效/暂不可用状态缓存 5 分钟，496 版本要求缓存 30 分钟。缓存命中明确输出 `cached:true, onlineValidated:false`。`verify` 强制检查一个选定身份；已标记过期停止，不自动登录或重发。普通 `sessions/status` 不联网。

保存、删除、核验和过期更新使用 `store.lock`；旧请求只能更新仍匹配的令牌，不覆盖新登录。成功登录记录使用次数和时间。`login.lock` 在登录核验并保存完成后释放，`--keep-open` 保留窗口期间允许下一次独立登录；异常退出残留锁不自动删除。后台来源兼容同一共享根目录的平铺文件及 `sessions/` 子目录，重复身份明确报错。

`--auto-slider` 继续只尝试一次，增加多点拖动、比例校准和落点修正，异常释放鼠标。MMS 倒计时仍是发送确认依据，滑块复用该确认以避免等待后台专用提示文字，滑块返回不能代替它。详情见[协会同步说明](登录与接口脚本使用说明.md#2026-10-20-会话与滑块同步)。此轮只执行离线回归与本地浏览器/合成 DPAPI 测试，未重新发送生产短信。

## 手机号来源与本地预检

必须指定协会 ID。脚本从匹配的后台会话读取 `loginMobile`。后台 `shy-api.cjs login` 的短信登录现会在已验证的加密会话中保存实际登录号码；手动扫码登录不猜测号码。旧缓存没有这个字段时，复用 `import-mobile.ps1` 保存的后台默认手机号，并在预检中显示 `mobileSource: shared-backend-mobile`。该默认号码不证明就是旧会话当时的登录号码，使用前需核对脱敏结果。会话中已有号码但格式错误、缓存访问或解密失败时停止，不静默换号码。没有有效号码时，在打开窗口和发送短信前停止。

```powershell
node mms-cli.cjs preflight --sh-id 225
```

同协会有多个后台管理员时，补 `--branch-id 0 --admin-id 管理员ID`。非默认后台缓存根目录可用 `--admin-session-dir "C:\工具目录\.private"`，参数指向包含 `sessions` 子目录的 `.private`，不是 `sessions` 本身。默认后台会话直接从 `%LOCALAPPDATA%\XiehuiyiAdminTools\chamber-sessions\` 读取身份文件；与本轮所述旧版缓存不同的路径不会自动搜寻或读取。

`preflight` 只加载本地缓存，输出脱敏号码、来源、后台协会/管理员标识及超管凭证是否可读取；不发短信、不验证在线有效性。旧普通缓存可能按现有 `session-store.cjs` 规则迁移。超管凭证仍通过 `import-super.ps1` 导入共享 DPAPI 存储，本模块没有超管自动登录功能。

## 真实登录

```powershell
node mms-cli.cjs login --sh-id 225 --auto-slider --keep-open
```

执行 `login` 即授权发送一次短信和建立网站申请人登录身份，没有额外 `--submit`。流程如下：

1. 核对后台身份、手机号和超管本地缓存，执行 MMS DPAPI 及独占登录锁预检。
2. 打开非持久化 Edge 到 `https://mms.xiehuiyi.com/#/login?xhId=协会ID`，使用官方短信登录组件。
3. 网站先检查手机号，通过正常腾讯验证码后调用 `POST https://qr.shanghuiyi.com/qr/verifyCode`。`anti`、`tcTicket`、`tcRandStr` 由页面处理，模块不伪造验证码结果。
4. 只有官方组件在短信接口成功后开启该号码的倒计时，才调用现有超管 `POST /superAdmin/smsCode` 查询一次，FORM 仅含 `mobile`。
5. 页面向 `POST https://qr.shanghuiyi.com/qr/loginByCode` 提交 `shId、mobile、verifyCode`，模块检查登录响应成功。网站自身进行申请人身份选择和 `/mms/user/bindingMember` 绑定。
6. 页面身份稳定后，以新 MMS 令牌执行只读 `GET https://www.shanghuiyi.com/mms/my/userInfo`，传入 `shId、userId、memberId、offerId`；核对已回传标识，再确认页面身份未改变，然后加密保存。

验证码只在内存中传递，使用后清空组件验证码字段；不记录、打印或存入会话。超管令牌只发给取码接口，MMS 业务核验使用申请人令牌。登录模块不保存申报草稿或正式提交申报。

`--auto-slider` 复用现有腾讯拼图模块，只尝试一次；失败、不支持或不确定时等待人工操作。不带此参数时手动完成网站验证码。短信成功最多等待五分钟；申请人身份采集最多等待十分钟。登录被拒绝后立即停止；其他页面错误或未选择身份可能等待至超时。多个身份需在窗口选择；可追加 `--user-id、--member-id、--offer-id、--company-id、--level` 校验最终选择，但不会默认选高权限身份。

`--keep-open` 在缓存保存后保留同一窗口，关闭窗口后命令结束，需保持终端。后续网页身份变化不会自动更新缓存。登录锁在整个命令期间持有，避免多个 MMS 登录命令并行取码；后台登录和其他工具不使用这把锁，应避免同时向同一手机号发送验证码。异常终止留下 `login.lock` 时先确认没有运行中的登录任务，再处理残留锁。

## 缓存、核验与清除

默认缓存为 `.private/mms-sessions/<shId>_<userId>_<memberId>_<offerId>_<companyId>_<level>.dpapi`，使用当前 Windows 用户 DPAPI 和目录 ACL，不设默认身份。空的可选身份 ID 统一为字符串 `"0"`；长 ID 保持字符串，已经失去精度的数值拒绝保存。可用 `--mms-session-dir` 指定独立目录。不要让它指向后台 `sessions` 目录。

```powershell
node mms-cli.cjs sessions
node mms-cli.cjs status --sh-id 225
node mms-cli.cjs verify --sh-id 225
node mms-cli.cjs forget --sh-id 225
```

`sessions/status` 仅显示本地身份和历史验证时间，不证明当前在线有效。`verify` 只读联网，成功更新时间；HTTP 或业务 errno 为 401/556 时只标记本次 MMS 身份过期，退出码 3。过期标记或旧核验结果不覆盖新登录的凭证，也不恢复已删除的缓存。多身份匹配时停止，需用申请人标识消歧。`forget` 仅删除一个本地 MMS 缓存，不删除后台、手机号或超管缓存，也不调用网站注销接口。

网络、非 JSON、业务错误、身份不符均不自动重试，不自动升级成超管身份。登录响应丢失时结果可能未知，不把它当作业务禁止；先检查页面状态再决定是否重新登录。

## 在代码中复用

`require('./mms-login.cjs')` 提供 `resolveSource、sourceSummary、loginWithSms、capturePage、verifySession、collectSession、login`；存储由 `createMmsSessionStore({directory, protect})` 创建。调用方负责明确协会、执行范围和身份。不要打印 `login` 返回的完整会话；使用 `mms-session.cjs` 的 `identity` 获取安全摘要。`verifySession` 仅返回核验结论，不返回用户资料。

迁移时保留 `mms-cli.cjs、mms-login.cjs、mms-session.cjs、shy-api.cjs、session-store.cjs、mobile-store.cjs、sms-code.cjs、super-session.cjs、sign.cjs、credential-protect.cjs、session-check.cjs、protect.ps1`，按锁文件安装 Patchright 1.63.0、使用 Windows 当前用户及 Edge；自动滑块另需 `captcha-slider.cjs、human-input.cjs、frame-reader.cjs`。DPAPI 缓存不能直接跨用户或电脑解密。

## 验证边界

接口和组件来自已保存的官方 MMS 前端 `5.8.0.0909.1105`，页面升级后可能需要适配。离线测试覆盖手机号来源、独立多身份缓存、长 ID、加密失败、登录锁、短信发送确认、取码顺序、登录失败、滑块失败、只读核验、身份变化及旧请求不覆盖新缓存。

2026-10-04 已在协会易内部测试（shId 225）通过正式命令完成真实登录：启用 `--auto-slider`，确认短信发送成功，超管取码、MMS 登录、申请人只读核验及 DPAPI 保存均成功。再运行独立 `verify` 使用保存的缓存，在线核验通过。此次证明超管取码接口可读取该手机号当次 MMS 短信验证码；不能推广为所有协会、号码或验证码类型均可用。未保存申报草稿或正式提交申报。

本次申请人：userId `12867433820659712`，memberId/offerId/companyId 为 `0`，level `1`，名称“测试”。前端版本 `5.8.0.0909.1105`。缓存 `.private/mms-sessions/225_12867433820659712_0_0_0_1.dpapi`；独立核验时间为北京时间 2026-10-04 15:28:10。脱敏成功报告为 `outputs/mms-login-verification-20261004/attempt-2-verified.json`。

2026-10-04：新增 16 项 MMS 离线测试通过；完整 `npm test` 为 131 项全部通过（正常 Windows 用户环境，沙箱中的 Edge/临时文件权限失败不作为功能失败）。包括等待异步登录配置就绪，避免把组件初始配置当作短信被禁用。`preflight --sh-id 225` 已在正常用户环境读取“协会易内部测试”后台身份、共享默认手机号和超管本地凭证，号码来源为 `shared-backend-mobile`，没有发送短信或验证线上有效性。

同日第一次尝试发现原滑块工具只接受后台 origin，导致 MMS 页面未开始拖动；现明确支持后台和 `https://mms.xiehuiyi.com` 两个 origin，腾讯挑战及图片主机限制保持原规则。新增域名回归后完整 `npm test` 为 132 项通过。第一次短信由人工完成验证，取码因超管凭证过期停止，脱敏报告为 `outputs/mms-login-verification-20261004/attempt-1.json`。更新共享超管凭证后，修复后的正式登录命令完成上述全链路验证；未重放申报写请求。

## 申请人答案及测试提交模块

`mms-api.cjs` 是已核实路径和编码的申请人请求库，不是登录命令的业务子命令。`request(session, method, route, params, {expire})` 自动附加并核对 shId，拒绝不同 userId，不自动重试或升级身份。调用者必须另行核对项目、表单、记录及流程归属；库的路径白名单不能代替目标核对。业务错误会停止当前请求。`/resource/cos/authV2` 返回临时密钥，只能在内存使用，不应通过通用 request 将响应写入报告。

`mms-answers.cjs` 的 `serializePages(pages, rowsByPageId, subformFieldsByParentId)` 使用实时字段定义；每页输入为按字段名称填写的行数组，同名字段或未知字段会停止，重复页面和子表保留 idx。富文本与文件必须是已经上传的 HTTPS URL。普通选项的 ID 不当作 bizValue，性别使用网站的特殊映射。该模块只实现当前已验证类型，不是任意表单转换器；它不会替调用者选择目标或提交请求。

`mms-upload.cjs` 的 `upload({session,file,typeName,out,submit})` 支持 fullInput 的 txt 和 activity 的 PDF 测试附件。默认仅返回本地预览；submit 执行授权、COS 上传、下载 SHA256 核验及必要的 MMS 资源登记。报告只保留资源路径和阶段，不包含密钥；已有报告或 pending 文件拒绝重放。失败需先回查，不能自动重传。

正式项目提交 `/mms/declaration/commit` 的 `formPages` 使用页面数组。申请人上传节点 `/mms/process/audit` 的 `answer` 则是 `serializeFields` 返回的**字段数组**，不是页面数组。必须在该申请人当前上传节点执行，核对 processId、nodeType、formId 和申请人归属；请求成功后用 `/mms/declaration/getUploadApplyProcess` 的流程日志回查 applyDoc，不能仅凭流程结束判断附件已保存。已结束流程没有由当前模块证实的修正能力。

2026-10-04 在 shId 225 的“科技成果推广奖(测试)”完成真实测试答卷提交，记录 `13978309488574464`：7 页、2 名完成人、2 家完成单位、5 个子表共10行、5 个富文本字段、6 个主答卷 PDF 附件字段，168 项答案回查一致。PDF 明确标注为虚构、未签名盖章。流程返回“已通过”、end；但首次上传节点误用页面数组，节点 PDF 未保存。对同一 recordId 再次 commit 保持流程结束；正确字段数组的节点修正返回 errno 447（formId不能为空），停止，没有升级身份。**这次不证明签章回传链路完整通过。** 结果保存在 `outputs/promotion-award-submission-20261004/`。

新增请求、答案和上传离线测试后，正常 Windows 用户环境完整 `npm test` 为 137 项通过；没有为测试重复真实业务写入。节点附件结构修正尚需在新的、当前处于上传节点的授权记录上验证，不能复用本次已结束流程盲目重放。

同日进一步只读核对：官方通用节点 `processFormSave` 还传顶层全小写 `formid` 和 `curNodeId`，此前字段数组修正未传这两项，不能将447归因于流程结束。真实上传日志的原始答卷pageId为"0"，答案键是误传的页面ID，确认为无效保存。已核对候选直接修正接口 POST JSON `/mms/form/savePageAnswers`，参数 `{shId,pageId,formId,recordId,idx,fields}`；针对流程节点时，应使用已核验的节点日志ID作为recordId，不能用主申报记录ID。该接口来源为官方表单编辑代码，**本次日志的写权限与回查效果仍未实测**，当前 `mms-api.cjs` 白名单尚未加入该写接口。预览及完整证据见 `outputs/promotion-award-submission-20261004/interface-study/修正接口核对.md`。另发现 POST FORM `/mms/process/rollback`，但仅证实公司审核撤回调用，不是已验证的申请人附件修正入口。

## 当前上传节点的固定参数封装

`mms-node.cjs` 导出 `buildUploadNodePayload({session,record,pages,url})`：使用刚读到的申报record和节点pages，核对申请人、当前上传节点、流程及表单/字段归属，返回 `/mms/process/audit` 所需的字段答案数组及顶层 `formid`（全小写）、`curNodeId`。构造函数不联网、不上传、不推进节点；调用者将返回值送入mms-api，并使用新输出路径记录payload、pending和result。已有写入标记先回查，不能反复提交。历史end节点不是该函数的目标。

2026-10-04 用户要求重新提交一份测试数据后，在同一项目新建第二份记录 `13978418575118336`，名称“【自动化测试】科技成果推广示范项目-20261004-第二份”。复用6个已有样例资源并再次核验下载SHA256。主答卷168项回查通过，使用本封装提交当前上传节点返回errno=0。最终getUploadApplyProcess确认applyDoc含PDF URL；节点原始答卷pageId为 `13977976352542720`，答案键为字段ID `13977976353357824`，有1个附件答案。服务端状态“已通过”、processStatus=1、nodeType=end，第一份记录未改变。

**本次已验证新记录的当前上传节点附件保存及流程结束**，但附件仍是未签名盖章的内部测试PDF，不是实际签章材料核验；也没有验证历史日志修正、回退、真实签章要求或其他节点。此前第一份失败的记录保持原状，不将第二份成功写成第一份已修复。证据在 `outputs/promotion-award-submission-20261004-r2/`。新增2项节点编码回归测试后完整 `npm test` 为139项通过。
