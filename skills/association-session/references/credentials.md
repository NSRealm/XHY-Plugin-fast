# 凭证与缓存操作

`node scripts/tool.cjs session` 后的参数完全沿用 shy-api。凭证与安装包分开保存在当前 Windows 用户的 DPAPI 目录；不将真实凭证放在命令行或计划文件。

- mobile-import：stdin JSON 只含 mobile；mobile-status 脱敏查看；mobile-forget 只清除保存手机号。
- super-import：stdin JSON 含 token、zToken；super-forget 仅清除超管缓存。它不替代普通业务会话。
- import-sessions --session-dir：显式导入旧目录，保留来源、不覆盖，重复导入遵循删除标记。
- use --sh-id，必要时 branch-id/admin-id：修改本地默认身份。普通业务仍显式选目标。
- forget 加身份选择器：清除匹配会话；先确定用户想清除的身份，不能把它当一般排障步骤。

读取和导入失败保留原缓存。实际接口返回权限或会话错误时，停止该请求；登录成功也不表示之前未知写入未发生。
