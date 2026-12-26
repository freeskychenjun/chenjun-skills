---
name: wps-office-cooperate
description: 在 Windows 的 WPS 文字、表格或演示窗口中连接、检查或实时编辑文档。用户指定 WPS、当前打开的稿件，或要求一边看一边改时使用。支持 Word 修订批注、Excel 数据与图表、PPT 文字和版式。纯离线生成、仅出独立报告或指定微软 Office 时另选工具。
version: 1.47
---

# wps-office-cooperate：在 WPS 里实时改 Word / Excel / PowerPoint

> 当前 **v1.47 开发基线**；本分支含协作保护修复，尚未发版。版本历史见 [reference/changelog.md](reference/changelog.md)。

**能力边界**：只走 WPS（Writer `KWPS.Application`、表格 `KET.Application`、演示 `KWPP.Application`）。Word 文字改动走修订（可逐条接受/拒绝）；Excel 与 PPT 直写，外部 COM 修改不进撤销栈，靠锚点校验、快照/日志与回读核对。

## 触发边界

- 用：用户指定 WPS、当前正开着的稿件、要求一边看一边改、要求改动当场出现在 WPS 窗口里。
- 不用：纯离线生成或批量处理副本、只要独立报告且不动原稿、指定微软 Office 窗口。
- 单说“做一份 PPT”“加批注”“清洗表格”时，结合是否已有 WPS 实时协作上下文决定；没有就按离线方案处理，不要仅凭通用词触发。
- 同一份文档在本协作期间只走本 skill 一条通道；不要在 WPS 独占打开时再用 openpyxl/python-pptx 等改磁盘副本。

## 入口与调用

`<skill>` 为安装目录。主示例统一为：

```powershell
powershell -Mta -NoProfile -ExecutionPolicy Bypass -File "<skill>\scripts\woc.ps1" word status
```

通用形式：`powershell -Mta -NoProfile -ExecutionPolicy Bypass -File "<skill>\scripts\woc.ps1" <word|excel|ppt> <命令> [参数]`。外层必须带 `-Mta`；`word.ps1` / `excel.ps1` / `ppt.ps1` 参数一致，可直接调用；`office.ps1` 是兼容旧入口的转发别名，不再作为主示例；`woc.cmd` 只用于简单参数，公式/`^`/`&`/`$` 不要走 cmd.exe。app 名只有 `word` / `excel` / `ppt`（`office` 仅旧别名），`powerpoint`/`pptx` 等一律 `BAD_ARGS`。

- 输出一段 JSON：成功 `{"ok":true,"result":{...}}`，失败 `{"ok":false,"error":{"code":"...","message":"..."}}`，失败退出码通常 2（`check*` 门禁为 3）。
- 参数绑定失败时 stdout 为空或返回带 `argv` 的 `BAD_ARGS`；先核对参数名、逗号列表是否整体加引号、枚举是否用 ASCII 别名。布尔开关只写开关本身或走 JSON，不要写 `-Bold $true`；`close` 只通过 `-Save`/`-Discard` 处理未保存关闭。
- 所有命令支持 `-TimeoutSec <秒>`（默认 180）；WPS 弹对话框等场景返回 `TIMEOUT`。首次调用会用系统 `csc.exe` 编译 helper（按源码哈希缓存）。

## 按用户意图决定动作

| 用户意图或状态 | 做什么 | 什么时候停 |
|---|---|---|
| 只问当前开了什么 | 只调用 `status`，返回相关文档摘要 | 不接管、不扫全文、不保存、不关闭 |
| 连接已有稿 | `status` 核对完整路径，确认文件存在或已在窗口内，再 `open`；只有 PPT 新建才用 `open -Create` | 路径有歧义或缺失时停下，不自动创建；不扫全文、不 render |
| 只读检查 | 只读目标范围，按需 `read`/`render`/`check`；不启用 PPT 内容标记 | 不改正文、不写批注、不保存、不关闭 |
| 编辑现有稿 | 明确路径及工作表、段落或页；读锚点后写入并回读 | 完成后对仍打开的目标执行 `finish -Doc <路径>`，默认留窗；Excel 不带 `-Cell` |
| 明确要求保存或关闭 | 保存和关闭分开判断；关闭前再次核对目标和未保存状态 | 有未保存改动且去留未明确时保留窗口，说明待决定项 |
| 用户中途关闭或目标变更 | 停止该目标的待执行操作，报告当前状态 | 收到继续指令后显式 `open`、重读锚点；旧批次不能直接续跑 |

## 写前保护与停止条件

