> 合并说明：本文件保留历史探查记录。凭证现已改为共享DPAPI存储，旧环境变量用法已停用，见 [当前使用说明](超管共享凭证与合并说明.md)。

# 协会易超级管理后台：协会列表接口文档

> 更新日期：2026-09-22。已登录浏览器页面实测版本：`5.8.0.0910.1415`。证据包括页面观察、用户提供的 cURL 和本地既有文档；尚未获取本次页面的网络响应。页面功能已验证不代表对应 HTTP 契约已验证。未提交配置变更。

## 0. 页面功能与探查结果

列表路由：`https://www.shanghuiyi.com/super/#/customer/customerList`。已确认当前登录有效，页面可加载协会列表。当前账号在本次查询条件下显示 154 条、10 条/页、16 页；这不是全平台账号总量或服务端分页上限。

| 功能 | 实际观察 | 验证范围 |
|---|---|---|
| 合作状态筛选 | 全部、合作、不合作 | 已展开下拉，未验证每种筛选结果及参数编码 |
| 到期筛选 | 日期输入控件 | 格式、边界及请求参数待确认 |
| 销售筛选 | 下拉，初始为全部 | 选项与请求字段待确认 |
| 展开更多搜索 | 网站搬运、备案状态、搭建进度三个下拉 | 已展开，未验证枚举与接口映射 |
| 文本搜索 | 页面存在文本输入框；cURL 含 chamberName | 未验证输入框提交触发方式和模糊匹配规则 |
| 分页 | 总条数、页大小、页码、上一页/下一页 | 已看到控件，未测试后端页大小上限 |
| 分配技术支持 | 未选择记录时禁用；行首有多选框 | 未执行分配 |
| 新增账号 | 列表顶部入口 | 未提交或确认创建接口 |
| 修改 | 跳转 `/customer/customerChange?shId=980` | 已打开表单，未保存 |
| 删除 | 每行按钮 | 未点击，接口和删除语义未知 |
| 字段配置 | 跳转 `/customer/fieldConfig?shId=980` | 已打开并检查单位字段池、新增表单 |
| 检查 | 每行按钮 | 未触发；名称不足以证明无副作用 |
| 合作状态开关 | 行内开关 | 可能直接写入，未切换 |

列表可见列：序号、协会 logo、协会名称、协会 id、合作状态、创建时间、分配销售、账号级别、合同到期、操作。这些是 UI 标签，不能直接当成 JSON 属性名。

本次定位样本：**江苏省日用化学品行业协会，协会 ID `980`**。以列表行和字段配置/修改页面 URL 交叉确认；请勿把下文历史 cURL 的 `shId=1` 当成该协会 ID。

修改页包含八个标签：协会信息、产品信息、订阅消息模板、私有账号、网站配置、自动开发票设置、支付设置、其他设置。仅打开协会信息页，观察到名称、社团类型、简称、单位会员默认展现类型、logo、宗旨、小程序 appid/secret、版权说明、会员类型及若干开关，以及保存/返回按钮。未读取或记录密钥值，也未验证其他标签的接口。

字段配置详见 [字段配置页面探查](SuperAdmin-字段配置页面接口探查.md)。

## 1. 接口概览

| 项目 | 内容 |
|---|---|
| 页面入口 | `https://www.shanghuiyi.com/super/` |
| Base URL | `https://www.shanghuiyi.com` |
| 接口 | `GET /superAdmin/chamber/list` |
| 用途 | 超级管理后台查询协会列表 |
| 请求体 | 无；参数放在 URL QueryString |
| 返回格式 | JSON，通常为 `{errno, errmsg, data}` |
| 权限 | 超级管理员会话，不是普通协会管理后台会话 |

## 2. 已知请求参数

| 参数 | 类型 | 示例 | 说明 |
|---|---:|---|---|
| `shId` | string/number | `1` | 用户示例携带的参数；在列表接口中的作用尚未确认，不应解释为已验证的精确协会筛选。详情页路由中的 shId 则已确认指向所选协会。 |
| `page` | number | `1` | 页码，通常从 1 开始。 |
| `limit` | number | `10` | 每页条数。 |
| `chamberName` | string | 空字符串 | 用户示例中的名称查询参数；精确/模糊匹配、空值含义尚未实测。 |

示例最终 URL：

```text
https://www.shanghuiyi.com/superAdmin/chamber/list?shId=1&page=1&limit=10&chamberName=
```

## 3. 鉴权与请求头

用户提供的超级后台请求包含以下头；尚未通过逐项省略实验确认必需性：

```text
Authorization: Bearer <SUPER_AUTH_TOKEN>
z-token: <SUPER_Z_TOKEN>
sign: <本次请求计算出的 MD5>
signTimeStamp: <当前毫秒时间戳>
```

同源浏览器请求还可能携带以下 Cookie：

```text
super_authorization=<SUPER_AUTH_TOKEN>
super_z_token=<SUPER_Z_TOKEN>
super_saleId=<SALE_ID>
super_level=<LEVEL>
super_userName=<URL编码后的用户名>
```

