# WPS Writer ≠ Word：实测差异表

> **当前交互口径（2026-12 文档修订，未发版）**：下方历史实测条目保留原样；调用规则以 [SKILL.md](../SKILL.md) 与 [word.md](word.md) 为准。重点：`finish -Doc <路径>` 保持文档打开；`close` 的未保存关闭只用明确 `-Save` 或 `-Discard`；用户关闭后统一返回 `DOC_CLOSED`，不静默重开；常规流程不用 `quit`；写批次用 `batch -StopOnError`。

本机实测环境：WPS Office **12.1.0.29161**（无微软 Office），COM 由 WPS 接管；`KWPS.Application` 能跑通整套 Word 对象模型，但"脾气"不同。下表每条都是这台机器上跑出来的，照着写能少走一圈。

**出处**：`[研]` = `D:\DSH工作区\wps-skill-research\WPS协作Word-skill-可行性研究.md`（2026-10-23 真机实测，标注 § 章节）；`[设]` = 本目录 `DESIGN.md`；`[未验]` = 未验证。

| 现象 | 实测表现 | 正确写法 | 出处 |
|---|---|---|---|
| **每个表格行被算作一个空段落** | `Document.Paragraphs.Count` = 正文 `w:p` 数 + 表行数：7334 段 / 23 表 / 555 行实测 `6779 + 555 = 7334`；逐个表看：4 个单元格后多一个空段号、8 行表多 8 个（2026-11-01 实测） | 用 `Paragraphs` 段号做映射时必须**给每个表行补一个空段**；`Content.Text` 按 `\r` 切块**不含**这些空段，所以 v1.7–v1.10 的块模型在带表文档上必然错位（实测 7334 段切出 7328 块，从第 2 段起整篇偏） | [隅 v1.13] |
| `Content.Text` 隐藏未接受的删除 | 有修订时 `Content.Text` 给的是"接受视图"（删除的文本不出现），而 `Range.Text` 也同样是接受视图；两者一致，但**修订数≠0 时块模型一律回退**，等于实时协作时读侧只有慢路径 | v1.13 起改走 `doc.Content.WordOpenXML` 一次取全稿 + 本地解析（`w:delText` 不取即可对齐 `Range.Text`），7334 段实测 48 s → 6 s | [隅 v1.13] |
| 内嵌图片在图内文本里是 `/` | 逐段 `Range.Text` 对一张内嵌图返回 `/`（不是 U+FFFC）；XML 里是 `w:drawing` | XML 侧把 `w:drawing`/`w:pict`/`w:object` 映射成 `/` 才能与 `Range.Text` 逐字一致；含 `w:sym`（Wingdings 勾选框）或一段多图的段落**单独回读**最稳 | [隅 v1.13] |
| `Application.Name` 冒充 Word | `Name="Microsoft Word"`、`Version="12.0"`、`Build="12.1.0.29161"`、`Path=...\Kingsoft\WPS Office\12.1.0.29161\office6`（`status` 的 `app` 字段原样返回过，2026-10-23 复核） | 判断套件看 `Path`（含 `Kingsoft` 即 WPS）或 `Build`，**不要**看 `Name`/`Version`；`doctor`/`status` 返回的 `app` 字段已是真身 | [研] §2.2 |
| 样式名只认中文本地化名或内建常量 | `Paragraph.Style="标题 1"` OK；`="Heading 1"` → PS `E_FAIL`、python `0x80020009` | 用 `Style.NameLocal` 读回的中文名（`标题`/`正文`/`标题 1`），或内建常量（`-2` = 标题 1）；不确定时先 `read` 看 `style` 字段 | [研] §2.2、§2.4 #1/#10 |
| `Document.Range` 是**方法**不是属性 | `$doc.Range.Information(3)` → `[PSMethod] does not contain 'Information'` | C#：`doc.Range(a, b)`；PS：`$doc.Range(0, 0)`。任何"先拿 Range 再调方法"的写法都会踩 | [研] §2.4 #9 |
| 关掉最后一个文档 = 静默杀掉自动化实例 | 关最后一份文档后实例已死（进程 5→3），但**不抛异常**：`$app.Version` 变空串、`Documents.Count` 返回 0、`Range.Text` 返回空 | 留文档保活；每次操作前校验 `Documents.Count`/`Version`，别信"没报错"；本 skill 的 `close` 只在"无文档"时才 `Quit`，并回报 `processes` | [研] §2.4 #4/#8、§5-2 |
| 每次 `New-Object` 都是**新实例**，不是复用 | 进程 5→9；各实例的 `Documents` 互相看不见，A 实例读不到 B 实例打开的文档 | 先附着已运行实例（C# `Marshal.GetActiveObject("KWPS.Application")`，python `win32com.client.GetActiveObject`），没有再创建；本 skill 全命令共用一个实例 | [研] §2.4 #3、§5-1 |
| 没有 `Range.CopyAsPicture` | 方法表里只有 `Copy`，"截一段出来看"没有 API | 版式核对只走 `Windows(1).Panes(1).Pages(n).EnhMetaFileBits` → GDI+ 画 PNG（`render` 已封装；单页 EMF 57–82 KB、非空白像素 4.77%） | [研] §2.2、§2.4 #2 |
| 改动后视图跳回光标 | 每次写入后视口回到光标处，"跟随滚动/自动翻到改动处"做不到 | 不承诺跟随。要核对用 `render` 出图；要让用户自己看，就给出段号与段落开头文字让他定位 | [研] §1.3、§2.4 #5 |
| 批注/修订作者固定为登录用户 | 修订 `Author=陈鋆`；`Comments.Add(range, text)` 只有 2 个参数，传 3 个 `TypeError`；改作者得动 `Application.UserName`（[未验]） | 接受"作者 = 当前登录用户"，AI 改的与用户改的分不开；要留痕就把署名写进批注正文（如"（AI 校对）"） | [研] §2.2、§2.4 #7 |
| 表格会占用段落编号 | 按段落号下"第 3 段之后插入"，实际插进了表格第一格 | 动手前必 `read`；items 必带 `expect`；`read` 标了 `inTable: true` 的段落不要 `insert_after`；插入会改变后续编号，故 items 按 `para` 倒序执行 | [研] §5-7、[设] §3 |
| 刚插入的文本再替换会二次命中 | 参考实现注释里的实测：`"P"`→`"P-"`→`"P--"`（新插入的文字被下一次替换又匹配到） | 插入前把最终文本算好、一次写到位；不对同一段做链式替换 | [研] §1.3、§2.4 #6 |
| 反向纠错：`Range.Cells` 其实**存在** | `Table.Range.Cells.Count=9` 正常；参考仓库注释"WPS 没有 Range.Cells"不成立（或仅特定场景） | 别因为别人的注释就绕路，先实测再决定绕法 | [研] §2.4 #11 |
| 别用 PowerShell 5.1 写 COM | PS 5.1 晚绑定下 `Documents` 返回裸 `__ComObject`（`does not contain a method named 'Open'`）、`RPC server is unavailable`、`Range.Information` 调不到；同一动作 python 一次通过 | COM 逻辑放 C# helper（`csc.exe` 编译），PS 只做参数转发——本 skill 的形态；**不要**在 `.ps1` 里直接 `New-Object -ComObject` | [研] §2.3 ③、[设] §1 |
| 源码含中文会炸 | PS 5.1 按 ANSI 解析含中文的 `.ps1`，中文变乱码并报看似无关的语法错 | `.ps1`/`.cs` 一律纯 ASCII，中文只出现在 JSON 字符串里（`write` 工具产出无 BOM UTF-8，尤要注意） | [设] §4-6、记忆《pwsh 工具实为 PS5.1 与无 BOM 坑》 |
| 批注锚点让同段字符位置错 1 | 批注旁做 `replace` 会多删/少删一个字（实测"对无实测"→"对无实测测"） | helper 已改为读回校验+±3 自动纠正，纠正不了就拒绝；必要时先删批注再改 | 2026-10-23 白塔河第 74 段 |
| `Table.Range.End` 是**排他端** | 判"这段在不在表内"用 `start <= Range.End` 时，**紧接表格之后的那段正文**（`Range.Start` 恰好等于表末）会被算成表内：实测 10521 段报告把段 10297 的"为满足表3.3-2的控制要求…"标成 `inTable:true`，白跑 2 次 `render` 才排除 | 一律 `Range.Start <= start && start < Range.End`（段区间半开且铺满全文，正好只有一个段能命中）；v1.8 起 `read`/`search`/`audit` 都按此判据 | 2026-10-26 新干枢纽报告复盘（§4 缺陷 B） |
| `Find` 的字符偏移 → 段落号**必须按区间校验** | 候选段只用"该段文本包含这个词"裁决，在长表格区域会选到错邻段；错段号≠0，所以连"漂移→退回慢扫"的兜底都不会触发（实测漏 4 条真实题注、同一段被重复报 3 次，据此还写出过错误结论） | 候选段用 `Range.Start <= offset < Range.End` 裁决（候选不变，只换判据）；校验不过才退回逐段慢扫；结果标 `verified:true`，同段多命中用 `foundStart - paraStart` 各自算 `at`（`Range.Text` 遮删修订时会漂，故再按段内递推纠正） | 2026-10-26 复盘（§3 缺陷 A） |
| 表格单元格与行末标记都算段落 | 10521 段的报告里 9000+ 段是单元格；按段号全扫 = 22 次 `read`、4.5 分钟，而真正含题注的段不到 40 个 | 先 `captions` 出清单（与段数几乎无关），再按 `para` 定点读；非要全扫就用 `read -SkipTableCells -Count 0`（一次调用） | 2026-10-26 复盘（§5 缺口 C） |
| 题注判据：标签必须在**段首** | 用"段内含 `表 N`"判题注时，正文句"如表3.3-2所示"也会被算成题注；题名做进表格第 1 行的表又会同时被报"缺题注"和"题名在表内" | 用同一个题注解析器（`^\s*(表\|附表\|图\|附图)\s*数字`），`audit`/`table -Action caption`/`captions` 三处共用；表内题名只报 `table-caption-in-row`；图片题注允许在图片后 1–4 段（实测有图名隔着一个空段和一个"/"残段） | 2026-10-26 复盘（§6 缺陷 D + 现场数据） |

