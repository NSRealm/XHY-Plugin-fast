# 核验和恢复

status/report 只读本地；verify/reconcile 读取后台并可追加本地核验事件，不上传或创建。verify 核对身份、栏目、标题、日期、发布状态、正文和所有上传资源字节；列表延迟可做有限只读重查。

```powershell
node scripts/tool.cjs article status --run-dir existing-run
node scripts/tool.cjs article reconcile --run-dir existing-run
node scripts/tool.cjs article resume --run-dir existing-run --submit
node scripts/tool.cjs article report --run-dir existing-run --out new-report.json
```

- unknown：请求可能已成功；先 reconcile。正文按本次 contentUrl 匹配唯一记录，不能仅用标题。
- 外链创建结果丢失：显式核对候选文章后，reconcile --source-key 来源摘要 --article-id 文章ID，只绑定本地收据；仍核对归属和内容。
- 上传未知：按已保存 key 回查；不能自动重新申请随机 key。
- 仅授权结果丢失、PUT 尚未发送：解决原因后，resume --submit --retry-upload-authorization 可显式重取授权。已经发送 PUT 的未知步骤不受此选项重置。
- SOURCE_CHANGED：来源或发布设置变化；第一期停止该来源，需要更新能力或明确的新任务决策。
- VERSION_MISMATCH：使用原计划绑定的精确版本；status 可查看，不用新版本绕过续写保护。
- partial：列出缺失/未支持资源或上游缺陷。文章 ID 和 publishStatus 正确不等于媒体完整。

presentationVerified=not-run 表示未测试公众页面。外链以 resourceType/remoteUrl 回查，openOuterLink 返回值单列；公众跳转需实际展示验证。
