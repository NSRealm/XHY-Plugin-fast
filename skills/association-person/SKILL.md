---
name: association-person
description: 在协会易按协会和管理员身份查询个人列表，包括非会员，支持关键词、分页和全量查询并保存本地报告。不用于会员列表或修改照片、会员资料。
---

# 个人列表查询

运行此 Skill 目录中的 `node scripts/tool.cjs where` 核对安装根目录、模式与核心版本。命令路径以 Skill 目录为基准；输出文件使用调用者工作区的绝对路径，不写到已封存安装目录。Node 22.13+；线上会话使用当前 Windows 用户DPAPI缓存。

先用 `node scripts/tool.cjs xhy capability show person.list` 查看能力及证据，再按当前任务创建输入文件：

```json
{
  "target": {"shId": "实际协会ID"},
  "identity": {"branchId": "实际分会ID", "adminId": "实际管理员ID"},
  "args": {"keyword": "查询关键词", "size": 100},
  "all": true
}
```

占位符必须替换为本次核对的字符串ID；不能将样例当目标。多身份不明确时先查会话，不依赖active。input不包含令牌。需要单页时设置all=false并在args给page；全量不得同时给page。更多筛选见[输入与结果](references/query.md)。

执行 `node scripts/tool.cjs xhy operation read person.list --input <绝对输入路径> --out <新的绝对报告路径>`。此命令只读联网，没有submit；服务端完全空data已按实测归一化为空列表，其他结构失配仍停止。它不会自动登录或升级身份。

需要框架隔离路径时，可用 `node xhy.cjs ops person` 或 `node plugins/person/cli.cjs help` 的 `install/submit/status/export`（域插件 `person@1.0.0`，`legacy-isolated` 兼容级），由框架任务监督但凭据和签名请求仍由原执行器持有；需另行安装精确 framework 目录。默认仍使用上面的旧入口。详见 [person 域插件](../../plugins/person/README.md) 与 [迁移记录](../../docs/插件化基础框架-只读业务迁移-个人列表.md)。

stdout是schemaVersion=1摘要，完整个人数据只在本地报告。报告数量、是否完整、分页一致性和查询范围；列表结果没有逐项详情归属核验。个人不等于个人会员，字段名称和选项也不能照抄另一协会。

会话过期返回3，连接结果未知返回4，契约或版本不兼容返回5；读错误没有写入重试的含义。原任务与证据保留，未知接口/枚举不能靠猜测补参数。
