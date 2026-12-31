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
- 让技术支持人员从 DeepSeek Harness 客户端的右侧 Sidebar 打开协会易工作台，工作台界面参考协会易自动登录的 AvaloniaUI。提高工作台上方的空间利用率，让协会名称搜索框更醒目。取消标签栏，概览下方直接显示协会搜索框和会话列表。概览显示协会会话和超管凭证，分别可在卡片内刷新和更新。在工作台概览增加默认手机号设置入口，协会卡片上显示脱敏手机号，支持单独修改或恢复使用默认号码。已保存会话可按协会名称模糊搜索。会话卡片上部显示管理员姓名、协会编号和登录状态。成功提示停留 2 秒，提示消失时下方内容自动上移。开启设置后，切换或新建会话时保持协会易工作台侧窗开启。
- 让技术支持人员点击有效协会卡片上、「有效」左侧的「开启会话」，在当前已打开的工作目录新建会话。会话中的协会易操作默认带上该协会的 ID。用工作目录自带的「添加会话」时，打开普通会话，不带默认协会。
- 在 Windows 和 MacBook 上，让插件开启的协会后台浏览器常驻，像自动登录桌面版一样，统一点击协会卡片的空白处或协会名称操作。未登录的协会直接点击卡片登录，失效会话就重登，有效会话就直接打开后台，再点切回原窗口，关掉后可用已保存的登录状态重开。去掉「登录」「重新登录」和「打开后台」按钮，保留「开启会话」来新建 Harness 对话。
- 协会易后台升级后，协会卡片、Harness 和 MCP 调用都要像 AvaloniaUI 一样自动适配新版本。原凭证仍有效时继续使用，只有凭证真正失效时才需要重新登录。
- 让技术支持人员打开工作台、点击「刷新会话」或更新超管凭证时自动同步全部可见的协会名单，并在已保存会话列表里看到和登录「未登录」的协会。优先使用该协会本机保存的手机号，缺少专用号码时在弹窗确认默认号码或输入该协会的另一个号码。
- 让工具发现与执行过程尽可能快、准、少出错，且保持对话上下文尽可能干净，即使装在没有开发资料和接口文档的真实工作电脑上，也能顺畅定位并完成冷门或常见任务。
- 结合 CodeToSummary-v2 最新的 833 条验收结果和协会易前后端源码，解决模型找错接口的问题。继续优化通用的业务对象识别和口语动作归一化，优先解决新增误推荐删除、跨业务误选和继续教育课程混淆的问题。重点优化通用业务语义匹配和候选排序，减少对特定表达规则的依赖。重点优化业务对象之间的层级关系、单条与批量操作区分，以及新增与修改方向的匹配权重。重点优化冷门接口的语义覆盖，利用已核实的接口行为、必填参数和父子对象关系进行候选重排序，并核实展会报名单位是否存在真正对应的后台接口。重点优化操作范围、业务归属和冷门接口的语义召回。重点优化业务对象的上下文消歧、口语动作识别和候选操作范围校验。引入基于已核实业务行为的语义检索与混合排序，减少对手工表达规则的依赖，保留现有安全过滤机制。重点优化跨业务候选排除、批量操作范围及参数语义匹配。重点引入基于接口输入、输出和业务对象关系的语义召回，同时加强操作意图识别。保留原 36 道、十批各 40 道和三批各 20 道题作为回归集，通过使用全新目标接口的独立口语盲测对比优化前后的检索准确率。继续核对剩余 133 个接口的路由匹配、182 个接口的参数缺项和 1001 个接口的读写属性，单列缺少证据的入口。继续核对这 114 个只有前端依据的接口，看看哪些是后台页面实际在调用的，哪些只是定义了接口但已经没有使用，再排查有没有被其他接口替代的情况。
- 让模型能准确区分超管字段池、会员字段池、个人字段池和单位字段池，搞清楚删除字段时的影响范围，并选择正确的接口。
- 让技术支持在 Windows 和 MacBook 上顺畅管理协会后台、超管和申请人（MMS）账号。默认直接读取本机已保存的会话凭证。在 DeepSeek Harness 中，超管凭证过期时由客户端内置弹窗提示输入并保存最新超管授权凭证。协会凭证过期时自动打开可见的协会后台登录页，自动填入对应手机号并点击获取验证码，自动尝试完成拼图滑块验证；自动验证未通过时继续等待技术支持在可见页面手动完成，再由超管查出短信验证码自动填入并保存新凭证。插件捕获并保存协会会话凭证的速度尽量对齐 AvaloniaUI，保存成功后直接更新工作台对应卡片。申请人登录时，`login_mms` 能在它自己的临时窗口中成功捕获并保存会话。
- 让技术支持人员通过插件的建站工作流和官网接口完成协会官网搭建与调整，文字列表类还是用自定义模块。让 LLM 在官网搭建过程中自主绘图，并在本地预览、截图、反复精修后再写入后台。助手修改并核对后台配置后，自动截取首页和内页预览图先自行看图把关、修掉明显问题再交付预览链接。
- 让技术支持人员除了在 DeepSeek Harness 中使用外，也能在其他支持 MCP 的 Agent 中通过 MCP（配合附带的使用技能说明）安装和使用协会易后台工具，复用同一套本机凭证、写前快照、防串号与自动滑块登录能力。
- 把 xiehuiyi-automatic 中几个独立大型流程型 skill 工具化转化成当前插件项目的 workflow，让技术支持人员直接完成任职导入、证书图片更新和项目申报。
- 让技术支持人员在工作流中查询小程序具体页面，区分哪些确实无需参数、哪些是参数提取遗漏、哪些不能独立打开，并调用超管接口为该协会的小程序页面生成二维码。根据投票评选名称、题目名称和选项名称自动查询对应的小程序页面路径并生成二维码。
- 让技术支持人员在 Windows 和 MacBook 上迁移微信文章时能自动找到并启动可用的 Python，缺少时看到明确提示，沿用现有协会身份和 COS 上传保护。
- 让服务器管理员统一部署和更新 Linux DSH Web，技术支持人员用手机、平板或电脑打开同一个不带 Token 的固定网址，用自己的超管账号登录一次，就能进入无桌面 Linux 服务器上自己的 DSH Web，自动同步协会名单。在协会易工作台管理登录状态、搜索协会和开启会话，通过会话操作超管和协会后台接口。登录结束自动释放浏览器资源，多人使用时各自的账号凭证和会话相互隔离。

## Constraints

