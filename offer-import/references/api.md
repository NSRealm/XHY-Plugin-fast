# 接口与验证范围

普通后台会话，固定 `https://www.shanghuiyi.com/admin`；动态签名、JSON/FORM/GET及脱敏由本目录 transport/sign 处理。请求补入所选 shId；非总会身份的目标 branchId 必须一致。无自动重试、超管升级或凭证导出。

| 用途 | 编码 | 路径 | 要点 |
|---|---|---|---|
| 会话验证 | GET | /chamber_admin/getAdminByUserId | userId=当前adminId |
| 个人列表 | JSON | /user/manage/getPersonList | keyword手机号，page/size，data.total |
| 个人详情 | GET | /user/manage/getUserInfo | userId，核对id/shId/mobile/username |
| 新个人字段回查 | GET | /user/manage/userFields | userId，核对姓名/手机号答案及shId/recordId；不使用此表单编码addOffer |
| 会籍查询 | JSON | /user/memberList | keyword手机号，memberType:0，searchCondition:[]，data.count |
| 机构查询 | GET | /chamber_branch/listWithOutSettledChamber | branchType、branchName、page/size，data.count |
| 职务 | GET | /job/listV2 | branchId、type:2，data.list |
| 表单配置 | GET | /chamberConfig/formConfig | config.id须为目标shId，取offerForm |
| 实时表单 | GET | /form/pageWithAnswer | formId、recordId:""，flag24任职、26个人 |
| 任职列表 | JSON | /memberOffer/offerList | branchId、keyword、page/size、memberType:0、offerStatus:""，data.total |
| 任职详情 | GET | /memberOffer/offerDetail | offerId=任职列表行id |
| 新增任职 | JSON | /memberOffer/addOffer | user、member、linkId，返回data为新任职ID |
| 关联会籍 | FORM | /memberOffer/updateOfferLink | offerId、memberId |

个人列表包含非会员，不能拿会员列表替代。会员列表手机号可能脱敏，按 member.userId 关联已经精确核对的个人详情。单位会籍不是个人会籍。branchId、jobId、userId、memberId、offerId、formId和字段id各自独立，长ID用字符串。

2026-10-11在225查询不存在的测试手机号，个人列表返回`{errno:0,errmsg:"成功",data:{}}`；当前官网3c22模块按`total||0`和`list||[]`显示零结果。engine.paginate仅在个人列表首屏、errno=0且data为精确空对象时兼容为零结果；后续页空对象、null或不完整结构仍拒绝，避免把未知响应当作可新增。

新增结构：`{shId,user:{formAnswers,...个人业务值,isLunarCalendar:0},member:{formAnswers,...任职业务值,memberType:1},linkId}`。没有关联会籍用数字 `-1`，有会籍用已确认的 memberId。`memberType:1` 是任职人员表单类型，不能用它推断是否关联会籍。

formAnswers 只发送本次有值的字段及显式空子表，包含动态 `id/refId/refForm/formId/pageId/paramType/fieldName/fieldProperty/option`。简单字段 `answerItems:[{answer}]`；普通选项按实时 option 标签，`bizValue`沿用选项业务值，无业务值为空串。机构选择 `bizValue=branchId`；职务 `bizValue=jobId`，业务 `member.jobId` 为数组，即使字段控件是单选。明确空子表 `subFieldAnswers:[]`，不把“否”写入虚构的子表行。

## 验证范围

- 历史真实流程：2026-10-10，在用户明确授权的目标协会，临时业务脚本按 Excel 完成181个人的唯一手机号核对、181条非会员任职新增及详情/列表回查，随后按完整手机号确认32条个人会籍，并完成32条任职会籍关联；含23条已到期及9条未到期会籍。剩余149条保持非会员任职。该记录证明当次目标与权限，不泛化到全部协会。
- 本独立 skill：从上述已核对的前端/接口契约整理；通过离线模拟新增、关联、查重、歧义阻断、响应丢失接管、未知结果不重放、身份/源文件/表单变化、分页一致性及独立目录运行测试。名单解析使用生成的 XLSX/CSV 测试文件，另对用户原 XLSX 只读提取核对数量。
- 复杂子表、附件、单位会籍关联、总会机构、其他页面flag均没有在本入口编码；扩展前需核对对应契约并增加行为测试。正式封装的实际写入范围见下方2026-10-11记录。
- 2026-10-11直接新增实测：用户明确授权后，在协会易内部测试（225）使用普通总会身份、实时任职表单及已存在的测试机构/职务，确认测试手机号在本协会个人列表和会籍中均无记录，再由独立验证脚本发送一次`addOffer`。仅提供姓名、手机号、机构、职务及其动态答案，`linkId:-1`，不传userId，未先调用`updatePersonInfo`。接口errno=0并返回新offerId；个人列表新增唯一记录，总数3007→3008；个人详情/个人字段答案、任职详情/列表、机构/职务及非会员来源全部回查通过，会籍查询仍为空，目标机构任职集合恰新增一条。证明该次目标、权限和基础字段组合支持直接创建个人及任职；不证明手机号跨协会不存在、失败原子性、重复提交幂等、其他协会或复杂字段支持。随后正式封装接入此分支，通过离线新增/恢复/报告测试，未为测试重复执行生产写入。详细业务证据保存在本次忽略目录`outputs/probe-person-225/direct-addoffer-test/`，不随skill分发。

复制整个目录（SKILL.md、agents、scripts、references、tests、package.json）。不带原仓库、node_modules、outputs、个人名单、缓存或密钥。安装到用户技能目录时保持目录名 `offer-import`。

2026-10-11正式入口实测：用户要求生成测试数据并实际写入225，使用`check → preview → apply --submit → verify → report`完成3行名单。两名新虚构人员在个人与会籍查询中均不存在，由两次addOffer各创建个人和任职；另一行复用之前保留的测试记录并跳过。动态任职表单写入姓名、手机号、机构、职务、就职单位名称和有效期至；个人/任职回查、再次verify及机构原记录集合核验通过，最终verified=2、skipped=1、newPersonCount=2。report生成完整3行结果及恰含2人的新增个人名单，未包含跳过行；测试记录保留。证据位于忽略目录`outputs/offer-import-live-225-20261011/`。本次未验证跨机构复用、失败恢复、重复手机号冲突、复杂字段或其他协会的生产行为。
