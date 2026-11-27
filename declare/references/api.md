# 请求与接口契约

普通协会身份，业务基址 `https://www.shanghuiyi.com/admin`。签名和前端版本来自会话/公开前端算法，工具动态生成签名，不使用历史 curl 的 sign/timeStamp。版本变更或会话失效需要重新核对，不能自动升级身份。

## 命令

```powershell
# params.json 是本任务创建的业务参数，长ID为字符串；query.json 必须是新文件
node "$skillDir/scripts/declare.cjs" request --session-dir $sessionDir --sh-id $shId --branch-id $branchId --admin-id $adminId --method get --path /declaration/list --params $params --out $query
# 写入预览无需会话；创建项目时不带declaration-id，其他写入显式绑定目标项目
node "$skillDir/scripts/declare.cjs" request --sh-id $shId --method json --path /form/save --params $params --declaration-id $declarationId --out $preview
# 已获实际修改授权后，以新out路径追加--submit并提供身份参数
node "$skillDir/scripts/declare.cjs" request --session-dir $sessionDir --sh-id $shId --branch-id $branchId --admin-id $adminId --method json --path /form/save --params $params --declaration-id $declarationId --out $execution --submit
node "$skillDir/scripts/declare.cjs" upload --session-dir $sessionDir --sh-id $shId --branch-id $branchId --admin-id $adminId --file $docx --type-name form --out $uploadReport --submit
```

省略 `--submit` 的写请求/上传只进行本地预览，尚未核对在线身份或目标。实际执行需要新的输出路径；请求前 `.pending` 标记记录对象和参数哈希。超时也保留标记，不能删除标记重放。输出 `phase=response` 代表请求成功而非回查通过。读取现有报告后用独立只读请求完成验证。

## 只读接口

所有参数自动带目标 `shId`；显式或嵌套提供其他 shId 会被拒绝。

| 方法 | 路径 | 参数 |
|---|---|---|
| get | /declaration/list | page,size,title可选；返回data.list,total，不预设仅一页 |
| get | /declaration/detail | id |
| form | /declaration/form/pageWithAnswer | declareId,formId,recordId:""；projectTypeId可选 |
| get | /form/pageWithAnswer | formId,recordId:""；子表formId来自父字段refForm |
| get | /declaration/projectType/projectTypes | declareId |
| get | /declaration/docTemplate/list | declarationId,type（1申报、2专家） |
| get | /declaration/getApplyDocByDeclarationRecordId | recordId,templateId；工具另需--declaration-id核对归属 |
| get | /declaration/process/getNodesByTemplateId | templateId,declareId |
| get | /declaration/form/mappingOptions | pageId,fieldId；返回bizProperties,poolFields |

表单返回页面数组，字段在 `page.pageFieldAnswers[].fields`。空recordId用于配置；不能借本工具读取申请人答卷。查询失败、非JSON或权限拒绝都不是“空结果”。

## 项目及类型

`json /declaration/create`：

```json
{"title":"本次明确的项目标题","declarationSubject":3,"publishTime":"本次确认的yyyy-MM-dd HH:mm:ss","endTime":"本次确认的yyyy-MM-dd HH:mm:ss","contentUrl":"本次上传返回的URL","publishStatus":false,"applyCompanyCheck":0,"applyUserCheck":0,"applySubmitCheck":0,"openWaterMark":false,"waterMark":"","processTemplateId":"","expertAcceptanceForm":"","docTemplates":[],"isDistinctUser":false,"isCheckRepeat":true,"isTrimMean":false,"enableMultiWorkGroup":false,"blindReviewEnabled":false,"commentEditable":false,"certId":0}
```

这是结构示意，不含可直接执行的时间或资源。declarationSubject 1集体、2人才、3项目；会员检查0为允许非会员，需遵守用户设定。commitLimit如果使用，是JSON字符串，等级需动态查询。创建响应可能没有data；按独特标题回查列表取得id，再读详情。新项目会生成默认页面、字段、类型、流程，不能照旧样本预填ID。

`json /declaration/update`：当前详情的id及需要修改的参数；保留未修改配置，回查publishStatus。发布需明确授权。当前封装不接收deleted:true。

`json /declaration/projectType/addType`、`/update`：declarationId,name,introduction,publishStatus，更新加id。类型publishStatus与整个项目发布状态不同。

## 页面和字段

`json /declaration/form/addPage`、`/updatePage`：declareId,formId,pageName,multiAble,multiLimit,showType:1,nodeId:"",required,docTemplate:"",scoreLimit:0,scoreMin:0,scoreCategory:"0",flag,splitByType:false；更新加id。flag=-1通用、4单位、5人员、6项目信息、29人才信息、30集体信息；复用新项目默认业务页，不随意把普通页当业务页。

`form /form/movePage`：pageId,formId,sortOrder（从1开始）；回查整个页序。

`json /form/save`：formId,pageId,pageNum:pageId,subjectType:5,fieldName,paramType,option,required,canExport,onShow:1,editable,tipMsg,fullTips,regEx,sampleFileUrl,fieldProperty,bzType,defaultValue,refId:"-1",sortOrder,counterEnable,formParamLimit；更新加id。已有字段先读取，保留业务属性和来源，不复制答案字段、旧refForm、选项ID或跳转ID。