- C1. Windows 和 MacBook 共用同一个安装包，同时兼容 DeepSeek Harness 0.3.x 和 0.4.x，确保 Windows 现有功能不受影响，不得依赖工作电脑上存在开发资料、源码或外部说明文档 — 因为技术支持需要在两种电脑和两个版本的客户端中使用同一套插件，真实工作电脑上往往只装有插件本身。
- C2. 确保 Windows 已保存的凭证不受影响，与桌面版共用本机已保存的有效协会和超管凭证，并兼容申请人（MMS）的独立会话。带 Z-Token 的旧普通会话需要重新登录，保留原加密文件。不同协会可使用各自的登录手机号或恢复使用默认号码，在卡片上只显示脱敏手机号，刷新时保留其他有效会话 — 因为技术支持电脑上已有大量长期保存的各协会及超管登录状态，不同协会对应的登录手机号可能不同。
- C4. 绝不能操作错协会、错分会或错管理员身份，传入甲协会名称和乙协会编号时要求向用户确认目标协会 — 因为技术支持电脑上同时保存多个协会及多身份会话，一旦作用到错误协会就会直接污染客户线上数据。
- C5. 绝不能重复提交造成脏数据 — 因为协会易线上业务写入一旦被重复派发，会在客户真实业务中留下难以清理的重复记录或错误状态。
- C6. 绝不能泄露任何账号密码、登录凭证、验证码或私钥 — 因为泄露凭证或私钥会直接危及所有受支持协会与超管系统的安全。
- C9. 插件必须支持通过 npm registry 安装，不依赖工作电脑预先安装 Git — 因为部分电脑没有安装 Git。
- C10. 官网搭建要在本地预览、截图、看图精修后再写入后台 — 因为要在本地把关视觉效果，避免把试稿写进协会官网。
- C11. 现在官网页头的 Logo 也可以设置大小了 — 因为搭建官网时需要按后台设置的大小预览和保存 Logo。
- C12. 所有源站文章迁移时都要自动把媒体资源上传到对应协会的 COS，替换原链接，资源迁移失败的文章则保留原资源链接 — 因为源站关闭后已转存的资源仍需可用，未转存成功的资源也要保留访问入口。
- C13. 源码注释可能不正确，不能盲信源码注释 — 因为模型要依据前后端实际执行的行为选择接口，避免把有副作用的操作当作查询。
- C14. `D:\xhy-main\xhy` 中是最新的源码，协会易管理后台网页最新源码已拉到 `D:\xhy-main\console`，`D:\xhy-main\mina` 是最新的小程序源码，DeepSeek Harness 源码在 `F:\DEEPSEEK HARNESS` — 因为核对工作流和插件兼容性要以后台实现、管理页面实际传参、小程序的实际跳转逻辑和 Harness 的实际行为为准。
- C15. 通过右侧工作台开启的会话，名称按「协会名+时间」生成，时间取年月日，年只保留最后两位，后面补上「-时分秒」 — 因为同一协会同一天可能开启多个会话，需要按开启时间区分。
- C16. 保留原 289 页编号（含 P289「会议议事」），加入 P290 证书「申请记录」，全部 290 个小程序页面的路径和参数都要整理成可查询的源数据 — 因为技术支持人员需要继续按原编号找到具体页面并生成能打开该页面的二维码。
- C17. 小程序页面路径不带 `.html` — 因为超管的出码接口不接受带 `.html` 的路径。
- C18. 建站时页脚（底部配置）默认使用自定义样式，根据官网整体风格单独设计，页脚中需保留“本站由[协会易](https://www.xiehuiyi.com/)提供技术支持” — 因为页脚要与官网风格一致，并让访客能从技术支持署名打开协会易官网。
- C19. 在 Windows 和 MacBook 上点击有效会话卡片时，在同一个窗口恢复登录状态并打开协会后台 — 因为先打开再关闭临时窗口会让浏览器闪一下才显示后台页面。
- C20. 协会易工作台的会话卡片应使用协会全称，不使用也不保存简称 — 因为技术支持人员需要按协会全称查找和核对要打开的协会。
- C21. 打开工作台和点击「刷新会话」时，如果本机已有有效的超管凭证，就自动同步全部可见的协会名单，无需重新录入超管凭证 — 因为技术支持人员需要直接找到尚未登录过的协会。
- C22. 点击「开启会话」后，右侧工作台的会话列表保持原来的搜索关键词、页码和滚动位置，不要重置 — 因为技术支持人员需要在新会话里从原来的位置继续查看协会列表。
- C23. 删除 Edge 启动方式，Windows 和 MacBook 统一使用 Google Chrome，未安装时给出明确提示 — 因为技术支持人员需要在两种电脑上使用同一种浏览器打开后台、登录和预览官网。
- C24. 独立 MCP 客户端无需系统原生弹窗，使用本机已有的超管凭证或仅供当前会话使用的临时凭证 — 因为使用 MCP 时通常不需要超管登录，技术支持也不会用 MCP 部署 SSL 证书。
- C25. 把接口搜索和改前快照从工作台界面去掉，保留底层能力 — 因为技术支持人员在工作台上几乎用不上这两块内容，仍需在对话中搜索接口、查看和还原改前快照。
- C26. Web 端同时打开多个标签页时，在哪个标签页发起的操作就在哪个标签页弹窗 — 因为技术支持人员需要在发起操作的页面确认登录手机号或输入超管凭证，避免在其他页面误操作。
- C27. 在弹窗输入账号密码，调用超管的 login 接口，登录成功后自动保存超管凭证 — 因为目前都是由技术支持手动粘贴的超管凭证。
- C28. 超管账号密码登录和协会后台登录一样自动尝试一次拼图滑块验证，未通过时在 Windows 和 MacBook 上用可见窗口等待人工完成，Linux 按 C35 结束本次登录 — 因为登录超管账号时应与协会后台登录保持一致，不要求技术支持每次手动拖滑块。
- C29. 默认不勾选记住密码，勾选后登录成功再将超管用户名、手机号和密码加密保存到本地，超管凭证过期时自动重登，只有账号、手机号或密码错误时再弹窗提示重新输入 — 因为技术支持希望登录信息只输入一次，临时故障时不用重复录入。
- C30. 工作台概览的「超管凭证」一行不显示用户名和手机号 — 因为这样能使得这行文字对齐。
- C31. 登录超管的浏览器在后台运行，Windows 和 MacBook 上需要人工介入时才显示原窗口 — 因为技术支持不希望登录或凭证过期重登时打断正在进行的工作。
- C32. Windows 和 MacBook 上由插件开启的 Chrome 浏览器要像 `D:\xhy-AutoLogin-AvaloniaUI` 开启的浏览器一样可以正常下载文件 — 因为技术支持人员需要在浏览器关闭后仍能找到并打开从协会后台下载的文件。
- C33. Linux 上仅通过 DSH Web 会话操作超管后台接口和协会后台接口，不提供保持开启的后台浏览器操作页面 — 因为技术支持可能通过手机访问 DSH Web，需要直接在对话中处理业务。
- C34. 每个技术支持人员都有自己独立的超管账号。不同技术支持人员的账号凭证、会话和临时浏览器相互隔离 — 因为多人使用同一台服务器时，每个人只能查看和操作自己的账号及会话。
- C35. Linux 上超管登录和协会后台登录都使用原生无界面 Chrome，获取凭证后自动关闭。需要人工验证时提示本次登录未完成并关闭，不提供人工验证入口 — 因为登录结束就要释放服务器资源，技术支持无需在手机上接管服务器浏览器。
- C36. Linux Web 使用同一个不带 Token 的固定访问链接。打开时如果当前浏览器没有有效的登录状态，就立即显示超管登录窗口，登录前不允许使用 DSH Web — 因为技术支持需要在不同设备上打开同一个网址，拿到链接本身不能获得任何人的访问权限。
- C37. Linux DSH Web 独立为一套服务器部署方案，由服务器管理员显式启动、集中配置和更新。Windows、macOS 和 Linux 继续共用一个 Git 仓库、一套核心业务代码和一个 npm 安装包 — 因为服务器需要长期为多人提供服务，桌面用户安装或更新插件时不应启动服务器，各端的业务规则也要保持一致。

## Linux Web 使用体验设计

**交付状态**　Linux Web 在 `feat/linux-web` 分支开发。独立服务器部署和统一登录入口（C36、C37）已有本地实现，在 WSL 2 用两位虚构人员、两个 Linux 用户和两版 DSH 完成离线联调。统一入口和由它管理的个人实例已启用 C28 的一次自动滑块尝试，未通过即结束登录。真实超管登录、协会登录和手机实机验收仍待完成（T2）。已发布的 1.19.2 安装包仍只支持 Windows 和 macOS。

### 统一登录入口

技术支持用手机、平板或电脑打开同一个 HTTPS 网址，例如 `https://dsh.example.com/`。无需复制服务器启动时打印的带 Token 链接，也无需安装桌面客户端、浏览器扩展或本地助手。

没有有效登录状态时，当前页直接显示「超管登录」窗口。输入本人的超管账号、手机号和密码，点「登录」。登录成功后直接进入自己的 DSH Web，自动保存本人的超管凭证并同步可见协会，无需再到工作台登录一次。文件和终端仍按 DSH 的权限设置开放。

| 使用情形 | 页面表现 |
| --- | --- |
| 未登录、取消登录或验证失败 | 停留在登录页并按原因提示。关闭弹窗、刷新或打开收藏的会话地址都看不到工作区、对话、文件或终端，也不能调用工具。 |
| 已登录，在同一浏览器刷新或新开标签页 | 登录状态有效时直接进入本人的工作区。 |
| 从电脑换到手机，或把网址发给同事 | 新浏览器需要独立登录。本人登录后可继续原来的对话，同事登录后只看到自己的工作区。 |
| 点击「退出登录」或本次访问过期 | 当前浏览器的所有标签页都回到登录页，后退不能恢复原页面。其他设备独立登录的会话不受影响。换人使用时先退出，再用另一账号登录。 |

登录窗口的「保持登录状态」默认不勾选。勾选后，关闭并重新打开这个浏览器，在有效期内仍可直接进入。工作台的「记住密码」只用于超管业务凭证过期后自动重登。即使服务器记住了密码，新设备或已退出的浏览器仍要本人登录。

### 从手机、平板或电脑开始工作

登录后，从右侧栏打开「协会易工作台」。工作台用于管理凭证、查找协会和开启会话。业务查询和修改都在对话中完成，结果直接回到该会话。

例如，在手机上搜索协会全称中的几个字，核对协会编号、分会和管理员，点「开启会话」，输入「查一下本月新增了多少会员」。服务器用该身份的有效凭证查询，手机上直接看到结果。凭证有效时，服务器无需启动 Chrome，手机也无需打开新标签页。

### 工作台与协会卡片

概览保留「协会会话」「超管凭证」和默认手机号设置。打开工作台、刷新会话或更新超管凭证后，用有效的超管凭证同步全部可见协会，包含未登录的协会。窄屏上允许全称换行，状态和操作按钮直接可点，无需鼠标悬停。手机号只显示脱敏值，可单独修改或恢复默认号码。

| 卡片状态 | 主操作 | 点击后的结果 |
| --- | --- | --- |
| 未登录 | 登录协会 | 优先使用本人的协会专用号码。没有时，在当前页确认默认号码或输入其他号码。登录成功后原卡片变为「有效」。 |
| 已过期、需重新登录 | 重新登录 | 用原目标身份重新登录。核对并保存成功后更新原卡片，其他协会的有效凭证不变。 |
| 有效 | 开启会话 | 在当前工作目录新建「协会名+年月日-时分秒」对话，年份保留两位，默认带入协会、分会和管理员身份。保留搜索词、页码和滚动位置。 |
| 登录中 | 显示进度，可取消 | 重复点击不再启动登录或发送短信。结束后恢复对应操作。 |

点击名称或卡片空白处不会打开后台。登录成功后由本人点「开启会话」，不会自动新建对话。工作目录自带的「添加会话」仍创建不带默认协会的普通对话。Linux 首版只开放超管和协会后台接口，不提供申请人（MMS）登录、后台网页操作或远程浏览器下载列表。

### 超管凭证与登录提示

超管凭证概览只显示状态。进入工作台后，点「更新」可在当前页输入本人账号、手机号和密码，也可在专用输入框粘贴本人的已有授权凭证。只有能核实为当前登录人的凭证才可保存。粘贴凭证不能用于登录统一入口或切换人员。「记住密码」默认不勾选，只有勾选且登录成功才加密保存账号信息。清除记住的密码不影响仍然有效的凭证。不要把密码、验证码或授权凭证发到对话中。

超管账号密码登录和协会登录均由服务器临时启动无界面 Chrome，并自动尝试一次共享拼图滑块验证。需要补充账号或确认手机号时，只在发起操作的标签页弹窗。自动尝试后仍未通过或登录网站要求人工验证时，本次登录结束，不显示验证页面或等待接管。

| 情况 | 发起页的反馈与后续处理 |
| --- | --- |
| 登录成功 | 显示「超管凭证已更新」或「协会登录成功」，2 秒后收起提示。超管更新后同步名单，协会登录后刷新对应卡片。 |
| 需要本人完成验证 | 自动尝试一次滑块仍未通过时，提示「本次登录未完成，需要人工验证。Linux Web 暂不支持人工验证，登录浏览器已关闭。」保留原记录，停止本次任务，不自动反复尝试。 |
| 超管账号信息明确有误 | 提示「超管账号、手机号或密码有误，请核对后重新登录。」暂停该账号的自动重登，允许本人重新输入。 |
| 网络中断、超时、取消或服务异常 | 按实际原因提示登录未完成。保留原记录和自动重登设置，不把临时故障当作密码错误或凭证过期。 |
| 登录身份不符或凭证保存失败 | 提示未更新凭证，停止后续操作。不覆盖原凭证，不将卡片标为新登录成功。 |

### 多人、多标签页和凭证过期

每人只能使用自己的凭证和会话。同一人同时使用手机和电脑时，账号输入与手机号确认只交给发起页。已登录的多个页面为同一身份同时触发业务重登时，其他页面等待同一次登录结果。发起页关闭或断线时取消尚未完成的登录，其他页面不能接管。

在已登录的个人实例内，直接使用有效的业务凭证。后台明确告知过期后，超管已记住密码并启用自动重登时自动登录，否则提示本人更新凭证。协会按原身份和手机号规则自动重登。能确认是同一身份时，只读查询最多补查一次。已发送的修改不自动重发，结果不明时提示先核对。在个人实例中输入另一超管账号时，停止原任务并提示从统一入口换人登录。新账号不能接续原任务。

## Linux Web 实现方案

### 三种使用方式与共享核心（C1、C2、C9、C24、C33、C37）

当前 Git 仓库只维护一个插件项目，统一版本号和发布流程，通过同一个 npm 安装包 `shanghuiyi-admin-tools` 交付。下表中的名称用于区分使用方式，三者共用同一套核心业务代码。

| 使用方式 | 谁负责安装和更新 | 运行方式 |
| --- | --- | --- |
| XHY Desktop（Windows、macOS） | 技术支持人员在自己的电脑上安装和更新插件 | 随 DSH 客户端运行，沿用本机凭证、可见登录、常驻后台窗口、切回和下载。 |
| XHY Web（Linux DSH Web） | 服务器管理员统一部署和更新，技术支持人员使用浏览器访问 | 统一登录入口独立运行，每人拥有自己的 DSH Web 实例。关闭手机或电脑上的浏览器不停止服务器。 |
| XHY MCP（独立 MCP） | 使用者在所用的 MCP 客户端中配置 | 沿用独立 MCP 的工具、凭证和交互方式，无需经过 Linux Web 统一登录入口。 |

**共享核心。** 接口目录、语义检索、请求签名、版本适配、名单同步、会话绑定、身份核对、写入防重、快照和回执只维护一份实现。业务工作流按各端支持范围复用。桌面客户端与 Linux 的个人实例加载同一个 DSH 插件，共用工作台和会话工具。

**平台模块。** `dsh-plugin/src/platform/` 根据插件所在主机和运行入口按需加载实现。Windows 和 macOS 复用现有桌面模块和文件路径，分别沿用 DPAPI 和钥匙串，保留原有目录、加密格式和已保存凭证。Linux 个人实例负责本人的凭证保护、临时无界面登录与资源回收。工作台和工具读取服务端提供的能力，服务端执行时再次核对。用 Windows 电脑访问 Linux 服务器时仍使用 Web 模式。

### Linux DSH Web 独立服务器部署（C1、C5、C9、C24、C34–C37）

1. **安装与配置。** 服务器管理员在无桌面 Linux x64 上安装同一份 npm 包，单独配置固定 HTTPS 网址、人员与实例的对应关系、个人数据目录和密钥来源。服务器部署配置与桌面插件设置分开维护。
2. **安装边界。** 安装或升级 npm 包本身不注册或启动 Linux Web 服务，不自动开放监听端口。桌面插件和独立 MCP 不加载 Linux Web 服务器模块，也不要求提供服务器配置。
3. **启动与运行。** 管理员为每人启动独立的 DSH Web 实例，并为这套部署启动一个统一登录入口。入口作为独立服务长期运行，负责登录、访问授权、会话失效和请求转发。个人实例中的插件负责工作台、会话和业务操作。关闭标签页或退出个人账号不停止公共服务。
4. **集中更新。** 管理员从统一发布的版本中选择部署版本。更新前暂停接收新任务，保留个人配置、数据和写入回执。统一更新登录入口和每个 DSH 实例中的插件，核对登录、人员隔离和工作台后恢复访问。技术支持人员继续使用原网址，无需在手机或电脑上安装更新。

**开发与发布。** 在 `feat/linux-web` 分支完成 Linux 服务器功能和专项测试。合并前同步主开发分支，打出一份候选 npm 包。用同一份包分别验收 Windows、macOS 桌面客户端、Linux Web 服务器和独立 MCP。各项通过后合并回主开发分支，沿用统一发布流程。

#### 管理员启动与更新（C6、C9、C34、C36、C37）

1. 在 Linux x64 上安装 Node.js、DSH 和 Google Chrome。将同一份候选包安装到服务器命令目录，并以每位技术支持对应的 Linux 用户执行 `dsh plugin --profile web add <同一份候选包的绝对路径>`。用 `xhy-web --help` 查看入口配置示例。安装不会启动服务。
2. 每个个人实例使用独立的非 root 用户、主目录、DSH Web 配置和工作区。通过该实例的 `$CREDENTIALS_DIRECTORY/xhy-admin.key` 提供独立的 32 字节密钥，个人数据目录权限为 `0700`。另为每人准备独立的运行目录，例如 `/run/xhy/person1`，属主为该用户，属组为入口服务专用组，权限为 `2750`。入口服务以该组为主组，个人用户不加入该组。
3. 以个人用户运行 `xhy-web instance 123 /run/xhy/person1`，其中 `123` 替换为超管主键。个人实例内部启动仅监听回环地址的 DSH，入口通过运行目录内的 `auth.sock` 和 `web.sock` 连接。启动链接不对外打印。保留个人目录、绑定编号及原密钥，不能将原目录改配给其他人员。
4. 入口使用独立的非 root 服务账号。配置文件中的 `origin` 是对外的 HTTPS 源地址（例如 `https://dsh.example.com:8443`，末尾不加斜杠），`listen` 是监听地址，默认仅本机。`cert`、`key` 分别指定证书链和私钥文件。`people` 的每项包含字符串超管主键 `id`、数字 Linux 用户编号 `uid` 和个人运行目录绝对路径 `dir`，三者均不能重复。先运行 `xhy-web check /etc/xhy/web.json`，通过后用 `xhy-web serve /etc/xhy/web.json` 启动。只将入口网址交给技术支持。
5. 可用 systemd 分别管理入口和各个人实例。调整 `people` 后向入口发送 `SIGHUP`，已移除或变更归属的人员在所有设备上退出。清单无效时暂停全部访问，修复后重新加载。其他配置变更需重启。更新时先停入口，再停个人实例，统一安装同一版本，按上述顺序恢复服务。入口重启后需重新登录。

**会话有效期**　未勾选「保持登录状态」时只签发浏览器会话 Cookie，服务端默认有效 8 小时。勾选后默认有效 7 天。管理员可以分别设置 `sessionMinutes` 和 `rememberMinutes`。入口在内存中保管 DSH 会话凭据，退出、过期或撤权后立即丢弃对应凭据并断开连接。当前没有调用 DSH 的跨设备注销接口。浏览器内的工作区路径只用于识别旧页面，单独复制不能获得访问权。

### 统一登录入口与人员隔离（C4–C6、C26、C27、C29、C33–C37）

**访问路径。** 浏览器只访问统一的 HTTPS 入口。入口在 DSH 加载前完成鉴权，不能依靠工作台弹窗遮住已经打开的 DSH。每位技术支持使用独立的 Linux 用户和 `dsh web --no-open` 实例，单人部署也走同一入口。个人实例只接受受信入口的转发，禁止从外网或其他人员的 Linux 账号直接连接。工作区、配置、密钥、凭证、手机号、历史对话、临时浏览器、快照和回执按人隔离。

1. **先验证本人。** 未登录时只开放登录页、必要静态资源和登录请求。入口复用超管登录流程，核验本次提交的超管账号、手机号和密码。每个尚未登录的浏览器都要独立验证，不能借用个人实例已有的凭证、记住的密码或另一浏览器的登录结果。失败、取消、断线或需要人工验证时停止，释放本次临时浏览器，不签发访问权限。
2. **确定个人实例。** 从超管接口 `/superAdmin/chamber/login`（`SuperChamberController.getLogin`）的成功响应中读取超管记录主键 `chamber.id`，保留编号的原始精度。由部署方维护有权使用 DSH 的超管编号与个人 Linux 用户、实例的一一对应关系。不能用输入的用户名、手机号、协会编号或浏览器传来的实例地址决定归属。缺少身份、未获授权或映射不唯一时拒绝进入。
3. **一次登录完成授权。** 保留 DSH 原生认证。入口在服务器内部用对应实例的启动凭据取得本次访问专用的 DSH 会话，再通过受保护的本机连接交付本次超管登录结果。实例复核人员归属并加密保存凭证后，入口才向浏览器授权。任一步失败都释放本次临时会话，不开放 DSH。登录成功后自动同步名单。名单同步失败沿用工作台重试入口，无需再次提交密码。
4. **保护每次访问。** 浏览器只持有随机、不含业务数据的入口会话标识，使用 `Secure`、`HttpOnly`、`SameSite` Cookie。未勾选「保持登录状态」时使用会话 Cookie，勾选后才设置持久有效期。服务端绑定人员、实例、有效期和 DSH 会话。DSH 启动 Token、内部会话凭证和超管令牌不下发浏览器，不写入外部地址、重定向或日志。`--public-url` 和 `--trusted-host` 只用于部署配置，不能代替登录。对页面、接口、文件和 WebSocket 握手逐一校验访问权限，检查请求来源并防止跨站提交。未授权的接口和连接直接拒绝，不转发给 DSH。
5. **退出与失效。** 退出或到期时在服务端撤销对应入口会话和内部 DSH 授权，清除 Cookie，断开该会话的长连接，取消其未完成的登录。个人页面和接口响应禁止缓存，恢复页面时重新核验。切换账号时清理旧页面及浏览器中的个人状态，将旧标签页的请求与原会话绑定，拒绝以新账号继续操作。保留已发送写入的回执，不自动重发。停用人员授权时撤销该人员的全部入口会话。

由插件所在的服务器决定运行模式。手机和电脑访问同一 Linux 实例时提供相同功能。登录后沿用 `/api/xhy-admin/auth/dialogs` 的已认证连接，以 `windowId` 和 `X-XHY-Window` 定位发起页，人员身份由入口认证结果与个人实例共同核对。无法确认发起页时停止并提示重新发起。只传递必要的表单与状态，不传输浏览器画面或远程输入，无需虚拟显示器和远程桌面服务。

### 凭证存储与接口执行（C2、C4、C5、C6、C13、C29、C34）

- **保存位置**　Linux 的「本机」指运行 DSH 的个人服务器账号。建议使用 `$XDG_DATA_HOME/XiehuiyiAdminTools`，未设置时使用 `~/.local/share/XiehuiyiAdminTools`。私有目录权限为 `0700`，文件为 `0600`。首次使用在 Linux 单独建立凭证，保留 Windows 和 Mac 原有文件。
- **凭证保护**　建议由系统服务通过 `LoadCredentialEncrypted=` 注入每人独立的密钥，沿用现有保护接口，以标准库 AES-256-GCM 加密，逐次使用新的随机数并校验记录类型和归属。systemd 注入的密钥可由 root 持有并通过 unit ACL 授权给服务用户；手工密钥只接受当前用户私有且无组/其他权限的 32 字节文件。保留文件锁、原子替换和过期标记。缺少原密钥或解密失败时保留密文并报错，不降级到明文。密码、原始凭证和验证码不得进入网址、日志、会话、工具结果或客户端持久存储。
- **会话调用**　沿用 `workbench-sessions.mjs` 的会话绑定和 `client-http.mjs` 的 HTTP 执行流程。按接口选择超管或协会凭证，调用前核对协会全称、编号、分会及管理员。名称和编号冲突时请本人确认。凭证有效时，查询、写入和名单同步直接调用接口，不启动登录浏览器。
- **过期与防重**　保留写前核对、审批、快照和回执。仅在确认过期后进入重登流程。重新核对身份后，已核实只读的请求最多补查一次，名单同步从第一页重新开始。已派发的写入和副作用不明的请求均不重放，保留回执或标记「结果待核对」。断线、刷新和切换账号不得触发重复提交。

### 临时登录浏览器（C4、C5、C6、C26–C31、C34–C36）

1. **确定登录目标。** 统一入口先验证本次访问者。进入个人实例后才检查本人的已保存凭证。复用有效业务凭证时无需启动 Chrome。超管业务凭证过期且已记住账号并启用自动重登时使用原账号，否则由本人在发起页更新。更新、粘贴或自动重登均须核对超管编号，无法证明属于当前人员时保留原记录并停止。协会登录先确认目标、手机号及所需的超管授权。
2. **合并重复请求。** 入口仅合并同一次表单的重复提交。进入个人实例后，按人员、登录类型和目标身份合并进行中的业务登录。超管按本人账号区分，协会按协会、分会和管理员区分。目标身份尚未明确时先确认归属，不得仅凭协会名称或手机号合并。不同人员、不同身份不得共享登录结果。后到的请求只等待结果，不再次发送短信或提交登录。
3. **按需启动。** 两类登录都使用服务器上安装的 Google Chrome 原生 Headless 模式，指定 `headless: true` 和 `nativeDownloads: false`。每次登录独享临时浏览器上下文。缺少 Chrome 时给出安装提示，已通过入口认证的人员仍可查询接口目录或使用已有有效业务凭证。无需启动图形桌面。
4. **判定结果。** 依据官方登录页和登录响应判断结果。两类登录先自动尝试一次共享拼图滑块验证；未通过或需要人工验证时立即结束本次尝试，不切换为有界面模式，不进入等待人工操作的流程。请求已发出时等待结果或超时，不因响应缓慢再次提交。仅后台明确认定账号信息错误时暂停超管自动重登。
5. **核对并保存。** 超管核对返回账号与本次输入，协会核对实际协会、分会、管理员和在线状态。只有目标一致且任务仍有效时才保存。失败保留原记录，已确认过期的凭证仍标为过期。成功后向工作台返回脱敏状态，业务调用从服务器凭证库重新读取。
6. **释放资源。** 用 `finally` 在获取所需登录结果后立即关闭本次浏览器，不保留协会窗口。成功、失败、需要人工验证、超时、取消、发起页断线、退出和插件卸载均走统一清理流程，关闭所属上下文和进程并释放临时资料。清理不得影响其他登录、已保存凭证或已发请求的回执。空闲时登录浏览器数量为零。

### 开发顺序与模块分工

下表列出各模块的实现范围。插件文件路径相对 `dsh-plugin/`，安装清单位于仓库根目录。

| 顺序 | 文件 | 实现内容 |
| --- | --- | --- |
| 1. 平台与存储 | `package.json`、`package-lock.json`、`index.mjs`、`src/platform/`、`src/dpapi.mjs`、`src/credentials.mjs` | 在现有包中增加 Linux 安装支持。由平台入口选择凭证保护和浏览器模块，向工作台和工具提供当前可用功能。 |
| 2. 登录 | `src/chrome.mjs`、`src/super-login.mjs`、`src/auth-login.mjs`、`src/admin-windows.mjs` | 分离身份采集和窗口管理。Linux 复用身份核验逻辑，跳过显示、保留、恢复和切回窗口的流程。为两类登录统一处理取消与清理。 |
| 3. 工作台 | `client.js`、`src/http-api.mjs`、`src/auth-dialogs.mjs`、`src/chamber-directory.mjs` | 按卡片状态调用已有的名单登录、协会重登和开启会话入口。适配窄屏和触控。Linux 停用 `/auth/open-admin`，不显示「后台窗口已保留」等桌面提示。 |
| 4. 会话与工具 | `src/tools.mjs`、`src/workbench-sessions.mjs`、`src/client-http.mjs`、`src/workflows.mjs` | Linux 的工具说明、接口检索、直接调用及工作流执行范围保持一致。停用 `open_admin`、`login_mms` 和需要申请人身份的调用，服务端同样检查。保留范围内的接口查询、执行和写入保护。 |
| 5. 服务器部署 | 仓库根目录的 `package.json`、`linux-web/cli.mjs`、`linux-web/instance.mjs` | 分开管理统一入口服务与个人 DSH 实例的启动、停止和更新。安装、更新或加载插件时均不启动服务器。 |
| 6. 统一登录入口 | 仓库根目录的 `linux-web/gateway.mjs`、`proxy.mjs`、`pages.mjs`，插件的 `src/super-login.mjs`、`src/credentials.mjs`、`src/http-api.mjs`、`client.js` | 在服务端核验超管身份、绑定个人实例并接入 DSH 原生鉴权，处理 HTTP 和 WebSocket 转发、保持登录及退出。 |

### 验收与回退

在本地隔离环境运行 `npm run test:linux`。用 `npm run test:linux:package` 在临时目录打包安装，关闭测试进程的显示环境变量后从安装目录验收，不发布安装包。另用获准的测试身份在无桌面 Linux 上实测超管和协会登录，分别记录成功、需要人工验证和其他失败的次数。需要人工验证时无法完成该次登录，不能把浏览器成功启动当成登录成功。

**统一入口本地离线验收（C4、C5、C6、C26、C29、C34–C37、T2）**　使用普通 Linux 用户及 OpenSSL 运行 `npm run test:linux:entry` 和 `npm run test:linux:package -- --entry`。另在本机 WSL 2 中用同一个 HTTPS 入口连接两个不同 Linux 用户的 DSH Web `0.3.0-rc.5` 和 `0.4.0-rc.2`。已验证匿名请求被拒绝、超管长编号不丢精度、取消登录、每人只看到自己的名单、同浏览器换人、跨标签页退出、其他设备保留登录、停用人员及升级后原密文可读。Chrome 在 390 和 1360 像素视口下可打开工作台，关闭并重启浏览器后，两种「保持登录状态」选择结果符合预期。超管登录结果和协会接口使用离线数据。当前统一入口和受管实例会先自动尝试一次滑块，未通过或需要人工验证时结束登录；真实账号和线上验证流程仍未验证。

**本地离线验收（C1、C4、C5、C6、C22、C26、C29、C33–C35、T2）**　在 WSL 2 的 Ubuntu x64 上，用同一份本地候选包启动 DSH Web `0.3.0-rc.5` 和 `0.4.0-rc.2`。用真实 Chrome 的 390、768 和 1360 像素宽视口检查工作台，验证了名单同步、登录提示、会话绑定、普通会话不继承协会和列表位置保留。两个实例使用各自的数据目录和 systemd 密钥，已验证错用或缺少密钥时原记录不变。模拟后台返回的协会、分会或管理员与目标不符时，停止登录并保留原凭证。登录成功、需要人工验证、超时、取消或断线后，临时 Chrome 均已关闭。上述结果使用虚构身份和模拟接口，不计入真实登录次数。

| 依据 | 验收场景 | 通过标准 |
| --- | --- | --- |
| C1、C9、C24、C37 | 用同一份候选包分别安装、更新桌面插件、独立 MCP 和 Linux Web | 安装和更新不自动注册或启动 Linux Web 服务。桌面及 MCP 无需服务器配置，不加载服务器模块，不新增 Web 监听端口。 |
| C5、C34、C36、C37 | 管理员启动服务器，两人分别登录，关闭一端浏览器，再统一更新服务 | 只有一个公共登录入口，个人实例相互隔离。关闭一端不影响另一人。更新后仍用原网址，个人工作区、凭证和回执保留，已派发的写入不重发。 |
| C1、C6、C33、C36 | 在 DSH 0.3.x、0.4.x 分别用新浏览器打开固定网址、收藏的会话地址，直接访问接口和 WebSocket | 页面只显示登录窗口，接口和 WebSocket 握手被拒绝，业务请求未到达个人实例。即使服务器记住了密码也不能放行。外部网址、重定向、浏览器存储和日志中没有 DSH 启动 Token 或超管凭证。 |
| C4、C6、C27、C34、C36 | 两人打开同一网址，同一人换设备，尝试未授权账号、归属不明的凭证或不可用的个人实例 | 每台新设备独立验证。成功后无需二次输入，进入本人实例并同步名单。失败不开放 DSH，不覆盖他人凭证，不转入其他实例。 |
| C5、C26、C29、C34、C36 | 分别验证刷新、保持登录、访问到期、退出、后退、旧标签页和同一浏览器换人 | 记住密码不延长入口访问。退出后该浏览器旧会话和连接立即失效，其他设备不受影响。换人后看不到前一人的数据，旧任务不能继续提交。 |
| C1、C9、C33 | 通过 npm 安装，在 DSH 0.3.x 和 0.4.x 用手机、平板和电脑访问 | 无需 Git、开发资料或客户端助手。窄屏可搜索、确认号码、登录、开启会话和查看结果。工作台没有后台网页入口，直接请求打开后台或使用 MMS 也不能执行。 |
| C15、C20–C22、C33 | 依次操作未登录、已过期和有效卡片，另建普通会话 | 卡片全称和状态正确。名单可同步，开启会话保留列表位置，名称与默认身份正确。普通会话不继承协会。 |
| C2、C6、C27、C29、C30、C34 | 分别验证记住密码、清除、重启、密钥缺失及另一人登录 | 仅勾选并登录成功才记住密码。清除不影响有效凭证。换人不可读，缺少密钥不覆盖，页面和日志不泄露凭证。 |
| C5、C26、C28、C31、C35 | 两类登录分别覆盖成功、需人工验证、失败、超时、取消和断线，同一身份从两个标签页同时发起 | 同一次登录只执行一次。仅发起页收到输入提示。需人工验证时明确提示未完成。各分支结束后无残留登录进程，凭证有效时连续调用不启动 Chrome。 |
| C4、C5、C13、C34 | 两人操作同一协会，同一人切换协会、分会或管理员，分别在读写请求发出后模拟过期 | 人员和业务身份隔离，冲突时暂停。仅同一身份的只读查询允许补查一次，已派发写入不重发。 |
| C1、C2、C19、C23、C24、C28、C31、C32 | 用同一候选安装包在 Windows 和 macOS 上回归 DSH 和独立 MCP | 原凭证无需迁移即可复用。桌面端可见验证、同窗口恢复、常驻、切回和下载保持原有行为。独立 MCP 的工具和凭证使用方式不受 Linux Web 限制。 |

**本地离线已覆盖（C28、C35）；仍待核验（T2）**　Linux 的两类登录都会先自动尝试一次共享拼图滑块验证；离线用例已覆盖自动通过后保存凭证、未通过时提示未完成并回收浏览器且不自动重试、并发请求共享同一次尝试。真实线上滑块通过率和真实登录仍待用获准身份在无桌面 Linux 上验收；手机宽度的浏览器测试不计入手机实机验收。

**回退**　统一入口不可用时保持个人实例私有，不改为直接分发 DSH 启动链接。停用 Linux 实例前停止接收新任务，取消未完成的登录并回收临时浏览器。保留每人的密文、密钥、快照和操作回执。首版如需停用，切回原 Windows 或 Mac 工作方式，先核对目标身份和结果未明的写入。1.19.2 不作为 Linux 回滚包。

**技术依据**　[DSH Web](https://github.com/deepseek-ai/deepseek-harness/blob/master/README.zh.md)、[DSH 反向代理部署指南](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/public-deployments.zh.md)、[OWASP 会话管理](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)、[Chrome 原生无界面模式](https://developer.chrome.com/docs/automation-and-testing/headless)、[systemd 凭据](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html#Credentials)。

## 交接

### Linux Web 自动尝试一次滑块（C28、C35）

- Linux 超管账号密码登录（含 `prompt_super` 更新与已记住账号的过期自动重登）和协会后台登录都通过 `loginSuperWithPassword` / `performAdminLogin` 调用共享 `runAutoSlider` 自动尝试一次拼图滑块。超管仍以主页面发出 `POST /superAdmin/chamber/login` 确认，协会登录仍以主页面“验证码已发送！”确认。
- 超管登录在 `dsh-plugin/src/super-login.mjs` 中不再跳过 Linux 的无界面路径，等待同一次尝试结束后再进入结果判定；协会登录在 `dsh-plugin/src/auth-login.mjs` 中先等待一次滑块尝试，未确认短信已发送即按 C35 抛出 `VERIFICATION_REQUIRED`。两类登录失败或取消后都经现有 `finally` 关闭无界面 Chrome，不保存凭证、不自动重试；Windows 和 macOS 的可见人工接管流程保持不变。
- `tests/linux-web.test.mjs` 覆盖两类登录在 Linux 下调用滑块一次、自动通过、失败关闭与并发共享；`tests/platform.test.mjs` 与 `tests/slider-login.test.mjs` 保持桌面回归通过。离线用例使用虚构身份和模拟页面，真实线上滑块与登录仍待 T2 验收。
- systemd `LoadCredentialEncrypted=` 注入的密钥由 root 持有并通过 unit ACL 授权，`createLinuxProtection` 会接受 `/run/credentials/<unit>` 下这种 32 字节密钥，同时拒绝暴露给其他用户的密钥；WSL systemd 服务与真实服务器采用同一部署路径。
- 统一入口 `linux-web/gateway.mjs` 的 `authenticate` 与个人实例 `dsh-plugin/index.mjs` 的 `apply` 均已显式设置 `autoSlider: true`。网关登录失败会按安全错误码返回具体提示，并把 `xhy-web 登录未完成：<code>` 写入服务日志；`SuperLoginError` 的固定提示不再被兜底文案吞掉。已重新打包 `dist/shanghuiyi-admin-tools-1.19.2.tgz`（101 个文件，1,478,545 字节，SHA256 `929AD200E6772A44AC2108B753BAE0C6463B916F2F2B719FB8891DFC41832127`），解包后插件入口可正常导入、包含 `linux-web/` 且无 `tests/` 或根级 `scripts/` 泄漏；尚未提交或发布。
- WSL 测试部署目录为 `/opt/xhy-web`（`xhy-gateway.service`、`xhy-web@1.service`）。此前部署的是 `16cf557` 旧构建（入口 `autoSlider: false`），登录失败只显示兜底提示；已用新包替换入口 `node_modules`、`/opt/xhy-web/plugin.tgz` 和个人 profile 中的插件目录并重启服务。用不存在的测试账号验证了完整入口链路：自动滑块一次通过、站点返回后提示“超管账号、手机号或密码有误”；真实超管登录仍待用真实账号验证。
- 手机访问的入口已改为 Windows 局域网地址 `https://192.168.0.224:8443/`：入口 `origin` 设为该地址、`listen` 设为 `0.0.0.0`，证书用原 mkcert CA 重签，SAN 含 `DNS:localhost, IP:127.0.0.1, IP:192.168.0.224`；Windows 已添加 `portproxy`（0.0.0.0:8443 → 当前 WSL IP 172.30.3.99:8443）和防火墙规则 `XHY Web 8443`。`redeploy-xhy-web.sh` 的默认值已同步；WSL 重启后 IP 可能变化，需要重设 `portproxy` 的 `connectaddress`。手机需与电脑同一局域网，首次访问需信任或继续接受 mkcert 证书。
- 手机发消息报 `HTTP 403 (gateway/internal)` 的根因是网关对请求来源校验过严。手机 WebView 的同源 POST 实测带 `origin=null`（有时同时 `site=same-origin mode=same-origin`，HTTP 下则完全没有 Fetch Metadata：`site=- mode=-`）；DSH 自身只拒绝代理改写后可证明的 cross-site。已修改 `gateway.mjs`：具体错误 Origin 仍拒绝；`Origin: null` 按“无 Origin”处理，无 Origin/null 时只拒绝明确的 cross-site/same-site 非导航请求，仍依赖 Host 校验、SameSite=Strict HttpOnly 会话 Cookie 与 session 查找。`proxy.mjs` 不再把浏览器的 `Sec-Fetch-Site` 透传给 DSH，并补充被拒请求的脱敏日志（方法、Host/Origin/Sec-Fetch 头）。`tests/linux-entry.test.mjs` 覆盖无 Origin、`Origin: null`（带/不带 Fetch Metadata）及跨站拒绝。已部署到 WSL 入口；重新打包后 tarball 为 1,478,545 字节、SHA256 `929AD200E6772A44AC2108B753BAE0C6463B916F2F2B719FB8891DFC41832127`。
- 临时明文 HTTP 测试入口已启用：`xhy-gateway-http.service` 监听 `0.0.0.0:8080`，配置 `/etc/xhy-web/web-http.json` 显式 `allowHttp: true`、origin `http://192.168.0.224:8080`，Cookie 为不带 `Secure` 的 `xhy-web-http`（仍 HttpOnly、SameSite=Strict）；Windows 已加 `portproxy` 0.0.0.0:8080 → 172.30.3.99:8080 与防火墙规则 `XHY Web HTTP 8080`。HTTPS 8443 保持运行；HTTP 入口仅用于局域网测试，密码会明文传输，长期使用应关闭。`gateway.mjs`/`cli.mjs` 默认仍拒绝 http，只有显式 `allowHttp: true` 才启用；`tests/linux-entry.test.mjs` 覆盖显式 HTTP 模式与 Cookie 属性。停用 WSL：`systemctl disable --now xhy-gateway-http && rm -f /etc/systemd/system/xhy-gateway-http.service /etc/xhy-web/web-http.json && systemctl daemon-reload`；Windows 管理员 PowerShell：`netsh interface portproxy delete v4tov4 listenaddress=0.0.0.0 listenport=8080`、`Remove-NetFirewallRule -DisplayName 'XHY Web HTTP 8080'`。修复后 tarball 为 1,478,545 字节、SHA256 `929AD200E6772A44AC2108B753BAE0C6463B916F2F2B719FB8891DFC41832127`。

### 1.18.1 超管账号登录与自动滑块

- `xhy_auth(prompt_super)` 的账号密码登录在可见 Chrome 中填写账号、手机号和密码并点击登录；调用共享 `attemptSlider` 自动尝试一次腾讯 `drag_ele.html` 拼图滑块。超管登录页已用 Chrome 核对使用 `turing.captcha.gtimg.com/1/template/drag_ele.html`，与协会后台登录一致。
- 超管账号登录在填写前先通过主页面主上下文等待腾讯验证脚本（`TencentCaptcha`）就绪，再自动填写并点击「登录」，避免脚本尚未加载时点击被页面忽略而需要手点；回归用例模拟验证脚本延迟 500ms 加载，确认仍能自动点击并弹出滑块。
- 超管滑块通过以主页面发出 `POST /superAdmin/chamber/login` 为确认条件，不依赖“验证码已发送！”提示；滑块未找到、未确认、类型不支持或尝试出错时继续等待在可见窗口人工完成，不刷新挑战、不自动重试。登录请求成功后仍校验 `shId=0` 对应的账号、手机号和返回凭证，再加密保存；粘贴凭证路径不变，`login_mms` 仍人工完成滑块。
- `dsh-plugin/src/captcha-slider.mjs` 增加可注入确认信号（`isConfirmed` / `waitForConfirmed` / `confirmedStatus`）和共享 `runAutoSlider`；协会后台 `login_admin` 仍以主页面“验证码已发送！”确认，超管账号登录以登录请求确认。
- `npm.cmd test` 150 项中 149 通过、1 项 macOS 隔离验收按平台跳过、失败 0；新增真实 Chrome 合成腾讯拼图触发超管登录 POST 的端到端用例，以及滑块失败仍回退人工完成登录的用例。本机缺少 `D:\xhy-main` 源码目录，`npm.cmd run discovery:check` 因 C14 源目录缺失未能执行；本轮未修改目录数据，`npm.cmd run discovery:eval` 通过。已重新打包 `dist/shanghuiyi-admin-tools-1.18.1.tgz`（92 个文件，1,447,512 字节，SHA256 `6F4024620D300E62155D4D7D7B9B32B7AC612601E6A053176F3545818B35B824`），包内清单无 `tests/`、根级 `scripts/` 或 `.test.` 文件。尚未用真实超管账号在线上完成密码登录及滑块验证，尚未提交或发布。

### 自动滑块与 1.12.0 安装包

- 协会后台登录（`xhy_auth(login_admin)`、工作台协会卡片登录及过期重登）在发送验证码后自动调用 `attemptSlider` 尝试一次腾讯 `drag_ele.html` 拼图滑块；识别不确定、类型不支持或未确认通过时继续等待人工完成，不自动重试。只有主页面出现“验证码已发送！”后才取短信码、提交并保存。`login_mms` 仍由人工完成滑块。
- 自动滑块代码移植为插件内 ESM 模块 `dsh-plugin/src/captcha-slider.mjs`、`human-input.mjs`、`frame-reader.mjs`，随发布包自带；`tests/slider-login.test.mjs` 覆盖轮廓位移、歧义拒绝、图像就绪、拖动轨迹及离线浏览器 iframe 场景。按用户最新要求移除了原 C3 人工滑块约束。
- 版本 1.12.0 已打包为 `dist/shanghuiyi-admin-tools-1.12.0.tgz`（86 个文件，1,283,715 字节，SHA256 `90BE9D90595F687A3DF5CD69C68474C668B9B0BA1D7AA53A611CDD081D67E042`）；解包后可导入并加载 2118 条目录操作，无 `tests/`、根级 `scripts/` 或 `.test.` 文件泄漏。`npm.cmd run release:check` 通过，124/124 项测试通过。尚未用真实账号触发线上滑块或短信，尚未 npm publish、提交或推送。

### 按业务名称查询小程序路径并出码

- 本轮在本地工作区续做。技术支持从 DeepSeek Harness 当前协会会话或 MCP 用 `xhy_workflow` 调用 `workflow.miniapp.resolve_page` 只查路径，明确出码时用 `workflow.miniapp.generate_qrcode`。普通会话指定 `chamber` 或 `shId`。示例为「查询『年度满意度』的信息搜集填写页并生成方形二维码」，对应 `{"query":"信息搜集填写页","itemName":"年度满意度","codeType":"qrcode"}`。分类用 `categoryName`，章节、课时、竞赛轮次、表决事项、投稿作品和继续教育套餐可用 `parentName` 限定所属业务。示例为 `{"query":"课程章节","parentName":"年度培训","itemName":"第一章"}`。多个匹配或仅部分匹配先让用户选择，再按完整名称与候选的 `pageParams` 核对。未选择时不生成。出码图片下载失败仍使用已有回执和链接，勿重复提交。
- 本轮源数据在 `scripts/miniapp_lookups.py` 定义，由 `scripts/build-discovery.py` 将核实过的后台接口及来源文件写入 `data/miniapp-pages.json`。查 `lookupCounts` 查看分类数量，`lookupSources` 看后台控制器和管理端调用位置。每页的 `lookup` 描述定位方式，`selectors` 区分同一页面不同业务，`entryReview` 提供用户端读取和实际跳转依据。运行时用 `xhy_find(mode="miniapp",query="P117")` 等逐页查证。工作电脑不依赖外部源码。
- 后台类型和用户端参数要分开。问卷调查、信息收集、作品投稿分别按 `questionnaire.questionnaireList` 的 `type=0/4/6` 及 `publishStatus=1` 查找。P117 填写页为 `package-question/pages/questionAll/questionAll?id=编号&type=7/9/13`，实际只取对应的一个类型。P118 提交记录改用 `subjectType`。P017 是前言，按「问卷填写」查询已改为直达 P117。信息收集和信息搜集是同一业务。类型 7 的数据上报不可当成类型 4 的信息收集。投票评选另按下节处理。
- `dsh-plugin/src/miniapp-lookup.mjs` 按总数验证分页，处理树、数组和父子记录。只把已验证的业务字段交给 `miniapp-workflows.mjs` 拼接，后者还处理首页图标、活动、投票、协会会话、调用超管和保存图片。P027 排名规则查竞赛详情，P102 报名查询取活动类型，P103 按活动查直播相册，P222 同时取课程与章节，P226 从套餐取报名费用编号，P277 从申请模板取流程模板和表单编号。P172、P177、P183、P208 用证书模板，P173、P126、P287 需要具体持证记录。
- C13 下三个列表有额外写入。P150 单期会刊的 `periodical.getList` 和 P182 专项文件的 `specialFile.list` 可能初始化角色，P146 供求详情的 `supplyDemand.list` 可能回填展示浏览量。只读查询不调用这些列表。按名称出码时，宿主确认后才通过 `executeWrite` 查询并记录回执，拒绝确认时不发请求。会刊和供求已有编号时可查只读详情。超管 `super.chamber.getWxCode` 会上传 COS，始终按写入防重，路径不带 `.html`。
- 当前统计为 125 页支持按业务或分类名称查找，3 页需要确认列表副作用，4 页依靠协会配置，4 页按入口选项定位，87 页可直接打开，33 页仍需个人记录、特定状态或上游参数，14 页依赖前序流程，2 页专用扫码，14 页中转，2 页占位。这是查询方式分类，与下节按入参统计的 288 页是两个维度。按名称可用指已接入普通入口，不代表编辑、历史重填、个人付款或任意附加参数均可独立打开。
- 本轮已补齐并验证：`P088` 同组列表与 `P100` 资源分组与人员的 `resolver='table'` 实现（`scripts/miniapp_lookups.py` 补全 `parentKey='activityId'` 及 `P100` 的 `parentField='aId'`，`dsh-plugin/src/miniapp-lookup.mjs` 依据 `banquet.resourceList` + `banquet.tableList` 核验协会、`onShow` 可见性、活动、资源与桌组归属，桌名为空时按 `sortOrder+'号'` 匹配并支持 `P100` 按 `{id,aId,tId}` 直查）；同时在 `scripts/miniapp_review.py` 为与其它页 `label` 重名的导航栏标题（`P034`/`P144`/`P219`/`P228`）补上 `displayTitleOnly=True`，消除「退会申请」「发布产品」「考试详情」「课程详情」的精确匹配歧义；并同步更新了 `skills/xhy-admin/SKILL.md` 的小程序定位说明。
- 验证进度：`npm.cmd run discovery:build` 与 `npm.cmd run release:check` 均通过（`107/107` 项自动化测试通过，含 `21` 项小程序专项，新增覆盖 `P088`/`P100` 桌组与资源分组、`lookupRegistration` 培训/考试/展会/继续教育及 `P102`/`P103`/`P123`/`P152`/`P190`/`P212`/`P277`/`P038`/`P143`/`P171`/`P194`/`P196`）；`42/42` 固定检索场景首选命中，独立盲测已核实入口首选 `29/30`、前三 `30/30`，四态一致性均 `30/30`，三项安全误判均为 `0`。已重新打包 `dist/shanghuiyi-admin-tools-1.11.0.tgz`（`81` 个文件，`1,263,810` 字节，`0` 个开发/测试文件泄漏），并在无外部源码的解包目录中验证 `288`/`193`/`95` 页筛选、`lookupCounts`、标题消歧及模拟协会会话下的 `P088`/`P100`/`P084`（培训）/`P117`（信息搜集出码）/`P150`（副作用拦截）。尚未调用真实线上业务接口、实机扫码、提交或发布。后续仅剩按业务需要继续核实其余 33 个记录页及真实环境联调。

### 小程序页面复核交接

- 投票评选可在当前协会用 `workflow.miniapp.resolve_page` 查路径，明确出码用 `workflow.miniapp.generate_qrcode`。可单传或组合 `voteName`、`questionName`、`optionName`，无需先查编号。示例为「给年度评选中优秀团队题目下的春风队生成二维码」。同名或近似结果先请用户选择，按候选完整名称和 `questionnaireId`、`questionId`、`optionId` 重新核对。未核实归属、未发布或列表不完整时不出码。
- `dsh-plugin/src/miniapp-workflows.mjs` 按当前协会分页查询 `questionnaire.questionnaireList`，限定 `type=2`、`publishStatus=1`，已知评选编号时查 `questionnaire.questionnaireDetail`。题目或选项按评选调用 `questionnaire.questionsWithOptions`，核对题目的 `questionnaireId` 及其 `list` 中选项的 `questionId`。未提供评选名时逐个核对该协会已发布的评选。仅在全部条件精确且唯一时取路径。
- P230 见用户端 `package-vote/pages/voteDetail/voteDetail.js` 的 onLoad、getDetail 和选项跳转。题目对应所属评选页，如 `package-vote/pages/voteDetail/voteDetail?id=8816`，单题默认展开，多题时需点选。P231 路径为 `package-vote/pages/optionDetail/optionDetail?id=选项编号&qId=评选编号`。题目编号不拼进路径。C17 由 `dsh-plugin/src/miniapp-pages.mjs` 统一移除输入路径的 `.html`，工作流及直接出码都使用同一条原生路径核对、防重和提交。8816 是用户举例的评选编号，未查询线上数据。
- 本批 6 个已核对读取逻辑但未定位到直接跳转或发码调用的页面为 P088 同组列表、P090 行程安排、P105 领取奖品、P234 现场表决、P256 生成海报、P266 入驻商会详情。查询返回 `sourceNotice` 提示，不能据此认定菜单可见或页面已下线。P113 和 P116 有后端专用码路径。P005 活动详情可按配置转到 P081 海报版并透传参数，后者还通过 `behaviors/activityCore.js` 处理签到、签退、出示入场码和重新预报名。P017 的 type 由列表附带，工作流可用它核对问卷类型，页面本身按详情判断。

- 本轮把之前已观察到参数的 193 页和原空表的 95 页全部对照 `D:\xhy-main\mina` 的 2695b1a6 复核，288 条路径和顺序与 app.json 一致。原 193 页中，1 页不读路径参数，69 页有可选参数，100 页有必填或按分支选择的参数，9 页依赖前序流程，2 页使用专用码，12 页中转。34 个业务页新增 120 个读取字段，另 3 个中转页补 4 个透传字段。计数按页面和字段名计算，包含专用 scene，不代表都可用于普通出码。
- 原空表的 95 页中，35 页无需参数，9 页可选，42 页需要参数，5 页依赖前序流程，2 页中转，2 页占位。合计 288 页中 36 页无需参数，78 页可选，142 页需要参数，14 页依赖前序流程，2 页专用扫码，14 页中转，2 页占位。248 页有读取或透传字段。活动列表 P004 只从全局状态取分类，原 categorySn 已单列为上游附带参数。无需参数仍可能需要登录、会员或单位等身份。
- 在 DeepSeek Harness 或 MCP 中用 `xhy_find(mode="miniapp")` 查全目录。传 `entryGroup="observed"` 查原 193 页，`entryGroup="unobserved"` 查原 95 页，可叠加 `entryMode` 筛选。按编号查看 `required`、`optional`、`entryReview.alternatives` 的可用组合、`conditions` 的分支限制、`added` 补录字段、`callerOnly` 仅上游传入字段、`scanOnly` 专用参数和 `via` 前序或目标入口。核对来源看 `paramSources`、`evidence`、`incoming` 和 `links`。后两项是调用位置和已识别的参数组合，单独出现路径不证明菜单可见。
- 本批不单独出码的流程页为 P048 会员登录、P053 裁剪图片、P054 单位或会员评价、P091 我要赞助、P096 报名缴费、P151 发表评论、P192 信息查询结果详情、P257 手写签名、P259 上传文件。部分页面能显示，但提交回传、恢复上页或装载业务数据依赖前序步骤。P112 现场码和 P252 扫码登录确认需专用流程。此前 P125 入会申请缴费只找到缓存读取和清除，未找到写入处。P129 分支变更可用 changeType=2 定位，当前变更菜单未绑定该按钮，同标题的 P130 没有对应提交逻辑。
- `workflow.miniapp.resolve_page` 核对协会入口和具体内容。P084 本人报名须同时核对活动和报名配置，P086 嘉宾按报名配置查询。P165 商城、P180 栏目、P262 微信小店按首页图标配置补值。P117 区分问卷、信息收集、投稿和服务申请，P148 区分个人列表和标签。仅在协会及业务参数核实且可以独立打开时才允许 `workflow.miniapp.generate_qrcode` 调用 `super.chamber.getWxCode` 并保存图片，该 GET 会上传 COS，按写入处理。直接调用也检查页面限制。
- 生成入口为 `scripts/miniapp_pages.py`，先按 CodeToSummary 及后台跳转得到两批原始字段，再由 `scripts/miniapp_review.py` 对照本地源码，`scripts/miniapp_observed.py` 维护 193 页规则和关键调用。换源码用 `XHY_MINA` 指定用户端。运行 `npm.cmd run discovery:build` 重建 `data/miniapp-pages.json` 及接口目录。运行时仅读取随包数据。不要直接手改生成文件。
- `npm.cmd run discovery:build` 和 `npm.cmd run release:check` 均通过。101 项测试全通过（含 15 项小程序专项），42 个固定检索场景均首选命中，独立盲测已核实入口首选 29/30、前三 30/30。实际打包 80 个文件，从解包目录核验 288、193、95 页筛选，在模拟的当前协会会话里验证了按题目名称查路径、按三级名称出码。回归覆盖重名、归属冲突、分页不全、去除后缀和重复提交。测试仅用本机源码和模拟业务请求，未请求线上超管或实机扫码，尚未提交和发布。

### 接口目录与工作流核验交接

- 本机的工作流核验使用 `D:\xhy-main\xhy` 与 `D:\xhy-main\console` 的当前文件。执行 `python -B -X utf8 scripts/workflow_review.py` 可独立检查五个工作流的 42 条管理后台请求、12 条申请人请求和 1 条上传授权请求。管理后台和上传授权同时比对网页请求，申请人请求比对后端。没有向协会线上发送业务请求。
- 在仓库根目录执行 `npm.cmd run release:check` 核对工作流、原接口目录、回归和检索评测。原接口目录以 `D:\CodeToSummary-dot` 的 rc.1 契约和 review-fix-20261214 增量为准，脚本从本机 Git 历史读取清单指定的前后端版本核对行号与摘要，不切换工作目录。原目录的 2080 个入口没有按最新版重新生成。可用 `XHY_SOURCE`、`XHY_JAVA`、`XHY_CONSOLE` 指定资料、后端与前端位置，`npm.cmd run discovery:build` 重新生成目录。已安装的插件运行时不需要这些资料。
- 生成入口为 `scripts/generate-catalog.mjs`。当前目录含 `discovery` 时调用 `scripts/build-discovery.py`，`scripts/source_review.py` 复核方法体、写表调用位置、下游服务、文件和队列等副作用，以及 Java 入参、父类字段和校验组。运行时读取 `data/catalog.json`，通过 `xhy_find` 传 `ops` 可查看 evidence。新增只读结论须复查实现和下游调用。
- 路由原有 133 个缺口，6 个扫码登录路径和 5 个按条件选路径的入口已匹配，6 个旧操作指向替代接口，`requestOptionUrl` 要按运行时实际地址匹配。其余 115 条见 `data/unmatched-routes.json`。114 条在前端能定位，只有 `pay_notify.updateRolePayModel` 仅在旧目录里找到。补充资料后，按具体服务、方法、完整路径和页面实际参数复核，不能凭接口名称映射。
- 182 个旧签名已重新生成，`bindings` 标出请求位置。后端约束中其他校验组的字段保留在 `declaredConstraints`，不能全部当作必填项。原有 1001 个读写未定项，853 个按写入或有副作用处理，27 个按只读处理。121 个仍标为 unknown，分别是 114 个只有前端依据的入口、6 个已迁移的旧操作和 1 个运行时地址。旧目录的 1 个孤立条目原标为不可逆，未把它计入 121 项。
- 核验结果为 54 项自动化测试通过、42 个固定检索场景全部首选命中、735 条只读摘要全部在前三命中。上述结果来自本地源码和模拟请求，不代表线上部署已核实。生成器和回归检查已接入 npm 发布前流程，未提交或发布。
- 交接起点是本地未提交的接口发现重构。原有 `site-workflows-optimization.patch` 和 `tmp_site_1167/` 与本轮无关，保持原样。

### 114 个前端入口的交接

- 本次只核对现有源码，未请求线上接口。当前所有修改仍在本地工作区，未提交和发布。优先看 `data/unmatched-routes.json` 中带 `usage` 的 114 条，另有一条仅见于旧目录的 `pay_notify.updateRolePayModel` 不计入。按方法和完整路径去重为 110 条请求。
- `scripts/frontend_usage.py` 读取 CodeToSummary-v2 控制台审查包的 router、sfc-facts、js-modules 和 api-modules，结合本地 Vue 模板、生命周期、事件、弹窗开启条件、导入分派和路由人工复核。由 `scripts/build-discovery.py` 调用。执行上方生成和发布检查命令即可复核。操作详情通过 `evidence.frontendUsage` 提供依据。没有删除、重定向或放开旧接口。
- 13 条在常规页面找到触发链，7 条仅在默认隐藏路由找到触发链。后者包括旧账号编辑 3 条、变更审核 1 条、文章审核 2 条、公众号群发 1 条。菜单还受权限和后台配置影响。以上只证明页面代码能发起请求，不能证明特定协会可见或线上响应成功。
- 其余 94 条中，52 条仅定义，1 条只导入未调用，31 条没有找到有效触发入口，10 条页面未注册或组件未挂载。商城提现路由已注释，管理账号页的菜单配置按钮已注释，分账比例表格缺少显示入口。不能依据旧调用点或注释直接判定已下线。
- `usage.alternative` 中 current 表示当前页面有可完成该业务的操作，related 仅供分辨相近功能。没有证明旧地址和新地址可直接互换。专家新增和修改使用 `expert.save`，审批组维护使用 `process.saveGroupUser`，务必先查完整组员，遗漏会移除成员。商会指南排序用 `infoApp.category.move` 传 categoryId，问卷答案占比用 `form.answerStat` 传 formId 和 subjectType=7。题目分值不能改用协会积分设置。
- 后续取得对应服务版本或脱敏网络记录时，先核实 20 条有触发链的接口，再决定是否调整执行能力。切换前端版本后需要重新核对触发条件和替代关系，不能直接沿用这批人工判定。本次核查完成。13 条有当前页面做法（含 `declaration.getExpertsByRecordId` → `declaration.expert.getRoundsByRecordId` 按 `nodeId` 取 `groupUsers`），25 条仅功能相近，76 条未发现替代。可筛选的本地报告在 `C:/Users/niesh/.codex/visualizations/2026/12/19/01a28d9b-64c2-7ae2-884b-7e1290edb2d5/frontend-usage.html`。
- 运行时接入已补齐：`dsh-plugin/src/catalog.mjs` 与 `dsh-plugin/src/discovery.mjs` 已在 `xhy_find` 候选、紧凑用法与详情中展示未匹配入口的 `frontendUsage`（状态、原因、页面菜单）与 `alternative`；13 条 `current` 入口及常见口语查询（专家保存、审批组成员维护、商会指南排序、专家分类、问卷答案占比、专家评审记录导出、继续抽签、管理账号保存、申报记录已分配专家）优先给出当前页面已核实操作与参数提醒，同时保留旧入口供查阅，不删除或重定向旧接口；25 条 `related` 入口仅提示相近功能与差异，76 条无替代入口（如题目分值、执业岗位、重要文件）不改用其他业务同名接口。
- `dsh-plugin/src/verify-target.mjs` 已为 `process.saveGroupUser` 加上已有审批组（传 `groupId`）修改保护：须先用同一身份读取对应 `groupId` 的 `process.groupDetail` 回执，由宿主核对原组员数、提交数和待移除/清空人数并确认后才允许执行；新建审批组（无 `groupId`）仅允许明确新建组，禁止「新增审批组成员张三」漏传 `groupId`。`skills/xhy-admin/SKILL.md`、`dsh-plugin/index.mjs` 和 `dsh-plugin/src/tools.mjs` 已同步字段池、前端核对状态、`writeCheck` 与文章媒体转存说明。
- 当前核验结果：70 项自动化测试全部通过，42 个固定检索场景、66 项补充/口语/对抗场景与 12 项字段池/动态表单/取消勾选区分场景首选全部命中，独立零重合口语盲测（`scripts/eval-paraphrase-blind.json`，与别名/关键词/摘要重合 0 条）已验证后端入口首选 29/30、前三 30/30，四态结构化一致性（仅 `entity` / 仅 `action` / `entity+action`）均为 30/30，前端单列入口 5/5，全量 `distinguish.requiredParams` 后端契约冲突 0 条（由原 12/43 降至 0），严格安全错误率（含 `forbiddenTop3Ids`）查询误推写接口率 0/19（0%）、相反动作/禁止候选误选率 0/11（0%）、跨业务实体误选率 0/12（0%），30 项只读/否定安全场景全部返回只读，741 条只读摘要原句与加「帮我」扰动前三命中 740/741（99.9%），114 个前端入口零豁免「帮我/麻烦」前缀偏离 0/114，`DYNAMIC_FORM_PATTERNS` 全部来源接口均经目录校验存在，`build-discovery.py --check` 与 `E:\CodeToSummary-v2` 完全一致（`no-checked-call: 0`、`unlinked: []`），`npm pack --dry-run` 打包 54 个文件（约 1.1 MB，自包含无源码依赖）。所有修改仍在本地工作区，未提交、未发布，也未向线上发送业务请求。

### 目录可信度（C13）、源数据与检索升级、强类型句柄与单义安全工作流的交接

- **Round-9 / Round-10 收口整改：参数唯一真源、单义线下支付、字段属性/删除解耦、提交前全量快照防漂移、DML 级副作用与真实契约句柄硬约束（C4、C5、C13）**：
  - **统一参数唯一真源与条件参数分离（`scripts/catalog_enrichment.py`、`scripts/build-discovery.py`、`scripts/evaluate-discovery.mjs`）**：彻底移除 `DISTINGUISH_SPECS` 中所有手写 `requiredParams`；`requiredParams` 严格只保留无条件必填契约参数（后端 `ev.required` + 路径变量或工作流非可选 `sig` 参数），条件/分支关键参数（如 `identityList`/`groupId`/`memberIds`/`userHandles`）独立输出至 `optionalKeyParams` 并校验存在性，未匹配后端的 `frontend-only` 入口禁止声称 `requiredParams`；全量 56 组区分卡与工作流契约冲突归零。
  - **字段属性变更 vs 字段删除彻底解耦 + `form.isRequired` 必传校验（`intent.mjs`、`field-discovery.mjs`、`verify-target.mjs`）**：共享 `isFieldAttributeMutation` 区分字段属性切换与字段对象删除，执行层独立拦截属性任务误调 `form.delete` / `deleteByFieldName` / `deleteApplyField`；同时对齐 `AdminFormController.java#L259`（漏传 `required` 默认 `1`），要求 `form.isRequired` 显式传布尔值并拦截方向相反提交（零弹窗直行）。
  - **线下支付审核单义化、方向去互引与批量驳回修复（`safe-workflows.mjs`、`verify-target.mjs`、`catalog_enrichment.py`、`build-discovery.py`）**：新增 3 个单义安全工作流 `workflow.offline_pay.confirm`（`payStatus=1`）、`reject_for_edit`（`-4`）、`terminate`（`-3`），清理工作流摘要中的反向词互引避免 BM25 串排；移除 `pay_notify.batchAuditOfflinePay` 对「驳回/拒绝/未到账」的误排斥，完整支持批量驳回；`verifyOfflinePayStatus` 剥离「驳回的」历史定语并校验「已支付/句尾审核通过/驳回/终止」与 `payStatus` 一致（合法确认零弹窗直行）。
  - **读写边界与轮播延迟复上线意图（`intent.mjs`、`discovery.mjs`、`verify-target.mjs`）**：补齐 `…结束没有`、`还能…不`、`找下…昨天导出…那条任务`、`上周导出的那份…`、`已经分配完…清单` 等只读疑问与过去式定语识别；剥离「过几天再上」将来时从句并将「隐藏/先藏/暂不展示」归入 `infoApp.homeSlide.online` 下线切换。
  - **真实审批组类型核实与提交前全量快照防漂移（`handles.mjs`、`safe-workflows.mjs`、`verify-target.mjs`、`client-http.mjs`）**：对齐真实 `ProcessUserGroupBo.java`（不含 `type` 字段），锁内通过 `process.userGroupList(type=0/1)` 核实个人组/单位组真实类型并在无法确认时 Fail-Closed 中止，单位组仅收 `company` 句柄、个人组仅收 `person_user`/`assoc_admin` 句柄；审批组（工作流与底层直调 `process.saveGroupUser`）及管理员工作流在确认后、提交前二次拉取最新线上状态，审批组按 `canonicalApprovalGroupSnapshot` 全量比对 `groupName` 与每个成员的 `(userId, isLeader, isChecker)`，发现外部新增、改名或改组长/审核权限即中止保存。
  - **DML 级 `sideEffects` 源码证据细化（`scripts/source_review.py`、`scripts/build-discovery.py`）**：按 `behaviorClosure.dbOps` 区分 `INSERT/SAVE` 与 `UPDATE/DELETE`，并覆盖 `sms.schedule_rearm`（`rearmSchedule` 恢复已取消定时短信）、`infoApp.article.sendWxSub` 与 `infoApp.wxMaterial.publishDraft` 的外发识别，全量精简至 52 个真实外发接口；`message._id_.read`、`sms.schedule_cancel`、`sms.dhNotify`、`receiptMessage.create/update/delete`、`infoApp.article.syncCancel`、`expert.save`、`activity.add_v3/update`、`form.saveAnswers` 等保持零弹窗直行。
  - **强类型句柄与参数硬约束（`safe-workflows.mjs`）**：`branchIdStr` 严禁将省略/`null`/空串默认为总会 `0`；`workflow.field.remove_from_business_form` / `remove_apply_field` / `delete_from_source_pool` 强制校验 `fieldHandle` 与 `params.fieldName`/`pageId`/`fieldId`/`formId` 一致性。

- **源数据重构、五维解耦与 Round-7 / Round-8 整改（C1、C4、C5、C13）**：不以增加普通写操作人工弹窗替代检索准确率，彻底拆分 `entity` / `action` / `scope` / `effect` / `sideEffects` 五维并完成全部 P0/P1 修复：
  - **审批组与管理员锁内强制回查与 `groupUserList` 安全（`handles.mjs`、`safe-workflows.mjs`）**：抽取共享 `extractApprovalGroupMembers` 优先读取后端真实 `data.groupUserList`，缺少有效数组时 Fail-Closed 拦截；审批组（`add_members`/`remove_members`）与管理员（`grant_branches`/`revoke_branches`/`revoke_all`）安全工作流即使传入句柄也一律在 `withScopeLock` 锁内重新拉取最新线上 `process.groupDetail` / `chamber_admin.adminList`，基于最新线上数据合并并在确认卡明示查询后的外部网页端变更，杜绝覆盖丢失外部新增成员或分支。
  - **五维解耦、源码证据驱动 `sideEffects` 与精确 `action`/`pages`（`scripts/source_review.py`、`scripts/build-discovery.py`、`scripts/catalog_enrichment.py`）**：`source_review.py` 依据可执行 Java 写表（`xhy_user_message`/`zp_receipt_message`/`zp_sms_*`）、出站 Feign（`/message/`/`pushSubscribe*`）、事件与源码切片自动生成正交 `sideEffects`（`external_notify`/`async_job`/`file_upload`/`queue_consume`/`cascade_delete`/`payment_refund`）；`verify-target.mjs` 仅按源码核实的 `external_notify` 触发确认，彻底恢复 `group.create/update`、`home.process_user_birthday`、`activity_user.updateReminder`、`sms.updateSmsCloseById` 等普通写接口的零弹窗直接执行。`entry_facets` 仅按末段路由/方法匹配动作（消除 30 条 `pay_notify.*` 前缀误标 `create`，`pay_notify.updateOfflinePay` 准确归入 `audit`，`infoApp.web.addArticleToViewCarousel` 支持 `["create","update"]`，`effect="unknown"` 的 `GET` 查询接口准确标为 `read`），构建期硬校验 5 项 C13 不变量；`form.save`/`isRequired`/`onShow`/`editable`/`canExport`/`move` 赋予多实体 `["form_field","source_pool_field"]`，`site_ok` 与 `router.json` 补全内联 `$http` 调用点与 `pathVariants`（`pages=358`、`no-checked-call=0`），页面统计拆分 `read / write / unknown`。
  - **字段池非删除保护、历史疑问句与执行层 `distinguish` 硬拦截（`dsh-plugin/src/catalog.mjs`、`field-discovery.mjs`、`intent.mjs`、`discovery.mjs`、`verify-target.mjs`）**：`catalog.mjs` 仅在源字段池明确删除任务（`field.isDelete`）时才加入 `workflow.field.delete_from_source_pool`（杜绝新增/修改/设必填误推全局级联删除）；`DYNAMIC_FORM_PATTERNS` 泛化覆盖年会/峰会/会议/论坛等动态报名表单；`intent.mjs` 剥离「谁导出了…」「昨天导出的…」「…结束了没」等过去式与完成态，修复历史导出与评审完成疑问句（路由至 `home.exportTaskList` / `operationRecord.page` 与只读轮次接口，并在执行层拦截写请求）；`catalog.mjs` 只读查询不再放行 `frontend-only` 写/删入口（如 `declaration.removeExpertToRecord`）；56 组结构化 `distinguish` 规则同时驱动检索排序排斥与 `verify-target.mjs` 执行期拦截（阻断跨对象/相反动作写入，如关闭报名入口调照片墙时段、续抽调标记回避、确认到账调驳回）。
  - **零重合独立盲测与四态一致性门禁（`scripts/eval-paraphrase-blind.json`、`scripts/evaluate-discovery.mjs`、`tests/constraints.test.mjs`）**：别名库与盲测集零重合，取消对 `frontend-only` 写入口的安全指标豁免，并新增无筛选 / 仅 `entity` / 仅 `action` / `entity+action` 四态一致性检查与三项零容忍安全错误率发布阻断门禁。

- **强类型对象句柄、单义增量工作流与写操作风险分级（C4、C5）**：将高危业务对象识别与操作范围约束从单纯依赖自然语言正则升级为「强类型对象句柄 + 单义增量工作流 + 线上状态自检 + 结构化声明 + 风险分级确认」：
  - **带类型对象句柄（`dsh-plugin/src/handles.mjs`、`ledger.mjs`、`client-http.mjs`）**：`xhy_read`（及 `memberDepartApplyType.applyTypes`）在保持 `data` 原结构不变的前提下，自动为高危业务对象签发绑定身份与跨实例 `object-state.json` 版本号的强类型句柄 `h:<readReceiptId>:<kind>:<key>`（区分 `source_pool` / `fixed_form` / `dynamic_form` / `pool_field` / `business_form_field` / `expert_apply_field` / `offer_apply_field` / `assoc_admin` / `person_user` / `member` / `company` / `approval_group` / `miniapp_home_slide` / `miniapp_activity_slide` / `web_home_slide`）。`user.memberList` 当 `userId=null` 时只签发 `member` 绝不签发 `person_user`；`user.findMemberUsers(type=2)` 不签发 `person_user`；表单与申请字段不签发 `page.id` 与 `fixed:true` 字段。跨身份或跨实例写入后旧句柄自动失效。
  - **13 个单义/增量安全工作流（`dsh-plugin/src/safe-workflows.mjs`、`workflows.mjs`、`scripts/build-discovery.py`）**：
    - 审批组增量维护：`workflow.approval_group.add_members` / `remove_members` / `create`（锁内读取最新名单按并集/差集安全合并、默认禁清空、禁止 `create` 传 `groupId`）。
    - 管理员与单位管理员：`workflow.admin.grant_branches`（默认保留已有分支、拦截无变化空提交）/ `revoke_branches`（自动算保留后的 `identityList`，清空全部分支时拦截并引导 `revoke_all`）/ `revoke_all`（严格校验在任 `adminList`、禁带角色分支参数）/ `workflow.company_admin.transfer`（只认 `company` 与 `person_user` 句柄，拒绝 `member` 与无变化更换）。
    - 字段删除物理隔离：`workflow.field.remove_from_business_form`（物理拒绝源字段池 `formId` 与 `pool_field` 句柄，支持 `by_id`/`by_name` 与来源池 `refId` 核验）、`workflow.field.remove_apply_field`（`applyType="expert"|"offer"` 严格绑定句柄类型）、`workflow.field.delete_from_source_pool`（须显式 `confirmGlobalCascade: true` 并扫描固定业务表单在确认卡列出受影响表单）。
    - 轮播渠道操作：`workflow.carousel.publish`（按 `channel` 枚举自动路由与填 `slideType`）/ `set_status`（校验渠道句柄并对比线上 `publishStatus` 做零正则无变化拦截）/ `delete`（单编号展开路径杜绝路径与参数编号不一致）。
  - **底层 `xhy_write` 同步升级（`verify-target.mjs`、`discovery.mjs`、`tools.mjs`、`skills/xhy-admin/SKILL.md`）**：`xhy_write` 新增可选 `targetHandle`、`personHandle` 与结构化声明 `intentSpec` 做零正则确定性交叉核对；`infoApp.homeSlide.online` 与 `user.manage.changeCompanyAdmin` 增加线上当前状态无变化拦截；外发通知（`action="notify"`）及含否定/保留子句的普通写操作统一纳入宿主确认；`writeCheck` 在保留 2080 个原始接口发现与执行能力的同时推荐对应 `recommendedWorkflows`；修复「上线小程序首页轮播文章」被 `上` 误路由至 `homeSlide.add` 的问题。

- **源码分析升级（C13）**：`scripts/source_review.py` 新增常量实参与提前返回不可达证明（`deadWriteProof`，三值逻辑校验 Controller 常量实参 + Service 入口早返回 + 源码切片摘要），自动验证 `periodical.getDetail`（控制器固定传 `userId=-1L` 提前返回，共享 Service 的互动写库不可达）为 `read`（`reviewedEffects` 更新为 `write: 854, read: 35`）；`scripts/build-discovery.py` 新增 `effect-narrative-conflict` 构建期自检与结构化分面生成（`actor`/`action` 含 `notify` 与 `audit` 分离/`channel`），`scripts/frontend_usage.py` 将 `declaration.getExpertsByRecordId` 正式收录为第 13 条 `current` 替代并移除评测例外。
- **统一意图层与执行层硬防线（C4、C5、C10）**：共享模块 `dsh-plugin/src/intent.mjs` 统一输出结构化意图（正向动作 `positiveActions`、禁止动作 `forbiddenActions`、只读正向 `hasReadOnlyPositive`、局部范围约束 `hasLocalScopeConstraint`）和统一分面，供 `catalog.mjs`、`discovery.mjs`、`field-discovery.mjs` 与 `verify-target.mjs` 共同消费：
  - 否定/禁止动作 Fail-Closed 门控：`PRE_NEGATION_BASE_RE` 覆盖禁止与暂缓情态词（`不能`/`暂缓`/`暂停`/`严禁`/`不准`/`不许`/`不得`/`停止<写动作>` 等），`COURTESY_ONLY_RE` 剥离「谢谢/辛苦了」等礼貌尾句，`NON_NEGATION_BIE_COMPOUND_RE` 先掩码真实非否定复合词（句尾/名词位类别、性别、级别及分别、特别、识别、别名、别人、别的等）再将剩余「别+汉字」无条件识别为祈使否定；`verify-target.mjs` 全局对所有写操作执行 Fail-Closed 校验，只要 `fullyNegated`、`hasReadOnlyPositive`（如「只查现有的…，不要新增…」）、存在否定子句且无正向写动作，或 `forbiddenActions` 命中目标接口动作（如「修改…，不要新增…」调 `.add`）即直接拦截，`catalog.mjs` 同步强制只读或排除被禁止动作候选。
  - 统一字段删除、局部范围互斥与结构化业务绑定：`form.delete`、`form.deleteByFieldName` 与 `form.deleteApplyField` 共享目标校验：覆盖「从活动报名里」「从入会申请里」「活动报名用的」「个人/单位会员表」「活动报名表」「入会申请表」「申报表」「问卷表」「退会申请表」；凡带局部/单次范围限定（`LOCAL_SCOPE_RE`：`仅限`/`只限`/`仅限本次活动`/`仅限这次年会使用`/`<业务>用的`）与全局级联源字段池删除天然互斥，一律拒绝直接删源池；拦截「删除源字段池但业务表单别动」联带删除冲突；`form.deleteByFieldName` 严禁传入源字段池 `formId` 并核对 `(formId, pageId, fieldName)`；`form.deleteApplyField` 严格绑定业务类型（专家申请仅接受 `expertApply.getExpertApplyFields`、任职申请仅接受 `memberOffer.getApplyFields`）并仅按 `FormPageBo.pageFieldAnswers[].fields[]` 非固定字段匹配 `id`（绝不递归收集 `page.id` / `formId`）；共享 `signUp.signUpInfoBySuId/signInfo` 严格按 `XhySignUpInfo.type`（1=活动、2=培训、3=考试）校验，退会申请通过 `xhy_write` 调用 `memberDepartApplyType.applyTypes` 签发来源回执。
  - 管理员变更前后分支差异校验与真实编号契约：`chamber_admin.updateAdmin` 严格要求 `params.userId`（对齐 `ChamberAdminServiceImpl.java#L50`，不接受仅传 `id`），区分整账号撤销（`adminList.vue#L530`，`isAdmin=0`，含「撤销给张三的协会管理员授权」，须传 `chamber_admin.adminList` 回执且禁带角色/分支参数，防非管理员走 `addAdmin` 反授权）与移除单个分会/部分身份（`adminList.vue#L614`，禁止传 `isAdmin=0`，须传 `isAdmin>=1` 及保留后的 `identityList`）；`verifyAdminIdentityDiff` 对照回执做真实 `before -> after` 分支差异比对（`0=总会`、`>0=分会`），阻断保留方向写反（如要求撤分会留总会却只留分会 8）、未移除任何目标分支、意外新增分支，以及「设为分会管理员」却只传 `branchIds=[0]`，并在确认摘要明示原分支与变更后增删保留差异；`user.manage.changeCompanyAdmin` 兼容 `user.findMemberUsers(type!=2)`、`user.getMemberUsers`（返回 `XhyUser`，主键 `id`）、`getPersonList` 与 `user.memberList`（仅取 `MemberListItem.userId`，绝不回退 `memberId` / `id`）。
  - 跨实例持久化对象版本号与并发锁：`ledger.mjs` 将协会级对象 `epochs` 与带 5 分钟租约的 `scopes` 持久化至 `stateDir/object-state.json` 并通过 `object-state.lock`（`O_EXCL`）做跨实例原子互斥；Harness 与 MCP 共用同一 `stateDir` 时，任一实例发写前/完成/`TRANSPORT_UNKNOWN` 均递增持久化版本号，彻底封堵同实例乱序查询与跨实例旧名单覆盖窗口。
  - 最终请求路径一致性与轮播状态属性剥离：路径参数删除接口（`infoApp.homeSlide._id_.delete` 及 `activity._id_.delete` / `infoApp.article._id_.delete`）一律以实际路径 `{id}` 为唯一真值，若 `params.id` 与路径 `{id}` 不一致直接拦截；`detectChannel` 优先识别目标轮播槽位，防止「把这篇官网新闻放到小程序首页轮播」被误判为 `both` 或允许 `slideType=1`；`infoApp.homeSlide._id_.delete` 仅允许明确永久删除意图（拒绝「撤下」），`infoApp.homeSlide.online` 先剥离现状定语（`正在展示的`/`展示中的`/`已下线的` 等）再判定目标方向，方向冲突（`wantsOff && wantsOn`）或缺失时 Fail-Closed 拦截（阻断「下线小程序首页轮播中正在展示的文章」传 `publishStatus=1`），`infoApp.homeSlide.add` 拦截「同步到官网视图轮播」并对 `slideType=0` 强制校验 `articleId`。
  - 官网混排与嵌套容器预览闭环（C10）：`SITE_PREVIEW_OPS` 覆盖 9 个写接口；`site-workflows.mjs` 将指向已有容器的 `parentSlotKey` 归并到真实容器 `moduleId`，与存量/新建子模块统一按 `SortDragEnable.arrangeSort` 模拟排序，同时编辑并下线同一模块时预览正确隐藏且不误报「未能展示」，写后将新模块 `slotKey` 解析为真实 `moduleId` 核验最终顺序并将 `orderVerified` 纳入 `verified` 判定；`workflows.mjs` 的 `restoreSnapshot` 禁止借非官网快照绕过本地预览。

## Temporary

- T1. Apple Silicon 云端桌面验收使用虚构协会、离线凭证和模拟后台页面，真实登录与钥匙串授权确认仍需本人在 Mac 上使用获准的测试身份完成。
- T2. Linux Web 验收使用虚构账号、模拟后台页面和隔离数据，真实登录与手机操作仍需本人在自己的 DSH Web 上使用获准的测试身份完成。
