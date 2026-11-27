# 接口与验证边界

先读运行根 `docs/协会官网工具使用说明.md`。首页写入使用普通协会会话的 `site-cli.cjs plan/prepare/apply`，参数保存为JSON并由运行器逐步回查。`website-cli.cjs`属于独立超管官网/SSL工具，不是首页入口。通用request仅用于已证实但未封装的查询/契约补证；执行即发请求，不以无日志通用写入替代此工作流。

## 当前专用能力

参数依据优先取当前手册、schema、已有契约及目标站点快照。缺少契约时补查相应前端实现或目标范围内的只读证据，不自行查询其他协会后台、打开其他协会官网试探参数。历史实测只说明能力边界，不作为当前设计样板；用户指定公开参考站也不自动授权访问其后台。

`node site-cli.cjs capabilities [--show-type 数字]` 的v2目录将29种知识条目与实际create/update协议分开。0容器、3文字列表、4图文列表、5图文轮播列表、19富文本已有适配，其余历史样本不是当前执行承诺。状态/删除也只覆盖当前已适配类型，且需已有实例与明确归属。

| 任务 | 专用入口与边界 |
|---|---|
| 盘点及资源元数据 | inspect、assets-inspect；明确查询范围，元数据不证明解码/资产真实性 |
| 离线方案和冻结 | plan、prepare；完整快照、身份、文件摘要和依赖 |
| 写入与未知处理 | apply/resume默认只读，--submit才写；reconcile不重放未知结果 |
| 公共配置/导航 | global/head/普通foot保存已知字段，allowCopy与空navSingleWidth已接入；initializePublicSettings显式初始化null配置（不自动恢复null）；自定义页尾绑定HTML；导航按真实categorySn整树保存 |
| 上传/复用 | assets及reuseReceipt，回查字节后URL回填；未知不重复上传 |
| 验收/恢复/报告 | page-audit、restore-plan/restore-prepare、iteration-init/add/status、report |

完整建站的[公共配置接管流程](staged-build.md)复用以上能力：公共保存与旧顶部/底部清理分为不同运行，后者基于前者已验证的快照。背景图通过assets绑定head.bgImg，导航单独走publicSettings.navigation；不要复制历史案例中绕过旧工具限制的直接写入脚本。

当前参数、能力限制和完成条件统一读运行根操作手册及site-plan.input.json；历史实测按验收档案索引检索。仅有知识条目时先补契约和适配，不因本地工具未编码就声称服务端禁止。showType=1读取协会共享homeSlide，showType=5使用文章栏目；当前site.build不写共享homeSlide条目，多站点影响需独立核对。CSS、内联静态SVG、CSS驱动SVG、SMIL及外部SVG上传分开验证，PNG上传成功不覆盖外部SVG历史拒绝。

## 历史接口证据（不是本工作流的直接写入入口）

以下路径省略 `/admin` 前缀，使用已有签名和会话工具，不手写明文授权头。

| 操作 | 方法与路径 | 参数要点 |
|---|---|---|
| 站点归属 | GET `/infoApp/web/domainSites` | shId；使用响应中的站点 id |
| 模块盘点 | GET `/infoApp/web/getModules` | shId,siteId,parentId；顶层为0 |
| 添加/更新模块 | POST JSON `/infoApp/web/addModule`、`updateModule` | shId,siteId,parentId,showType,settings；更新加id；settings是对象 |
| 上下线切换 | POST FORM `/infoApp/web/updateModuleStatus` | shId,siteId,id；没有目标online参数，不盲重试 |
| 全局/页头/页尾 | GET `/infoApp/web/globalSetting`、`headSetting`、`footSetting` | shId,siteId |
| 保存全局/页头/页尾 | POST JSON `/infoApp/web/updateGlobalSetting`、`updateHeadSetting`、`updateFootSetting` | 对应当前前端保存契约；不把读取对象全量盲写 |
| 保存导航 | POST FORM `/infoApp/web/saveNavBars` | shId,siteId,navBars；navBars为递归categorySn/children的JSON字符串 |
| 官网轮播列表 | GET `/infoApp/homeSlide/list` | shId,page,limit,slideType:1；响应data含count,onlineCount,list；分页读全 |
| 新增官网轮播 | POST JSON `/infoApp/homeSlide/add` | shId,slideImg,articleId,slideTitle,slideType:1,publishStatus:1,link |
| 轮播详情 | GET `/infoApp/homeSlide/detail` | shId,id |

官网轮播 `slideType:1`，小程序为0，不能混用。上述轮播接口按协会作用域，不含siteId；多站点共享影响必须核对。纯图片轮播已验证可使用空 articleId/link。新增可能排到最前，不能认为提交顺序就是显示顺序；按源站要求回查顺序，排序写法未证实时读取前端契约，不猜测。

原生首页轮播模块 `showType:1` 已验证 settings 示例（数值按目标布局调整）：

```json
{"widthType":1,"bannerHeight":"400","bannerWidth":2,"showBannerTitle":0,"showTitlePosition":1}
```

`bannerWidth:2` 在该次实测中与内容区对齐，自动播放取全局 `flipSpeed`，单位秒。只改模块不一定改变图片，图片来自上述官网轮播列表。`showType:9` 是静态广告图，不能替代多图轮播。

全局 `moduleStyle` 在实测保存契约中为 JSON 字符串，与模块的 settings 对象不同。服务端可能归一化空值、布尔值；按业务语义核验，而不是忽略所有差异。具体必填与编码应参考当前保存契约，不把某站的 appletCodeSwitch、floatImage 等值推广为固定默认值。

## 已有证据范围

2026-10-23 在一个协会的单副站完成页头、导航、全局、页尾、文字列表、图文轮播及原生首页轮播的写后回查与公开页面检查。两张原图转存后哈希一致，自动切换、箭头与两枚可见分页点实测通过；旧静态模块停用，其他模块和小程序轮播未变。该证据不代表所有 showType、多站点隔离或全部参数组合都已验证。

历史运行产物仅在原工作区 `outputs/sczyyjkfw-website-1133-20261023/` 和 `outputs/sczyyjkfw-carousel-1133-20261023/`，不作为运行依赖，不分发业务数据或硬编码其中的协会/站点/管理员/模块ID。新任务重新读取目标并生成独立计划。当前W6复用site.build执行器，不维护第二套业务逻辑；最新版本和实测范围见运行根 `docs/实现进度.md`，源码登记不等于正式发布。
