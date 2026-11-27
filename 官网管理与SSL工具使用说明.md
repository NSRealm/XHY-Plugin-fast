# 官网管理与 SSL 部署工具

入口 `website-cli.cjs`；模块 `website-api.cjs`、`ssl-deploy.cjs`。复用 `super-session.cjs` 的共享 DPAPI 超管凭证，不切换普通协会会话，不经过仅支持字段接口的 `super-api.cjs`。

先运行 `npm install` 安装包含 COS SDK 的依赖；超管凭证导入沿用 `import-super.ps1`。查询直接执行，所有配置写入和 SSL 上传部署默认预览，追加 `--submit` 才执行。

```powershell
node website-cli.cjs list --params website-list.params.json
node website-cli.cjs domain --params website-domain.params.json
node website-cli.cjs domain --params website-domain.params.json --submit
node website-cli.cjs ssl --params ssl.params.json
node website-cli.cjs ssl --params ssl.params.json --submit
node website-cli.cjs verify-ssl --params ssl.params.json
```

参数文件需自行创建，UTF-8 JSON：

| 命令 | 参数示例 |
|---|---|
| list | `{"page":1,"limit":10,"domainName":"example.com"}` |
| domain | `{"siteId":"123","name":"协会全称","domain":"www.example.com","source":"阿里云"}` |
| https | `{"siteId":"123","openHttps":1}` |
| baidu | `{"siteId":"123","passedBd":1}` |
| push / get-baidu-code | `{"siteId":"123"}` |
| set-baidu-code | `{"siteId":"123","bdCode":"标签码"}` |
| set-baidu-stat | `{"siteId":"123","bdStatCode":"统计码"}` |

`siteId` 是官网记录 ID，不是协会 `shId`。list 支持 page、limit、chamberName、domainName、sslTime、openHttps、passedBd，具体语义见接口探查文档。配置接口目前依据前端契约实现，尚未对所有写操作实测。

SSL 参数（示例占位值，需替换）：

```json
{
  "siteId": "123",
  "domain": "www.example.com",
  "yunType": "阿里云",
  "certFile": "C:/certificates/example.pem",
  "keyFile": "C:/certificates/example.key"
}
```

部署口令由 `XHY_DEPLOY_PASSWORD` 环境变量提供，不写入参数文件、仓库或日志。可用 PowerShell 隐藏输入设置，结束后移除变量：

```powershell
$sslSecret = Read-Host 'SSL 部署口令' -AsSecureString
$sslPtr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sslSecret)
try {
  $env:XHY_DEPLOY_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($sslPtr)
  node website-cli.cjs ssl --params ssl.params.json --submit
} finally {
  Remove-Item Env:XHY_DEPLOY_PASSWORD -ErrorAction SilentlyContinue
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($sslPtr)
  $sslSecret.Dispose()
}
```

部署前检查域名、证书有效期、私钥匹配，并查询官网列表核对站点 ID、域名及来源。当前凭证查不到目标记录时停止；人工确认对应关系后可在参数文件增加 `"confirmSite":true`，仅允许缺失记录，已查到的冲突记录仍会阻止部署。列表查询失败也不会跳过。

预览不联网、不上传。提交后通过 `/resource/cos/authV2` 获取临时凭证，上传到已探查的生产 COS Bucket/Region，再调用独立 `webDeploy/addHttps`。该部署服务按既有协议用 GET 查询参数传口令，工具不打印请求地址或证书私钥地址。COS 上传失败可能遗留已上传对象，工具不自动删除；部署请求不自动重放。

实际完成以线上 TLS 验证通过且指纹匹配为准，而非单看 errno。接口返回不确定时仍尝试核验；未确认则退出码 2，可稍后使用 verify-ssl 单独复查，不要直接重复部署。参数/请求错误退出码 1，成功及预览为 0。工具不会开启 HTTPS 开关、部署 HTTP 站点或修改百度状态，除非显式使用对应命令。

测试运行 `node --test website-tools.test.cjs`，使用模拟网络和 `test-fixtures/ssl-test-only.*` 的自签名测试证书；测试私钥是公开、无生产用途的专用样本，不能用于真实站点。新工具本身尚未执行真实生产部署。
