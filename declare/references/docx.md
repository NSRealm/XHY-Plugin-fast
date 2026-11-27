# Word检视与标记

`scripts/docx_slots.py`只依赖Python标准库；如宿主提供文档专用运行时，使用其Python。它检视/修改OOXML，不负责渲染，不会自动理解空格对应哪个字段。

```powershell
python "$skillDir/scripts/docx_slots.py" inspect $sourceDocx --output $inspectionJson
python "$skillDir/scripts/docx_slots.py" patch $sourceDocx --spec $patchJson --output $newDocx
```

检视返回源SHA-256，以及各word XML部件的段落序号、完整文本和已有标记，包含表格单元格的段落。需要行/列边界时额外读取包内word/document.xml表格结构，不只按标签猜位置。工具面向常见w:命名空间OOXML；其他命名空间前缀、复杂文本框或合并表格需要专门检查。

## 字体压缩与导出兼容性

DOCX是ZIP包。Apache POI可能在模板编译时因嵌入字体的局部解压比例低于1%返回`Zip bomb detected`；整个条目的最终压缩比正常、Word能打开或ZIP CRC通过，都不能排除此问题。`inspect.packageCheck`返回CRC、字体存储方式和增量解压采样风险。采样不是特定服务端版本的精确模拟，通过后仍需实际导出验证。

`patch`和`bind`自动将`word/fonts/`下的字体条目存为`ZIP_STORED`，保留字体字节及其XML引用，不删除字体、不修改服务器安全阈值。生成后的增量采样失败会阻止继续执行。修复已有模板使用独立命令：

```powershell
python "$skillDir/scripts/docx_slots.py" normalize-package $sourceDocx --spec $hashJson --output $newDocx --report $packageReport
```

hashJson为`{"sourceSha256":"inspect返回的哈希"}`。该命令不接受正文编辑，逐项核验全部ZIP条目解压后的内容不变，记录`allEntryContentsPreserved`与修复前后检查；输出必须为新文件。上传绑定前检查主模板及其引用的分页模板，只更换有修复需要的文件。文件大小增长属不压缩字体的预期结果。绑定保留已有模板对象ID与配置行ID，并回查URL、类型、页面字段、流程与发布状态。

自闭合w:t文本节点按空文本处理；绑定时保留它们，不将后续run的XML误读为正文。该行为已在含此结构的主要完成人模板及离线回归中验证。

补丁结构：

```json
{"sourceSha256":"inspect返回的哈希","edits":[{"part":"word/document.xml","paragraph":12,"expectedText":"该段落原始完整文本","text":"加入或替换为新字段标记后的完整文本"}]}
```

真实段落序号来自inspect，不照抄示例。每段一次编辑，源哈希和原段落文本必须匹配。空段落可令expectedText为空，text为新标记。保存到新文件；脚本保留其他ZIP部件，不覆盖原件。跨run标记按完整段落处理，再分配到原run；优先用它替换等长数字ID或填空位，不用它大幅重写复杂混合格式段落。修改后的可见文本和版式仍须核验。

| 标记 | 用途 |
|---|---|
| `{{数字ID}}` | 普通字段或子表入口 |
| `[数字ID]` | 子表模板行的列字段ID；不是refForm |
| `{{@数字ID}}` | 图像/富文本等特殊标记，保留原语法并核对字段类型 |
| 单独段落中的数字pageId | 插入绑定了docTemplate的重复页面 |
| `{{finishCompany}}`、`{{finishUser}}` | 样本中出现过的命名聚合标记，具体渲染与排序规则未验证 |

子表常见结构：表头某格有父字段`{{ID}}`，下一行各列有`[列ID]`。主模板中的分页ID与该页面docTemplate必须同时正确，分页Word中的每个字段ID须属于该页。新建子表不能把原refForm复制过去；选项跳转也不能残留旧字段ID。

空白模板处理：先为每个可填写位置建立字段语义key，再待服务端生成ID后填入。签字、盖章和签署日期常为线下区域，保留版面，不填造签名。附件目录可以由在线上传控件承接，不必把文件URL强塞入Word正文。保留原有规则文本、表格和页面设置；业务日期与原文条件冲突时指出，不擅改原件。

校验：全部标记有且只有正确的映射对象、同字段重复引用一致、没有旧ID、子表列数对应、分页引用正确；核对源文件仍为原哈希。字节/结构验证不能证明排版，通过Word或可用的文档渲染器渲染全部页面后检查。没有渲染器时记录“未检查版式”；没有真实测试答卷导出时记录“未验证实际导出”。

