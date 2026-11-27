# 协会易超管：官网管理接口探查

## 2026-09-27 补充：实测记录与仓库工具

下文保留原始静态分析证据，其“未实测”描述仅适用于当时探查。已核对会话“登录协会易超管平台”（01a0d8ce-79bc-7c82-b5db-e402ab782aa6）：2026-09-25 使用临时 Node 脚本和本地超管凭证查询官网列表，调用资源上传授权及 COS 上传证书私钥，再直接请求独立 SSL 部署服务。目标为 `siteId=77`、`www.eastib.com`、阿里云；站点对应关系由用户人工核对。

上传均返回 HTTP 200；部署实际返回 HTTP 200、`errno=0`、`errmsg=成功`，不同于下文前端 `errno=1` 判断。随后线上 TLS 验证通过，证书指纹与上传文件一致，有效期至 2026-12-23。不能把该实测扩展为所有配置接口均已验证。

现提供 `website-api.cjs`、`ssl-deploy.cjs`、`website-cli.cjs`，用法见 [官网管理与SSL工具使用说明](官网管理与SSL工具使用说明.md)。不依赖字段专用 `super-api.cjs`；共享同一超管凭证存储。新封装以线上 TLS 指纹为部署完成依据，尚未重新执行生产部署。

更新：2026-09-25；前端构建：`5.8.0.0910.1415`。

## 范围与证据

页面路由：`https://www.shanghuiyi.com/super/#/customer/manWeb`。

本次完成公开前端源码静态分析，未打开官网管理页面、未调用登录态业务接口、未上传证书或执行配置及部署操作。接口参数与响应字段为前端调用契约，不代表服务端实际响应已验证，也不代表最小必需参数集合。

