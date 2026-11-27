> 合并说明：本文件保留历史探查记录。凭证现已改为共享DPAPI存储，旧环境变量用法已停用，见 [当前使用说明](超管共享凭证与合并说明.md)。

# 协会易字段配置页面接口探查记录

## 按协会获取字段池 formId（2026-09-23 实测）

`GET /admin/chamberConfig/formConfig?shId=979`，携带有效 Authorization、版本头及按 `{shId:"979"}` 生成的签名。成功响应 `data` 为配置对象：

| 属性 | 含义 | 浙江省输配电设备行业协会（979）实测值 |
|---|---|---|
| memberPool | 会员字段池 | `13829833889382400` |
| companyPool | 单位字段池 | `13829833888268288` |
| userPool | 用户字段池 | `13829833886498816` |
| userForm | 用户表单，与用户字段池不同 | `13829833885908992` |

再调用 `/admin/form/pageWithAnswer`，参数为 `{shId,formId:data.userPool,recordId:""}`。不要把 userForm 当成 userPool，也不要跨协会复用 formId。

已通过 `/admin/form/save` 为该用户字段池创建“是否可以自动化”，`paramType=radio`，`required=false`，默认值为空，排序89。选项提交格式 `[{"t":"是"},{"t":"否"}]`，服务端生成选项 ID。创建及回查成功，字段 ID `13912330002530304`，选项 ID 分别为 `7802435`、`1326059`。脚本为 `add-user-automation-field.cjs`，凭证通过环境变量传入，未保存到脚本。

## 最新状态：测试字段已按用户要求删除

2026-09-22，已调用 `GET /admin/form/delete?shId=980&id=13912278033764352`，返回 `errno=0`。删除前通过 `pageWithAnswer` 核对 ID、名称“测试Ai添加字段”、类型 input 和 formId；删除后再次回查确认该 ID 不存在，其他字段 ID 集合与本次删除前一致，剩余 24 个字段。下文创建成功记录为历史记录，不代表字段仍存在。

删除接口证据：公开前端 `index.8d3b0ed3.js` 模块 `4bf4` 的删除封装为 GET `/form/delete`；`chunk-e0f4539e.8c289429.js` 的字段组件调用 `apiHelper.formDelete({id:行id})`。本次请求显式携带 shId，并用现有签名函数签名。注意：尽管使用 GET，该接口是写操作，不可当作只读探测；页面提示删除会同时删除对应用户提交数据，恢复机制未确认。

`node field-api.cjs delete-created` 仅处理上述固定 ID，先读后删并回查，不会删除其他同名字段，也不自动重试。

## 最新接口实测：创建单位输入框字段成功

2026-09-22，在用户提供抓包请求并授权创建后，已完成接口写入与回查。以下结果覆盖下文早期“保存接口未知/未执行写操作”的历史结论；其他字段池及删除、更新接口仍未验证。

| 项目 | 实测值 |
|---|---|
| 协会 | 江苏省日用化学品行业协会，shId=`980` |
| 单位字段池 formId | `13886862124220416` |
| 创建 | `POST /admin/form/save`，JSON |
| 回查 | `GET /admin/form/pageWithAnswer` |
| 字段名称 / 类型 | `测试Ai添加字段` / `input`（输入框） |
| 新字段 id | `13912278033764352` |
| required / sortOrder | `true` / `68` |
| 结果 | 创建 errno=0；回查 errno=0，找到唯一同名 input 字段 |

回查参数：`{shId:"980",formId:"13886862124220416",recordId:""}`。响应 `data` 为数组，包含可递归读取的字段对象；不应套用 `data.list/count` 分页结构。

创建请求体（本次成功样本，不代表最小必需字段集合）：

```json
{
  "pageNum": "0", "fieldName": "测试Ai添加字段", "option": [],
  "paramType": "input", "required": true, "canExport": true, "onShow": 1,
  "shId": "980", "subjectType": 1, "tipMsg": "", "counterEnable": false,
  "fullTips": "", "regEx": "", "sampleFileUrl": "", "fieldProperty": "",
  "bzType": "", "defaultValue": "", "refId": "",
  "formId": "13886862124220416", "pageId": "0",
  "formParamLimit": {"minLimitLength": "", "maxLimitLength": ""},
  "sortOrder": 68
}
```

本次使用 `Authorization: Bearer <有效令牌>`、`X-CONSOLE-VERSION: 5.8.0.0914.1137`、Origin、Referer、动态 sign/signTimeStamp；未携带 Cookie 或 z-token，两个接口仍成功。此结论限于该会话和两个请求，不推断其他接口的鉴权要求。

