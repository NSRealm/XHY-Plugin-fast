# 管理后台操作接口文档：会员、任职、新闻、服务订单与分支机构

官网首页模块的新增、编辑和上下线接口另见 [首页模块接口说明](首页模块-接口说明.md)，包含站点选择、模块类型和可复用请求模板。


活动参会者列表另见 [参会者列表接口说明](参会者列表-接口说明.md)，包含活动18774的只读验证、筛选、签到、备注、标签和导出调用方式。

本地自动鉴权入口：参见同目录 [登录与接口脚本使用说明](登录与接口脚本使用说明.md)。运行 `node shy-api.cjs login` 完成人工扫码/验证后，脚本加密保存会话；`node shy-api.cjs request` 自动加载会话、补入协会并签名，无需手动复制 cURL。没有缓存时会自动打开登录窗口，过期时提示重新登录且不重放请求。

探测日期：2026-09-20。前端版本：`5.8.0.0914.1137`。

页面：https://www.shanghuiyi.com/console/#/commfunc/MemberList

## 1. 证据与验证范围

本文由在线前端资源静态分析得到，已追踪「页面事件 → 参数构造 → API 封装 → HTTP 请求」。初次整理未请求业务数据；后续在用户明确授权下，已实测会员列表手机号搜索及一条指定会员的退会：两者均返回 errno=0，随后列表复查确认目标记录消失。该验证不代表所有协会或操作均已验证。任职列表补充部分仍为静态分析，没有执行任职写操作。下文参数表示前端实际构造，不等同于服务端完整 Schema。

已将提取出的签名算法与用户提供的请求离线比对：计算结果与示例 `sign` 完全一致。文档及辅助脚本不保存用户的 Authorization、Cookie 或 Z-TOKEN。

资源来源：

