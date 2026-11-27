# 公众号文章离线转换与恢复

输入是采集器导出的文章数组；输出是 articles.json 与 html/，可交给原文章迁移入口。使用同一 Skill 启动器的 `xhy article-convert` 分组。先通过 where 定位当前 runtime，框架目录另行显式指定为保留的 framework 0.10.0；模块为 article.wechat-input 1.0.0。安装包路径和用户输入路径都使用实际位置，不采用历史样例 ID。

```powershell
node scripts/tool.cjs xhy article-convert help
node scripts/tool.cjs xhy article-convert prepare --input 文章数组.json --sh-id 目标协会ID --category-id 目标栏目ID --out-dir 新请求目录
node scripts/tool.cjs xhy article-convert install --framework 精确框架目录 --store 模块仓库 --python Python解释器
node scripts/tool.cjs xhy article-convert submit --framework 精确框架目录 --store 模块仓库 --request 请求目录 --run-dir 新任务目录 --submission-id 唯一标识
node scripts/tool.cjs xhy article-convert status --framework 原精确框架目录 --run-dir 任务目录
node scripts/tool.cjs xhy article-convert export --framework 原精确框架目录 --run-dir 已完成任务 --out-dir 新文章输入目录
```

从其他工作目录启动时，给 scripts/tool.cjs 使用其完整路径。新目录的父目录须已存在，输入、模块仓库和任务放在不可变安装目录之外。Python 解释器须匹配框架锁定版本，模块不依赖 site-packages。

每批 1—15 篇，请求不超过 512 KiB；较大输入拆批。shId/categoryIds 及可选 branchId/adminId 保留十进制字符串，只写入结果元数据；离线转换不读取会话，也不在线验证 ID 归属。缺少关键目标时补齐，不把样例当成目标。需要后台发布时再按实际身份和栏目回查。

prepare 只冻结输入，submit 启动本地任务。相邻 `<输入名>.errors.json` 非空时先报告缺失内容，仅在用户已接受该范围后使用 `--accept-partial`；这不代表整批完整。publication=published 只记录发布意向，转换不会上传、下载媒体或发布文章。

统一 JSON 的 status=completed 只表示命令调用完成，任务实际状态在 runtimeStatus；submit 的完整任务状态在 data.state。status 查询返回 0 也可能是 failed、cancelled、needsReview 或 acceptance-unknown，应据实际状态报告结果。收到取消请求不等于进程已清理；之后查询原任务。export 只允许 completed、清理已确认且产物摘要匹配的任务，使用支持硬链接的本地 NTFS 新目录，保留已有和中断目录以供核查。

中断或接收结果未知时，保留原 submissionId、请求目录、模块仓库、run-dir、原框架和 Python 解释器。使用 status，再按需要调用 `reconcile --framework 原精确框架目录 --run-dir 原任务`；核验不会重启 worker 或重发请求。不要自动新建任务补跑失败转换，也不要把转换任务交给旧 `run resume` 或 `article resume`。

停用模块或安装新版本不改变已接受任务的固定版本；有任务引用的旧版本必须保留。停用后再次 submit（即使 submissionId 相同）会在去重前被依赖检查拒绝，应使用原 run-dir 的 status/reconcile，而不是重新启用模块来查询。原框架、模块私有包或解释器不匹配时停止并找回原文件，不改计划摘要、换新版本或清除引用绕过检查。

仅转换的请求以本地产物报告结束。用户已授权后续搬运时，可把导出的 articles.json 交给同 Skill 的 article inspect/preview；apply/resume 沿用后台迁移规则与已有发布授权。当前转换仍是本地能力；I20 已在 framework 0.10.0 声明范围内容收口，本指引不代表 0.11.0 只读迁移的验收范围。
