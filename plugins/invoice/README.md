# 会费发票域插件（`invoice@2.0.0`，原生 `isolated` 试点）

首个完全脱离旧 CLI、原生运行在 `@xhy/framework` `xhy-bus/1` 协议与 `ServiceBroker`（`xhy-admin` 提供者）上的生产业务域插件，共 **3 个操作**（只读 3 / 写入 0）。

- **执行边界**：全部 3 项操作均为 `isolated`（无 `legacy-isolated` 壳、无子进程调用根 `*-cli.cjs`、worker 进程零凭据/零 `LOCALAPPDATA` 访问）。
- **依赖服务**：`xhy.identity/v1`、`xhy.admin.read/v1`（由宿主 `ServiceBroker` 的 `xhy-admin` 平台服务提供者在受信任进程内完成 DPAPI 解密与签名 HTTP 请求）。
- **提交要求**：提交时须显式传入 `--identity <identity.json>`（如 `{"kind":"association","shId":"<协会ID>","branchId":"0","adminId":"<管理员ID>"}`），Profile 中配置 `platformProviders`（见 `profile.example.json`）。

## 快速发现（两级渐进）

```powershell
# 第 1 级：查看本域操作列表（支持 --effect read|write 与 --group）
node plugins/invoice/cli.cjs ops
# 第 2 级：按需展开单个操作的输入/输出 Schema 与生效限额
node plugins/invoice/cli.cjs op-schema --operation orders.list
```

## 操作清单

| 操作 ID | 读写 | 分组 | 执行器 | 并发 / 超时 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `detail` | READ | `core` | `isolated` | 4 / 60s | 发票详情原生只读模块（invoice.detail.inspect） |
| `orders.list` | READ | `orders` | `isolated` | 4 / 60s | 服务订单/开票状态原生只读模块（invoice.orders.list） |
| `orders.export` | READ | `orders` | `isolated` | 4 / 60s | 会费/发票订单原生只读导出模块（invoice.orders.export） |
