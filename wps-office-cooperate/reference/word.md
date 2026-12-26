# Word 任务指南（WPS Writer）

> 入口与通用安全规则见 [SKILL.md](../SKILL.md)。本文只放 Word 任务的常用命令、最小例子与停止条件；完整命令说明、实测差异与故障排查见 [word-quirks.md](word-quirks.md)，分步教程见 [workflows.md](workflows.md)，多任务见 [multi-task.md](multi-task.md)。

命令前缀：`woc.ps1 word <命令>`（完整调用形式见入口；`word.ps1` 参数相同）。Word 侧文字改动默认走修订（可逐条接受/拒绝）；格式类改动不进修订，`save` 会清空撤销栈，保存前先让用户确认或 `render` 复核。

## 命令速查

| 命令 | 参数 | 作用 |
|---|---|---|
| `doctor` | — | 自检：WPS/COM、版本、进程、已开文档、渲染可用性 |
| `status` | — | 实例与文档清单（name / path / saved / readOnly / active / paragraphs） |
| `open` | `-Doc <路径> [-Show] [-ReadOnly] [-NoHint]` | 已开则复用，未开则打开；返回 readOnly、段落数、页数、`multiInstanceWarning`。只打开已存在的稿件；路径缺失/有歧义时停下，不自动创建 |
| `read` | `-Doc <路径> [-From 1] [-Count 60]`；大文档可加 `[-SkipTableCells] [-Only <正则>] [-Slow]` | 段落（编号/样式/自动编号/文本/inTable/表号）+ 表格清单 + 页数/修订数/批注数。带 `-SkipTableCells`/`-Only` 时 `-Count` 是返回段数，`-Count 0` 扫到底；`-Only` 命中大半时快慢持平 |
| `search` | `-Doc <路径> -Text <词\|词2\|词3> [-Style 样式名] [-Max 50] [-Case]` | 全文找词（WPS 原生 Find），返回段落号与上下文；定位优先用它，不要逐页 `read` |
| `selection` | `-Doc <路径>` | 读用户当前选中/光标：文本与段落号；表格内给 `table`/`row`/`col`，图片给 `images`；只读不改 |
| `revise` | `-Doc <路径> -Items <json文件>` | 修订模式批量改写；见下 |
| `comment` | 列表 `-Action list`；单条 `-Para N [-Anchor "文字"] (-TextFile <txt> \| -Text "短文本")`；批量 `-Items <json>`；删除 `-Delete -Index N` 或 `-All` | 批注 CRUD；`list` 的编号即 `-Delete -Index` 用；中文正文走文件 |
| `render` | `-Doc <路径> -Page 1 [-To 4] -Out <目录> [-Width 1100]`；或 `-Overview [-Page 1] [-To 18]`；`-Table n` 只渲该表跨页 | 页面 EMF→PNG（宽 320–2400）。`-Overview` 为联系表：6 页/图、3 列、格宽 640，单次最多 18 页，超出返回 `capped:true` 与 `more` |
| `formula` | 单条：`-Doc -Para N [-Expect "<段首>"] -Latex "<LaTeX>" [-Display] [-Number "1"] [-Anchor "文字" -Where after\|before]`；批量：`-Items <json>` | LaTeX→WPS 原生 OMML 公式。插入后校验 `OMaths.Count` 增加，否则回滚并报 `MATH_FAILED`；超出子集报 `MATH_UNSUPPORTED`；一次 ≤12 条 |
| `footnote` | `-Action list`；`insert -Para N [-Expect] [-Find "词" -Where after\|before] (-Text\|-TextFile)`；`edit -Index N [-Expect] (-Text\|-TextFile)`；`delete -Index N`；`numbering -Number continuous\|section\|page` | 原生脚注 CRUD。`i` 永远是 `Document.Footnotes` 的序号；`edit/delete` 的 `-Expect` 不符报 `ANCHOR_MISMATCH` |
| `font` | `-Doc <路径> -Name <字体名> [-Track]` | 统一正文、页眉、页脚、文本框字体（中英文一起改）；默认不产生修订，整批一个撤销单元 |
| `format` | `-Doc <路径> [-Para N \| -From N -To M \| -Style 样式名 \| -Match <正则>] [-Slow]` + 格式项 | 对整篇/单段/区间/某样式/正则命中段套格式；返回命中数与前 5 个样例 |
| `style` | `-Doc <路径> -Style <样式名> [-NoNumbering]` + 格式项 | 改样式本身，所有使用该样式的段落一起变 |
| `page` | `-Doc <路径>`（不带选项=查询）`[-Paper A4] [-Orientation portrait\|landscape] [-Top/-Bottom/-Left/-Right 厘米] [-HeaderText] [-FooterText] [-PageNumber center\|right\|left\|none] [-PageNumberStart N\|none] [-All]` | 纸张/方向/页边距/页眉页脚/页码（逐节）；查询含 `pageNumbers`（起始号/节内重启/实际显示页码）；`-PageNumberStart none` 在 WPS 常失败并明说 |
| `table` | 插入：`-Para N -Data <json> [-Borders grid\|thick\|three-line\|none] [-Widths "2,3,2"] [-HeaderRow] [-Caption]`；改表：`-Table n [-Borders ...] [-Autofit] [-RowHeight] [-KeepTogether] [-Font/-Size/-Align]`（省略 `-Table`=所有表）；`-Action scan`；`-Action header-repeat [-Table n] [-Row 2] [-Passes 3]`；`-Action caption [-Table n] [-Borders thick] [-Force]`；`-Action rows -Table n [-Row 1]`；`-Action plan`；`-Action normalize [-DryRun] [-Table n] [-NoCaptions] [-NoBorders] [-NoHeaderRepeat] [-Gap 2] [-Fit keep\|window\|content] [-Plan <file>] [-Verify]` | 建表/改表/体检/跨页表头/题注外提/删行；**先 `plan` 再 `normalize`**。题注外提不承诺：回读题注页==表起始页才保留，表前分节符报 `needsHuman`；`-CutPaste` 在 WPS 上会卡死，默认禁用；缺 `w:tblBorders` 的表写边框会重排，normalize 有快照/回读/恢复 |
| `fillgaps` | `-Doc <路径> [-DryRun] [-MaxMoves 8] [-MinGapPt 0]` | 把图表前正文提到图表前补页面留白；`-DryRun` 只读报 `moves`；`moved:0` 正常；表格前会留一个空段 |
| `serve` | `-Action start\|status\|stop\|reset` | 常驻 helper 控制；正常不用手动调；`stop` 与租约过期会还原标记并退出；`reset` 用于 daemon 读超时后复位 |
| `textdiag` | `-Doc <路径> [-Slow]` | 读侧慢/回退体检，只读 |
| `captions` | `-Doc <路径> [-Label 表\|图] [-Max 200]` | 题注清单 + 编号体检（重号/同节跳号/格式混用/空格/位置混用/缺题注/悬空引用）；只用它查编号，不要用 `audit` 或全篇 `read` 代替 |
| `caption` | `-Para N -Label 表\|图 -Title "..." [-Above] [-Align center]` | 插入域式题注（自动编号，增删后重排） |
| `picture` | 插图：`-Path <图片> -Para N [-Width "12cm"] [-Caption] [-Align]`；调整：`-Image n [-Width/-Height] [-CropLeft/-CropRight/-CropTop/-CropBottom 百分比]` | 插图/调尺寸与裁剪 |
| `toc` | `-Doc <路径> [-Para N] [-Title 目录] [-Levels 3]` | 插入并刷新目录（域） |
| `reference` | 列表 `-Action list -Items <json 数组> [-AtPara N] [-Heading 参考文献]`；引用 `-Action cite -Para N -Numbers "1,2,5"\|"3-6"` | 生成参考文献列表/插入上标引用 |
| `view` | `-Doc <路径> -Para N` 或 `-Page N` | 滚动窗口到目标位置，不改内容 |
| `unit` / `units` | `-Doc <路径> [-Apply] [-Units "m3,km2,s2"] [-Normalize] [-Track]` | 单位上标体检/批量修；只修挂在数值上的单位，已正确形态跳过；`fragments`/`looseFragments`/`suspects` 只报不改；`-Apply` 报 `fixed` |
| `audit` | `-Doc <路径> [-Max N] [-Action 规则名,逗号分隔] [-Slow]` | 机械检查（单位、重复词、括号、空格、标题跳级、图表缺题注、连续空段、题名在表内等）；编号体系用 `captions`；结论仍需人工判断 |
| `fields` | `-Doc <路径>` | 刷新全部域（页码、目录、题注、引用），交付前跑一次 |
| `cell` | `-Doc <路径> (-Table n -Row r -Col c \| -Para N) -Text "..."` + 格式项 | 改单元格文字并格式 |
| `insert` | `-Doc <路径> [-Para N] [-Where after\|before\|end] -Items <json> [-Track]` | 批量插入段落；默认不进修订，`-Track` 才进修订；新段落默认整词换行 |
| `revisions` | `-Doc <路径> [-Action list\|accept\|reject] [-Index N \| -All]` | 列出未处理修订或按要求接受/拒绝 |
| `snapshot` | `-Doc <路径> [-Tag 名字] [-Out <路径>] [-Slow]` | 段落文本快照（默认存 `%LOCALAPPDATA%`）；`-Out` 可随文档交接 |
| `diff` | `-Doc <路径> [-Since 快照路径\|last] [-Slow]` | 与快照对比（人和 Agent 的改动都算） |
| `handoff` | `-Doc <路径> [-Note "本轮做了什么"] [-As 输出路径]` | 在文档旁生成 `.handoff.md` 交接单 |
| `undo` | `-Doc <路径> [-Count N]`（默认 1，上限 20） | 撤回最近 N 步；Undo 不分作者，只在刚写完且无 `changedOutside` 时用 |
| `save` | `-Doc <路径> [-As <另存路径>]` | 保存 / 另存；仅用户要求或确认后执行；另存后按新路径继续 |
| `close` | `-Doc <路径> [-Save \| -Discard]` | 关闭；未保存关闭只能用明确 `-Save` 或 `-Discard`；未给且存在未保存改动时保留窗口并说明待决定项；无未保存改动可普通关闭；无其它文档时退出实例并回报进程数 |
| `finish` | `-Doc <路径> [-Note "做了什么"] [-Toast] [-Sound] [-Quiet]` | 任务完成信号；保持文档打开，只清接管提示/协作意图，不保存、不关闭、不碰文档内容；目标已关闭则报告并跳过，不回退到活动稿；`-Quiet` 静音 |
| `hint` | `-Doc <路径> [-Text "正在做什么"] [-HintTag "〔AI接管中〕"] [-Bar "..."] [-Toast] [-Sound] [-Quiet] [-Clear] [-Tray]` | 接管提示（窗口标题/状态栏/气泡/托盘/页面标记），不写文档、不落盘；租约静默 120 s 自动还原并退出 helper，显式收尾清意图；Writer 状态栏只接受写入但不渲染，进度用气泡或标签页标记 |
| `batch` | `-Ops <json> -StopOnError` | 一次启动跑多条请求；写操作批次必须加 `-StopOnError`；见入口与下方批量规则 |

