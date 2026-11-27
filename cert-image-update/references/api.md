# 接口与验证范围

普通协会会话，固定主机 `https://www.shanghuiyi.com/admin`。共享签名/GET/JSON逻辑来自仓库工具，封装在本 skill 内，无原仓库依赖。不提供超管、登录、上传、生成、颁发、通知或删除功能。

| 用途 | 方法和路径 | 关键参数 |
|---|---|---|
| 在线会话验证 | GET /chamber_admin/getAdminByUserId | userId=所选adminId |
| 模板归属 | GET /cert/templateDetail | id=certId |
| 模板记录分页 | JSON /cert/searchMemberCerts | certId、certType、keyword、page、size、mcIds="" |
| 证书详情 | GET /cert/certDetail | memberCertId=列表id |
| 证书图片 | JSON /cert/updateMemberCertImg | memberCertId、answer:[{answer:URL}] |
| 证书个人证件照 | JSON /cert/updateMemberCert | certId、memberCertId、userId、companyId、awardStatus、noticeReceiver:false、完整answers及既有关联参数 |
| 个人资料详情 | GET /user/manage/getUserInfo | userId=证书真实关联个人 |
| 个人字段 | GET /user/manage/userFields | userId |
| 个人免冠寸照 | JSON /form/updateSingleFieldAns | fieldId、recordId=userId、answerId、answers:[{answer:URL}] |

共同 shId 由传输层补入并校验。长 ID 保持字符串，拒绝已不安全的 Number。certId 是模板 ID；memberCertId 是持证记录 ID；userId 是个人 ID；fieldId / answerId 来自实时个人字段。列表 mcIds 曾未缩小查询结果，不作精确过滤器。keyword 是综合搜索，匹配仍比较 certNo 全文；默认全模板分页建立映射及核验基线。

证书完整 answers 每项使用实时 `id/refId/formId/refForm/paramType/pageId/fieldName/fieldProperty` 和原 `answerItems`（保留 bizValue/otherOption/selectNum 等），只替换 idPhoto 答案。既有 offerId/memberId/multPageIds 按记录保留；缺少归属或状态不填空猜测。只写图片不调用 CosInfo/insertCosInfo，该接口只登记上传对象，不绑定证书。

person-photo 核对证书 userId>0、个人详情 id/shId、字段唯一 idPhoto/imgUpload、字段 recordId=userId、answerId。未关联真实个人时不从姓名、手机号残值或 URL 路径猜关联。写后再次查证书、个人详情和全部个人字段，目标相符且其他答案未变化才记 verified。

## 验证范围

- 2026-10-14 历史生产任务：宁波市节能协会（467），模板4473，表格176行，175个精确匹配，1个编号不一致按用户指令保留。临时脚本调用专用 updateMemberCertImg 更新175条，详情与模板全部178条列表回查通过，其他字段及未操作记录没有发现差异。新图片域名 pcweb.shanghuiyidisk.com 配合浏览器 User-Agent/Referer 可读取。此结论只覆盖当次身份、单图替换和目标记录。
- 当前公开前端版本 `5.9.0.1013.1804` 的证书更新及完整 getAnswer 序列化契约已读取；来源为官网 console 入口、chunk-00655fe8.6815491a.js 的证书组件/API模块和 index.b0666bbf.js 的表单组件。个人单字段接口同时来自仓库 person-api.cjs / 个人列表与免冠寸照说明，既有照片任务曾完成实际上传、单字段保存和双重回查。
- 本 skill 新封装的三个模式、冲突阻止、完整答案保留、中断接管与不重放通过离线模拟测试。没有为封装验证再次写生产数据。证书 idPhoto 完整保存、按 certNo 关联个人照片、证书多图追加尚无本 skill 的生产写实测；服务端权限、URL限制、跨个人共享字段的实际影响需以具体授权执行及回查为准。

读写都不重试。超时、非JSON和权限/业务错误分别按真实响应记录；未知结果不能改称服务端禁止。扩展未知表单编码时补真实契约和离线行为测试，不用空写或无效写探接口。
