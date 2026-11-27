# 微信文章搬运使用说明

从 `D:/mp_article` 移入微信采集技能、两个根抓取脚本及媒体上传/栏目匹配/开放接口发布的直接依赖。来源文件与原始摘要见 `../upstream.json`。未复制 Cookie、token、COS 配置、业务 JSON、缓存、旧运行目录或虚拟环境。

下列命令从当前仓库根运行；从其他目录运行时给入口及业务文件使用绝对路径。Python 3.10+，基础依赖：

```powershell
python -m pip install -r wechat-article/requirements.txt
python wechat-article/scripts/run_wechat_mp_article_crawl.py --help
```

媒体路线另安装 `requirements-media.txt`；只有选 Patchright 下载恢复时才需要对应浏览器。Python 依赖独立于根 npm 依赖，不由 npm ci 安装。版本固定为当前环境已有版本；本轮验证导入和离线行为，未验证真实上传或浏览器下载恢复。

## 采集和恢复

```powershell
python wechat-article/scripts/run_wechat_mp_article_crawl.py --token <本次token> --cookie-file <本次临时Cookie文件> --publish-max-links 500
python wechat-article/scripts/run_wechat_mp_article_crawl.py --use-existing-links --run-dir outputs/<原任务目录> --token <本次token> --cookie-file <本次临时Cookie文件>
```

默认新建 `outputs/wechat_mp_时间戳`，links、articles、checkpoint、errors 在同目录。脚本位置从自身定位，不依赖旧项目；`--project-dir` 控制相对输入/输出的基准（默认调用目录）。已有链接/正文任务应显式给 run-dir。指定外部正文输入和 run-dir 时使用任务目录中的副本。

链接阶段先串行验证第一页，再最多两线程，0.8 秒间隔加 0.4 秒抖动；正文默认两线程，1.2 秒间隔加 0.8 秒抖动，每 25 篇快照并逐条保存 checkpoint。中断下载最多三轮；删除文章、非文章、解析失败不循环重试。风控会降速，重复风控以 3 退出，不进入上传。

## 接普通协会后台

实时查询身份及栏目，不能沿用文档中的示例 ID。栏目用记录 ID；多管理员或分会补相应参数。

```powershell
node article-cli.cjs inspect --sh-id <协会ID> --out outputs/wechat-categories.json
python wechat-article/scripts/export_article_input.py --input outputs/<任务>/wechat_articles.json --sh-id <协会ID> --category-id <栏目记录ID> --out-dir outputs/wechat-normalized
node article-cli.cjs preview --input outputs/wechat-normalized/articles.json --run-dir outputs/wechat-publish
node article-cli.cjs apply --run-dir outputs/wechat-publish --submit
node article-cli.cjs verify --run-dir outputs/wechat-publish
```

转换完全离线，只写新目录；支持重复 `--category-id`，以及 `--branch-id`、`--admin-id`。默认 draft；用户要求正式发布时转换加 `--publication published`。日期缺失或非法、空正文、来源冲突、错误清单未接受时拒绝转换；日期仅到日时补零点并记录。`--accept-partial` 仅接受旁边 `.errors.json` 的采集缺失，不解除下游媒体检查。

来源身份以微信链接规范化后生成：长链接用 __biz/mid/idx，短链接用路径；忽略跟踪参数，避免旧脚本把所有长链接 oldHtmlId 都当成 `s` 的碰撞。短链接和长链接之间无法离线证明是同一篇，不能混用来重发。输出保留原始 URL、时间和来源审计。

普通后台文章工具详见仓库 `docs/文章搬运使用说明.md`：preview 默认阻止缺失资源，支持默认草稿和 verify/reconcile；音视频、播放器及 CSS 外部资源不在完整搬运范围。需要这些资源时，可按授权先运行原媒体处理再评估 preview 报告；不要用 preserve 隐瞒缺失，也不要宣称转换已扩展后台核验能力。

## 保留的原 COS / appKey 路线

只有选此路线时需要 COS 凭证；通过环境变量 `COS_REGION`、`COS_SECRET_ID`、`COS_SECRET_KEY`、`COS_BUCKET` 提供，或显式 `--cos-config <本地配置>`。仓库只含占位示例，真实配置受 Git 忽略保护。不要复制旧项目的配置或从日志获取凭证。

```powershell
python wechat-article/scripts/run_wechat_mp_article_crawl.py --use-existing-articles --run-dir outputs/<任务> --token <本次token> --cookie-file <本次临时Cookie文件> --upload-cos --shid <已核对的协会ID>
```

上传并改写原任务副本，8 个传输线程、单源站 4 个；默认处理 mpvideo MP4、封面及已处理视频的 poster。失败保留原链接并写 summary，未接受 partial 时阻止发布；缺封面允许，有封面而上传失败则该视频失败。`mp-common-videosnap` 不冒充可解析 iframe。源站下载恢复见 [download-recovery.md](download-recovery.md)。

明确用旧开放接口正式发布时，上述命令加 `--push-articles --app-key <目标appKey> --target-category <唯一叶子栏目名>`。上传授权不自动包含发布。appKey 绑定的协会无法只凭 COS shid 推断，执行前须核对。查询不会自动新增栏目；同名多项不能自动挑一个。此路线没有草稿，也不自动复用后台会话。

旧发布成功 ledger 可防止同任务重复发送，但不作为服务端幂等保证；不明结果留下 pending 并阻止续发，需独立查询核对。`--force-repush` 仅对已确认应重建的成功项生效，不能清除未知写入。不要跨路线重新发布同一批。报告中的 success 仅为接口响应成功，后台状态及公众展示需另查。

## 验证与分发

```powershell
npm run test:wechat
node scripts/dependency-registry.cjs check
```

本轮验证限于离线模拟、转换与可搬移性；未采集真实微信账号、上传 COS 或发布生产文章。模块已列入当前项目来源包和分发清单；未全局安装 Skill，也未发布新版分发。可以整体搬移 `wechat-article/` 作为自包含采集/旧媒体模块；普通后台发布还需要当前主项目的 article-cli 和依赖。