| 窗口标题可改写（Writer） | `doc.ActiveWindow.Caption` 可写，`GetWindowText` 读到真实窗口标题变成 `〔AI接管中〕 文件.docx - WPS Office`。**但 WPS 12 把文档显示成标签页并从右截断（约 22 个半角字符）**：给 `上高县南港水库引调水工程可行性研究报告.docx` 加后缀「〔AI 协作中〕」截图像素与不加完全相同（等于没打），所以 `hint` 把标记放**前面**；文档不在前台时 `doc.Windows(1).Caption` 同样可写 | 用作接管提示（`hint`）。还原 = 写回 `doc.Name`；`save -As` 改名后要重写，否则标题停在旧文件名 | 2026-10-30 v1.11 探针 |
| `Application.StatusBar` 在 Writer **只写不读、且界面不渲染** | 赋值成功且 `DisplayStatusBar=True`，但读回抛 `Cannot get property value because "StatusBar" is a write-only property.`；更关键的是**状态栏看起来没变**（截图仍是 页面/字数/拼写检查，没有写入的文字） | 只报"写入被接受"；**别在 Writer 侧承诺状态栏可见**，报进度用气泡（`-Toast`）或标签页标记；`hint` 返回里的 `statusBarNote` 已写明这一点 | 2026-10-30 v1.11 探针 + 截图 |
| 表格侧 `Workbook.ActiveWindow` 常为 null | 打开的簿不是当前活动簿时 `wb.ActiveWindow` 返回空（读 `.Caption` 抛异常）；`wb.Windows(1).Caption` 读写正常；表格侧 `Application.StatusBar` **可读写**，写 `false` 交还 WPS | 表格一律走 `wb.Windows(1).Caption`；清状态栏用 `StatusBar=false` | 2026-10-30 v1.11 探针 |
| PPT 没有可写的单文档标题 | `ActiveWindow.Caption` 只读（赋值抛 `Cannot find an overload for "Caption"`）；`Application.Caption` 是**应用级**且标题按 `<稿名> - <Caption>` 渲染，写进去会顶掉本地化的"WPS 演示"，安全恢复需持久化状态 | PPT 侧接管提示只给托盘气泡，响应如实返回 `captionSupported:false` | 2026-10-30 v1.11 探针 |

## 边界与未验证

- **版本**：只在 **12.1.0.29161** 上验证。同事若装的是别的 WPS 版本，上表结论**未验证**，先用 `doctor` + 一份小文档试两三条（样式赋值、`render`、`close`）再上真稿。
- **并发**：用户正在打字/有对话框时的写入行为（`BUSY` 场景）——[研] §6 记为待补测，**未验证**。稳妥做法是等用户停手再动。
- **错误码映射**：`BUSY`/`ENCRYPTED` 是 [设] §2 约定的错误码；当前 helper 未单独映射时，会以 `COM_ERROR` + HRESULT（如 app 忙为 `0x8001010A`）出现。见到含义相同的现象，按 [SKILL.md](../SKILL.md) 故障排查表同一条处理。
- **公式（OMML）**：v1.29 已实现（`formula` 命令），实测事实见文末「2026-11-02 公式 / 脚注 / 总览图」。
- **Excel / PPT**（`KET.Application` / `KWPP.Application`）：v1.1 起已支持，各自差异见 [excel-quirks.md](excel-quirks.md)；本文件只记 Writer 侧。

## 2026-11-02 公式 / 脚注 / 总览图 实测（v1.29，WPS 12.1.0.29161）

一条一行，全部是这台机器上跑出来的；每条后面是当时的实测证据原文。