## 重复页与分页模板导出

2026-11-04 在 930 实测（完成人 2 条、完成单位 2 条，字段直接用页模板表头+一行数据）：

- 页面的 `docTemplate` 在导出中以 `w:altChunk` 嵌套 DOCX 插入，每条记录一个 chunk；多条记录按顺序内联流动，**不会自动分页**，同一页上继续排下一张表。
- 标题放在主模板（重复页标记之前），页模板只放“表头 + 一行数据”的表格；若页模板自带标题，每条记录都会重复标题。
- 页模板若沿用原子表表格，必须清除表头中的子表父字段标记，否则导出会渲染成 `[]`。
- 这类导出文件用 python-docx 打开会因 altChunk 目标不是 XML 而失败，LibreOffice 渲染 altChunk 也不可靠；版式核对可用 Microsoft Word COM 打开并另存 PDF，再渲染 PDF 检查。
- 重复页记录不强制分页，`finishUser` 也不会把重复页姓名汇总到“一、项目基本情况”（同一页面上系统默认人员字段已占用 `username` 属性，改属性会返回 errno=447 字段已存在）。


## 语义绑定

创建流程使用`bind`，先写语义槽位，待查询得到本次字段和页面对象后填入bindings。可由workflow的template步骤调用；单独命令如下：

```powershell
python "$skillDir/scripts/docx_slots.py" bind $sourceDocx --spec $bindingJson --output $newDocx --report $manifestJson
```

spec结构包含sourceSha256、edits、bindings，以及推荐列出的requiredFields/requiredPages。edits仍使用inspect的段落序号与expectedText；text改用以下标记：

| 语义标记 | 绑定对象 |
|---|---|
| `{{field:project-name}}` | bindings.fields中的普通字段/子表父字段 |
| `{{rich:description}}` | fullInput或imgUpload字段 |
| `{{column:unit-name}}` | 子表列；绑定对象须带parentKey指向父字段，列formId须等于父refForm |
| `{{page:people}}` | bindings.pages中的重复页；必须独占段落 |

字段绑定使用本次查询到的id、paramType、formId、pageId等；页面绑定使用id与formId。所有ID为字符串。分页Word额外指定`pageKey`，检查引用字段确实属于该页。新建模板时绑定通常来自workflow的`$ref`，不手抄旧ID。

bind只允许插入/替换标记，保持原有业务文字；有意改文字使用patch并单独审查。它会拒绝未知语义key、错误字段类型、错误子表归属、错分页字段、缺少必需槽位及残留的未知数字标记。已有模板的旧裸pageId须列入obsoletePageIds并显式替换。它支持自闭合空段落；inspect标为complexParagraphs的嵌套文本框须用专门OOXML处理，不能将普通段落补丁直接套入。

## 实际导出文件验收

用户已授权测试填报/导出且已有服务端导出DOCX时，使用合成样例数据验证文字是否真正进入文件：

```powershell
python "$skillDir/scripts/docx_slots.py" verify-export $exportedDocx --spec $expectedJson --output $reportJson
```

expectedJson为`{"expectedText":["合成项目名称","合成第二位完成人专有内容"],"pageIds":["本次实际分页数字ID"]}`，其中pageIds可选。至少覆盖普通字段、富文本、子表第二行和重复页第二条等本次实际使用的结构；姓名也可能出现在一览表中，重复页验收要包含该页独有的证件编号、邮箱或贡献文字。命令检查样例文字与未替换标记，失败返回非零退出码；不主动生成答卷或调用未知导出接口。

服务端可能以`w:altChunk`嵌入分页DOCX，并在其中再嵌入第二人/第二单位。验收会沿内部aFChunk关系递归检查这些子文档，记录`embeddedDocxChecked`；未知格式或外部altChunk不会被静默当成通过。不得只检查主`word/document.xml`便宣称分页完整。

PDF或图片中的文字不在此检查范围，签章图、分页、行列布局仍需渲染查看。报告明确textExportVerified与visualLayoutVerified，不能把前者写成完整导出验收通过。2026-10-04在225修复主模板后，两份既有测试答卷真实导出成功；各验证22项样例和4份嵌入分页DOCX，无残留标记。版式、PDF导出及真实签章仍未验收。