| paramType | formParamLimit与说明 |
|---|---|
| input、textarea | maxLimitLength按原文；不是页面数量 |
| fullInput | 富文本，模板常见特殊标记；限制页数写提示并验证导出 |
| radio、select、selectMore | option:[{"t":"选项文本"}]；新字段不复制旧选项id/j跳转目标 |
| date | dateSize:"day"；其他粒度按已核对前端契约 |
| imgUpload | 图片字段，保留类型 |
| fileUpload、multiFileUpload | alloweUploadFileType（实际拼写）,fileSize,fileNum,minFileNum,allowZip |
| subForm | multiAble:true,submitLimit；保存后查询新refForm，再配置子表页列 |

`json /declaration/form/mapField`：fieldId,fieldProperty,refId。业务映射用refId:"-1"；字段池来源需独立核对，此封装不支持新增池关联。元数据fixed、required或前端控件限制不代表服务端拒绝；本工具不会据此阻止已授权保存。

## 资源和模板

`upload`先 `POST FORM /resource/cos/authV2`（shId,typeName,fileName），使用临时凭证向COS上传。介绍用fullInput；主模板doc；分页form。返回的key须在目标协会目录。以ETag/MD5与CDN下载SHA-256双重校验。下载使用官网Referer和会话User-Agent；没有来源头可能被CDN拒绝，先回查，不重传。

非fullInput上传后 `json /CosInfo/insertCosInfo` 登记 `{url:key,storageSize:字节数,fileName}`，已封装在upload内，不通过通用request直接调用。上传报告stage区分authorizing/uploading/uploaded/hash-verified/registering/complete；登记失败不能据此重传COS。

主模板 `json /declaration/docTemplate/add`、`/update`：

```json
{"declarationId":"新项目ID","docName":"申报书","type":1,"templateTypeBoList":[{"shId":"目标协会ID","declarationId":"新项目ID","templateId":0,"projectTypeId":"0","docUrl":"上传所得URL","exportType":0}]}
```

type=1申报书，2专家模板；exportType=0 Word，1 PDF；projectTypeId="0"默认，也可选属于此项目的类型。新增templateId=0；更新顶层加id，配置行保留已有id、templateId改为主模板ID。分页模板在页面docTemplate中，不能替代主模板。

## 签章回传节点

`json /declaration/process/addProcessNode`、`/updateProcessNode`：shId,templateId（详情processTemplateId）,declareId,name,type,sortOrder,approvers,operatorId,startTime:"",endTime:"",formId:"",sendMessage:false,onceNode:false,passId,rejectId:"",value:"",feeAmount:0；更新加id。上传节点type="uploadDeclareApplyDoc"，申请人操作人为approvers:[{id:"0",name:"申请人",type:"applyUser"}]、operatorId:["0"]。

节点还需 `declareTemplateBo:{templateId:新主模板ID,fieldName:"签章申报书",tipMsg:"打印签章后上传PDF",onShow:1,required:true,formParamLimit:{fileSize:"",alloweUploadFileType:"pdf"}}`。先创建上传节点并回查，随后改开始节点passId，新上传节点passId指向本项目结束节点。模板ID与流程templateId不是一个标识。

封装仅核验开始、结束和申请人上传节点。审核表单、专家组、审核人要补足其归属查询后扩展，不能填入历史人员ID。

## 既有答卷的申报表导出

当前普通后台前端导出按钮使用`GET /declaration/getApplyDocByDeclarationRecordId {recordId,shId,templateId}`，成功返回导出文件URL。不把异常日志中`formId/docTemplate/finishCompany`等服务端内部参数当成该按钮的外部契约。导出使用服务端已保存答案和当前模板配置，不重新提交答卷。

```powershell
node "$skillDir/scripts/declare.cjs" request --session-dir $sessionDir --sh-id $shId --declaration-id $declarationId --method get --path /declaration/getApplyDocByDeclarationRecordId --params $exportParams --out $exportResponse
```

exportParams为`{"recordId":"本次已核对的答卷ID","templateId":"本次已核对的申报模板对象ID"}`。工具先核对项目、记录的协会/项目归属及主模板集合，再生成文件；不接受任意模板URL或替换答案。返回成功仍需下载文件并按[Word验收](docx.md#实际导出文件验收)检查文字。下载使用官网Referer和会话User-Agent；已获得成功URL时直接下载，不重新生成。超时结果未知时保存报告并核对，不自动重试。

2026-10-04已在225实际使用上述导出契约：无损修复主模板的字体ZIP存储并重新绑定后，两份既有科技成果推广奖测试答卷导出成功、下载完成，22项样例及4份嵌入分页DOCX各自通过文字验收，导出前后记录未变。该结果不证明PDF导出、版式、真实签章或其他项目已验证。

## 验证范围

协议来自官方前端5.8.0.0914.1137及2026-10-03普通身份实测：三种主体创建、基础编辑、页面增改排序、字段增改、五类及更多子表、业务类型编辑、介绍/Word上传、分页/主模板绑定、申请人上传节点保存和连接已在内部测试回查。

发布、复制、删除、字段池映射、专家评审、PDF导出与版式未完整验证。`POST FORM /declaration/copy {declarationId}`仅追踪到前端契约，不在当前执行目录中；不能假定复制自动改Word标记。历史成功不证明所有协会或版本均允许，2026-10-04新封装已完成内部测试科技成果推广奖创建配置回查，包含七页、五子表、三模板及上传节点。子表可能共享页面ID 0，归属须按formId和pageId联合匹配。
