# Skill 安装与分发

安装包名为 `xiehuiyi-automatic.zip`，解压后只有一个同名 Skill 目录。包含统一入口、会话/登录、现有业务工具、接口探查、契约、文档、离线测试，以及 declare、offer-import、cert-image-update 的源码。保留目录结构，不单独复制 SKILL.md。包不是 DeepSeek Harness 原生插件。

## Windows 安装

需要 Node.js 22.13+ 和 npm；自动浏览器登录使用已安装的 Microsoft Edge。Word/名单处理工具另需 Python 3，按具体业务文档安装可选依赖。未随包提供 node_modules 或浏览器；安装 npm 依赖需网络或本机缓存。

在解压目录执行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\xiehuiyi-automatic\scripts\install-skill.ps1
```

默认安装到 `$env:CODEX_HOME\skills\xiehuiyi-automatic`；未设置 CODEX_HOME 时使用 `$env:USERPROFILE\.codex\skills\xiehuiyi-automatic`。脚本先验证包中文件 SHA-256，再复制，执行锁定依赖安装 `npm ci --ignore-scripts --no-audit --no-fund` 和本地入口检查。哈希是完整性校验，不是发行者签名。

安装脚本使用安装目录内 `outputs/npm-cache` 作为 npm 缓存，避免机器级缓存不可写；手动安装如遇同类权限错误，可追加 `--cache ./outputs/npm-cache`。

可指定 `-SkillsDirectory C:\your\skills`；离线仅复制可加 `-SkipDependencies`，随后在安装目录执行上述 npm ci 命令。依赖失败会保留目录并明确报错，不宣称安装完成。根目录依赖供内嵌子工具按 Node 模块解析使用；将子工具单独拆出时需按它自己的说明另行安装依赖。

已有同名目录时安装脚本停止，不覆盖、不删除。升级前保留旧版本及任务目录：相册恢复绑定实现摘要，不能把未完成任务强行交给新版。输出放在任务专用目录，不移除 pending 锁来强制升级。此版本不提供自动迁移。

安装后刷新 Skill 或新建会话，通过 `$xiehuiyi-automatic` 调用。若宿主只支持手动 Skill 目录加载，将解压后的完整目录添加到该宿主支持的位置。未假定宿主能直接导入 ZIP。

## 会话与验证

凭证不随包分发；同一 Windows 用户安装后沿用标准 LOCALAPPDATA 下的 DPAPI 会话缓存。其他用户/电脑需重新登录或使用已有导入流程，不能复制明文令牌。安装脚本不发短信、不登录、不调用生产业务接口。

在安装目录可运行：

```powershell
node xhy.cjs help
npm run catalog:check
npm run test:discovery
npm test
```

源码包保留离线测试需要的公开 `test-fixtures/ssl-test-only.*`；这些是专用测试证书和私钥，禁止用于真实部署。没有包含生产证书、凭证、业务 JSON、HAR、outputs、.git、node_modules 或 xhy-admin-bk。

## 源码快照与跨盘目录

仓库与统一源码包携带 `.gitattributes`，将代码、JSON、PowerShell、Python、Markdown 和 YAML 固定为 LF 换行。Git 的 `core.autocrlf` 不应改变这些文件的检出字节；已有工作目录维护时也应按此规则保存。依赖快照仍计算实际字节 SHA-256，源码修改完成后执行：

```powershell
node scripts/dependency-registry.cjs write
node scripts/dependency-registry.cjs check
```

`npm test` 现在检查已保存快照与当前文件相符，并在隔离 Git 仓库中验证开启 `core.autocrlf` 后检出仍匹配。真实内容改动仍会使旧快照失效；构建不自动刷新快照。源码 ZIP 从当前字节打包，已生成包的 manifest、精确摘要和旧任务绑定继续严格核验，不修改历史包。

源码安装脚本可通过 `-SkillsDirectory` 安装到其他盘符。自包含版本的 `distribution.cjs install --store ...` 与 `skill-pack --out ...` 也支持跨盘；安装仓库或导出目标不得等于来源包目录或位于其内部，包括名为 `..cache` 的内部子目录。安装仍需精确摘要，导出仍需完整 runtime；这两项本地文件操作没有生产业务身份，也不调用业务接口。

## 维护者构建

`packaging/skill-files.json` 是明确文件白名单。新增运行依赖或文档时需审核并更新清单。`scripts/build-skill.py` 用 Python 标准库构建新 ZIP，拒绝符号链接、目录穿越和被排除的路径；生成包内文件哈希清单及包外 SHA-256 文件。不自动打包整个工作区。

```powershell
python scripts/build-skill.py --out outputs/skill-release/xiehuiyi-automatic.zip
```

输出必须是新文件。源文件原样打包，保留契约和任务绑定摘要；安装说明或包清单的新增不修改业务实现。分发前在新的独立目录解压、验证 Skill 格式并执行安装及离线回归，不能用当前仓库已有 node_modules 掩盖缺失依赖。