> 所有命令支持 `-TimeoutSec <秒>`（默认 180）。`quit` 不在常规流程中使用：仅当确认实例中没有打开的文件时才允许退出；绝不按映像名批量杀进程。

## `revise` 的 items 格式

```json
{"items":[
  {"para":12,"expect":"3.2 工程地质","op":"replace","find":"孔口高程","replace":"孔口地面高程"},
  {"para":15,"expect":"根据地质勘察","op":"set_text","text":"根据地质勘察成果，坝址区基岩为……"},
  {"para":20,"expect":"4.1 施工组织","op":"insert_after","text":"4.1.1 施工条件"},
  {"para":31,"expect":"本阶段不再","op":"delete"}
]}
```

- `op` 四种：`replace`（字符级，优先）、`set_text`（整段删+插）、`insert_after`、`delete`。
- `expect` 必填，校验该段文本是否**以它开头**，不符即 `ANCHOR_MISSING`；`replace` 的 `find` 找不到也报同一码。
- `replace` 默认只替换该段首个命中；同段多处替换加 `"all":true`。
- 批内按 `para` 从大到小执行；插多段按原始编号一次写全。
- **整批原子**：动手前全量校验，有一条不过就一条不改；中途出错会把已产生的修订逐条 Reject 回滚。
- 每条结果带 `textAfter`（改完后开头 90 字），立刻比对；返回 `applied`、`revisionsBefore`、`revisionsAfter`、`revisionsAdded`。
- 表格每个单元格算一段，每行末尾再多一段；表格附近段号不能按行列推算。找段号优先 `search`，表格/题注用 `captions` 或 `table -Action scan` 的 `para`。

