# 输入与结果

稳定入口为 capabilityId `person.list`，契约为 `admin.person.list.v1`。运行 `xhy capability show person.list` 可以查看绑定、schema引用与证据编号；`xhy evidence show <编号>` 查看证据范围。

args 支持 page、size、keyword，以及已知的 identity、hasLogin 筛选透传。省略筛选时不补默认筛选；明确 false、0 等值不丢弃。透传测试不证明任意枚举被服务端支持，具体业务筛选需有该协会的已知证据。

输入target.shId和identity.branchId/adminId均用字符串。无其他身份时可以省略身份选择器，仍需显式target；多个匹配时补选择器。

输出信封 data 中含 count、total、complete、requests 和报告路径；all=false只表示获取单页，即使当前页数量等于total也不宣称全量。全量检查重复ID、稳定total和分页是否提前结束；服务端未提供快照，不能保证查询期间没有变化。

退出0表示这次命令成功；失败读取本地报告的脱敏诊断，不能把网络失败当作没有个人。只报告任务需要的数据，避免将完整名单或手机号复制到聊天或分发材料。