`sign.cjs` 对用户两个原始样本的签名离线比对均完全一致，随后用当前时间戳和最终参数重新签名。字段创建前先回查确认不存在同名字段，并将排序设为当前最大值+1。已有“测试添加字段”与本次名称不同，予以保留。`subjectType=1` 沿用抓包，不代表“单位”的通用枚举映射已确认。

复用工具：[field-api.cjs](field-api.cjs)。通过环境变量 `SHY_FIELD_TOKEN` 临时传入有效凭证；`node field-api.cjs read` 读取，`node field-api.cjs reference` 离线比对，`node field-api.cjs create` 创建并回查。工具固定本次协会、表单和字段名，非通用 CLI；不会自动重试写入，同名检测不是服务端原子幂等机制，勿并发运行。脚本未保存凭证。

> 2026-09-22 更新：已在登录后的超级后台实际打开字段配置。本页前半部分为本次页面实测；下方历史 `/admin` 列配置资料仅作背景，不能视为字段池管理接口。

## 0. 已实测的超级后台字段池页面

从协会列表中“江苏省日用化学品行业协会”（ID `980`）一行点击“字段配置”，进入：

```text
https://www.shanghuiyi.com/super/#/customer/fieldConfig?shId=980
```

超级后台版本为 `5.8.0.0910.1415`。页面提供三个标签：会员字段池、单位字段池、用户字段池。单位字段池实际嵌入：

```text
https://www.shanghuiyi.com/console/#/xhy-form-iframe
```

**父页面位于 `/super/` 不代表字段池请求必然使用 `/superAdmin/`。** iframe 的 API 前缀、初始化消息、凭证传递及字段池标识尚未取得网络或源码证据；不得通过猜测补全。

### 单位字段池

页面显示“字段总数: 24/24”，不能据此解释为套餐上限；仍有“添加字段”按钮。列表列为序号、字段名称、字段类型、是否必填、操作。每行可配置，部分字段可删除；“单位名称”行未显示删除按钮。序号不连续，不能把它当作字段 ID。

本次显示单位名称、单位性质、注册资金等输入框字段，另有图片上传、时间选择器、多选、富文本、文件上传等。未观察到此前请求的 `测试Ai添加字段`，本次也未提交新增。

### 新增字段的实际流程

1. 点击“添加字段”，打开可关联字段选择层。
2. 页面提示“选择下面字段可关联用户信息，自定义字段则不会关联”。当前显示“暂无可添加字段”，但保留“添加自定义字段”入口。
3. 点击“添加自定义字段”，出现编辑表单及“取消”“确定”。本次仅检查表单，随后取消并返回列表。

| 控件 | 实测状态 |
|---|---|
| 字段名称 | 必填，空输入框 |
| 提示说明 | 可输入文本 |
| 是否必填 | 默认开启；新增测试字段时应明确是否需要此行为 |
| 详细提示 | 点击展开，未进一步检查 |
| 字段类型 | 必选，初始未选择 |
| 业务类型 | 选择输入框后出现，默认为“无” |
| 最小长度 / 最大长度 | 选择输入框后出现 |
| 默认值 | 选择输入框后出现 |
| 输入规则 | 选择输入框后出现，下拉枚举未检查 |

类型下拉实际包含：输入框、数字输入框、文本域、多个输入框、单选框、下拉单选、下拉单选(自定义数据源)、多选、多级下拉、复选框、时间选择器、省市区选择、详细地址、图片上传、多图上传、文件上传、视频上传、多文件上传、富文本、示例文件、子表单、手写签名、分隔符、定位(仅移动端小程序)。这些是显示标签，底层编码尚未确认。

### 尚未确认的 HTTP 契约

字段池读取、候选字段读取、自定义字段创建、字段配置保存、必填切换、字段删除的 HTTP 方法、路径和参数均未取得证据。已确认页面能力，不等于已确认 API。公开超级后台脚本读取被站点防护拦截，未绕过；本次没有抓到 iframe 的网络请求。

## 1. 探查结论

当前本地资料能够确认的是：会员列表页面存在“列配置/字段元数据/高级筛选”三类接口链路，但已确认的接口主要属于协会管理后台 `/admin`，不是超级管理后台 `/superAdmin`。

目前可直接确认的读取接口：

| 用途 | 方法 | 路径 | 当前证据 |
|---|---|---|---|
| 高级筛选可用字段 | POST | `/admin/listColumnConfig/searchAbleFields` | `MemberList-接口文档.md` 已记录页面调用参数 |
| 会员导出字段 | GET | `/admin/user/memberFields` | 已记录为导出字段元数据接口 |
| 会员列表实际数据 | POST | `/admin/user/memberList` | 使用字段配置结果构造筛选条件 |

本次已确认超级管理后台字段配置页面路由，见第 0 节。上表仍仅描述普通后台列表筛选/导出接口，不能直接把 `/admin` 改成 `/superAdmin`，也不能认定它们就是字段池初始化或保存接口。