## Word 格式项（`format` / `style` / `table` / `caption` / `cell` 通用）

| 参数 | 取值 | 说明 |
|---|---|---|
| `-Font` | `仿宋` | 中英文一起换（`NameFarEast`/`Name`/`NameAscii`/`NameOther`） |
| `-LatinFont` | `"Times New Roman"` | 只换西文，不动中文字体 |
| `-Size` | `12` / `"10.5pt"` | 字号（磅） |
| `-Bold` `-Italic` `-Underline` | 开关 | 只写需要的开关表示打开；关闭时省略或按命令的否定开关处理，不要传 `-Bold $true` 或 `-Bold:$false` |
| `-Super` `-Sub` | 开关 | 上标 / 下标 |
| `-Color` | `"#C00000"` | 字体颜色 |
| `-Align` | `left\|center\|right\|justify` | 对齐（中文也认 `居左/居中/居右/两端对齐`） |
| `-IndentChars` | `2` | 左缩进 2 字符 |
| `-LeftIndent` | `"0.74cm"` / `"21pt"` | 左缩进 |
| `-FirstLineIndent` | `2` / `"0.74cm"` / `0` | 首行缩进：纯数字=字符数，带单位=长度，0=取消 |
| `-LineSpacing` | `1.5` / `"20pt"` / `"at least 20pt"` / `single` / `double` | 行距 |
| `-SpaceBefore` `-SpaceAfter` | `"6pt"` / `0` | 段前 / 段后间距 |
| `-PageBreakBefore` | 开关 | 段前分页 |
| `-Track` | 开关 | 让格式改动也进修订（默认不进；整篇排版不要开） |
| `-NoSplitWords` | 开关 | 整词换行；默认即为整词，一般不用传 |
| `-SplitWords` | 开关 | 允许拆词（`-NoSplitWords` 的反向开关）；不要写 `-NoSplitWords:$false` |

