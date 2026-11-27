---
name: interface-maintenance
description: 维护协会易接口契约与证据，分析本地前端源码或HAR候选、核对已知能力及后端变化。用于接口探查和适配维护，不把未验证候选直接发布为可执行能力。
---

# 接口证据维护

先运行此 Skill 目录中的 `node scripts/tool.cjs where` 获取安装根目录、版本及模式。`xhy capability list/show`、`xhy evidence show <证据ID>`、`xhy catalog validate` 为本地查询。Node 22.13+；本地提取不需要登录。

用 `node scripts/tool.cjs discover extract --format source|har --input <本地来源绝对路径> --out <工作区新报告路径>` 分析材料。提取器只生成候选和参数形态，不联网、不重放HAR、不自动修改ready契约。HAR可能含凭证或个人资料，保留在忽略的工作区，勿复制进Skill或Git。

console 前端静态目录见[控制台接口目录](references/console-api.md)。在此 Skill 目录用 `node scripts/tool.cjs console-api lookup --path <相对路径>` 或 `--name <函数名>` 查询；更新快照用 `console-api extract --input <源码目录绝对路径> --out <工作区新文件> --observed-at YYYY-MM-DD`。无需登录，不联网，提取只写本地新文件。随附目录全部为 static-source、effect=unknown，不是 ready 契约；实际副作用仍需证据确认。

具体维护顺序及发布边界见[契约维护](references/contracts.md)。解释/探查请求只做静态分析和已有授权范围内的只读核验；已明确授权的业务修改可使用证实的方法、编码、目标及身份，网页fixed/required/隐藏入口只是提示，不是服务端拒绝。

普通身份失败时不自动升级超管。GET不等于只读；未知请求的副作用不明确时先补证据。目标归属、字段实例与来源refId有歧义时停止构造请求，运行时动态查询当前协会表单/选项，不能写死历史ID。

实际报告区分候选、离线验证、接口返回成功、业务回查通过，并限定协会/身份/接口范围。超时或非JSON写响应保留unknown，先对账，不重复发送。

独立包是校验过的固定快照，不在安装目录原地改源码。改动回到维护仓库形成新包；原任务使用原登记摘要，只读恢复映射需要明确证据，不能悄悄转用新写实现。