## 2. 已确认：高级筛选字段元数据

```text
POST https://www.shanghuiyi.com/admin/listColumnConfig/searchAbleFields
Content-Type: application/json
```

请求体：

```json
{
  "shId": "<协会ID>",
  "listType": 2,
  "subType": 1,
  "fieldIds": ["<当前表格字段ID>"]
}
```

字段含义：

| 字段 | 说明 |
|---|---|
| `shId` | 当前协会 ID |
| `listType` | 会员列表使用 `2` |
| `subType` | 会员类型；通常 `0` 全部、`1` 个人、`2` 单位，需以页面实际值确认 |
| `fieldIds` | 当前表格列对应的字段 ID；不能用字段显示名称替代 |

前端读取的字段描述包括：`fieldId`、`fieldProperty`、`biz`、`paramType` 等。`biz=true` 的字段会直接以 `fieldProperty` 作为列表请求顶层参数；其他自定义字段会放入 `searchCondition`。

## 3. 字段筛选值的构造

会员列表请求为：

```text
POST /admin/user/memberList
```

常见结构：

```json
{
  "shId": "<协会ID>",
  "page": 1,
  "size": 20,
  "keyword": "",
  "memberType": 1,
  "searchCondition": []
}
```

自定义字段条件：

| 类型 | `searchCondition` 项 |
|---|---|
| 文本、数字 | `{fieldId, keyword}` |
| 单选 | `{fieldId, optionId}` |
| 多选、标签 | `{fieldId, optionId:"选项ID1,选项ID2"}` |
| 日期区间 | `{fieldId, startTime, endTime}` |
| 地区 | `{fieldId, keyword:"最后一级地区码"}` |
| 类目 | `{fieldId, categorySnOptions}` |

字段 ID、选项 ID、字段属性名都必须来自当前协会的配置响应，不能跨协会复用。

## 4. 已确认：会员导出字段

```text
GET /admin/user/memberFields?shId=<协会ID>&memberType=<会员类型>
```

导出请求会把选中的字段 ID 放入：

```json
{
  "exportType": "default",
  "fieldIds": ["<字段ID1>", "<字段ID2>"],
  "exportTitle": "<导出标题>",
  "page": 1,
  "size": 10000000
}
```

该接口只能证明“导出字段元数据”链路，不能据此断定它就是字段配置页面的保存接口。

## 5. 需要从字段配置页面继续探查的接口

以下接口在本地资料中尚未得到路径确认，应从浏览器 Network 或对应前端 chunk 中逐项确认：

1. 字段配置页面初始化：读取字段分组、字段顺序、显示状态和默认配置。
2. 可选字段列表：读取系统字段、自定义字段、字段类型和选项值。
3. 当前列表列配置：读取当前管理员或当前协会保存的列集合。
4. 保存列配置：保存字段显示/隐藏、顺序、固定列和默认筛选状态。
5. 新增或编辑自定义字段：字段名称、类型、必填规则、选项和适用会员类型。
6. 删除或停用字段：通常会影响历史会员数据，暂不应调用。

## 6. 建议的只读探查方法

打开字段配置页面后，仅执行以下动作：

1. 页面首次加载时记录所有 XHR/fetch 请求。
2. 改变一个筛选条件或会员类型，记录新增请求及请求体差异。
3. 点击“恢复默认”前不要确认保存；如页面自动保存，应停止进一步操作。
4. 不点击保存、删除、停用、发布或同步按钮。
5. 对每个请求记录方法、路径、Query、JSON 字段名、HTTP 状态和脱敏后的响应键。

重点关注路径关键词：

```text
field / fields / column / columnConfig / listColumnConfig
form / formField / customField / option / category
memberFields / searchAbleFields
```

## 7. 鉴权和签名

按照当前目录文档，普通协会后台请求使用：

```text
Authorization: Bearer <当前协会会话令牌>
Z-TOKEN: <当前 Z-TOKEN>
X-CONSOLE-VERSION: <前端版本>
sign: <按最终业务参数生成的 MD5>
signTimeStamp: <毫秒时间戳>
```

超级管理后台请求使用的是另一套 `super_*` 会话上下文。除非字段配置页面明确位于超级后台并且 Network 证据显示 `/superAdmin/*`，否则不要混用两套凭证。

## 8. 当前证据边界

- 已确认 `/admin/listColumnConfig/searchAbleFields` 是读取筛选字段元数据的接口。
- 已确认 `/admin/user/memberFields` 是读取会员导出字段的接口。
- 尚未确认字段配置页面的保存接口。
- 已确认超级管理后台提供三个字段池，并可打开单位自定义字段表单；保存接口尚未确认。
- 尚未执行任何字段配置写操作。
