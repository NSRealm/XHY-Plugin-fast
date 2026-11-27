# 导出验收、摘要与归档

创建配置、答案、正式提交状态、Word文字、PDF和版式是不同验收层级。`answersVerified=true`不代表`submissionStateVerified=true`，模板槽位与资源哈希正确也不代表服务端能导出Word。

## 复用既有答卷导出

使用普通后台会话，长ID用字符串。下列命令会调用已证实的导出接口生成文件，但不会创建或重新提交答卷。先核对项目、记录及模板归属，再保存pending和生成响应。需要明确的文字样例JSON，如`{"expectedText":["第二位成员专有文字","子表第二行专有文字"],"pageIds":["本次分页ID"]}`；pageIds可省略。

```powershell
node $entry export --sh-id $shId --declaration-id $declarationId --record-id $recordId --template-id $templateId --spec $expectJson --run-dir $exportRun --session-dir $adminDir --python $python
node $entry export --sh-id $shId --declaration-id $declarationId --record-id $recordId --template-id $templateId --spec $expectJson --run-dir $exportRun --session-dir $adminDir --python $python --resume
```

Python和样例结构先离线预检。下载仅接受本协会资源域的DOCX URL，不跟随重定向，保存SHA256并调用`docx_slots.py verify-export`检查正文、残留标记及嵌入分页。文字失败返回非零退出码，保留报告。`layoutVerified`和`pdfVerified`仍为false。

恢复时目标、身份及样例不可变。已保存URL则只下载或验收该文件；已有文件必须符合下载收据哈希。生成请求只有pending、没有成功响应时停止，不重复生成。若已有历史下载文件，可直接使用[Word工具](docx.md)验收，无需调用export。活跃锁存在时不得并发操作；进程异常退出遗留锁可用`--resume --recover-lock`；只在同主机原进程已退出时解除，pending不会删除。

## 证据摘要及去重归档

```powershell
node $entry report --run-dir $runDir --out $summaryJson
node $entry archive --run-dir $runDir --out $archiveDir
```

run-dir必须是单个project/test/export执行目录，out需是目录之外的新路径。report输出文件索引、内容哈希、字节统计和各份报告原有验收层级；旧报告和新报告保留独立条目，不把旧结论当最新在线状态。运行锁、符号链接、私有缓存目录会阻止归档。

archive创建`manifest.json`和按SHA256命名的`blobs/`，相同内容只存一份。manifest保存每个原路径和对应哈希，包括所有pending和写入收据；原目录不删除、不修改。归档可能包含业务资料，应沿用原执行目录的保管范围。