| 现象 | 实测表现 | 正确写法 |
|---|---|---|
| **WPS 只认 Flat OPC 包** | `range.InsertXML(...)` 传完整 `pkg:package`（`/_rels/.rels` + `/word/document.xml` 里带 `xmlns:m` 的 `<m:oMath>`）→ `Document.OMaths.Count` 0→1，可回读 `OMaths.Item(1).Range.Text`。**裸 `<m:oMathPara>`/`<m:oMath>` 片段不行**（插进去是空/报错） | 用 `FlatDocument()` 拼包（`scripts/helper/word/Formula.cs`），`<w:p>` 里放 `<m:oMath>`（行内）或 `<m:oMathPara><m:oMathParaPr><m:jc m:val="center"/>` + `<m:oMath>`（独立式） |
| `Document.OMaths.Add(range)` 不可用 | 报「值不在预期范围内」（`0x80020009` 一类），位置参数与命名参数均失败 | 唯一路线是 InsertXML；WPS 不会像微软 Word 那样把线性文本自动转公式 |
| **编号 `\tag{n}` 用 eqArr + `#`** | `<m:oMath><m:eqArr><m:eqArrPr><m:maxDist m:val="1"/></m:eqArrPr><m:e>…<m:r><m:t>#</m:t></m:r><m:r><m:rPr><m:nor/></m:rPr>…<m:t>(2)</m:t></m:r></m:e></m:eqArr></m:oMath>` → render 出来公式居中、`(2)` 靠右页边 | 照 dsh-office `OfficeHelper.cs:1704-1708` 的做法；编号是**普通文字**不是 SEQ 域，增删公式不会自动重排 |
| 行内插入会多一个段落标记 | InsertXML 后 `Paragraphs.Count` +1（包是按 `<w:p>` 进来的） | 插完若段数变多，删「插入点所在段的段末 CR」把两行合并（`doc.Range(lineEnd-1, lineEnd).Delete()`），行内式才不会多空行 |
| 独立式插入会多一个空段 | 先 `host.Range.InsertParagraphAfter()` 造空段再插入，会留下一个空段 | 插完在目标段后 1–3 段内找「文本为空且 `Range.OMaths.Count==0`」的段删掉；再把公式段 `Alignment=1`、段前段后 ≥6pt |
| **校验判据只有 OMaths.Count** | `InsertXML` 成功但 WPS 没建成公式时，`OMaths.Count` 不涨，插进去的东西可能是空段 | 插前记 `mathsBefore`，插后 `<= mathsBefore` 就按 `doc.Content.End` 增量回滚，返回 `MATH_FAILED`；**不要**只看有没有抛异常 |
| **`Footnotes.Add` 可用** | `doc.Footnotes.Add(spot, "", " ")` 成功（三个位置参数；命名参数也可）；脚注是**原生**的：WPS 自己编号，`render` 页脚能看到 `¹ …` | 插入点 `spot` 用正文 range（`p.Range.Duplicate` 去掉段末 CR，或 `-Find` 锚词后 `Collapse`），`FillNote` 时把正文两端剥开 |
| 脚注正文回读要剥两边 | `note.Range.Text` 形如 `"\u0002正文…\r"`（前导 = 脚注引用标记 U+0002，尾部 = 段末 CR）；直接 `.Text` 赋值会把标记冲掉 | `NoteBody()`：`startsWith("\u0002") → Start+1`、`endsWith("\r") → End-1`，再读/写 |
| **索引口径：`Range.Footnotes` ≠ `Document.Footnotes`** | 命中 dsh-office 的注记（`OfficeHelper.cs:2251`）：WPS 的 `Footnote.Index` 相对 `Range.Footnotes`；刚 `Add` 完集合可能未重排 | 对外**只暴露 `Document.Footnotes` 的序号**（`doc.Footnotes.Item(k)`），每次改完重读集合；`insert`/`delete` 后提示用户先 `-Action list` 再按序号改 |
| **`Document.Footnotes.NumberingRule` 可读写**（更正 dsh-office 旁注） | `doc.Footnotes.NumberingRule = 1` → 回读 `1`（`via:"Document.Footnotes"`）；`Range.FootnoteOptions.NumberingRule` 是否同版本可用**未单独验证**，代码先走 Footnotes 集合、失败再试 FootnoteOptions | 脚注编号原子/节/页切换走 `Document.Footnotes.NumberingRule`（0 连续 / 1 按节 / 2 按页），别只盯 `FootnoteOptions` |
| **`render -Overview` 的先决条件** | `Panes.Item(1).Pages.Count` 只在页面视图下可靠：必须先 `win.View.Type = 3`（现有 `render` 已先切），否则 0 页或错页 | 总览与单页共用同一取图路径（`Pages.Item(n).EnhMetaFileBits` → `Metafile` → GDI+），不引入新截图方式 |
| 总览图排版实测常数 | 7 页样张 `-Overview -Page 1 -To 7` → `overview-1-6.png` **1976×1762**（3 列 × 2 行，格宽 640，gap 14 / label 30，底 `(232,232,236)`，每格上方「第 N 页」）+ `overview-7-7.png`；返回 `shown:7, capped:false` | 每张 6 页、单次 ≤18 页；**格宽固定 640**（别跟着 `-Width` 涨，18 页会变十几 MP）；每页自己 `Dispose`，峰值只有 1 张 sheet + 1 页位图 |
| 多实例会随命令变多 | 一轮测试里 `wps.exe` 从 2 涨到 10（`doctor`/`status` 的 `processes.wps` 可见）：一次性模式下 `Marshal.GetActiveObject` 偶发失败就会**新建隐藏实例**，`open` 返回里也会给 `multiInstanceWarning` | 收尾用 `finish -Doc` 留窗，明确关闭时才用 `close -Doc`（未保存关闭需 `-Save` 或 `-Discard`）；只清**无窗口**的 `/Automation` 实例；常规流程不用 `quit`，存在其它文档、未知归属或未保存内容时拒绝退出 |


## 2026-11-02 WordWrap 极性 / KeepTogether 回读 / fillgaps（v1.30 实测，WPS 12.1.0.29161）

