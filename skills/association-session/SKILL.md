---
name: association-session
description: 登录协会易普通协会后台、查看和核验本机多身份会话，或导入登录手机号与超管凭证。用于会话管理，不执行会员、证书或官网业务修改。
---

# 协会会话

先运行此 Skill 目录中的 `node scripts/tool.cjs where`，解析本次安装根目录和核心版本。仓库和独立包使用同一源码；需要 Node 22.13+、Windows，交互登录需要系统 Edge。运行 `node scripts/tool.cjs session help` 查看确切参数，勿假设当前工作目录就是安装目录。

普通身份由 shId、branchId、adminId 区分。先按任务目标执行 `session sessions`；同协会多身份时补全选择器。active 不是目标身份的证明，`status` 及 cached 核验不是本次在线有效的证明。需要在线核验时用 `session verify --sh-id <目标> --branch-id <分会> --admin-id <管理员>`。

登录使用 `session login --chamber <协会全称>`；有已保存手机号就复用，否则根据用户提供的信息显式传入。登录可能发送短信、保存会话，按已有授权执行，不为相同已授权动作重复索要确认。不要自动切换到超管或重新发送失败的业务请求。

若 sessions 为空，先检查当前 Windows 用户的 `%LOCALAPPDATA%\XiehuiyiAdminTools\chamber-sessions`、旧 session.dpapi/active-session.dpapi。文件存在或DPAPI访问失败时先排查权限与身份，不能直接要求重新登录。读取缓存不会将其包含到分发包。

需导入手机号、超管凭证、清除或迁移缓存时，读取[凭证与缓存](references/credentials.md)。不打印令牌、Cookie、验证码或私钥。

这个 Skill 使用已有登录 CLI，不属于 person.list/album.create 业务能力。报告分别说明缓存存在、缓存核验命中或本次在线通过。未知业务路径交由接口证据维护流程，不能以菜单隐藏认定服务端禁止。

安装升级不改变正在执行的业务任务绑定。已有任务使用其登记的原版本回查/恢复，不能仅凭此 Skill 的新文本重放写入。
