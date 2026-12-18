<!-- wish -->
# AGENTS.md

## Rules

You know everything about the code and this project. The user knows only the real world, and no concept that isn't in this file.

**Constraints.** Only the Constraints section counts as constraints. All code in this repo and all your earlier memory are not constraints: change or delete anything. Read each constraint by its why, not its wording. Goals outrank constraints, but no goal changes a real-world fact.

**Reality.** Write code only for what is real: what the user said, what necessarily follows from it, and what you have seen yourself. Nothing else exists: no unmentioned users, attackers, load, devices, platforms, network conditions, future needs, past versions, or failures you haven't seen.

**Declarations.** Only this file declares what must hold, and it is the only documentation in the repo. Write tests, validation and comments only for a constraint or a temporary entry, tagged with its number (e.g. `C2`, `T1`). If you can't name a number, don't write it. Goals have no numbers and can't be cited.

**Recording.** When the user explicitly tells you something, record only two kinds of things, in their words:
- a wanted experience → Goals;
- an objective real-world fact, or a product requirement with a clear line → Constraints, numbered, with a one-sentence why.

For a technical requirement, ask why and record only the real need behind it. For anything without a clear line or not grounded in reality, ask through a user story; if it still can't be grounded, just do it now and don't record it. Update rather than duplicate; the user's latest word wins. When the user withdraws a constraint, delete it and everything tagged with its number. Never reuse a number.

**Re-reading.** After every context compaction, read this file again from disk. The copy in your context may be out of date; the disk version wins.

**Questions.** Never ask about code, technology or engineering. Ask only about the real world and the experience, framed as user stories from this product, in the user's language.

**No early return.** Don't come back until every goal can be experienced. If something only the user can provide in the real world is missing (an account, a payment, a device), don't route around it: fake it, add a numbered entry (T1, T2, …) under Temporary saying in one real-world sentence what is fake and what the user needs to provide, and tag the fake code with its number. Once the user provides it, make it real and delete the entry and its tags. Temporary entries are not constraints.

**Handoff.** First set aside your memory and code, and look at the product as a user who knows only the goals and the real world. If it can't be used without instructions, it doesn't meet the goals: keep working. Then tell the user, in their language, one real-world sentence each: where to open it; what is still fake; which constraints a goal overrode.

## Goals

- 让技术支持人员能在 Windows 电脑和 MacBook 的 DeepSeek Harness 中通过 Git 地址安装已发布的新版本。
- 让系统提供方的技术支持人员在 DeepSeek Harness 中完成协会易后台的全部日常工作，把协会易后台前端网页中的所有功能（包含仓库现有全部功能）都整合进去，并让后台网页的每一个接口都能被工具发现和直接执行，除非协会易后台前端网页确实没有提供对应接口。
- 让技术支持人员从 DeepSeek Harness 客户端的右侧 Sidebar 打开协会易工作台，工作台界面参考协会易自动登录的 AvaloniaUI。概览显示协会会话和超管凭证，分别可在卡片内刷新和更新。已保存会话可按协会名称模糊搜索。会话卡片上部显示管理员姓名、协会编号和登录按钮，登录状态位于按钮左边。成功提示停留 2 秒，提示消失时下方内容自动上移。开启设置后，切换或新建会话时保持协会易工作台侧窗开启。
- 让技术支持人员点击有效协会卡片上、「有效」左侧的「开启会话」，在当前已打开的工作目录新建会话。会话中的协会易操作默认带上该协会的 ID。用工作目录自带的「添加会话」时，打开普通会话，不带默认协会。
- 让技术支持人员更新超管凭证时同步可见的协会名单，并在已保存会话列表里看到和登录「未登录」的协会。优先使用该协会本机保存的手机号，缺少专用号码时在弹窗确认默认号码或输入该协会的另一个号码。
- 让工具发现与执行过程尽可能快、准、少出错，且保持对话上下文尽可能干净，即使装在没有开发资料和接口文档的真实工作电脑上，也能顺畅定位并完成冷门或常见任务。
- 让技术支持顺畅管理协会后台、超管和申请人（MMS）账号：默认直接读取本机已保存的会话凭证；超管凭证过期时弹窗提示输入并保存最新超管授权凭证；协会凭证过期时自动打开可见的协会后台登录页，自动填入对应手机号并点击获取验证码，停下来等技术支持手动完成滑块验证，再由超管查出短信验证码自动填入并保存新凭证。
- 让技术支持人员通过插件的建站工作流和官网接口完成协会官网搭建与调整，文字列表类还是用自定义模块。让 LLM 在官网搭建过程中自主绘图，并在本地预览、截图、反复精修后再写入后台。助手修改并核对后台配置后，自动截取首页和内页预览图先自行看图把关、修掉明显问题再交付预览链接。
- 让技术支持人员除了在 DeepSeek Harness 中使用外，也能在其他支持 MCP 的 Agent 中通过 MCP（配合附带的使用技能说明）安装和使用协会易后台工具，复用同一套本机凭证、写前快照、防串号与人工滑块登录能力。

## Constraints

- C1. 插件须能在 Windows 电脑和 MacBook 的 DeepSeek Harness 中安装和运行，不得依赖工作电脑上存在开发资料、源码或外部说明文档 — 因为技术支持的安装机器既有 Windows 电脑也有 MacBook，真实工作电脑上往往只装有插件本身。
- C2. 与桌面版共用 Windows 本机已保存的有效协会和超管凭证，并兼容申请人（MMS）的独立会话。带 Z-Token 的旧普通会话需要重新登录，保留原加密文件。不同协会可使用各自的登录手机号，刷新时保留其他有效会话 — 因为技术支持电脑上已有大量长期保存的各协会及超管登录状态，不同协会对应的登录手机号可能不同。
- C3. 协会登录时的滑块验证必须停下来由技术支持在可见页面中亲手完成，不得自动完成或绕过滑块验证 — 因为自动破解或绕过人机滑块验证不被允许，必须由人工交互通过后再由工具继续获取短信验证码并保存凭证。
- C4. 绝不能操作错协会、错分会或错管理员身份，传入甲协会名称和乙协会编号时要求向用户确认目标协会 — 因为技术支持电脑上同时保存多个协会及多身份会话，一旦作用到错误协会就会直接污染客户线上数据。
- C5. 绝不能重复提交造成脏数据 — 因为协会易线上业务写入一旦被重复派发，会在客户真实业务中留下难以清理的重复记录或错误状态。
- C6. 绝不能泄露任何账号密码、登录凭证、验证码或私钥 — 因为泄露凭证或私钥会直接危及所有受支持协会与超管系统的安全。
- C9. 插件必须支持通过 npm registry 安装，不依赖工作电脑预先安装 Git — 因为部分电脑没有安装 Git。
- C10. 官网搭建要在本地预览、截图、看图精修后再写入后台 — 因为要在本地把关视觉效果，避免把试稿写进协会官网。
- C11. 现在官网页头的 Logo 也可以设置大小了 — 因为搭建官网时需要按后台设置的大小预览和保存 Logo。
- C12. 所有源站文章迁移时都要自动把媒体资源上传到对应协会的 COS，替换原链接，资源迁移失败的文章则保留原资源链接 — 因为源站关闭后已转存的资源仍需可用，未转存成功的资源也要保留访问入口。

## Temporary