- [官网管理组件](https://static.xiehuiyi.com/super-vue/5.8.0.0910.1415/js/chunk-10d2825d.7059c270.js)：页面模块 `f0e7`、共享 API 模块 `5c50`。
- [主脚本](https://static.xiehuiyi.com/super-vue/5.8.0.0910.1415/js/app.9ea1ca4e.js)：路由；`be3b` 请求封装；`a49b` 环境配置；`3310` 上传流程；`10a6` COS 授权封装。

**页面加载可能触发写操作。** `created → getList` 获取列表后，对每行执行：当 `sslExpireTime` 非空且 `openHttps` 转字符串后等于 `"0"`，调用 `changeOpenHttps(id,1,chamberName,false)`，进而 POST 更新 HTTPS 并再次加载列表。本次因此采用静态分析，未通过打开页面验证列表。此行为来自源码，未现场复现。

## 超管业务接口

Base URL：`https://www.shanghuiyi.com/superAdmin`。

下表前 8 项是本页面直接使用的接口，路径统一为 `/infoApp/webSetting/<名称>`。FORM 表示 POST、`application/x-www-form-urlencoded`；GET 参数放查询字符串。

| 功能 | 方法 | 名称 | 页面传入参数 | 前端成功判断/取值 |
|---|---|---|---|---|
| 官网列表与筛选 | GET | `list4SEO` | `page,limit,chamberName,domainName,sslTime,openHttps,passedBd` | `errno===0`；`data.total,data.list` |
| 开关 HTTPS | FORM | `updateOpenHttps` | `siteId,openHttps` | `errno===0`，成功后刷新列表 |
| 设置百度认证状态 | FORM | `updatePassedBd` | `siteId,passedBd` | `errno===0`，成功后刷新列表 |
| 推送百度收录 | FORM | `pushUrlToBd` | `siteId` | `errno===0`，显示收录推送成功 |
| 查询百度标签码 | GET | `queryBdCode` | `siteId,bdCode:null` | `errno===0`，将 `data` 赋给 bdCode |
| 保存百度标签码 | FORM | `updateBdCode` | `siteId,bdCode` | `errno===0` |
| 保存百度统计码 | FORM | `updateBdStatCode` | `siteId,bdStatCode` | `errno===0`，成功后刷新列表 |
| 官网基础设置 | FORM | `updateDomain` | `siteId,name,domain,source` | `errno===0`，成功后刷新列表 |

各行操作的 **siteId 来自列表记录 `id`，不是协会 shId**。`queryBdCode` 页面传入含 null 的对象，null 最终在线上的编码尚未抓包验证。

### 鉴权和签名

常规超管封装从现有会话读取 `super_authorization`、`super_z_token`，分别生成 `Authorization: Bearer <token>`、`z-token`。GET/FORM/JSON 封装还设置 `sign` 和毫秒时间戳 `signTimeStamp`；签名拼接为 `genSignStr(业务参数) + 时间戳 + 配置签名常量` 后交给前端摘要函数。FORM 参数用 qs 序列化。默认超时 20 秒。

上述结论来自封装代码；未实验省略请求头，未验证本地 sign.cjs 与此构建的规范化规则完全一致。凭证及前端固定口令的值均不写入本文。

## 列表参数、筛选和响应字段

默认请求：

```text
GET https://www.shanghuiyi.com/superAdmin/infoApp/webSetting/list4SEO
```

```json
{"page":1,"limit":10,"chamberName":"","domainName":"","sslTime":"","openHttps":"","passedBd":""}
```

| 参数 | 页面用法 |
|---|---|
| page | 默认 1 |
| limit | 默认 10，可选 10/20/30/50/100；不是已验证的后端上限 |
| chamberName | 选择“协会名称”后由 searchValue 赋值 |
| domainName | 选择“官网域名”后由 searchValue 赋值 |
| sslTime | “近一个月”为字符串 `"1"`，“近三个月”为 `"3"`；服务端日期边界未知 |
| openHttps | 更多筛选：1 已开启、0 未开启；空字符串表示未选 |
| passedBd | 更多筛选：1 已认证、0 未认证；空字符串表示未选 |

点击查询或更多筛选会清空其他条件，并把 page/limit 重置为 1/10。因此页面呈现为单类筛选，不能据此推断后端支持或禁止多条件组合。普通文本输入最多 20 字，输入时做字符过滤；输入非空不立即查询，清空输入会重新查询。切换搜索类型会清空名称/域名/SSL条件并重新请求，但未重置 page，也未清空 HTTPS/百度状态条件。

前端读取的响应外形（示意，非抓包结果）：

```json
{"errno":0,"errmsg":"...","data":{"total":0,"list":[]}}
```

行字段：`id,logo,chamberName,domain,domainSource,openHttps,passedBd,httpsCrtExpireTime,sslExpireTime,bdStatCode`。

- `openHttps`、`passedBd` 被转成字符串，开关使用 `"1"`/`"0"`。
- `index,toWebAdd,forbiddenHttps,sslExpireDay` 为前端派生字段。
- **日期字段不一致**：表格 SSL 日期使用 `httpsCrtExpireTime`，到期天数提示、是否已部署和 HTTPS 自动开启逻辑使用 `sslExpireTime`，两字段含义及同步情况需实测。
- `sslExpireTime` 非空时 HTTPS 开关被禁用；即使证书已过期，代码仍只按“非空”判断自动开启条件。
- 域名链接：如果原值不以 `http` 开头，页面补 `http://`，并非按 HTTPS 开关决定链接协议。

## 设置及百度操作细节

官网基础设置弹窗从行记录构建：

```json
{"siteId":"<row.id>","name":"<row.chamberName>","domain":"<row.domain>","source":"<row.domainSource>"}
```

协会名称输入框禁用，但仍随对象提交。域名输入框显示 `www.` 前缀；保存函数直接提交 domain，未发现自动拼接 www. 的逻辑。域名输入最多 100 字。

source 下拉选项：阿里云、腾讯云、华为云、西部数码、香港、凡科网、新网。这是页面枚举，不表示实际 DNS 已被修改；updateDomain 的服务器副作用未知。

“收录”按钮在 `passedBd == 1` 时才调用 pushUrlToBd；成功提示仅能证明前端接收成功状态，不能证明百度已实际收录。标签码与统计码是两个独立接口，不能混用。HTTPS 和百度认证开关均由 change 事件直接提交。

## 独立部署服务：有副作用的 GET

这两项使用直接导入的 axios，**不经过 be3b 超管请求封装**，不能自动套用上述鉴权、签名和超时约定。代码写的是 `methods:"get"`（复数），不是标准 axios 的 `method`；没有正确 method 时按 axios 默认 GET 推断，实际 HTTP 方法尚未抓包确认。

| 功能 | 完整地址 | params | 页面成功判断 |
|---|---|---|---|
| 部署 HTTP 官网 | `https://wd.xiehuiyi.com/webDeploy/addWeb` | `password,yunType,domain` | **`response.data.errCode===1`** |
| 部署 SSL | `https://wd.xiehuiyi.com/webDeploy/addHttps` | `password,domain,siteId,crtUrl,keyUrl,yunType` | **`response.data.errno===1`** |

- password 由前端固定值初始化，本文不记录或使用该值。它会随 params 进入查询参数；生产设计应避免公开前端固定口令及 URL 携带敏感参数。
- HTTP 部署按钮在 `parseInt(openHttps)!==1` 时显示；提交前只检查域名来源和域名非空。虽然按钮函数收到站点 id，但 addWeb 的参数 **没有 siteId**。
- SSL 弹窗要求 domain/siteId、证书地址、私钥地址非空；提交前对 crtUrl/keyUrl 执行 encodeURI。yunType 来自 domainSource。
- SSL 初始 data.query 有 `deploySSL:null`，但打开弹窗会重建 query，实际提交对象不含 deploySSL。
- 成功码必须区分：常规超管接口为 errno=0；HTTP 部署是 errCode=1；SSL 部署是 errno=1。

## SSL 证书与私钥上传链路

文件没有直接发给 addHttps，而是先上传 COS，取得地址后再提交部署。

1. KEY 文件选择器接受 `.key`；证书选择器接受 `.crt,.pem`。这只是前端 accept，未验证服务端文件校验。
2. 调用 **POST FORM `https://www.shanghuiyi.com/resource/cos/authV2`** 获取临时上传授权；该调用经过 be3b 封装。
3. 使用返回的 `data.credentials,data.expiredTime,data.key` 初始化 COS SDK，再调用 putObject 上传文件；Bucket/Region 来自前端配置，具体对象目标由 key 决定。未获取任何真实临时凭证。
4. 将上传 Location 转为 HTTPS 并经过域名替换，回填 keyUrl/crtUrl。
5. 点击 SSL 确定后调用 addHttps。

authV2 页面参数：

| 字段 | KEY | CRT/PEM |
|---|---|---|
| shId | 0 | 0 |
| typeName | 空字符串 | 空字符串 |
| fileName | 文件原名 | 文件原名 |
| bucketType | `cert` | `cert` |
| domainName | 当前 domain | 当前 domain |
| type | 空字符串 | `bundle` |
| fixCrt | false | true |

页面上传选项还传 customAdd=`https_certs`、distinDep=false，但当前 `3310` 实现未将两者传给 authV2；不可据此假设上传目录固定为 https_certs。选择文件即执行上传，点击“取消部署”不能据此视为撤销已上传文件。

## 共享模块中的另外 5 个接口

以下封装与官网管理同包，但本页面未调用；只确认方法与路径，**参数、响应和对应 UI 尚未追踪**。

| 方法 | 路径（相对 /superAdmin） |
|---|---|
| POST FORM | `/infoApp/webSetting/updateMainSite` |
| GET | `/infoApp/webSetting/sites` |
| POST JSON | `/infoApp/webSetting/saveOrUpdate` |
| POST FORM | `/infoApp/webSetting/copySite` |
| POST FORM | `/infoApp/webSetting/deleteSite` |

本次合计定位 11 个页面直接或上传链路接口（8 个超管接口、2 个部署接口、1 个上传授权接口），另有 5 个共享模块封装；COS 对象上传为额外 SDK 操作。未实测列表数据、权限、签名、部署效果或删除语义。
