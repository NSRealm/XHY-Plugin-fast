# 输入与操作

所有命令从 Skill 目录执行；脚本自动解析仓库或导出包内 runtime，不依赖当前工作目录。

```powershell
node scripts/tool.cjs article help
node scripts/tool.cjs article import-manifest --input content_manifest.json --sh-id 225 --branch-id 0 --out normalized/articles.json
node scripts/tool.cjs article inspect --input normalized/articles.json --out inspect.json
node scripts/tool.cjs article preview --input normalized/articles.json --run-dir new-run
node scripts/tool.cjs article apply --run-dir new-run --submit
node scripts/tool.cjs article verify --run-dir new-run
```

上面的 225 只是调用示例，以实际用户目标替换。import-manifest 可用 --run-dir 明确旧清单文件基目录；视频 bundle 用 --select-manifest 指定 publishableManifests 中的一份。只接受已支持的 1.0/2.0 content/cos/video 清单，partial 需 --accept-partial；没有自动采集步骤。

标准输入：

```json
{
  "schemaVersion": 1,
  "target": {"shId": "225"},
  "identity": {"branchId": "0"},
  "publication": "draft",
  "articles": [{
    "source": {"namespace": "source.example", "id": "article-123", "url": "https://source.example/123"},
    "kind": "body",
    "categoryIds": ["<实时栏目记录ID>"],
    "title": "文章标题",
    "publishTime": "2026-10-22 09:00:00",
    "htmlFile": "123.html",
    "cover": {"file": "cover.png"},
    "attachments": [{"name": "附件", "file": "attachment.pdf"}]
  }]
}
```

相对文件路径以输入 JSON 所在目录为准；正文中的相对 URL 优先按 source.url 解析。外链文章将 kind 改为 external，删除 htmlFile，提供 remoteUrl；不从外链自动抓正文。

publication=draft/published；日期用 Asia/Shanghai。资源默认缺失阻止；已明确接受缺图时可加 resourcePolicy.onMissing=preserve。保留来源 namespace/id，改变它们可能被视为一篇新文章。相同来源内容变化会报告 SOURCE_CHANGED，第一期不自动更新。

完成 verify 和报告后，按 SKILL.md 的“可选后续”提供首页搭建选项；已授权则把当前映射和核验结果交给 association-homepage。文章搬运命令不会自动执行官网写入。