1. **先 status，再动手**：报出即将修改的完整路径（Excel 加工作表名，PPT 加页/形状），不碰未指定文件；`readOnly:true` 时不要绕路写，先问用户。
2. **写前核对、写后回读**：写命令优先带 `expect`/锚点并检查每条 `before`/`after` 或 `textAfter`；不靠“没报错”宣布完成。写前按需 `snapshot`（Excel 批次有 `preSnapshot`）；`save` 只在用户要求或确认后执行。
3. **写批次用 `batch -Ops <json> -StopOnError`**：技能内所有写操作批次都必须带 `-StopOnError`。首个失败后保留已成功项，其余标记 `skipped`，顶层 `ok:false`、退出码 2，并增加 `skippedCount`；逐项检查 `ops[i].ok`、`failedCount` 并回读。通用 `batch` 不保证整批回滚；不要把 `save`/`close`/`quit` 放进编辑批次。
4. **失败即停，不盲目重发**：写入失败、超时、管道断开或返回 `outcome:"unknown"` 时停止后续写入；客户端超时不代表 COM 已取消。若请求可能已送达，保留原错误并先回读目标区域/差异，等 WPS 恢复后确认，禁止盲目重发。单条 `write -Items`、`revise`、`text -Items` 等自身原子批的承诺不能套到通用 `batch`。
5. **冲突暂停**：锚点/`expect`/`find` 不符、文件被用户改动或关闭、恢复时目标不能唯一确认，立即停止该目标后续操作并报告，不覆盖、不强行重试。PPT 前插/删页/重排、重名形状或旧快照无法证明对应关系时暂停自动恢复；`diff` 的 `indexShift` 只辅助展示，不能证明页序未变。Excel 按批次日志 `restore` 仅恢复本批且未被别人继续改的单元格；当前值与写入前/写后证据不符或日志归属不明时按冲突处理，禁止整块覆盖，旧日志默认只预览。恢复后检查 `refused`、`previewOnly`、`conflictCount` 和 `missing`，有拒绝、预览、冲突或缺项时不得继续保存。三端用户中途关稿后统一返回 `DOC_CLOSED`，不静默重开；只有显式 `open` 才继续。
6. **收尾与关闭语义**：
   - 默认收尾调用 `finish -Doc <路径>`：三端都保持文档打开，只清接管提示/协作意图并返回完成信号，不保存、不关闭、不碰文档内容。
   - 仅当用户明确要求关闭时才 `close -Doc <路径>`。未保存关闭只能用明确 `-Save`（保存后关闭）或 `-Discard`（丢弃改动后关闭）；未给两者且存在未保存改动时保留窗口并说明待决定项，不静默丢弃；已无未保存改动时可普通关闭。
   - 常规流程不使用 `quit`：仅当确认实例中没有打开的文件时才允许退出；绝不按映像名批量杀进程，只按返回的 `processes`/`documentsLeft` 汇报。
   - 只有 `ppt open -Doc <路径> -Create` 允许新建演示文稿并落盘；普通 `ppt open` 只打开已存在文件，路径不存在返回 `NOT_FOUND`；只读请求永不创建。Excel 新建用显式 `new`，不要写 `open -Create`；Word 不通过 `open` 新建。
7. **只做任务需要的一部分**：只连接/接管时做到 `status` → `open` → 报摘要（文件、页/段/表数、纸张或尺寸、readOnly、未保存状态）就停；不 `read` 全稿、不 `render`/`audit`/`snapshot`、不 `close`。已给编辑任务则按对应参考文件验收后再宣布完成。
8. **Word 原生对象**：`formula` 写 OMML、`footnote` 写原生脚注，不随 `revise` 的 `replace` 改字；含脚注段落不要整段 `set_text`；脚注用 `footnote -Action edit`，公式用 `undo` 或重插。
9. **加密与环境**：不要默认所有环境都有透明加密。仅在部署环境已确认或保存返回明确提示时，按实际返回与 [reference/encryption.md](reference/encryption.md) 说明交付限制；未确认时不推断密文，也不依赖特定机器上的外部解密脚本。不要为“判断是否加密”花步骤读文件头。

## 任务参考与专题

按任务只读需要的一份：

- [reference/word.md](reference/word.md) —— Word 定位、修订、批注、格式、公式/脚注、表格整备与最小例子。
- [reference/excel.md](reference/excel.md) —— Excel 选区、锚点、批量写、日志/整表快照选择、图表与冲突恢复边界。
- [reference/ppt.md](reference/ppt.md) —— PPT 形状定位、文字改写、图文布局、检查与恢复边界；自由版面直达 [reference/ppt-json.md](reference/ppt-json.md)，预设建页直达 [reference/ppt-presets.md](reference/ppt-presets.md)。

遇到对应任务或异常再按需读：[reference/word-quirks.md](reference/word-quirks.md)、[reference/excel-quirks.md](reference/excel-quirks.md)、[reference/ppt-quirks.md](reference/ppt-quirks.md)、[reference/workflows.md](reference/workflows.md)、[reference/multi-task.md](reference/multi-task.md)、[reference/multi-task-excel.md](reference/multi-task-excel.md)、[reference/multi-task-ppt.md](reference/multi-task-ppt.md)、[reference/multi-task-session.md](reference/multi-task-session.md)。多任务保持单一 COM 写入者：并行规划、合并后由父代理按顺序提交。版本历史见 [reference/changelog.md](reference/changelog.md)；验收记录见 [reference/word-acceptance.md](reference/word-acceptance.md)、[reference/excel-acceptance.md](reference/excel-acceptance.md)。