`hlsdk_uid_*` 属于前端 SDK 标识，是否为该接口必需项尚未单独验证。`Referer` 可使用 `https://www.shanghuiyi.com/super/`。`sec-ch-ua`、`Sec-Fetch-*`、User-Agent 等为浏览器上下文头，不应当作为业务参数保存。

## 4. 签名参考（超级后台尚未验证）

下列是当前目录普通后台 `sign.cjs` 的规则，不是本次已确认的超级后台算法。按此规则，签名输入为最终业务参数，而不是完整 URL：

```text
sign = MD5(sortedNonEmptyQueryPairs + signTimeStamp + request_sign_secretkey)
```

对本接口，业务参数应为：

```json
{
  "shId": 1,
  "page": 1,
  "limit": 10,
  "chamberName": ""
}
```

空字符串会从签名串中忽略，因此本示例的签名参数前缀为：

```text
limit=10&page=1&shId=1
```

当前目录记录的前端签名密钥为 `KKFSn7jU`，但超级后台可能使用独立密钥或不同版本配置；正式探测前应从超级后台实际前端资源重新核对，不能仅凭普通后台版本假定。

## 5. 脱敏 cURL 结构模板（非开箱即用）

以下模板保留了用户示例结构。需提供当前有效凭证，并在确认超级后台算法后用同一个 TS 生成 SIGN；不能直接沿用历史签名。

```bash
TS=$(date +%s%3N)
# 按当前超级后台前端实际规则计算 SIGN

curl --get 'https://www.shanghuiyi.com/superAdmin/chamber/list' \
  --data-urlencode 'shId=1' \
  --data-urlencode 'page=1' \
  --data-urlencode 'limit=10' \
  --data-urlencode 'chamberName=' \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer <SUPER_AUTH_TOKEN>' \
  -H 'z-token: <SUPER_Z_TOKEN>' \
  -H "sign: ${SIGN}" \
  -H "signTimeStamp: ${TS}" \
  -H 'Referer: https://www.shanghuiyi.com/super/' \
  -H 'Cookie: super_authorization=<SUPER_AUTH_TOKEN>; super_z_token=<SUPER_Z_TOKEN>; super_saleId=<SALE_ID>; super_level=<LEVEL>'
```

PowerShell 中建议使用 `curl.exe`，并通过环境变量传入凭证；不要把真实 token 写进脚本或提交到 Git。

## 6. 返回结构：当前待实测字段

根据普通后台接口的通用约定，先按以下方式解析外层响应：

```json
{
  "errno": 0,
  "errmsg": "",
  "data": {}
}
```

需要用一次只读请求确认：

- `data` 是数组，还是包含 `list`、`count` 的分页对象；
- 协会主键字段名称及类型（可能是 `shId` 或其他字段）；
- 协会名称字段、状态字段、负责人/销售字段；
- 总数、当前页、页大小字段；
- `shId` 是否真正参与筛选，还是仅为超级后台上下文参数；
- `limit` 的最大值及空名称查询的默认排序。

在这些字段实测前，不应把返回数据当作稳定公开 API Schema。

## 7. 建议的安全探测顺序

1. 只使用当前有效的超级管理员会话，先请求 `page=1&limit=1&chamberName=`。
2. 记录 HTTP 状态、`errno`、脱敏后的顶层键和分页键，不保存完整协会数据到仓库。
3. 固定 `limit`，分别改变 `page` 和 `chamberName`，确认分页与名称筛选。
4. 再测试 `shId` 缺省、`shId=1` 和一个明确存在的协会 ID；每次只改一个变量。
5. 不对该列表接口发送 POST、PUT、DELETE，也不要把普通协会管理员 token 用于 `/superAdmin/*`。

## 8. 证据等级

| 内容 | 状态 |
|---|---|
| 路径、方法、四个 Query 参数 | 来自用户提供的实际请求示例 |
| 超级后台凭证名称 | 来自用户请求头与 Cookie 示例 |
| 通用 `errno` 外层结构 | 与当前目录既有接口文档一致，但本接口尚未拿到响应样本 |
| 返回列表字段与分页字段 | 待只读实测 |
| 超级后台签名密钥及完整签名算法 | 待从超级后台对应前端资源核对 |

## 9. 资源证据与尚未解决的问题

- [超级后台入口](https://www.shanghuiyi.com/super/)的 HTML 与页面页脚均标识版本 `5.8.0.0910.1415`，不同于普通后台文档中的 `5.8.0.0914.1137`。
- HTML 引用 [app.9ea1ca4e.js](https://static.xiehuiyi.com/super-vue/5.8.0.0910.1415/js/app.9ea1ca4e.js)。本次命令行读取该脚本返回站点防护拦截页，未取得模块代码，不能声称完成静态接口追踪。
- 本次浏览器能力用于读取和操作页面，未获得网络请求/响应样本。新增、修改、删除、分配、检查和字段配置的 HTTP 路径、编码、参数、返回 Schema 仍待抓包确认；不按按钮名称猜测接口。
- 本地 `shy-api.cjs request` 固定使用 `/admin` 并补入普通协会会话，不可直接用它调用本篇 `/superAdmin` 列表接口。
