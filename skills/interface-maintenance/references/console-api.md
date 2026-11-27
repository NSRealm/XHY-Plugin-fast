# 控制台静态接口目录

数据文件是同目录的 [console-admin-api.json](console-admin-api.json)。它来自 console 前端 `src/version.json` 的 5.9.0，于 2026-10-27 做静态提取：1897 个 `http.get` / `http.post` / `http.json` / `http.upload` 调用。证据级别是 static-source。每条 `effect` 都是 unknown，不是 ready 契约，不能据此直接向生产发送写请求。

## 查找

在仓库根目录执行，不联网：

```powershell
node console-api-index.cjs lookup --path /user/manage/getPersonList
node console-api-index.cjs lookup --name getAlbumList
```

需要对照更新后的 console 源码时，提取到新的输出文件。提取器不登录、不重放：

```powershell
node console-api-index.cjs extract --input <console源码目录> --out outputs/console-admin-api.json --observed-at YYYY-MM-DD
```

安装包里的目录是这次快照。源码变化后先重新提取并核对，不要手改 JSON 里的路径。

在 interface-maintenance Skill 目录使用统一启动器，可自动定位仓库或独立包的运行根目录：

```powershell
node scripts/tool.cjs console-api lookup --name getAlbumList
node scripts/tool.cjs console-api extract --input <console源码目录绝对路径> --out <工作区新文件绝对路径> --observed-at YYYY-MM-DD
```

两个入口均无需协会身份或登录凭证，也不联网。lookup 默认读取随附快照，`--catalog <本地文件>` 可指定另一份目录；path/name 均为精确匹配，同时提供时取交集，最多返回前50条并保留 matched/truncated。extract 没有生产提交步骤，只创建本地新文件，父目录须已存在，拒绝覆盖；仅扫描 .js/.vue，单文件上限2MiB，并在累计调用达到上限时停止继续扫描，遗漏或限制见 warnings。未指定 observed-at 则不生成观察日期。

本工具是针对已知 http 包装器的静态提取器，不是完整 JavaScript 解析器或完整脱敏器；动态表达式、注释摘要和路径仍需人工复核。不要把业务源码、原始 HAR 或未经审阅的新快照直接加入 Git。

2026-10-30 从桌面源码包合入当前维护仓库，保留原始快照日期；同步源码包、自包含分发和人工运行快照白名单及离线测试。此次合入不代表安装、发布新包或新增生产接口实测。

## 请求怎么读

控制台 `src/plugins/axios.js` 的 baseURL 已经包含 `/admin`。目录中的 `path` 是相对路径，调用 `shy-api.cjs request` 时沿用这个路径，不要再加一层 `/admin`。生产 admin 根地址是 `https://www.shanghuiyi.com/admin`。

| 前端调用 | HTTP | 编码 | shy-api `--method` |
|---|---|---|---|
| `http.get` | GET | query | `get` |
| `http.post` | POST | form | `form` |
| `http.json` | POST | json | `json` |
| `http.upload` | POST | multipart | 无通用 method |

`service` 决定根地址：

- `admin`：上面的 `/admin`。
- `resource`：`https://www.shanghuiyi.com/resource`，例如 `/cos/snapshot`、`/cos/authV2`。
- `inner-admin`：`config.inner_root_url`，路径仍相对 `/admin`，用于证书节点直连，不是公网控制台。
- `cert-auto-node`：证书截图节点。辅助函数在不含 `/admin` 的 Java 根地址后再拼接 `/admin`。
- `external`：主机来自前端环境变量，目录只保留路径，例如二维码 `/qrCode`。

对象入参缺少 `shId` 或 `branchId` 时，控制台可能注入当前会话。目录不证明这两个字段总是必填。`paramNames` 只来自源码注释、对象字面量的键和查询名，没有取值，也不是完整 schema。

线上响应仍是 `errno` / `data` 信封。`callerUnwrap: "resFn"` 只说明页面成功时取了 `data`，不改变接口信封。

路径占位符使用源码变量名。`/album/{id}/detail` 与已登记契约 `admin.album.detail.v1` 的 `/album/{albumId}/detail` 是同一接口。

两条路径要到运行时才知道，目录记为 `dynamic`：`saveExceptionLogToAdminBase`、表单组件的 `requestOptionUrl`。

`GET /form/delete` 在源码里就是 `http.get`。方法名和路径里的 list/get 都不能单独当成只读。

这次快照与已登记 ready 契约一致的有：个人列表 `POST JSON /user/manage/getPersonList`，相册列表 `GET /album/list`，创建相册 `POST FORM /album/addV2`，添加图片 `POST FORM /album_photo/add`。详情只是占位符名称不同。目录没有覆盖 MMS 申请端和超管官网接口，也不把静态结果写成线上成功。
