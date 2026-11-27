# 官网页头 Logo 地址（实测）

日期：2026-11-23（Asia/Shanghai）。站点 225/869。

## 结论

新增 `site.head.logo@1.0.0`，使用 POST `/infoApp/web/updateHeadSetting` 更新页头 Logo URL。

| 项目 | 结果 |
|---|---|
| 模块任务 | `d9f9fc71-e12c-4e20-95fa-b4b486995437` |
| siteId | **869** |
| logo | 保持现有 URL，同值保存 |
| 回查 | GET `headSetting` 后核对 logo |
| 变更 | 无（同值幂等保存） |

## 关键编码

先 GET 完整页头配置，带 `shId/siteId` 回传，只覆盖 `logo`：

```text
POST /infoApp/web/updateHeadSetting   JSON
{...原页头字段, "shId":"225", "siteId":"869", "logo":"https://.../风釆图.jpeg"}
```

## 边界

- `legacy-write-isolated`、externalWrite、never 重试。
- 只更新 Logo URL；不处理图片上传/COS。
- 本批保存同值 Logo，未改变站点外观。
- 不自动重试。

## 证据

- `outputs/site-head-logo-module-20261123/module/status.json`

## 回归与登记

- 根回归：761 项，759 通过；2 项仅因副本无 \.git\/来源清单。
- 依赖登记：2114 文件 / 124 域，check 通过。
- catalog 0.6.28：123 契约 / 114 能力。