一行一条，全部是本机跑出来的；证据原图在 `%TEMP%\woc-v130\`（`shots/`、`shots0/`、`shots-insert/`、`kt-before/`、`kt-after/`、`gf-final-before/`、`gf-final-after/`）。

| 现象 | 实测表现 | 正确写法 |
|---|---|---|
| **`WordWrap` 极性与直觉相反** | 页宽 240 pt / 左右边距 90 pt / 20 pt Arial / "aa 3700000"：`WordWrap=-1` 首行只有 `aa`（数字另起一行，**整词**）；`WordWrap=0` 首行是 `aa 37`（**拆词**）。dsh-office 注释「WordWrap = True is the whole-word setting」同结论 | `noSplitWords` → `pf.WordWrap = v ? -1 : 0`（v1.29 及以前写成 `v ? 0 : -1`，反了）。写完必须回读，返回 `noSplitWords=true (readBack=-1)` |
| **超长 token 仍会被折断** | 文本列 60 pt 而 "3700000" 需 ~77 pt：即使 `WordWrap=-1`，WPS 也会把它折成 `37000`/`00`——它保住的是"不从空格处提前拆"，不是"永不折断" | 判读整词与否看**首行**：首行只有 `aa` = 整词；首行 `aa 37` = 拆词。别拿"有没有断行"当判据 |
| **`Row` 对象半实现（再次确认）** | `table.Rows.Item(n).Range.ParagraphFormat.KeepWithNext = -1` 抛 `0x800A1767`，老代码 `try { } catch { }` 吞掉后照样报"已设置" | 逐行走选区：`table.Cell(r,1).Range.Select()` + `app.Selection.MoveEnd(10, 1)`，再读写 `Selection.ParagraphFormat.KeepWithNext` / `Selection.Rows.AllowBreakAcrossPages`，**逐行回读**才算落上 |
| **`AllowBreakAcrossPages` 可读可写（走 Selection）** | `Selection.Rows.AllowBreakAcrossPages = 0` → 回读 `0`；9 行表 9/9 成功 | 与 KeepWithNext 一起做，结果分两栏报（`allowBreak.rowsSet` / `keepTogether.rowsSet`） |
| **往 `Table.Range.Start` 赋 `FormattedText` 会落进第一格** | `doc.Range(tableStart, tableStart).FormattedText = para.Range.FormattedText` → 文字出现在 `cell(1,1)` 的**文本上方**（渲染图 `gf-after/page-3.png` 第一版即此现象） | 表格块要先在"表格前一段的段末标记**前**"插 `"\r"`（`doc.Range(start-1,start-1).InsertBefore("\r")`），再往新空段的**折叠位置**赋 `FormattedText`；动手前用 `Range.Information(12)` 探测插入点是否在表内 |
| **删表格前那段的段末标记 = 把表格并进该段** | 把 `doc.Range(mark+1, mark+2)`（含段末标记）整体替换成 `FormattedText` → 文字又进了第一个单元格（实测复现两次） | 表格前只能**插**内容、不能**删**那段标记；代价是表格上方留一个空段（正常排版也常有） |
| **`fillgaps` 原语全可用** | `Range.Information(3)`=页码、`(6)`=页内纵向 pt、`(12)`=是否在表内；`Paragraph.OutlineLevel`（10=正文）；`Section.PageSetup.PageHeight/BottomMargin/TopMargin`；`doc.Repaginate()`；`doc.ComputeStatistics(2)`=页数；`Range.FormattedText` 可赋值搬运 | 判据：块前段 `OutlineLevel==10` 且 块首行页码 > 前段页码 且 `gap=(PageHeight-BottomMargin)-前段Information(6)-20 ≥ max(90, 文本高度*12%)`；块后首段非空/正文/无图/非题注/不在表内 |
| **`-DryRun` 的 moves 是预测** | 同一份 4 页文档：dryRun 报 2 处（gap 124.2 / 210.7），实跑搬了 2 段但表格那处 gap 变成 268.3（先搬的一段改变了后面分页） | dryRun 每个块只报**第一段**；实跑按 `maxMoves` 连搬并重新测量。报告里别承诺"dryRun 几条就搬几条" |
| **搬完段落数可能 ±1** | 被搬的那段如果是**文档最后一段**，删除时段末标记被 Word 保留 → 段数 +1、末尾多一个空段 | 属正常（文档必须以段落标记结尾）；`result.paragraphs` 会 +1，别据此判断"搬坏了" |

## 2026-11-03 · v1.33 表格整备（`table -Action plan` / `normalize` / `render -Table`）

> v1.34 从 `SKILL.md` 的 `table` 速查行下沉（该行 1.9 千字符，曾是"changelog 第二现场"）。主文档现在只留参数与一句话坑位，实测事实全部收在这里。

| 事实 | 实测表现 | 用法 / 判据 |
|---|---|---|
| **`-Action plan` 的完整返回** | 每表 `pages/rows/columns`、题注 `pos`（`above`/`in-table`/`below`）`para/page/text`、`borders[outer,inner]`、`tblStyle`、`tblW`、`gridCols`（pt）、`fontSize`；`risks[]` = `captionInFirstRow`/`bordersNotThick`/`breakBefore`/`noStyle`/`noBorders`/`pctWidths`/`gridOverflow`/`multipageWithoutHeaderRepeat`/`captionMoveRisk`/`layoutRisk`；`captions[]`/`references[]`/`issues[]` 与 `captions` 命令**同一解析器**（两处结论永不打架）；`renumber` 只给**候选**映射 `items{from,to,unique,basis}`/`refs{to,ambiguous}` | 一条只读命令给全（fixture 4069 段 / 14 表：plan 3.5–6.9 s），**可在只读文档上跑**。这些字段以前只能自己解 XML 才看得到 |
| **`normalize` 的固定管线** | 题注外提 → 题注空白规范化（`-Gap 2`，**只统一「编号与题名」之间**，不动「标签与编号」间距）→ 可选重编号（需 `-Plan <file>` 且 `approved:true`）→ 加粗边框（WordOpenXML 列宽快照/恢复）→ 跨页表头 → 自检。逐表隔离（单表失败只回滚该表）、整条命令**一个撤销单元**、**绝不隐式 save** | 开关：`-DryRun` / `-Table n` / `-NoCaptions` / `-NoBorders` / `-NoHeaderRepeat` / `-Gap` / `-Borders thick` / `-Fit keep\|window\|content` / `-Plan` / `-Verify` / `-CutPaste` |
| **先 plan 再 normalize，别逐条小命令拼** | 2026-11-03 实测：同一份 14 表报告用旧做法 **127 次调用 / 88.6 min**，其中 43 步是勘探与返工；新流程 7 条命令 ≈44 s | 单表小活（只提一个题名）才用 `-Action caption -Table n -Borders thick` / `-Action header-repeat` / `-Action rows` |
| **表名外提：不承诺** | 只在 `before-para`（表前一段段末标记**前**插 CR）上做，**回读「题注页码 == 表起始页」**才接受；普通段落后 / 手动分页符前的表通常可提（实测 T1/T7 成功）。`table-para` / `range-insert` / `table-start` 三种写法实测会把题注插进上一节或表格第一格 | 表前是**分节符**（横向节首等）时 WPS 没有可用原语 → `needsHuman{captionMoved:"wps-section-start"}`，**不重试、不再研究**；彻底解决靠人工把分节符剪到题注之后，或用微软 Word |
| **「删表 + `InsertXML` 放回」会把 Writer 转死** | cut-paste 在 WPS 12.1 上实测 100% CPU、COM 全挂、只能杀进程（用户当时已改用 Word，其文档未受影响） | 默认**禁用**，只在真 Word 或显式 `-CutPaste` 时尝试 |
| **缺 `w:tblBorders` = 写边框就重排布局** | 触发条件不是"没样式"也不是"宽度是百分比"（磁盘上 `tblW/tcW` 本来就是 pct），而是该表 XML 里**没有 `<w:tblBorders>` 元素**：第一次写边框迫使 WPS 重建整表布局、按当前渲染宽度重推 `w:gridCol`（fixture 里 T3 18 列 fixed 肉眼变宽 16%、T9 漂 −30 dxa；有 `tblBorders` 的 12 张纹丝不动）。破坏力量级由「有无 `tblStyle`」+「宽度 pct/dxa」决定 | `normalize` 写前快照、写后比对（`gridCol` 漂移 >2% 即恢复：`PreferredWidth` + 逐列 `Width = dxa/20`，再读 XML 复核）；**已达标的表跳过**（实测 14 张里 8 张跳过、6 张真写） |
| **`Column.Width` 读不出真实列宽** | WPS 对 autofit 列返回 `9999999`（`wdUndefined`），`table -Action format` 因此全是 9999999 | 列宽只能从 `doc.Content.WordOpenXML` 取（整篇约 0.16 s）；`plan` 的 `gridCols` 就是这条路 |
| **`Rows.Item(r).Range.ParagraphFormat` 抛 `0x800A1767`** | 老实现走它、异常被 `catch {}` 吞掉 ⇒ 报成功但一行没落上 | 逐行走选区：`Cell(r,1).Range.Select()` + `Selection.MoveEnd(10,1)`，串 `Selection` 写 `KeepWithNext`/`AllowBreakAcrossPages` 并**逐行回读**；不接受则整条命令 `ok:false`（`KEEPTOGETHER_FAILED` + `error.detail` 点名行号） |
| **`render -Table n`** | 用 `PageSpanOf` 自动渲该表所跨页（含题注页），不再整页翻 | 一次一张图看完，别把同一页读 7 次（见 SKILL.md「Word 长任务的上下文纪律」） |
| **验收数字（fixture 副本 / WPS 12.1 / 4069 段 / 14 表）** | plan 6.9 s、dry-run 4.8 s、全量 normalize 17.3 s、plan-after 6.7 s、`render -Table`×4 各 3.2 s；`captionsMoved 2`（T1/T7，method=before-para）、`captionsMovedFailed 2`（T3/T9 → needsHuman）、`spacesNormalized 12`、`bordersApplied 6 / skipped 8`、`widthsRestored 1`、`headerRepeated 1`；`verification`：`bordersNotThick 0`、`multipageWithoutHeaderRepeat 0`、`captionPageMismatch 0` | `paragraphDelta -2` 属正常（WPS 把表行也算段落：删 2 个题名行 −4、插 2 个题注段 +2）；列宽门禁可用 `cmp_dump.py --max-drift-pct 2`（负向对照 0.275% 能拦下） |

# 以下内容为 2026-12 从入口 SKILL.md 按原章节拆出的 Word 详细说明（按需读），保留历史实测细节；当前交互口径以 SKILL.md 与 word.md 为准。

## 原命令速查完整说明（Word）

## Word 命令速查

| 命令 | 参数 | 作用 |
|---|---|---|
| `doctor` | — | 自检：哪个套件可用/版本/是否在跑/开着的文档/渲染是否可用/各类进程数 |
| `status` | — | 在跑的实例与文档清单（name / path / saved / readOnly / active / paragraphs） |
| `open` | `-Doc <路径> [-Show] [-ReadOnly] [-NoHint]` | 已开则复用，未开则打开（只打开已存在文件，路径缺失/有歧义时停下，不自动创建）；返回 readOnly、段落数、页数；发现可能开在另一实例时给 `multiInstanceWarning`。**v1.11 起自动给窗口标签打「〔AI接管中〕」接管标记**（`hint.caption`/`hint.captionSet`，纯窗口状态；`-NoHint` 关掉） |
| `read` | `-Doc <路径> [-From 1] [-Count 60]`；大文档加 `[-SkipTableCells] [-Only <正则>] [-Slow]` | 段落（编号/样式/自动编号/文本/inTable/**表号**）+ 表格清单 + 页数/修订数/批注数。**凡是带 `-SkipTableCells`/`-Only`，`-Count` 就变成"返回多少段"**（不是"走多少个段落号"），`-Count 0` = 一直扫到底；返回里 `scanned`/`skippedTableCells`/`filter` 说明跳过了什么。**v1.10 起过滤扫默认走快路径**（一次取全文+本地过滤，`path:fast`；4479 段/20 表实测 38.6 s → 8.4 s，与旧路径逐字段一致；有未处理修订或校验失败自动回退，`-Slow` 强制旧路径）。**v1.13 起块模型失效时自动改用 `xml` 路径**（一次 `WordOpenXML`+本地解析，7334 段全篇扫 8.2 s；`path` 字段说明走了哪条）。`-Only` 的收益取决于选择性：命中大半文档时快慢持平 |
| `search` | `-Doc <路径> -Text <词\|词2\|词3> [-Style 样式名] [-Max 50] [-Case]` | **全文找词**（WPS 原生 Find，大文档秒级；多词用 `\|` 分隔一次查完，返回每词计数）——定位用这个，别一页页 `read` |
| `selection` | `-Doc <路径>` | **读用户当前选中/光标**：返回选中文本与覆盖的段落号（`fromPara/toPara`）；在表格里时再给 `table`（表号，直通 `table -Table n`/`cell -Table n`）与 `row`/`col`；覆盖**图片**时给 `images`（图号，直通 `picture -Image n`）——只读不改 |
| `revise` | `-Doc <路径> -Items <json文件>` | **修订模式**批量改写（见下），返回改动与修订计数 |
| `comment` | 列表：`-Action list`；单条：`-Para N [-Anchor "文字"] (-TextFile <txt文件> \| -Text "短文本")`；**批量：`-Items <json>`**；删除：`-Delete -Index N \| -All` | 加批注（中文正文走文件，避开引号转义）；`list` 返回每条的编号/作者/锚文/内容——编号就是 `-Delete -Index` 用的 |
| `render` | `-Doc <路径> -Page 1 [-To 4] -Out <目录> [-Width 1100]`；**总览：`-Overview [-Page 1] [-To 18]`** | 页面 EMF → PNG（宽 320–2400），返回每页路径与尺寸。**`-Overview`= 联系表总览**：一张图 **6 页、3 列**、格宽 **640**、浅灰底 + 每格上方「第 N 页」，**一次最多 18 页**（超出返回 `capped:true` + `more`）；一次调用看清半空页/图表出框/表格断裂，可疑页再用 `-Page n -Width 1100` 放大复核 |
| `formula` | 单条：`-Doc -Para N [-Expect "<该段开头>"] -Latex "<LaTeX>" [-Display] [-Number "1"] [-Anchor "文字" -Where after\|before]`；**批量：`-Items <json>`**（`[{"para":N,"expect":"...","latex":"...","display":true,"number":"1"}]`） | **LaTeX → WPS 原生公式**（真 OMML，不是图片、不是线性文字）。行内式插到段末（或 `-Anchor` 指定处），`-Display` 独占一段并居中，`-Number`/`\tag{n}` 生成右对齐编号 `(n)`。**插入后校验 `OMaths.Count` 必须增加**，否则回滚并返回 `MATH_FAILED`；LaTeX 超出子集返回 `MATH_UNSUPPORTED`（点名不支持的命令），两者都**不留残留**。一次 ≤12 条 |
| `footnote` | `-Action list`；`insert -Para N [-Expect] [-Find "词" -Where after\|before] (-Text "…" \| -TextFile <txt>)`；`edit -Index N [-Expect "…"] (-Text\|-TextFile)`；`delete -Index N`；`numbering -Number continuous\|section\|page` | **原生脚注 CRUD**。脚注是真脚注（WPS 自己编号），`list` 给 `i/label/para/page/text`（`i` **永远是 `Document.Footnotes` 的序号**，不是 `Range.Footnotes` 的）；`edit/delete` 带 `-Expect`（该脚注正文开头）不符报 `ANCHOR_MISMATCH` 而不是改错条 |
| `font` | `-Doc <路径> -Name <字体名> [-Track]` | 把**正文、页眉、页脚、文本框**里的字体统一改成指定字体（中英文一起改，`-Name 仿宋`）；返回每个区段的结果与回读值。默认**不产生修订**，整批算一个撤销单元 |
| `format` | `-Doc <路径> [-Para N \| -From N -To M \| -Style 样式名 \| -Match <正则>] [-Slow]` + 任意格式项 | 对**整篇/一段/一段区间/某样式的所有段/文本匹配正则的所有段**套字符与段落格式（`-Match` 例：`"^\s*(图\|附图)\s*\d"` 一次选中全部图名；返回命中数与前 5 个样例）。`-Style` 与 `-Match` 的定位扫描都在 WPS 进程内完成（v1.10 起 `-Style` 改 Find-by-style，往返 O(命中) 而非 O(段数)） |
| `style` | `-Doc <路径> -Style <样式名> [-NoNumbering]` + 任意格式项 | 改**样式本身**（正文、标题 1…），所有用它的段落一起变 |
| `page` | `-Doc <路径>`（**不带任何选项=查询各节设置**）`[-Paper A4] [-Orientation portrait\|landscape] [-Top/-Bottom/-Left/-Right 厘米] [-HeaderText] [-FooterText] [-PageNumber center\|right\|left\|none] [-PageNumberStart N\|none] [-All]` | 纸张/方向/页边距/页眉页脚/页码（逐节应用）；查询模式报每节纸张/方向/边距/页眉页脚 **+ `pageNumbers`（起始号/是否节内重启/该节首段的实际显示页码——页码断号一眼看出）**；`-PageNumberStart none` 试图清掉「本节重新编号」（WPS 常做不到，会**明说失败**并给 XML 路线） |
| `table` | 插入：`-Para N -Data <json> [-Borders grid\|thick\|three-line\|none] [-Widths "2,3,2"] [-HeaderRow] [-Caption]`；改表：`-Table n [-Borders ...] [-Autofit] [-RowHeight] [-KeepTogether] [-Font/-Size/-Align]`（**省略 -Table = 全文档所有表，一次 COM 遍历 + 单个撤销记录**）；**体检 `-Action scan`（每行带 `para` = 表起始段号）**；**表头跨页 `-Action header-repeat [-Table n] [-Row 2] [-Passes 3]`**；**题名出框 `-Action caption [-Table n] [-Borders thick] [-Force]`**；**删行 `-Action rows -Table n [-Row 1]`**；**v1.33 一键整备 `-Action plan`**（只读侦察：结构/题注位置与页码/边框/样式/列宽/字号 + `risks[]` + `captions[]`/`references[]`/`issues[]` + `renumber` 提议）与 **`-Action normalize`**（默认只改 plan 判定未达标的表；`-DryRun`/`-Table n`/`-NoCaptions`/`-NoBorders`/`-NoHeaderRepeat`/`-Gap 2`/`-Fit keep\|window\|content`/`-Plan <file>`/`-Verify`）。**先 plan 再 normalize，不要逐条小命令拼**；plan 完整字段清单见下方工作流 §11 与 [reference/word-quirks.md](word-quirks.md)「表格整备」 | 建表 / 改表 / 批量体检 / 表头重复 / 把做进第 1 行的题名提到框外并删该行 / 删指定行（后三者内部绕过 WPS 的 `Rows.Item(n)` 残缺对象，走选区写法）。`scan` 的 `para` 可直接 `read -From <para-3> -Count 6` 看题注，或喂给 `-Action caption -Table n`。**v1.30**：新建表格的单元格默认**整词换行**；`-KeepTogether` 逐行走选区 + **逐行回读**（WPS 没接受的行走 → 整条命令 `ok:false` + `KEEPTOGETHER_FAILED` 点名行号，不再"报成功其实没落上"）。**v1.33 两条硬结论**：① 题名外提**不承诺**（回读「题注页码 == 表起始页」才保留；表前是分节符 → `needsHuman`，不重试；cut-paste 在 WPS 上会把 Writer 转死，默认禁用）；② 给**缺 `w:tblBorders` 的表**写边框会触发 WPS 重建布局、按渲染宽度重推 gridCol（写前快照/写后回读/漂移即恢复，已达标的表跳过）。细节 → [reference/word-quirks.md](word-quirks.md)「表格整备」 |
| `fillgaps` | `-Doc <路径> [-DryRun] [-MaxMoves 8] [-MinGapPt 0]` | **填掉图/表前面的页面留白**（v1.30；照 dsh-office 的 `fill_gaps` 移植）：图/表因放不下整块跳到下一页、上一页底部空出一截时，把**图/表后面的正文段**提到图/表之前补上。`-DryRun` 只报不动（**只读文档也能跑**），返回 `moves:[{block,kind,para,page,gap,text}]`；空白阈值默认 `max(90pt, 文本高度×12%)`，`-MinGapPt` 可覆盖。**保守判据**：块前一段必须是正文（不越标题）、块首行页码必须晚于前一段、块后段不能是空段/题注/图段/表内段、冒号结尾的引导句连带搬。`moved:0` 是正常结果（这稿没有值得填的留白）；搬完表格前会留一个空段（实现代价，见 quirks 与下方故障排查） |
| `serve` | `-Action start\|status\|stop` | **常驻 helper 控制**（Word/Excel/PPT 三端都有，v1.15 起）：start 预热/查看管道、status 报 `running`/`pipe`、stop 让它答完即退。正常流程**不用手动调**——每条命令前包装器会自动补起（v1.36；ping 命中不额外启动）、`close` 关完文档自动退出、**租约过期（默认静默 2 min）自动还原并退出**；设 `WOC_NO_DAEMON=1` 可整轮退回一次性模式（也是 A/B 用的开关）。设计见 `reference/workflows.md` §15；`-Action reset`（v1.34）= daemon 读超时后复位重连。**v1.35/v1.36**：daemon 还是"接管租约"的计时器——`stop` 与租约过期都会把还挂在窗口上的接管标记还原，过期后进程退出（不留残余 COM 客户端）。 |
| `textdiag` | `-Doc <路径> [-Slow]` | **读侧慢/回退的体检**（只读，一次调用）：① 段落数/修订数/表数/表行总数；② `Content.Text` 的块数与尾块；③ 抽样段落号在块模型下的文本 vs 真值；④ 表格行数 vs 段落数的关系（WPS 每行多算一个空段落——块模型对不上的根因）；⑤ `WordOpenXML` 是否可取、字符数、`w:p` 数、`w:p`+表行是否等于段落数、解析耗时；⑥ 最终 `fastPath`/`fastFail` 结论。**遇到「按说几秒却几十秒」先跑它** |
| `captions` | `-Doc <路径> [-Label 表\|图] [-Max 200]` | **题注清单 + 编号体检**（只读，一条命令替掉"全篇扫段落配对"）：每张表 → 题注段号 `para` / 位置 `pos`（`above` 表上方、`in-table` 做在第 1 行、`below` 在表下方）/ 表号 `number` / 格式 `format`（`dot` 2.4.1、`hyphen` 3.3-1、`plain` 表1）/ 空白 `gap` / `title`；`summary` 汇总重号、同节跳号（`missing` 列出缺的号）、格式混用、空格不一、题注位置混用、缺题注、正文引用与表号的对应（`references` 里 `resolved`）+ 悬空引用；`issues` 每条给 `rule`+`para`+`sample`+`suggest`，直接可照着改。实测 10521 段 / 32 表 **6.4 s**；编号问题**不要**用 `audit` 或全篇 `read` 去查 |
| `caption` | `-Para N -Label 表\|图 -Title "..." [-Above] [-Align center]` | 生成**域**式题注「表 1 xxx」（自动编号，增删后重排） |
| `picture` | 插图：`-Path <图片> -Para N [-Width "12cm"] [-Caption] [-Align]`；调整：`-Image n [-Width/-Height] [-CropLeft/-CropRight/-CropTop/-CropBottom 百分比]` | 插入图片（可带图题）/ 调尺寸与裁剪 |
| `toc` | `-Doc <路径> [-Para N] [-Title 目录] [-Levels 3]` | 插入并刷新目录（域），可从文首或指定段之前 |
| `reference` | 列表：`-Action list -Items <json 数组> [-AtPara N] [-Heading 参考文献]`；引用：`-Action cite -Para N -Numbers "1,2,5"\|"3-6"` | 生成参考文献列表 / 在段末插入上标引用 |
| `view` | `-Doc <路径> -Para N` 或 `-Page N` | 把 WPS 窗口滚到那一段/那一页（唯一能做的"跟随"，不动文档内容） |
| `unit` / `units` | `-Doc <路径> [-Apply] [-Units "m3,km2,s2"] [-Normalize] [-Track]` | **单位上标批量修**：把掉下来的 `m3/s`、`km2`、`万m3` 里的指数改成 Unicode 上标（`m³/s`、`km²`）。不带 `-Apply` = 只体检，带 `-Apply` = 修并报逐单位处数与跳过项。**只修"挂在数值上"的单位**（前字符＝数字/万/亿/汉字/左括号，或"数字 空格 单位"）；**已正确的两种形态自动跳过**（Unicode ²/³ 与 run 级上标）；**英文/数字贴连跳过**（`item3`、`m23`、`km20`）。三类只报不改：`fragments`（孤立 token／后跟 `=`，多半是模板变量名）、`looseFragments`（`n2`/`n3` 缺基名）、`suspects`（`km3` 这类疑似笔误）。300 页/13k 段实测 ~20 s |
| `audit` | `-Doc <路径> [-Max N] [-Action 规则名,逗号分隔] [-Slow]` | **机械检查**：单位未用上标、重复词、括号混用、连续空格、全角数字、段末空格、标题层级跳级、图表缺题注、连续空段、**题名做进表格第 1 行**（`table-caption-in-row`，直接给出该用哪条 `table -Action caption`）；返回段落号 + 建议，供你判断后落批注。**v1.9 起默认走快路径**（一次取全文+本地规则+Find 定位段号，几千段文档从几十秒降到几秒；有未处理修订或定位校验失败时自动整体回退旧逐段扫描，`path` 字段说明走了哪条；`-Slow` 强制旧路径）。题注判据与 `captions` 共用同一个解析器（**标签必须在段首**，"如表3.3-2所示"这类正文引用不算题注），题名在表内时只报一条、不再同时报 `caption-missing`；**编号本身的问题（重号/跳号/格式混用/悬空引用）不在这里查，用 `captions`** |
| `fields` | `-Doc <路径>` | **刷新全部域**：页码、目录、题注、引用（改完正文、交付前跑一次） |
| `cell` | `-Doc <路径> (-Table n -Row r -Col c \| -Para N) -Text "..."` + 任意格式项 | 改一个表格单元格的文字（可带字体字号对齐） |
| `insert` | `-Doc <路径> [-Para N] [-Where after\|before\|end] -Items <json> [-Track]` | **批量插入段落**（默认干净写入、不进修订；`-Track` 才走修订），可带样式与格式。**锚点是表格前一段时自动改用"段末标记之前插入 CR"的写法**，不会掉进表格第一格。**v1.30：新段落默认整词换行**（`wordWrap:["noSplitWords=true (readBack=-1)"]`）；要允许拆词给 `"noSplitWords":false` 或 `format -SplitWords` |
| `revisions` | `-Doc <路径> [-Action list\|accept\|reject] [-Index N \| -All]` | 列出**未处理**的修订（类型/作者/所在段/文本），或按人要求接受/拒绝 |
| `snapshot` | `-Doc <路径> [-Tag 名字] [-Out <路径>] [-Slow]` | 存一份段落文本快照（给 `diff` 用，默认存 %LOCALAPPDATA% 不污染文档目录；`-Out` 写到指定路径，跨机器/交接时随文档走）。**v1.10 起带表文档也走快路径**（一次取全文；4479 段实测 22.4 s → 3.2 s，`textsPath` 字段说明走了哪条）。**v1.13 起改走 `WordOpenXML`**：7334 段真实报告 **48.5 s → 6.1 s**，且**带未处理修订也能走快路径**（旧块模型遇到修订必然回退） |
| `diff` | `-Doc <路径> [-Since 快照路径\|last] [-Slow]` | 和快照比：哪些段被改了（before→after）、哪些增删了——**人改的和 Agent 改的都算**（当前侧同样走快路径），v1.13 起 7334 段实测 48.6 s → 5.5 s |
| `handoff` | `-Doc <路径> [-Note "本轮做了什么"] [-As 输出路径]` | 在文档旁生成 `.handoff.md` 交接单：状态/待办/操作记录/最新快照路径 |
| `undo` | `-Doc <路径> [-Count N]`（默认 1，上限 20） | **Agent 自己的 Ctrl+Z**：撤回最近 N 步（排版批是一步）。注意 Undo 不分作者——只在自己刚写完且无 `changedOutside` 时用 |
| `save` | `-Doc <路径> [-As <另存路径>]` | 保存 / 另存 |
| `close` | `-Doc <路径> [-Save \| -Discard]` | 关闭；未保存关闭只用明确 `-Save` 或 `-Discard`；未给且存在未保存改动时保留窗口并说明待决定项；无未保存改动可普通关闭；无其它文档时退出实例，并回报进程数 |
| `finish` | `-Doc <路径> [-Note "做了什么"] [-Toast] [-Sound] [-Quiet]` | **任务完成信号**：保持文档打开，只清接管提示/协作意图，不保存、不关闭、不触碰文档内容；目标已关闭则报告并跳过，不回退到活动稿；`-Quiet` 静音 |
| `hint` | `-Doc <路径> [-Text "正在做什么"] [-HintTag "〔AI接管中〕"] [-Bar "..."] [-Toast] [-Sound] [-Quiet] [-Clear] [-Tray]` | **接管提示**（v1.11 / v1.12 加 `-Tray`）：改窗口标题 + 写状态栏一行 + 默认弹托盘气泡，**三者都是窗口状态，不写文档、不落盘**。`open` 已自动打标签；`-Text` 换气泡/状态栏里的话（如"正在核对第 3 节"）；`-Clear` 还原（`finish -Doc`/`close -Doc` 也会自动还原）。Writer 的 `Application.StatusBar` 只写不读、且 WPS 界面不渲染（实测状态栏仍是页面/字数），`statusBar:true` 只代表写入被接受；表格侧写入会真的显示。**`-Tray`**：常驻托盘图标，悬停=标记+当前步骤，右键可还原，`finish -Doc`/`close -Doc`/`-Clear` 自动移除。**v1.35 租约**：标记不是永久烙印——静默超过 `WOC_HINT_LEASE_MS`（默认 120 s）由常驻 helper 自动还原，AI 恢复发命令时下一条命令自动补标；"标记"与"接管意图"分离，`finish -Doc`/`close -Doc`/`-Clear` 才清意图；**v1.36 起静默过期后 helper 进程也退出**，不留残余自动化客户端 |

所有命令都可用 `-TimeoutSec <秒>`（默认 180）控制等待；超时返回 `TIMEOUT`，说明 WPS 大概率弹了对话框。


## 原故障排查完整表（Word）

## Word 故障排查

| 错误码 / 现象 | 怎么办 |
|---|---|
| `NO_APP` | 没装 WPS 或 COM 没注册。先手动打开一次 WPS Writer 再重试；`doctor` 里 `apps.wps.installed=false` 说明这台机器确实没有 WPS。 |
| `NOT_OPEN` | `-Doc` 与实际打开的文档不是同一路径（另存过/短路径/大小写/相对路径）。先 `status`，把 `path` 原样复制过来。 |
| `READONLY` | 文件被别处占用或是只读属性。关掉占用它的程序，或请用户另存一份再改；不要强行覆盖保存。 |
| `ANCHOR_MISSING` | 段落编号漂移（表格也占段落号，且每行多一段）或 `expect`/`find` 与原文不符。整批**一条都没改**，先 `search`/`read` 该段核对编号与原文再来；并发协作时先怀疑"人刚改了这段"。 |
| `BUSY` / `TIMEOUT` | 用户正在打字、或有对话框/弹窗挡着。**v1.32 起 helper 装了 OLE 消息过滤器**：WPS 拒绝调用时会以 **150 ms 间隔自动重试、最多 6 s**，仍不行才报 `BUSY`（可重试）——所以看到 `BUSY` 说明"已经等过 6 秒还忙"，等用户停手再发，别连发。`TIMEOUT` 是等你设的 `-TimeoutSec`。 |
| `DAEMON_BUSY`（v1.45） | 常驻 helper 进程还在，但没有应答这一条请求：它还卡在上一条请求里，或被 WPS 对话框挡在 COM 调用里。**不再回退到一次性进程**重做一遍（那只会把负载翻倍、两条都超时；`Start-Daemon` 仍会按原设计试拉常驻 helper，连不上就几秒内自行退出）——等上一条命令结束、关掉对话框，或 `serve -Action reset` 后重发。 |
| `COM_ERROR: RPC 服务器不可用 (0x800706BA)`（实测） | 有人**在 daemon 还活着时把 WPS 进程杀了**（或 WPS 崩溃），常驻 helper 握着的是死引用，之后每条命令都报这个 | 三端各跑一次 `serve -Action stop` 把 daemon 停掉，下一条命令会重新拉起并重连；**不要**反复重试同一条命令 |
| 打开即 `COM_ERROR` / 文件读不出来 | 在已确认透明加密的环境中，多半是密文且不归 WPS 管（例如离线脚本写出的）；让用户在 WPS 里打开一次或按单位批准的流程解密。未确认环境时不要推断加密，也不依赖特定机器上的外部脚本。helper **不产出** `ENCRYPTED` 码 |
| `open` 返回 `multiInstanceWarning` | 文档可能同时开在另一个 WPS 实例里（本 skill 只能接到第一个注册实例）。请用户在 WPS 里关掉另一份再继续，否则两份会互相覆盖。 |
| `DOC_CLOSED` | 用户在协作期间关闭了文档（或已显式关闭）；本命令不会静默重开，也不会继续写其它稿。先向用户确认，确需继续就显式 `open -Doc <路径>` 重新接管并刷新附着记录，再重读锚点；旧批次不能直接续跑 |
| `MATH_UNSUPPORTED` + 命令名 | 该 LaTeX 用了 `Omml.cs` 子集外的命令（`\substack`、`\mathop`、`\stackrel`、`\overset/\underset`、`\boxed`、`\begin{array}{cc}` 的列格式串等） | 换写法：矩阵用 `matrix/pmatrix/cases` 且**不写列格式**；分段函数用 `cases`；实在要 `array` 就改成手写多行公式。报告类公式优先 ASCII，中文只在 `\text{}` 里且字体不保证 |
| `MATH_FAILED`（"inserted the XML but built no equation"） | WPS 没把 Flat OPC 包认成公式：多发生在域代码/文本框/特殊段落上下文里 | 命令已按 `Content.End` 增量回滚，文档没脏。换段落下手，或先插一个空段再往空段里 `formula`；仍失败就退回 Unicode 上标文字并告知用户 |
| 脚注 `ANCHOR_MISMATCH` | `-Index` 指向的脚注正文与 `-Expect` 不符（前面插/删过脚注，序号已移位） | 先 `footnote -Action list` 重取 `i` 再改，**不要**跳过后硬重试 |
| 脚注里要写公式 | 目前不支持（返回 `BAD_ARGS` 明说） | 公式放正文用 `formula`；脚注里用 Unicode（`x²`、`α ≤ β`） |
| `KEEPTOGETHER_FAILED` | `table -KeepTogether` 逐行回读时 WPS 没接受某些行的 `KeepWithNext`/`AllowBreakAcrossPages`（合并单元格、复杂行高、表格在文本框里等） | 看 `error.detail.readBackFailures` / `.allowBreak.readBackFailures` 点名的行号；这几行改用"调段前文字让表格整块落下"或先取消合并单元格再跑。**不要**重跑同一条命令期待不同结果 |
| `fillgaps` 返回 `moved:0` | 正常结果：这稿没有"图表被挤到下一页、上一页底部还空着"的情形（空白 < `max(90pt,12%)`，或图表本来就在同页） | 不需要处理。若你**肉眼看到**明显空白却没搬，用 `-MinGapPt 60` 再试一次；仍为 0 就把那页 `render` 出来给人看 |
| `fillgaps` 搬完表格上方多出一个空段（v1.30，已知代价） | 表格块的搬运必须在表格前一段的段末标记**之前**插一个 `\r` 才写得进去（直接写 `table.Range.Start` 会落进第一个单元格） | 需要极干净版面时，可先 `fillgaps` 再 `table -Action rows`/手工删掉那个空段，或接受它（视觉上是一行空白） |
| `render -Overview` 只给 1–3 张图且 `capped:true` | 一次最多 18 页（3 张 × 6 页/张） | 接着 `-Page 19 -Overview` 看下一页组；**不要**一次要 60 页（图会大且糊） |
| 中文乱码 | 控制台代码页不是 UTF-8。先 `[Console]::OutputEncoding=[Text.Encoding]::UTF8`，或把 JSON 落成文件按 UTF-8 读。 |
| `wps.exe` 变多 | 中途异常没 `close`，或别处 `New-Object` 开了新实例。先 `status` 看实例数，只结束无窗口的 `/Automation` 实例，用户窗口留着，然后汇报数字。 |
| Ctrl+Z 撤不干净批量改动 | 三个前提：①改动必须走本 skill 的命令（自带 UndoRecord 分组，实测 WPS 支持；**绕过 skill 手写 COM 循环 = 每段一条撤销记录**）；②**save 会清空撤销栈**，要反悔必须在保存前；③格式套成与原值相同的段不产生撤销记录（再撤也不会变）。 |
| `undo` 撤不动 | 撤销栈已被 save 清空或已见底；文本类改动优先走修订（`revise`），随时可拒绝，不依赖撤销栈。 |
| 每条命令都要等 5–8 s | v1.14 起 Word 侧默认走常驻 helper（`serve`），热命令 ~2.6 s；若返回很慢，先 `serve -Action status` 看 `running`：false 说明常驻没起来（多半被 `WOC_NO_DAEMON=1` 关掉、或上次 `close` 后没再 `open`），再跑一次 `open` 即可重新预热。注意**剩下的 ~2 s 是调用方 PowerShell 启动**，skill 侧压不掉 |
| `search` 给的段号看着对、改下去错位 | v1.8 起段号按**字符区间**校验（结果带 `verified:true`），同一段多个命中各有自己的 `at`；若 `atFallbacks` 偏大，说明修订遮挡了文本层偏移（已按段内递推纠正）。仍怀疑时：`read -From <para-1> -Count 3` 核对该段原文，并用 `revise` 的 `expect` 兜底。**别**再据一次 `search` 就断言"缺题注"——用 `captions` 复核。 |
| 题注重号/跳号查不出来 | `audit` 只查"缺题注/题名在框内"，不查编号体系；`search 表` 只能给命中，不能配对。跑 `captions`：重号、同节跳号、格式混用、悬空引用一次全出。 |
| `captions` 漏了某条题注 | 解析器要求**标签在段首**（`表` / `附表` / `图` / `附图` + 数字）。若题注写在表格第 2 行、前面加了"续表"、或题注是插入的域而不是文字，会被漏掉：`read -From <tables[].para-3> -Count 6` 看清楚后手工处理。 |
| `inTable` 与所见不符 | 已修（`Table.Range.End` 是排他端，判据改 `start < end`）；回归用例在 `tests/word/captions/check_captions.py` 的 B1 两条断言。若仍见到紧随表格的正文段带 `inTable:true`，先 `undo` 再报告。 |
| `table` 报 `0x800A1767` / 行操作炸 | WPS 的 `Row` 对象残缺（`Rows.Item(n).Delete/.HeadingFormat/.Range/.Cells` 都不可靠）。**不要自己写 `Rows.Item(n)` 循环**——用 `table -Action rows/header-repeat/caption`，内部走"选中整行 → `Selection.Rows`"的写法 |
| `insert -Where after` 的段落进了表格 | 已修：锚点后紧跟表格时，helper 改在段末标记之前插 CR。若仍见到 `inTable:true` 而锚点不在表格里，先 `undo` 再报告 |
| **表名外提：本 skill 不承诺**（v1.33 结论） | 把「做在表格第 1 行的题名」提到框外，**WPS 上不可靠**：①表前是**分节符**时（题名行在横向/新节首），分节符的段末标记紧邻表格，任何"在表前插段落"都会落回上一节、题注留上一页——WPS 没有可用原语，`normalize` 直接报 `needsHuman{captionMoved:"wps-section-start"}`，**不重试**；②「删表 + InsertXML 放回」的 cut-paste 在 WPS 上会把 Writer **转死**（100% CPU、COM 全挂，2026-11-03 实测），只在微软 Word 或显式 `-CutPaste` 时尝试；③能可靠外提的只有普通段落后/手动分页符前的表（回读题注页 == 表页才算成功）。**要彻底解决请人工把分节符剪到题注之后，或在微软 Word 里处理。** |
| 加边框后**列宽/版式崩**（v1.33 实测根因） | 触发条件不是"没样式"或"宽度是百分比"，而是**该表 XML 里没有 `w:tblBorders` 元素**：第一次写边框会让 WPS 重建整表布局、按渲染宽度重推 `gridCol`（无 `tblStyle` + dxa 固定宽度的表会直接崩）。`plan` 的 `risks[].noBorders`/`noStyle`/`gridOverflow` 会预判；`normalize` 写前快照、写后回读、漂移即恢复，本来达标的表跳过 |
| 想读列宽/字号/表样式，`table -Action format` 回的全是 `9999999` | WPS 对 autofit 列 `Column.Width` 返回 `wdUndefined`（即 9999999），COM 侧读不出真实列宽。用 `table -Action plan` 的 `gridCols`（来自一次 `Content.WordOpenXML`，整篇约 0.16 s），**不要**自己解密读 XML |
| `doctor` 显示 Word 16 但实际操作行为像 WPS / `version` 只有 12.0 | 本机 `Word.Application` 的官方 CLSID 被**用户级注册表覆盖**到 `wps.exe`（`HKCU\Software\Classes\WOW6432Node\CLSID\{000209FF-…}\LocalServer32`），`CurVer=Word.Application.12`；两家 `Application.Name` 都返回 "Microsoft Word"，**判据只看 `doctor`/`status` 的 `app.path` + `app.build`** |

---