## 典型工作流与最小例子

1. **读与核对**：`status` → `open -Doc <路径> -Show` → `read` → 需要看版式再 `render`；只连接时不做这些全量检查。
2. **定位**：`search -Text` 拿段号与上下文；用户说“改我选中的这段”用 `selection`；表格/题注编号用 `captions`。
3. **润色**：`search`/`read` 拿锚点 → `revise -Items`（优先 `replace`）→ 比对每条 `textAfter` → `render` 抽查 → 用户确认后才 `save`。
4. **校审批注**：`audit` 机械检查 → `read` 判断 → `comment -Items` 一次落批注 → `render` 复核气泡 → `save`（按用户确认）。
5. **字体与排版**：先 `style` 后 `format`，再 `page`；排版前后 `render`；别开 `-Track`。`font -Name 仿宋` 看 `readBack` 回读。
6. **表格/题注/图片/目录**：`table`（三线表+表头跨页）/ `caption`（SEQ 域）/ `picture`（插后必 `render`）/ `toc` / `reference` / 交付前 `fields`。
7. **协作接力**：每轮 `snapshot` → 干活 → 用户裁决 → `diff` + `revisions` → `handoff`；跨机器用 `snapshot -Out`。结果里的 `changedOutside` 表示文档被人动过，先 `diff` 再继续。
8. **题注编号体检**：`captions -Doc <路径>` 一次出清单与判定；按 `issues[].suggest` 改号（`revise`）或改表（`table -Action caption/rows`），改完 `fields`。
9. **表格整备**：先只读 `table -Action plan -Doc <路径>`，再 `table -Action normalize -Doc <路径> [-Plan approved.json] [-DryRun]`；编号映射要用户确认（`renumber.duplicates/ambiguous` 非空不要自动改）；`render -Table n` 复核。单点小活才用逐条 `table -Action caption/header-repeat/rows`。
10. **单位上标**：`unit -Doc <路径>` 查看体量 → `unit -Doc <路径> -Apply` → `render` 抽查；坏例数以 `fixed` 为准；`fragments`/`looseFragments`/`suspects` 必须人工确认。
11. **反悔**：自己刚写完且无 `changedOutside` 时 `undo -Count N`；不要叠很多次 `undo`，它不分作者且可能影响批注；优先单表快照或重读核对。
12. **公式与脚注**：`formula -Para N -Expect "<段首>" -Latex "..."`（含 `^` `{}` `\` 用单引号或 JSON）；插后 `read`/`render`。脚注用 `footnote -Action insert/edit/delete`，不要伪造“上标数字+页脚”。含脚注段落不要整段 `set_text`。
13. **交付**：`render -Overview -Page 1 -To 18` → 可疑页 `render -Page n -Width 1100` 放大 → 用户确认后 `save` → `finish -Doc <路径>`（默认留窗）。只有用户明确要求关闭时才 `close -Doc <路径>`，未保存关闭需显式 `-Save` 或 `-Discard`。
14. **填留白**：全稿完成后 `fillgaps -DryRun` 看 `moves[].gap` 与页 → 实跑 → `render` 复核；`moved:0` 正常。

**长任务上下文纪律（实测教训）**：先 `plan` 再动手并消费返回结论；不要读 helper 源码猜参数或自己解 XML，优先看命令返回与 `plan` 字段；`E_FAIL` 出现一次就换机制，不连试多种写法；只改未达标清单，别全量重写；不要反复整页渲染；返回体保持精简。

**批量写入规则**：`batch -Ops work\batch-ops.json -StopOnError`。首个失败后保留已成功项、其余 `skipped`，顶层 `ok:false`、退出码 2，并增加 `skippedCount`；逐项检查 `ops[i].ok`、`failedCount` 并回读。通用 `batch` 不保证整批回滚；不要把 `save`/`close`/`quit` 放进编辑批次。写入失败/超时/断连后停止后续写入；若结果可能已送达（含 `outcome:"unknown"`），先回读目标或 `diff`，禁止盲目重发。

## 关闭、关闭后与目标保护

- **用户中途关闭文档**：后续命令返回 `DOC_CLOSED`，不会静默重开，也不会继续写其它稿件。向用户确认后，显式 `open -Doc <路径>` 重新接管并刷新附着记录，再重读锚点；旧批次不能直接续跑。
- **`finish -Doc <路径>`**：只针对指定路径；保持打开、清提示/意图；指定稿已关闭时报告并跳过，不回退到活动稿。
- **未保存关闭**：仅明确 `-Save`（保存后关闭）或 `-Discard`（丢弃后关闭）。没有明确指令且存在未保存内容时保留窗口并报告待决定项。
- **路径与另存**：`save -As` 后路径身份变化，后续按新路径操作；`status` 可核对真身。
- **冲突暂停**：`ANCHOR_MISSING`、`changedOutside`、目标关闭或定位不能唯一确认时，停止该目标后续写入并报告，不强行覆盖或重试。修订/批注由用户决定接受或拒绝；格式类改动保存前用 `render` 或用户确认复核。`save` 会清空撤销栈。
- **加密说明**：仅在已确认部署环境存在透明加密或保存返回明确提示时，按实际返回说明交付限制；未确认时不推断密文。详见 [encryption.md](encryption.md)。

## 常见错误与处置

| 错误码 / 现象 | 处置 |
|---|---|
| `NO_APP` | 没装 WPS 或 COM 未注册；手动开一次 Writer，查 `doctor` |
| `NOT_OPEN` | `-Doc` 与实际打开路径不一致；先 `status` 复制 `path`；不自动新建 |
| `DOC_CLOSED` | 协作期间文档被关闭（用户或显式 `close`）；不要静默继续；用户确认后显式 `open -Doc` |
| `READONLY` | 文件被占用或只读；先问用户，不绕路保存 |
| `ANCHOR_MISSING` | 段号漂移或 `expect`/`find` 不符；整批未改；先 `search`/`read` 核对，不盲目重试 |
| `BUSY` / `TIMEOUT` | 用户正在操作或 WPS 有对话框；等用户停手/关闭对话框，或调整 `-TimeoutSec`；不要连发 |
| `DAEMON_BUSY` | 常驻 helper 忙或卡在 COM；等上一条结束/关对话框，或 `serve -Action reset` 后重发 |
| `COM_ERROR: RPC 服务器不可用` | WPS 被杀或崩溃，常驻 helper 持死引用；跑 `serve -Action stop`，下一条命令重连，不反复重试 |
| `multiInstanceWarning` | 文档可能开在另一实例；请用户关掉另一份后再继续 |
| `MATH_UNSUPPORTED` / `MATH_FAILED` | 换 LaTeX 写法（矩阵/分段用 `matrix/pmatrix/cases`，不写列格式）；失败已回滚，换段重新插或告知用户 |
| 脚注 `ANCHOR_MISMATCH` | 序号移位；先 `footnote -Action list` 重取 `i`，不硬重试 |
| `KEEPTOGETHER_FAILED` | 看 `error.detail` 点名行；调整段落或取消合并单元格，不重跑期待不同结果 |
| `render -Overview` 出现 `capped:true` | 单次最多 18 页；用 `-Page 19 -Overview` 续看 |
| 中文乱码 | 控制台编码问题；设置 `[Console]::OutputEncoding=[Text.Encoding]::UTF8` 或把 JSON 落文件按 UTF-8 读 |
| 进程变多 | 先 `status`；只清自己起的无窗口实例，绝不按映像名杀进程；汇报 `processes`/`documentsLeft` |
| 更完整的排查项 | 见 [word-quirks.md](word-quirks.md) |