- [入口与 API 封装](https://static.xiehuiyi.com/console-vue/5.8.0.0914.1137/js/index.8d3b0ed3.js)：路由指向模块 `06a7`；`8194` 为会员 API；`be3b` 为 HTTP 封装；`db49` 为环境配置。
- [页面及组件](https://static.xiehuiyi.com/console-vue/5.8.0.0914.1137/js/chunk-e0f4539e.8c289429.js)：`06a7` 会员列表、`5278` 导出、`6929` 转会、`29fd` 标签、`654f` 高级筛选、`8c5e` 缴费、`4585` 新增。
- [共享组件](https://static.xiehuiyi.com/console-vue/5.8.0.0914.1137/js/chunk-744e76c0.d7c68867.js)。
- [公共库](https://static.xiehuiyi.com/console-vue/5.8.0.0914.1137/js/chunk-vendors.5e7ed07e.js)：`8d52` 的 `genSignStr`、`emojiEncode`。

资源快照和组件提取文件不随仓库发布；可通过上述公开来源按模块编号复核。新增及详情是页面跳转；本文补充了新增入口，但未穷举详情页各子标签的接口。

## 2. 通用调用约定

Base URL：`https://www.shanghuiyi.com/admin`。下文路径均需拼接该前缀。

| 编码标记 | 实际 HTTP | 参数位置 |
|---|---|---|
| GET | GET | URL query |
| FORM | POST | application/x-www-form-urlencoded；前端使用 qs.stringify |
| JSON | POST | application/json |
| UPLOAD | POST | multipart/form-data，客户端自动生成 boundary |

通用请求头：

```text
Accept: application/json
Authorization: Bearer <当前有效令牌>
Z-TOKEN: <当前有效 Z-TOKEN>
X-CONSOLE-VERSION: 5.8.0.0914.1137
sign: <按本次参数和时间戳计算>
signTimeStamp: <当前毫秒时间戳>
```

前端在凭证存在时加入 Authorization 和 Z-TOKEN，并设置版本号。Cookie 在同源浏览器请求中自然携带；哪些 Cookie 是服务端必需项尚未验证。不要将示例中的 Bearer 与 Cookie 中另一个授权值互换。Origin、Referer 可按示例保留；浏览器提示类请求头并非业务参数，是否严格校验尚未实测。

普通请求默认超时 60 秒，上传 30 秒；导入确认与会员导出封装为 180 秒。UPLOAD 封装没有主动设置 sign/signTimeStamp，仍使用通用鉴权拦截器。

对象参数若缺少 shId，前端会从当前会话补入；某些分会会话还会补入 branchId。对象值为数字 -1 时，封装删除相应 shId/branchId。**传入 JSON 字符串不会经过对象字段补全**，因此复用时建议显式提供最终作用域参数，再签名。

响应约定来自前端读取逻辑，非抓包样本：

```json
{"errno":0,"errmsg":"<服务端消息>","data":"<按接口变化>"}
```

`errno=0` 表示成功；401、556 在前端触发登录过期处理；496 提示刷新版本。HTTP 200 不代表业务成功。ID 建议保留服务端原始字符串，避免大整数精度损失；memberId、userId、jobId 不能混用。

## 3. 签名规则

1. 字符串参数先 JSON.parse；合并为参数对象，按顶层键名排序。
2. 忽略 null、undefined、NaN、空字符串、纯空白，以及字符串化后为空的值。因此空数组 `[]` 也被忽略；0 和 false 保留。
3. 每项生成 `key=value`；对象与非空数组的 value 使用 JSON.stringify，内部不递归排序。
4. 用 `&` 拼接，对前端 emojiEncode 正则覆盖的字符执行 encodeURIComponent。
5. 拼接毫秒时间戳和当前前端配置中的 request_sign_secretkey，计算 UTF-8 MD5，小写十六进制。

```text
sign = MD5(emojiEncode(sortedParameterPairs) + signTimeStamp + request_sign_secretkey)
```

签名输入不是整个 JSON 原文，也不是 URL 编码后的 FORM body。当前版本配置常量为 `KKFSn7jU`，来自公开前端资源；它不代替登录鉴权，版本变化后应重新核对。

示例参数的签名前缀为：

```text
memberType=2&page=1&shId=216&size=100
```

同目录 `sign.cjs` 实现了该版本规则并保留源文件中的 emoji 正则。可运行 `node sign.cjs --self-test` 验证用户示例；`node sign.cjs payload.json` 为本次参数生成头字段。修改任何业务参数后必须重新计算。

## 4. 列表查询与筛选

`POST /user/memberList`，JSON；页面方法 `getRequestMemberListParams → requestList`。

```json
{"shId":"216","page":1,"size":100,"keyword":"","memberType":2,"searchCondition":[]}
```

| 字段 | 前端含义及约束 |
|---|---|
| shId | 当前协会 ID；216 来自用户示例 |
| page | 从 1 开始；页面将大于 3000 的页码截到 3000，这不是已验证的后端上限 |
| size | 页面初始值 20；示例为 100；后端最大值未知 |
| keyword | 综合搜索文本，默认空字符串 |
| memberType | 0 全部、1 个人会员、2 单位会员；固定会员类型的协会可能限制此值 |
| branchId | 不指定表示由页面/会话上下文决定；页面“全部”为空并省略，0 表示本会，其他值为选定分支机构 |
| sortField / sortType | 页面可排序字段 memberNo、joinTime、expireTime；方向 asc / desc |
| jobId | 当前等级 ID，页面在有值时转换为数字 |
| adminId | 管理员筛选；界面“未分配”的 -1 转为请求中的 0 |
| searchCondition | 自定义字段筛选数组，见下文 |

返回值读取：`data.list` 为会员数组，`data.count` 为总条数。页面使用的行字段包含 memberId、memberType、userId、username/memberName、branchId、jobName、sortOrder、isAdmin；完整行结构和自定义字段取决于实际配置。后续实测确认 keyword 能匹配手机号，且同一手机号可能对应多个 memberId。响应 mobile 可能脱敏，fieldAnswers 中可能包含对应完整字段值；执行变更前应结合姓名、单位和精确字段确认唯一记录。

分页、搜索、会员类型切换、列表列排序均复用该接口。只改变 sortField/sortType 是查询排序，不会重写会员排序号。

高级筛选元数据：`POST /listColumnConfig/searchAbleFields`，JSON，参数 `{shId,listType:2,subType:memberType,fieldIds:[当前表格字段ID]}`。返回字段描述含 fieldId、fieldProperty、biz、paramType 等。

- biz 为真：直接以 fieldProperty 为键加入列表请求顶层。日期值为 `{startTime,endTime}`。
- 自定义字段：追加到 searchCondition。字段 ID 和选项 ID 必须来自当前协会的元数据，不可用显示名称代替。

| 自定义筛选类型 | searchCondition 单项结构 |
|---|---|
| 文本、数字 | `{fieldId,keyword}` |
| 单选 | `{fieldId,optionId}` |
| 多选、标签 | `{fieldId,optionId:"选项ID1,选项ID2"}` |
| 日期区间 | `{fieldId,startTime,endTime}` |
| 地区 | `{fieldId,keyword:"最后一级地区码"}` |
| 类目 | `{fieldId,categorySnOptions}`，实际值结构沿用元数据组件 |

## 5. 相关查询接口

| 页面用途 | 编码 | 路径 | 页面参数 |
|---|---|---|---|
| 等级/任职选项 | GET | /job/listV2 | shId, branchId；快速任职还传 type:2, jobLevel:0, branchType，branchId:-1 在对象封装中删除 |
| 管理员候选 | GET | /chamber_admin/adminList | shId；前端过滤 isAdmin<3 |
| 管理员身份详情 | GET | /chamber_admin/getAdminByUserId | shId, userId |
| 可用角色 | GET | /adminRole/listAdminRoles | shId, adminLevel |
| 籍贯候选 | GET | /user/nativeList | shId, branchId |
| 政治面貌候选 | GET | /user/getPoliticGroup | shId；前端对 data 做 JSON.parse |
| 标签分组 | GET | /tag/groupList | shId, page:1, size:0 |
| 跟进类型 | GET | /memberFollow/type/list | shId, page:1, size:1000, isOpen:true |
| 导出字段 | GET | /user/memberFields | shId, memberType |
| 当前默认会员证书 | GET | /cert/getDefaultCert | shId |
| 批量会员标签 | GET | /tag/batchGetSubjectTags | shId, subjectType:1, subjectIds:逗号串 |
| 会费套餐 | GET | /memberShip/paymentOptions | shId, memberId |

## 6. 单条与批量变更

下表均为写操作；单条退会已有一次授权实测，其余未实测执行。除特别标注外均传 shId。逗号串例如 `"ID1,ID2"`，数组例如 `["ID1","ID2"]`。

| 操作 | 编码 | 路径 | 参数/行为 |
|---|---|---|---|
| 修改会员排序号 | FORM | /user/move | memberId, sortOrder；页面仅在选中等级时编辑 |
| 整理等级内排序号 | FORM | /user/reSort | jobId, branchId |
| 按姓氏重排排序号 | FORM | /user/sortByName | jobId, branchId |
| 删除会员 | FORM | /user/deleteMember | memberId |
| 单条退会 | FORM | /user/depart | memberId, departTime, note, attachment, jobName；退会日期必填，格式 yyyy-MM-dd |
| 批量退会 | JSON | /user/batchDepart | **顶层数组** `[{memberId,shId},...]`；该页面不传退会日期和备注 |
| 批量会籍到期时间 | FORM | /user/updateExpireTime | memberIds:逗号串, expireTime |
| 批量已缴费至 | FORM | /user/batchUpdatePayedTo | memberIds:逗号串, payedTo；页面要求非空 |
| 批量分配管理员 | FORM | /user/allocateAdmin | adminId, memberIds:逗号串；shId 由封装补入，-1 管理员选项转为 0 |
| 批量生成会员编号 | FORM | /memberNo/batchGenMemberNo | memberIds:逗号串 |
| 批量转会 | FORM | /user/batchTransferMember | memberIds:逗号串, branchId:目标机构, jobIds:逗号串, transferType:1；页面要求机构及等级 |
| 批量添加标签 | JSON | /tag/batchAddSubjectTags | subjectType:1, subjectIds:数组, tagId |
| 批量移除标签 | JSON | /tag/batchDeleteSubjectTags | subjectType:1, subjectIds:数组, tagId |
| 批量生成会员区域 | FORM | /user/batchGenerateMemberRegion | 仅 shId；页面没有传选中会员，作用范围应按协会级理解 |
| 批量生成会员证书 | FORM | /cert/batchCreateMemberCert | 仅 shId；前置查询默认模板，页面没有传选中会员 |
| 快速添加任职 | FORM | /memberOffer/quickAddOffer | memberId, branchId, jobId；页面仅允许 memberType=1 |

标签弹窗中点击标签会立即调用添加/移除接口，并非关闭弹窗后统一提交。

### 6.1 添加跟进

`POST /memberFollow/createByMember`，JSON：

```text
{shId, memberIds:[会员ID], publishTime, typeId, adminName, adminId,
 formId?, answers?:{shId:数字,subjectId:0,subjectType:8,answers:[表单答案]}}
```

formId 与 answers 只在对应跟进类型存在表单时加入；答案结构来自动态表单组件，不可凭空构造。

### 6.2 设置/取消管理员

`POST /chamber_admin/updateAdmin`，JSON。

设置参数：`{id,shId,userId,receiveSms,adminBranch,branchIds,isAdmin,adminRoleIds,identityList}`。id 与 userId 均来自会员行 userId。identityList 按所选机构和角色构造，核心项 `{branchId,adminRoleIds}`；角色可用性受当前管理员等级及原有身份约束，不能只沿用别的协会的角色 ID。

receiveSms 是三个开关的位组合：`开关1 + 2*开关2 + 4*开关3`。取消管理员参数为 `{id,shId,userId,isAdmin:0}`。

### 6.3 补录缴费记录

先查询 `/memberShip/paymentOptions` 获取可选套餐，再 `POST /memberShip/add`，FORM：

```text
{shId,memberId,memberFeePricingVersion:2,memberFeeOptionKey,
 createTime,payment,startTime,endTime,payType,note,userId}
```

createTime 为 yyyy-MM-dd HH:mm:ss；起止日期为 yyyy-MM-dd。memberFeeOptionKey 来自所选套餐，userId 是支付人。终身套餐的 endTime 为 9999-12-30。页面校验金额为 0～99999999.99、最多两位小数；普通套餐起止日期须匹配套餐年限。

payType：1 小程序支付、5 微信支付、2 支付宝支付、3 对公转账、6 无需支付、4 其他。此接口补录业务记录，本文未调用。

## 7. 导入与导出

### 7.1 会员 Excel 导入

1. `GET /import_exl/getMemberImportExcel`：`{shId,memberType}`；前端将 data 作为模板下载地址。
2. `POST /import_exl/import_preview`，UPLOAD：字段 `shId,file,branchId,memberType`。branchId 默认 0，memberType 默认 1。
3. 预检响应 data：saveFilePath、nullRowsList、columnNameList、rowIsIncorrectList、otherJobNameList、mergedRows、noJobRows、allRowCount。页面检查上述错误列表；应先处理异常再确认导入。
4. `POST /import_exl/import`，FORM：`{shId,filePath:预检的saveFilePath,branchId}`。注意确认步骤使用 filePath，不再传二进制文件；此页面确认参数没有 memberType。

### 7.2 会员资料导出

`POST /user/getUserListForExport`，JSON。复制当前列表筛选参数，再加入：

```text
{exportType:"default"或"fileExcel",fieldIds:[选中字段ID],
 exportTitle:"自定义导出标题",page:1,size:10000000,
 selectedMemberIds?:[选中会员ID]}
```

default 为不带附件，fileExcel 为带附件导出选项。选择记录时才加入 selectedMemberIds。字段来自 `/user/memberFields`，不能用列名代替字段 ID。该请求创建导出任务；成功后页面跳转 `/dashboard/exportTaskList`，不能把 data 一律当作直接下载链接。size=10000000 是前端构造值，非已确认的服务端上限。

### 7.3 会员动态导出

选中会员：`GET /user/exportAttends`，参数 `{shId,memberIds:逗号串,startTime,endTime}`；成功后 data 作为下载地址。

按筛选跨页导出：`POST /user/exportAttendsBySearch`，JSON，当前列表筛选参数加 `{exportTitle,attendStartTime,attendEndTime}`；成功后前往导出任务页。

页面两种方式都要求开始及结束日期，间隔不超过一年；开始补 `00:00:00`，结束补 `23:59:59`。两种方式的时间字段名不同。

## 8. 新增与详情入口

列表“新增”跳转 `/user/MemberAdd?memberType=1或2`，必要时携带 branchId；查看/编辑跳转 `/user/memberView?id=<memberId>`，不是直接在列表上提交通用 update 接口。

新增组件最终调用 `POST /user/createMember`，JSON：

```text
{shId,
 user:{formAnswers:[个人或代表人表单答案],...字段值,isLunarCalendar},
 member:{formAnswers:[基本表单答案],...字段值,memberType,showType},
 contactUserList:[{formAnswers:[联络人答案],...字段值,contactTagId}],
 company?:{formAnswers:[单位表单答案],...字段值}}
```

company 只在单位会员时加入。表单页 flag：24 基本、25 单位、26 个人/代表人、27 联络人。必填字段由协会表单配置决定。该结构是调用契约摘要，不是可直接提交的完整示例。API 模块还定义 `/user/memberDetail`（GET），但详情页各模块的完整参数与编辑链路未在本文验证。

## 9. 可复用 cURL

先把第 4 节 JSON 保存为 payload.json，并设置当前有效的环境变量，再生成本次签名。以下使用 Bash 语法；PowerShell 应调用 curl.exe 并使用 PowerShell 的环境变量语法，不能直接照抄反斜杠续行。

```bash
# node sign.cjs payload.json 输出 sign 与 signTimeStamp，填入对应变量
curl --request POST 'https://www.shanghuiyi.com/admin/user/memberList' \
  --header 'Accept: application/json' \
  --header 'Content-Type: application/json' \
  --header "Authorization: Bearer ${SHY_AUTH_TOKEN}" \
  --header "Z-TOKEN: ${SHY_Z_TOKEN}" \
  --header 'X-CONSOLE-VERSION: 5.8.0.0914.1137' \
  --header "sign: ${SHY_SIGN}" \
  --header "signTimeStamp: ${SHY_SIGN_TIMESTAMP}" \
  --header 'Origin: https://www.shanghuiyi.com' \
  --header 'Referer: https://www.shanghuiyi.com/console/' \
  --data-binary @payload.json
```

如当前环境确实依赖 Cookie，再加入 `--cookie "${SHY_COOKIE}"`。这份精简请求的服务端兼容性尚未实测。

复用其他接口时按表中编码切换：GET 使用查询参数，FORM 用 `--data-urlencode '字段=值'`，JSON 使用文件，UPLOAD 使用 `--form 'file=@文件路径'`。签名始终基于最终业务参数；不要对上传文件套用普通 JSON 签名。

## 10. 后续验证清单

- 使用当前有效会话先验证一页列表，记录 HTTP 状态、errno、响应字段，不批量保存会员个人信息。
- 用同一会员类型取得筛选与导出字段元数据，再验证单个筛选条件。
- 后端页大小限制、完整错误码、字段必填性、Cookie 必要性均需实际响应确认。
- 写操作只在明确目标记录及参数后验证；导出和导入有任务/文件副作用，不应作为接口连通性测试。
- 更新前端版本时重新核对资源哈希、签名配置和参数结构。本文是该版本的逆向调用文档，不是官方稳定 API 承诺。

## 11. 任职列表：范围与关键差异

页面：https://www.shanghuiyi.com/console/#/commfunc/memberOfferList

补充日期：2026-09-20；重新读取线上入口，仍指向版本 `5.8.0.0914.1137` 的同一入口资源。以下沿用第 2、3 节的 Base URL、鉴权、签名及编码约定。本次未请求任职业务数据、未执行离任或其他写操作。

证据模块：`7014` 任职列表、`35b8` 任职 API、`b933` 添加任职、`a32e` 任职详情、`5278` 共用导出、`6929` 共用机构/职务变更。对应摘录保存在本目录 offer-module.txt 与 component-*.txt。

| 标识 | 在该页面中的具体用途 |
|---|---|
| 行 id | 任职列表 row-key；编辑详情路由；单条离任的 offerId；批量离任 offerIds 中的项 |
| 行 offerId | 列表“删除”实际取此字段，而不是行 id |
| 行 memberId | 关联会籍 ID；“会籍”跳转使用此字段；共用导出组件的选中 ID 也来自此字段 |
| userId | 任职人员 ID；更换任职人员时与 newUserId 比较 |

**不要假定 id、offerId、memberId 相等。** 离任使用 `/memberOffer/offerDepart`，会员退会使用 `/user/depart`，操作对象不同。对任职进行变更前，要核对人员、任职机构、职务及来源会籍；一个人可能有多条任职。

`35b8` 的部分函数调用 `resFn`，会在 errno=0 时返回 data，非零则拒绝 Promise。直接调用 HTTP 时仍先检查外层 errno；不要把组件里看到的 `t.list` 当作 HTTP 顶层字段。

## 12. 任职查询、筛选与详情

### 12.1 列表

`POST /memberOffer/offerList`，JSON。页面方法 `getRequestMemberListParams → requestList`。

```json
{
  "shId": "225",
  "page": 1,
  "size": 20,
  "keyword": "",
  "memberType": 0,
  "offerStatus": ""
}
```

225 仅为此前用户提供的协会示例，复用时替换为当前协会。页面 searchCondition 未产生值时 JSON 序列化会省略该字段，不必强行添加空数组。

| 参数 | 前端语义 |
|---|---|
| keyword | 搜索框明确提示“姓名、手机号、单位名称”；输入会 trim，界面 maxlength=20；后端匹配策略未实测 |
| page / size | 从 1 开始，size 默认 20；页面将超过 3000 的页码截到 3000 |
| memberType | 保留参数；data 初值为 1，初始化无缓存时重置为 0；当前任职来源下拉主要使用 offerSource，不能用 memberType 替代它 |
| offerStatus | 空字符串不选；1 正常、0 离任。0 必须保留，签名也会保留 0 |
| jobId | 任职职务；有值时转为数字；列表下拉实际取职务项 jobId |
| offerSource | 不选时省略；选项来自会员类型配置，1 个人会员、2 单位会员、-1 非会员 |
| expired | 不选时省略；1 已过期、2 已欠费 |
| orgId | 选择 org_ 前缀机构时传入，对应前端 orgType=chamber |
| branchId | 选择 branch_ 前缀分支时传入；受分会会话限制时页面可能强制使用当前分会 |
| sortField / sortType | 有排序时传入；方向 asc/desc，页面标记 memberNo、joinTime、expireTime 可自定义排序 |

orgSelectValue、orgType 是界面状态，不直接作为列表请求字段。页面按机构类型选择 orgId 或 branchId；最终还需考虑第 2 节中的会话自动补参。机构切换会清空 jobId 并重新加载职务选项。

前端仍保留 moreSearchParams 合并逻辑，但本版本渲染的是职务、任职类型、会籍状态、任职状态四个筛选项，未渲染 MoreSearch 组件。不要据此宣称任职页已有与会员页完全相同的自定义筛选 UI 或已验证相同的后端筛选契约。

前端期望的 HTTP 响应结构（静态推导）：

```json
{"errno":0,"errmsg":"成功","data":{"list":[],"total":0}}
```

注意任职总数为 **data.total**，会员列表总数为 data.count。任职行使用 id、offerId、memberId、userId、offerStatus、offerSource、memberLevelName、branchId、expireTime、departReason/departreason、departAttachment/departattachment 及动态字段。

### 12.2 职务选项与列配置

`GET /job/listV2`：`{shId,branchId,type:2}`。响应 data.list，页面过滤 jobLevel 为真值的项目；任职筛选下拉取 jobId。

列设置使用共用组件 CustomTableColumn，`listType=14`、`subType=memberType`，不同于会员列表 listType=2。列配置组件内部的完整保存接口未在本次补充中展开。

### 12.3 任职详情

`GET /memberOffer/offerDetail`：`{shId,offerId:<列表行id>}`。

编辑跳转 `/user/memberOfferView?id=<行id>`，组件以此值查询详情。详情 data 读取 offerSource、memberType、companyId、userId、branchId、showType、mcId、fee、certId、memberId、indentityList（源代码即此拼写）、isLunarCalendar、contactTagMap、formPages。

“会籍”跳转 `/user/memberView?id=<行memberId>`，不是查询另一条任职。行 memberId 为 -1 或没有关联会籍时，页面不展示相应入口。

## 13. 任职离任与删除

### 13.1 单条离任

`POST /memberOffer/offerDepart`，FORM：

```text
shId=225
offerId=<目标列表行的id>
departTime=2026-09-20
note=<离任原因，可为空>
attachment=<已上传附件URL，可为空>
```

页面要求 departTime 非空，格式 yyyy-MM-dd；原因输入最大 500 字符。页面初始离任日期为空，不会自动填今天。首次离任与修改离任信息共用该接口。

### 13.2 批量离任

`POST /memberOffer/batchOfferDepart`，JSON：

```json
{
  "shId": "225",
  "offerIds": ["<任职行id1>", "<任职行id2>"],
  "departTime": "2026-09-20",
  "note": "",
  "attachment": ""
}
```

offerIds 是数组，不能替换为 memberIds 或逗号串。页面禁止勾选 offerStatus=0 的已离任记录，并在提交前再次检查；这与会员批量退会的“顶层数组”结构也不同。

### 13.3 查看和修改离任信息

列表点击“离任详情”不额外请求接口，直接读取行数据：

- 时间由 expireTime 截取日期；9999 开头显示为空。
- 原因取 departReason，兼容 departreason。
- 附件取 departAttachment，兼容 departattachment。

保存时再次调用 `/memberOffer/offerDepart`，参数仍为 `{shId,offerId,departTime,note,attachment}`。不要把显示字段名 departReason/departAttachment 原样作为保存参数名。

附件通过公共上传封装调用 `{filePath:文件,typeName:"member",type:"offerDepart"}`，上传结果 URL 再写入 attachment。这里的“删除附件”先清空表单字段，保存时才提交；不能据此推断会删除云存储文件。公共云存储鉴权、上传流程未在本次展开。

### 13.4 删除任职

`POST /memberOffer/deleteOffer`，FORM：`{shId,offerId:<列表行offerId>}`。前端对删除入口使用权限标记 3，服务端权限约束尚未实测。

删除代码取 row.offerId，离任代码取 row.id；这是已观察到的差异，不应在通用封装中自动统一。目标字段缺失时先查详情确认，不自动用 memberId 兜底。删除与离任的后端关联影响尚未实测。

## 14. 添加与修改任职

### 14.1 添加任职

“添加任职”跳转 `/user/memberOfferAdd?memberType=1&branchId=<所选分支或0>`。

`POST /memberOffer/addOffer`，JSON，来自 b933 的 save：

```text
{
  shId,
  user: {formAnswers:[个人表单答案], ...个人字段值, isLunarCalendar:0或1},
  member: {formAnswers:[任职基本表单答案], ...基本字段值, memberType:1},
  linkId: <所选会籍memberId，未选则为数字-1>
}
```

前端要求 user.mobile 非空。表单由当前配置 offerForm 生成，flag=24 对应基本信息，flag=26 对应个人信息；branchId、jobId 等值需根据实际表单字段和答案构造，不能把此摘要直接当作完整可提交 JSON。成功后的 data 被页面作为新 offerId 使用。

快速给已有个人会员添加任职还可参考第 6 节 `/memberOffer/quickAddOffer`：FORM `{shId,memberId,branchId,jobId}`。它是会员列表里的快捷入口，任职列表“添加任职”使用的是上述 addOffer。

### 14.2 修改关联会籍

`POST /memberOffer/updateOfferLink`，FORM：`{offerId,memberId}`。页面未显式传 shId，由公共封装补入；接口化时显式提供正确 shId 再签名。

offerId 为当前任职详情 ID，memberId 为选择的新会籍 ID。页面进入会籍选择弹窗再保存；未确认服务端是否支持通过空值解除关联，不应推断空值语义。

### 14.3 更换任职人员

`POST /memberOffer/changeOfferUser`，FORM：`{shId,offerId,newUserId}`。

详情页仅在 offerSource 文本等于“单位会员”时显示该按钮。候选选择“用户”，取 userId 作为 newUserId，不能用 memberId。页面拒绝选择当前同一用户；界面说明此操作只替换任职人员，任职职务、分支、时间等信息保持不变，后端效果尚未实测。

### 14.4 修改任职机构/职务

共用转会组件 hasOffer=true，调用 `POST /user/batchTransferMember`，FORM：

```text
{shId,offerIds:"任职ID1,任职ID2",branchId:目标分支,
 jobIds:"职务ID1,职务ID2",transferType:2}
```

任职详情页实际传一个 offerId；组件允许数组转逗号串。与会员转会 transferType=1、memberIds 不同。页面要求目标机构及至少一个职务。

### 14.5 其他详情编辑

阴历生日开关：`POST /user/updateDelegateBirthdayLunar`，FORM `{userId,isLunarCalendar}`，shId 由封装补入。

普通字段由共用 multForm 内联编辑组件处理，recordId 依 flag 分别为：24→offerId、25→companyId、26→userId。本次未展开所有字段组件的动态更新路径和答案结构，不存在已确认可供所有字段通用的 `/memberOffer/updateOffer` 接口。

## 15. 任职导入、导出与证书

### 15.1 导入

| 步骤 | 编码 | 路径 | 参数和返回处理 |
|---|---|---|---|
| 下载模板 | GET | /import_exl/getMemberImportExcel | shId, memberType:4；data 是下载 URL |
| 预检 | UPLOAD | /import_exl/offerPreview | shId, file, branchId（默认0）, linkType（默认1） |
| 确认导入 | FORM | /import_exl/offerImport | shId, filePath:预检data.saveFilePath, branchId, linkType |

linkType=1 为个人会员来源、2 为单位会员来源；与模板使用的 memberType=4 是不同参数。界面接受 .xls/.xlsx；任职机构必填，个人来源须有手机号，单位来源须有单位名称。预检成功读取 data.allRowCount，确认后再调用 offerImport。不要套用会员导入中省略 linkType/memberType 的确认参数。

### 15.2 列表批量导出

`POST /memberOffer/getUserListForExport`，JSON。共用导出组件复制当前任职列表查询条件，并加入：

```text
{exportType:"default"或"fileExcel",fieldIds:[所选字段ID],
 exportTitle:"任职导出 ...",page:1,size:10000000,
 selectedMemberIds?:[所选行memberId]}
```

default 不带附件，fileExcel 为带附件选项。导出字段来自当前 offerForm 的基本字段和个人字段。成功后前往 `/dashboard/exportTaskList`，这是导出任务请求，不是直接的文件下载。

**待验证差异：** 当前任职列表 selectedIds 取 row.memberId，共用组件将其放入 selectedMemberIds，而不是 offerIds。本文忠实记录前端传法；后端按会籍还是任职筛选、同一会籍多任职是否扩大导出范围尚未实测。需要精确导出选定任职时，不能自行改参数名并假定有效。

### 15.3 单条信息导出

详情页“信息导出”：`GET /memberOffer/exportOfferInfo`，`{shId,offerId}`。前端检查 errno=0 后把 data 当作文件地址导航下载。GET 也可能生成文件，不能视为毫无副作用的连通性测试。

### 15.4 批量生成任职证书

1. `GET /cert/getDefaultCert`：`{shId}`，检查 data.defaultOfferCert。
2. 有默认任职模板后，`POST /cert/batchCreateMemberCert`，FORM `{shId,isOffer:1}`。

该页面没有传所选 offerIds 或当前筛选条件，不能当作“只给选中任职生成证书”。具体生成范围需服务端验证。任职详情中的证书卡片使用共用 member-cert，完整证书子操作未在本次展开。

## 16. 任职接口调用模板

### 16.1 手机号查询模板

同目录 offer-list.payload.json 提供一页查询参数。把 keyword 改为目标手机号，然后生成新签名；依据姓名、机构、职务、任职来源核对返回行。

```powershell
node D:/Anything/outputs/memberlist-api/sign.cjs D:/Anything/outputs/memberlist-api/offer-list.payload.json
```

沿用第 9 节列表 cURL，URL 替换为 `/admin/memberOffer/offerList`，JSON 文件换成 offer-list.payload.json。会员列表的旧 sign 不能用于此请求的新参数。

### 16.2 单条离任模板（PowerShell）

先将以下参数中的占位符替换成核对后的真实值，并用完全相同的 JSON 参数对象运行 sign.cjs。离任日期由调用者选择，不能自动沿用文档示例日期。

```powershell
curl.exe 'https://www.shanghuiyi.com/admin/memberOffer/offerDepart' `
  -H 'Accept: application/json' `
  -H 'Content-Type: application/x-www-form-urlencoded' `
  -H "Authorization: Bearer $env:SHY_AUTH_TOKEN" `
  -H "Z-TOKEN: $env:SHY_Z_TOKEN" `
  -H 'X-CONSOLE-VERSION: 5.8.0.0914.1137' `
  -H "sign: $env:SHY_SIGN" `
  -H "signTimeStamp: $env:SHY_SIGN_TIMESTAMP" `
  --data-urlencode 'shId=<当前协会ID>' `
  --data-urlencode 'offerId=<目标任职行id>' `
  --data-urlencode 'departTime=<yyyy-MM-dd>' `
  --data-urlencode 'note=' `
  --data-urlencode 'attachment='
```

如会话需要 Cookie，再按第 9 节加入。离任成功后应重新查询列表或详情核对目标的状态和离任信息。离任记录可能仍留在列表中，以 offerStatus=0 展示，不能把“必须从列表消失”作为任职离任成功条件。

## 17. 本次补充的验证边界

已逐条核对上述路径的 HTTP 封装和主要页面参数；任职部分没有使用用户凭证调用服务器。尚待验证：任职实际响应字段、id/offerId 关系、选中导出作用域、服务器权限/必填约束、内联字段更新完整契约、附件上传全链路及证书卡片子操作。

API 模块还存在申请审核、候选人等 `/memberOffer/candidate/*` 接口；未证明它们属于本页直接操作链路，因此本次不作为“任职列表已探测完成的操作”列出。

## 18. 新闻动态：批量删除文章

页面：https://www.shanghuiyi.com/console/#/commfunc/NewsEvents

补充日期：2026-09-20；基于本文版本前端资源静态分析。本次仅整理查询文章 ID 与批量删除的调用链，未执行文章删除，也未验证服务端删除效果。

证据：页面模块 `73de`（本目录 news-module.txt），API 模块 `3e85`（news-api-module.txt）；公共请求封装仍为 be3b。调用链为：

```text
勾选文章 → handleSelectionChange → multipleSelection
→ changeBatchOperation(4)
→ batchArticle("batchDeleteArticle")
→ 3e85 导出 j → JSON POST /infoApp/article/batchDelete
```

### 18.1 先查询并获取文章 ID

`POST /infoApp/article/list`，JSON，完整 URL：

```text
https://www.shanghuiyi.com/admin/infoApp/article/list
```

页面构造参数 `{shId,page,size,publishStatus,branchId,tagId,...moreSearchParams}`。其中 size 来自页面 limit，初始为 10。搜索框提示“搜索标题或内容”，非空时传 keyword；选择栏目时传最后一级 categorySn，0 表示未分类；categorySnOptions 是界面数组，在调用前被删除。

查询示例（当前协会及搜索词需替换）：

```json
{
  "shId": "225",
  "page": 1,
  "size": 10,
  "publishStatus": "",
  "tagId": "",
  "keyword": "<目标文章标题或内容关键词>"
}
```

branchId 来自当前所选分会或分会会话，按实际作用域显式补入；不要为了扩大查询而任意删去分会限制。未选栏目时省略 categorySn；关键词为空时页面省略 keyword。

成功响应由页面读取 `data.list`、`data.count`、`data.uplineCount`。**目标文章 ID 取每条记录的 id**，不是列表序号 index、categorySn、会员 ID 或任职 ID。执行删除前核对目标的 id、title、所属栏目、是否引用及当前协会；标题/内容关键词匹配并不保证唯一。

### 18.2 批量删除接口

| 项目 | 值 |
|---|---|
| HTTP | POST |
| 完整 URL | https://www.shanghuiyi.com/admin/infoApp/article/batchDelete |
| Content-Type | application/json |
| 参数 | shId、articleIds |
| articleIds | 选中行 id 组成的 JSON 数组，**不是逗号分隔字符串** |
| 签名/鉴权 | 沿用第 2、3 节；按本次最终参数重新计算 |

```json
{
  "shId": "225",
  "articleIds": ["<文章ID1>", "<文章ID2>"]
}
```

页面实际使用 `multipleSelection.map(row => row.id)`，不是将所有符合搜索条件的文章自动删除。空选择会被页面拦截，提示“请先选择文章”；本次未发现该方法设置批量数量上限，服务端上限未知。

批量删除构造中没有显式加入 keyword、categorySn、isReference 或 online；对象参数仍可能受公共封装的会话 branchId 补全影响。不要复制批量上线参数 online，也不要把更改栏目操作的 articleIds 逗号串传法用于删除。

### 18.3 响应与结果核验

前端以数值 `errno === 0` 判定成功；非零展示 errmsg，HTTP 200 本身不足以判定成功。页面没有读取逐条删除结果，而是在成功后调整当前页并重新查询列表。响应示意，不是本次抓包样本：

```json
{"errno":0,"errmsg":"<服务端消息>"}
```

接口化执行后，应以同一协会和正确栏目/分会范围重新查询目标 ID。若只查看第一页或搜索结果总数，不能证明所有指定文章都已删除。网络超时或连接断开时，应先查询目标状态，不自动重复发送删除请求。

### 18.4 与“删除引用”的差异

单条删除代码为 `POST /infoApp/article/{行id}/delete`，FORM，参数 `{shId,isReference,categorySn}`。当行 isReference=1 时，按钮文案为“删除引用”。

批量删除只显式传 shId 和 articleIds，没有逐条 isReference/categorySn。**因此不能仅凭前端代码保证对引用文章执行批量删除等同于“只删除引用”。** 引用文章的源内容影响、软删除/物理删除、回收站和可恢复性均未实测。涉及引用文章时需先确认目标操作语义。

### 18.5 可复用模板（PowerShell）

将第 18.2 节的实际参数保存为 news-batch-delete.json。articleIds 必须来自已经核对的目标列表，不要直接使用占位符提交。生成本次签名：

```powershell
$sig = node D:/Anything/outputs/memberlist-api/sign.cjs ./news-batch-delete.json | ConvertFrom-Json
```

设置当前有效的 SHY_AUTH_TOKEN 和 SHY_Z_TOKEN 环境变量后，执行：

```powershell
curl.exe 'https://www.shanghuiyi.com/admin/infoApp/article/batchDelete' `
  -H 'Accept: application/json' `
  -H 'Content-Type: application/json' `
  -H "Authorization: Bearer $env:SHY_AUTH_TOKEN" `
  -H "Z-TOKEN: $env:SHY_Z_TOKEN" `
  -H 'X-CONSOLE-VERSION: 5.8.0.0914.1137' `
  -H "sign: $($sig.sign)" `
  -H "signTimeStamp: $($sig.signTimeStamp)" `
  -H 'Origin: https://www.shanghuiyi.com' `
  -H 'Referer: https://www.shanghuiyi.com/console/' `
  --data-binary '@news-batch-delete.json'
```

如会话依赖 Cookie，再加入 `-b "$env:SHY_COOKIE"`。最终 JSON 参数应与签名参数完全一致；如需显式 branchId，应在文件中加入后重新签名。本文签名脚本只计算签名，不会发送删除请求。

## 19. 服务订单：按订单号检索与查看开票状态

页面：https://www.shanghuiyi.com/console/#/finance/signUpPay

补充日期：2026-09-20；已重新读取线上入口，资源版本仍为 `5.8.0.0914.1137`。依据模块 `4e6c`（service-order-module.txt）、共用操作组件 `f840`（component-f840.txt）、API `3e0f` 和自动开票 API `8948`。本次只分析前端，没有查询实际订单、发送发票通知或执行开票。

### 19.1 按订单号查询

`POST /pay_notify/orderList`，JSON；完整地址为 `https://www.shanghuiyi.com/admin/pay_notify/orderList`。

订单编号输入框位于“筛选”面板，提示“搜索订单编号/订单备注”，实际参数是 **outTradeNo**。keyword 对应另一个“支付人的单位、姓名、手机号”搜索框，不能替代订单号参数。

下面按页面默认状态构造参数，只替换协会 ID 和订单号；请求返回后还应对 outTradeNo 做精确相等核对，因为该输入框同时支持订单备注检索，后端是否精确匹配未知。

```json
{
  "shId": "225",
  "page": 1,
  "size": 10,
  "orderType": null,
  "payStatus": null,
  "invoiceStatus": "",
  "subjectId": null,
  "keyword": null,
  "adminId": null,
  "orderStatus": "",
  "feeId": null,
  "payType": "",
  "outTradeNo": "<目标订单编号>",
  "checkStatus": "",
  "invoiceTo": null,
  "invoiceKeyword": null,
  "startTime": "",
  "endTime": ""
}
```

有分会作用域时补入正确 branchId；页面在 branchId 非空时显式传入，公共封装也可能补入当前分会。不需要的历史日期、类别、事项、发票状态等筛选应清空，以免漏掉订单。page 从 1 开始；日期筛选传 startTime、endTime（yyyy-MM-dd）。

前端读取 HTTP 响应：`errno`、`errmsg`、`data.list`、`data.total`、`data.payCount`、`data.totalFee`、`data.refundFee`。关键行字段：

| 字段 | 含义/用途 |
|---|---|
| outTradeNo | 订单编号，检索与核对用；不是后续 notifyId |
| id | 支付订单记录 ID，开票接口称 notifyId；组件内部称 payNotifyId |
| invoiceId | 已关联发票记录 ID；后续详情 invoiceId、保存 record.id |
| invoiceStatus | 列表的开票状态，见下表 |
| payStatus | 支付状态；操作按钮要求数值 1 |
| totalFee / refundFee | 订单金额及退款金额；弹窗展示的开票金额由两者相减得出 |
| orderType | 业务类别，决定是否走自动开票分支 |
| invoiceHeader | 发票抬头展示值 |
| invoiceDownloadUrl / invoiceId | 页面据此显示开票通知入口等；仅有已开票状态不保证存在电子文件 |
| autoInvoiceReason | 开票失败时显示的原因 |
| specialTicket / multiInvoice | 专票标记、多张发票标记 |

### 19.2 开票状态映射

| invoiceStatus | 页面显示 |
|---|---|
| -1 | 无需开票 |
| 0 | 待开票 |
| 1 | 已开票 |
| 2 | 开票中 |
| -2 | 开票失败，可能带 autoInvoiceReason |
| -3 | 已红冲 |
| -4 | 红冲处理中 |

页面另有金额判断：totalFee=0 时通常显示“无需开票”；但渲染先判断 invoiceStatus=1，因此已开票优先显示。接口化查询建议保留原始状态、金额及错误原因，不只保存一个显示文本。

注意区分列表 `invoiceStatus` 和详情/保存对象的 `status`。返回 errno=0 只说明该次查询或提交成功，不等于发票状态为“已开票”。

## 20. 服务订单：点击“开票”读取详情

### 20.1 按钮显示条件

列表“开票”按钮：`totalFee !== 0 && payStatus === 1 && invoiceStatus !== 1`。点击调用共用组件 getInvoiceDetail，先读取数据、打开弹窗，尚未调用发票保存接口。

已开票订单：开启 autoInvoice 时显示“详情”，以只读模式打开；未开启 autoInvoice 时显示“再次开票”。这些是当前前端展示条件，不能等同于服务端完整开票资格判断。

### 20.2 详情查询分支

| 条件 | 编码 | 路径 | 参数 |
|---|---|---|---|
| 列表行有 invoiceId | GET | /pay_notify/invoice/detail | invoiceId:行invoiceId, notifyId:行id |
| 列表行无 invoiceId | GET | /pay_notify/invoice/getDetailByPayId | notifyId:行id |

两个调用点都未显式传 shId，公共封装会补入当前协会；接口化时应显式加入正确 shId 并重新签名。不能把 outTradeNo 作为 notifyId，也不能凭订单号拼造 invoiceId。

前端要求 errno=0，然后从 data 构造 invoiceObj。重点保留 invoicingTo、invoiceOperator、downloadUrl、payTicket、expressNo、status、specialTicket、invoiceHeaderAnswer、invoiceReceiverAnswer、invoiceItemDetailList 等返回字段。

组件还补入：payNotifyId=订单行id、outTradeNo=订单号、id=订单行invoiceId、orderType=订单类别（缺失时默认3）、noticeReceiver=false、totalFee=订单totalFee-退款refundFee。状态优先取详情 data.status，缺失时回退到行 invoiceStatus。

### 20.3 抬头和接收人动态表单

组件先请求 `GET /chamberConfig/formConfig`，参数 `{shId}`，读取以下配置：

| 情形 | formConfig 字段 | 保存答案 subjectType |
|---|---|---|
| 单位普票 | invoiceCompanyNormalForm | 19 |
| 单位专票 | invoiceCompanySpecialForm | 20 |
| 个人发票 | invoicePersonNormalForm | 21 |
| 发票接收人 | invoiceReceiverForm | 22 |

invoicingTo=2 表示单位，1 表示个人；单位是否专票由 specialTicket 控制。发票抬头答案来自 invoiceHeaderAnswer.answers，接收人答案来自 invoiceReceiverAnswer.answers；界面关联 invoiceHeader、taxNumber、payerIdCard、contactMobile、email 等模型字段。

两套表单均需经过动态字段校验。其完整答案结构及必填字段取决于当前协会配置，本次没有取得实际订单/表单样本，不能把 taxNumber 等字段随意改成保存请求的顶层键，也不能用空答案数组绕过表单。

## 21. 服务订单：“确定已开票”与“保存修改”

### 21.1 确定已开票的真实接口

按钮调用 `invoiceUpdate(1)`，校验抬头及接收人表单后，调用：

```text
POST https://www.shanghuiyi.com/admin/pay_notify/invoice/save
Content-Type: application/json
```

**不是** `/pay_notify/invoice/update`；后者对应普通“保存修改”。请求结构如下，所有占位符和答案必须从目标订单详情及实际表单取得：

```json
{
  "shId": "<当前协会ID>",
  "noticeReceiver": false,
  "notifyId": "<订单行id>",
  "record": {
    "id": "<订单行invoiceId；没有则为空字符串>",
    "invoicingTo": 2,
    "invoiceOperator": "<实际开票操作信息，沿用详情或表单>",
    "downloadUrl": "<电子发票文件URL，可按实际为空>",
    "payTicket": "<支付凭证值，沿用实际数据>",
    "expressNo": "<快递单号，沿用实际数据>",
    "status": 1,
    "shId": "<当前协会ID>",
    "specialTicket": false,
    "invoiceHeaderAnswer": {
      "answers": ["<此处应为经校验的答案对象，而非字符串占位符>"],
      "shId": "<当前协会ID>",
      "subjectId": "<当前协会ID>",
      "subjectType": 19
    },
    "invoiceReceiverAnswer": {
      "answers": ["<此处应为经校验的接收人答案对象>"],
      "shId": "<当前协会ID>",
      "subjectId": "<当前协会ID>",
      "subjectType": 22
    }
  }
}
```

此示例按单位普票构造 subjectType=19；单位专票用20，个人用21。subjectId 在该调用中确实取协会 ID，不是 invoiceId 或 notifyId。顶层 shId 由公共封装补入，record 及两个答案对象内的 shId 由页面显式构造，签名必须包含最终顶层参数。

invoiceOperator 若在原数据中为 undefined，页面 JSON 序列化会省略它；不要凭空填入管理员姓名。record.id 取列表行 invoiceId，无票时为 ""。个人发票前端会将专票选项置 false，且提交时另加顶层 specialTicket=false；复现个人请求时应保留这一实际分支差异。

noticeReceiver 默认 false，用户勾选后才提交 true；它可能关联通知行为，文档化或默认调用不应自动设为 true。downloadUrl、payTicket、expressNo 不提供时页面转成空字符串，因此更新已有记录时应保留原有值，避免意外清空。

成功判断：errno=0 后关闭弹窗并刷新订单列表。应重新按 outTradeNo 查询，精确定位同一订单 id，确认 invoiceStatus=1，必要时再读取最新 invoiceId 的详情。该按钮的代码是保存发票记录并标记已开票；不能把“标记成功”直接当作第三方税务系统已开具电子发票的证据。

### 21.2 “保存修改”的区别

`invoiceUpdate()` 未传状态参数，调用 `POST /pay_notify/invoice/update`，JSON，基本结构同上。status 优先沿用 invoiceObj.status，若其为 null/undefined 则回退到1，不能一概假定“保存修改永远不改变状态”。

自动开票内部的 `invoiceUpdate(undefined,"onlySave")` 也调用 `/pay_notify/invoice/save`，但沿用当前状态，成功时只返回内部布尔结果。因此路径 save 本身不意味着一定提交 status=1，应检查具体请求体。

### 21.3 自动开票配置分支

“确定已开票”按钮显示条件为：非只读，且 `!autoInvoice || orderType 属于 [1,7]`。autoInvoice 从当前配置缓存读取；开启自动开票且类别不属于 [1,7] 时显示自动开票组件，不能直接套用手动标记流程。

自动开票使用 `/eleInvoice/*` 独立链路，包括配置 `/eleInvoice/eleInvoiceInfo`（GET）及提交 `/eleInvoice/submitInvoice`（JSON POST）。提交涉及购买方、销售方、税收分类、设备及发票明细等字段，并先保存表单；本次未展开自动开票完整提交模板，也未验证第三方开具结果。列表 status=2 表示开票中，须等待后续结果，不能立即当作已开票。

## 22. 服务订单操作顺序与调用模板

```text
orderList(outTradeNo)
→ 精确核对订单编号、订单id、付款方、金额
→ 读取 invoiceStatus
→ 有invoiceId：invoice/detail；否则：invoice/getDetailByPayId
→ 读取并校验抬头/接收人表单
→ 用户所需的手动“确定已开票”：invoice/save(record.status=1)
→ 重新orderList及必要的详情查询，验证状态
```

只查询状态时停在第三步即可，不必提交保存。不存在已确认的“仅传订单号就确定已开票”的单条接口。

查询参数示例另存为本目录 service-order-list.payload.json，先替换 shId 和 outTradeNo，再执行（PowerShell）：

```powershell
$bodyPath = 'D:/Anything/outputs/memberlist-api/service-order-list.payload.json'
$sig = node D:/Anything/outputs/memberlist-api/sign.cjs $bodyPath | ConvertFrom-Json
curl.exe 'https://www.shanghuiyi.com/admin/pay_notify/orderList' `
  -H 'Accept: application/json' `
  -H 'Content-Type: application/json' `
  -H "Authorization: Bearer $env:SHY_AUTH_TOKEN" `
  -H "Z-TOKEN: $env:SHY_Z_TOKEN" `
  -H 'X-CONSOLE-VERSION: 5.8.0.0914.1137' `
  -H "sign: $($sig.sign)" `
  -H "signTimeStamp: $($sig.signTimeStamp)" `
  --data-binary "@$bodyPath"
```

详情 GET 请求也需要对最终 query 参数（含 shId、notifyId 及有票时 invoiceId）单独签名。确定已开票时，将经校验的完整参数保存到另一份 JSON 文件，重新计算签名，URL 改为 `/admin/pay_notify/invoice/save`；不能沿用查询签名或只发送 `{notifyId,status:1}`。

如当前会话需要 Origin、Referer 或 Cookie，按第 9 节模板加入。请求只使用当前有效凭证；文档和样例文件均不含用户令牌。

验证边界：以上为该版本前端调用契约，尚未验证实际订单响应、动态表单必填项、后端权限和状态迁移规则。此次没有执行开票、标记已开票、发送通知或第三方自动开票。

## 23. 分支机构：新增接口

页面：https://www.shanghuiyi.com/console/#/set/branchSet

补充日期：2026-09-20；重新读取入口，仍为版本 `5.8.0.0914.1137`。证据为页面模块 `2c37`（branch-module.txt）、API 模块 `7871`（branch-api-module.txt），以及公共 HTTP 封装 be3b。本次没有创建实际分支机构。

### 23.1 新增调用链

```text
新增 → popupDialog_add()
→ addObj 初始只有 shId，用户填写表单
→ submit_add() 校验 branchType、branchName
→ 无 branchId：POST /chamber_branch/add
→ 成功后刷新分支缓存和当前列表
```

| 项目 | 值 |
|---|---|
| 完整地址 | https://www.shanghuiyi.com/admin/chamber_branch/add |
| HTTP | POST |
| 编码 | application/x-www-form-urlencoded（FORM），不是 JSON |
| 鉴权、签名 | 第 2、3 节通用规则；对最终业务参数签名，再进行表单编码 |

新增弹窗并不自动沿用列表当前筛选的运营模式，必须选择 branchType。提交时若对象里有真值 branchId，页面会改调用 `/chamber_branch/update`，因此新增参数不要带已有机构的 branchId，也不要从旧记录整行复制出一个“新增”请求。

### 23.2 表单字段

| 字段 | 前端含义及校验 |
|---|---|
| shId | 当前协会 ID，由打开弹窗时显式加入 |
| branchName | 分支机构名称；submit_add 校验非空，输入框 maxlength=50；输入事件会移除逗号、句号、中英文对应标点、斜杠、反斜杠、百分号、美元符号等字符 |
| branchType | 运营模式，submit_add 校验非空；2 专委会模式、4 服务中心模式、1 分会模式 |
| serviceRegionCode | 仅 branchType=4 时，页面从区域选择器加入此字段；详见下一节 |
| tagId | 可选分类 ID，来源为分支机构分类查询；不是分类名称 |
| createTime | 可选创建时间，格式 yyyy-MM-dd HH:mm:ss；未设置时新建对象没有该字段，后端默认值未实测 |
| branchLogo | 可选 logo 的已上传 URL；不是本地路径或图片二进制内容 |

分会模式 branchType=1 仅在 `$independentBranch` 为真时展示。2、4 为当前新增表单的常规选项；本页过滤 branchType=3，不能从其他接口的枚举推断本页支持以3新增。

名称提交方法只检查真值，未明确 trim 或检查重复。复用客户端可先检查纯空白、长度和已有重名；服务端唯一性、非法字符处理及创建权限尚未实测。

### 23.3 服务中心的区域

branchType=4 时界面显示“选择区域”，带必填标记，但 submit_add 没有单独拦截空区域。接口化时应按界面意图提供有效地区码，不能将缺少前端拦截理解为服务端允许空值。

区域数据来自 `GET /region/regionList`，页面传空对象，由公共封装补入会话参数。data 是地区树，节点使用 regionName、regionCode、childrens；页面展示到省/市/区层级。

选择器配置 `checkStrictly:true, emitPath:false`，没有启用 multiple：**选中后传单个节点的 regionCode，而不是完整路径数组**。虽然状态变量叫 regionCodeArr，且未选择时初始化为 []，提交代码只是原样赋给 serviceRegionCode；有效选择后的值应以节点原始类型为准。

切换运营模式会清空区域选择。不要自行发送 regionCodeArr 这个界面变量名，也不要发地区名称字符串代替地区码。

### 23.4 分类和 logo 的前置步骤

分类：`GET /classification/getList`，参数 `{shId,type:2,size:0,page:1}`。前端取 data.list，选项 id 作为 tagId，tagName 用于显示。

logo：公共上传函数使用 `(文件,"branch","logo")`，上传成功结果赋给 branchLogo；新增接口本身不接收 multipart 文件。没有 logo 时可省略该字段；清除已选 logo 时设为 ""。本次不展开公共云存储上传鉴权全链路。

### 23.5 参数示例

最小专委会示例（225 仅沿用会话中的示例协会，实际调用前替换）：

```json
{
  "shId": "225",
  "branchName": "<新机构名称>",
  "branchType": 2
}
```

JSON 在这里用于描述参数和计算签名，实际 HTTP 请求体仍须编码为表单。服务中心示例参数摘要：

```text
{shId, branchName, branchType:4, serviceRegionCode:<地区树节点regionCode>,
 tagId?:<分类id>, createTime?:"yyyy-MM-dd HH:mm:ss", branchLogo?:<上传URL>}
```

不要将示例中的问号或占位符直接作为字段值提交；未填写的可选项可省略，新建弹窗不会预先填充这些字段。

## 24. 新增分支机构的调用模板与核验

### 24.1 PowerShell 模板

同目录 branch-add.payload.json 提供最小参数模板；先替换协会 ID、名称与模式。脚本读取最终参数计算签名，并把相同参数编码为表单，避免签名和请求体不一致。

```powershell
$bodyPath = 'D:/Anything/outputs/memberlist-api/branch-add.payload.json'
$params = Get-Content -Raw -Encoding UTF8 $bodyPath | ConvertFrom-Json
$sig = node D:/Anything/outputs/memberlist-api/sign.cjs $bodyPath | ConvertFrom-Json
$pairs = foreach ($prop in $params.PSObject.Properties) {
  if ($null -ne $prop.Value) {
    [Uri]::EscapeDataString($prop.Name) + '=' + [Uri]::EscapeDataString([string]$prop.Value)
  }
}
$formBody = $pairs -join '&'
curl.exe 'https://www.shanghuiyi.com/admin/chamber_branch/add' `
  -H 'Accept: application/json' `
  -H 'Content-Type: application/x-www-form-urlencoded' `
  -H "Authorization: Bearer $env:SHY_AUTH_TOKEN" `
  -H "Z-TOKEN: $env:SHY_Z_TOKEN" `
  -H 'X-CONSOLE-VERSION: 5.8.0.0914.1137' `
  -H "sign: $($sig.sign)" `
  -H "signTimeStamp: $($sig.signTimeStamp)" `
  -H 'Origin: https://www.shanghuiyi.com' `
  -H 'Referer: https://www.shanghuiyi.com/console/' `
  --data-raw $formBody
```

该模板适用于上述有效的标量参数，不用于数组或嵌套表单。凭证由当前环境变量提供；如会话需要 Cookie，加入 `-b "$env:SHY_COOKIE"`。有会话自动补入的作用域参数时，应明确最终参数后再签名。

### 24.2 响应与创建后查询

前端只依据 errno=0 显示“操作成功”，并没有读取新建 ID；不能假定新增响应 data 一定直接返回 branchId。成功后前端刷新 BranchList 缓存，并重新调用当前列表。

本页面列表使用：

```text
GET /admin/chamber_branch/listWithOutSettledChamber
参数：{shId,branchType,tagId,branchName,page,size}
```

注意接口拼写是 `listWithOutSettledChamber`，不是另一个通用 `/chamber_branch/list`。page 默认1，size 默认10；响应读取 data.list 和 data.count，并过滤 branchType=3。

创建后按新机构的 branchType、branchName 查询，清空不相关的 tagId 分类筛选，再核对名称、模式、区域/分类等实际字段并取得新记录标识。当前列表模式初始为2；如果新增服务中心4但仍用2查询，新记录可能不显示。

列表 row-key 使用行 id；编辑/新增分流使用 branchId。不要假定两个标识在所有返回结果中完全相同。若存在重名结果，应继续核对字段，不能取第一条作为刚创建的机构。

新增请求发生超时或响应丢失时，应先查询是否已创建，不直接重试造成重复机构。创建后的默认上下线状态、是否允许重名、区域空值处理、创建返回 ID 结构及后端权限均未实测。本次仅补充文档与参数模板，没有创建分支机构。

新增会员统一方法及个人/单位使用示例：见 [新增会员接口说明](新增会员-接口说明.md)。

会员列表快捷任职流程及参数模板：见 [快速添加任职接口说明](快速添加任职-接口说明.md)。

入会申请查询、节点审核及流程结束：见 [入会审核接口说明](入会审核-接口说明.md)，包含参数差异和实测结果。

会员字段查询、引用字段库、创建、配置及删除：见 [会员字段接口说明](会员字段-接口说明.md)。新增时先查可选字段库；没有合适字段时先询问是否创建自定义字段。

超管字段池工具及共享凭证已合并，当前存储和命令以 [超管共享凭证与合并说明](超管共享凭证与合并说明.md) 为准。

问卷列表、题目配置及答卷相关接口：见 [问卷调查接口说明](问卷调查-接口说明.md)。
