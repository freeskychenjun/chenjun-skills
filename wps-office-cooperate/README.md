# wps-office-cooperate

在 WPS 里**实时**改 Office 文档的 skill：用户开着窗口，agent 通过 COM 直接改同一份活文档，所有改动当场可见。

- **Word（WPS Writer，`KWPS.Application`）**：修订模式逐段改写（可逐条接受/拒绝）、批注、页面渲染核对、排版、表格/题注/图片/目录/参考文献、快照对比、undo、交接单；**表格编号体检 `captions`**：一条只读命令把每张表与它的题注配对，给出重号/同节跳号/表号格式混用（`2.4.1` vs `3.3-1`）/题注位置混用（表内第 1 行 vs 表外上方）/表号与题名之间空格不一/缺题注/正文悬空引用（10521 段 / 32 表的真实报告 **6.4 s**，此前只能 22 次 `read` 全扫 4.5 min）；**表格一键整备 `table -Action plan|normalize`**（v1.33：plan 一条只读命令给全 14 表结构/题注页码/边框/列宽/风险清单，normalize 只改未达标表——题注外提、空白规范化、加粗边框、跨页表头；同一份 14 表报告从 127 次调用 / 88.6 min 压到 **7 条命令 ≈44 s**），另有 `render -Table n` 只渲该表所跨页；**原生公式 `formula`**（LaTeX → 真 OMML，Flat OPC + `Range.InsertXML`，插后校验 `OMaths.Count` 否则回滚）、**原生脚注 `footnote`**（list/insert/edit/delete/numbering）、**`render -Overview` 联系表总览图**（6 页/张）、**`fillgaps` 填掉图表前的页面留白**；**单位上标批量修**：`unit -Apply` 把掉下来的 `m3/s`、`km2`、`万m3` 改成 `m³/s`、`km²`，已正确的两种上标形态（Unicode、run 级）与 `item3`/`m23` 类形态自动跳过，300 页实测 ~21 s。
- **Excel（WPS 表格，`KET.Application`）**：批量写值/公式（锚点校验、原子批、失败回滚）、整列 fill、单元格批注、区域渲染（`-IncludeCharts` 连图表一起出图、出图前后自动保存/恢复用户剪贴板）、快照/对比/**一键回滚**（`restore` 支持 `-Cells` 选择性回滚）、原生图表（组合图+次坐标轴、占用区域与重叠提示；**v1.47 起可设 X/Y 轴刻度格式与刻度范围，`-Action axis` 改已存在的图**）、行列表结构编辑、`new` 新建工作簿；**数据操作层（v1.29）**：`read -Profile` 概况（LOOK 段 + 日期识别 + 错误码）、`clean`（`¥1,299`/`89元`/`10%`→数字、七种日期写法→日期）、`fillblanks`、`dedupe`、`deletewhere`、`sort`、`filter`、`copy`、`addcol`、`pivot`（结果直接回读；v1.31 起按月/季/年分组实测可用）、`freeze`、`cformat`、`validate`、`table`；`replace` 走**内存块替换**（v1.31：绝不用 `Range.Replace`——WPS 会二次替换成 `P--`）。
- **PPT（WPS 演示，`KWPP.Application`）**：`theme` 整稿风格打底（主色/字体/页脚/页码，深色底自动白字）、预设版式建页（封面/章节/要点/两栏/结束，真项目符号）、形状级锚定改文字、**`replace` 全稿查找替换**（正文/组合/表格单元格/备注/页脚，写入前 `Characters()` 回读校验、保证字号字体颜色不掉、自动 `prereplace` 快照可一键回滚）、**`split`/`merge` 拆分册与合并多稿**（区间必须连续覆盖全稿、拆分走整份复制故设计母版不丢、每页保留原版式）、**`master` 版式/页脚/套外来模板**（批量页脚页码日期、按旧常量批量换版式、`rebase` 以外来模板为底把本稿页搬进去）、**`picture` 全稿换图/换 logo**（先 list 看清几何与链接状态，replace 沿用原几何、链接图直接换源、组合内的图明确跳过）、**`comment` 批注**（批量落校审意见、`@形状名` 锚定、失败整批回滚）、**`export` 交付导出**（PDF/PNG/JPG/markdown，PNG 走剪贴板故为明文、PDF 落盘是密文会在返回里标明）、**`chart` 原生可编辑图表**（数据经内嵌工作簿写入，读者可就地改数；WPS 限制：必须 `-Show` 开窗口、只收字面值、点数靠增删行对齐）、**`check` 交付前门禁**（12 条规则分级 blocker/major/minor；v1.39 新增 `decor-outframe`：无文字/非图片/有填充/面积 >15% 页面的装饰性出血降为 `info`，实测稿 12 条封面装饰圆 blocker→0，`-Strict` 可回到旧行为；`-ExitCode` 可当 CI 门、误报用 `-Config` 白名单抑制且单列不隐藏）、**`outline` 导出大纲**（标题+要点+备注，给"AI 写讲稿"供料）、表格/图片/文本框/色块、演讲备注、`audit` 机械体检（溢出/字号/越界/重叠/空页）、`align`/`zorder` 收拾版式、`render` 单页与 `-Overview` 六页拼图、文本快照 `diff`/`restore`；**成品版式层**（v1.31 起 8 档 `cards`/`stats`/`timeline`/`process`/`compare`/`summary`/`gallery`/`split`，v1.32 再加 `canvas` 自由版面 / `grid` 结构化版面 / `slide -Action reuse` 复用页；另有形状绘制图表 scatter/curve/pie/doughnut、`crop` 套版裁切（GDI+ 预裁，不碰 `PictureFormat.Crop*`）、`connect` 框图连线、`smartart`、`bg` 背景纹理、`anim` 切换动画——**每档字段契约与示例 JSON 见 [reference/ppt-presets.md](reference/ppt-presets.md)**）；`open` 不存在的路径即新建演示文稿。

**常驻提示（v1.12）**：`hint -Doc <路径> -Tray` 在系统托盘挂一个橙色「AI」图标——悬停显示「〔AI接管中〕 文档名 · 当前步骤」，右键可「结束协作：还原标题标记」；`finish` / `close` 自动移除。Windows 会把新图标默认收进「^」溢出区（无法自我提升），拖到任务栏一次即可常显。

**接管提示（v1.11，三个 app 通用）**：agent 接手的瞬间用户就能看见——`open` 自动给窗口标签打上「〔AI接管中〕」标记（`〔AI接管中〕 报告.docx`，WPS 12 的标签页从右截断，所以标记放前面），`hint -Doc <路径> -Toast` 弹一句"已接管《X》：改动以修订/批注呈现，随时可接受或拒绝"，`hint -Text` 还能把当前进度写到状态栏（表格实测可见；Writer 只接受写入、界面不渲染）；收尾 `finish` / `close` 自动还原标题与状态栏。**全部是窗口状态：不进修订、不写文档、不落盘**。PPT 侧有三个通道（都是窗口/内容标记，不是文档内容）：① **窗口标题标记**（v1.26，`PP12FrameClass` + `SetWindowText`，任务栏/Alt+Tab 看得见，COM 的 `captionSupported:false` 只代表"COM 标题不可写"）；② **托盘气泡/图标**（v1.11/v1.12）；③ **按需的逐页药丸**（v1.27 引入、v1.28 改 opt-in）：`hint -SlideMark` 才在每页右上角贴「〔AI接管中〕」，它是**内容**（用户 Ctrl+S 会存进文件，故默认不贴；落盘前自动剥离，被存进去由下一条命令自动修复并返回 `badgeRepaired:true`）。

**标记是租约（v1.35；v1.36 过期即退出 + 卡死窗口自愈）**：接管标记不再需要 agent 主动收尾——常驻 helper 每条命令续租，**AI 静默超过 `WOC_HINT_LEASE_MS`（默认 120 s）** 就自动还原所有仍挂着的标记（Word/Excel 标题与状态栏、PPT 标题前缀与页面药丸、托盘图标），**随后 helper 进程直接退出（v1.36）**，`serve -Action stop` 也会先还原再退；**用户退出 AI 会话后不会长期顶着「〔AI接管中〕」，也不会留下自动化客户端干扰用户自己保存/关闭**。只清"看得见的标记"、不清"接管意图"：AI 恢复发命令时下一条命令自动补标；`finish`/`close`/`hint -Clear` 才是结束协作（清意图，之后不再补标）。另外 **WPS 自己的关闭路径偶尔崩溃后会把文档窗口藏起来**（外框还在、内容全灰 = 用户说的"卡死"）：v1.36 每条命令执行前自检，发现 `Application.Visible=false` 且有文档就自动显示并激活，**发任意一条命令即可恢复**。

**空闲不留 COM 客户端（v1.38，修"关闭慢 + 空白窗口"的真因）**：用户实测"被 Agent 接管后关 Excel 要十几秒，还留一个空白 WPS 窗口，得再点一下才退"，而不接管时瞬间关。定位实验（双击副本 → 关窗口 → 点"不保存"）：不接管 **670 ms** 帧消失；接管且 helper 在世 **≥25 s 帧不消失、只剩空白**；接管后先 `serve -Action stop`（helper 释放 COM 并退出）→ **714 ms**。⇒ 根因是**常驻 helper 一直持有 WPS 的 `Application` COM 引用，WPS 自己的退出流程被卡住**（与标题标记文字无关，v1.37 开着 hint-off 也照样慢）。现在每条命令处理完就 `ReleaseComObject(_app)` + 置空 + GC（下条命令再 attach），daemon 与管道照常常驻：用户自己保存/关闭时 WPS 手里没有我们的客户端。修复后接管场景关闭 **727 ms**，与不接管同级。

**PPT 一次做对（v1.39）**：把"给汇报稿加一页照片页"那类返工的源头在文档/命令层收口——`textbox` 不给 `-Font` 时**继承本稿主题字体**（不再落宋体），内边距默认归零、可 `-Margin` 调，并直接返回 `fits`/`needHeight`/`boxHeight` 预判溢出；`notes` 读写备注支持空白版式（无 body 占位符时自动建幂等 `woc-notes` 文本框），不带 `-Text` 即只读；`theme -Detect` 按面积加权采样本稿**真实画面**配色（实测 `#053B58`/`#EDA103`，而非模板默认 `#1F4E79`/`#C99700`），再用 `theme -Set` 让新页与老页一致；`render` 默认 **2× 超采样**并返回 `smallestFont`/`artifactHint`（13 pt 小字的 1 px 亮边曾被误判成"文字阴影"，白花 12 min，`-NoSupersample` 可与 v1.38 逐字节对比）；`diff` 用页键对齐前插/删页（`summary.indexShift`，实测 286→2 条假改动）；`crop` 对 COM 裁切漂移 >2 pt 自动改 GDI+ 预裁换图，**像素级精确摆放请先预裁到目标比例再 `image -L -T -W -H`**；`check` 新增 `decor-outframe`（装饰性出血降 `info`，实测 12 条封面装饰圆 blocker→0，`-Strict` 回旧行为）；`woc.ps1` 内层参数绑定失败改为一行 `{"ok":false,"error":{"code":"BAD_ARGS",…,"argv":[…]}}` + `exit 2`。顺带破案的 WPS 硬事实：12.1 下 `Shape.IsPlaceholder` 经 late binding 恒 false，占位符类型只能读 `PlaceholderFormat.Type`。

**PPT 简单任务提效（v1.40）**：一次 6 个简单任务的试点审计（中位 **41.5 步 / 10.6 min**，目标 4–8 步；**74% 墙钟在步与步之间等模型**）指出三个空转源，本版逐一对治——新增 [reference/ppt-json.md](reference/ppt-json.md) **PPT JSON 速查卡**（`batch` / `text -Items` / `format` / `slide -Items` 的完整 JSON「照抄就能跑」，别再 grep helper 的 C# 源码找参数）；`read` 的每个 shape 新增 `fill` / `font` / `size` 回读字段，**一次 read 就能验收配色与字体**（不用解包 XML、扫像素或 python 读 pptx）；`shape -Fill` 在 WPS 里被 `Solid()` 重置成白的 BUG 修好、`-Type line` 不再静默画成椭圆（改 `BAD_ARGS` 并提示用 `rect` + 2–4 pt 高做分隔线）；`check` 对手摆文本框页码不再误报 `pagenum`/`fontsize`（同一份稿 major 15→1）；`SKILL.md` 立下「先看速查卡，别读源码」「环境硬规矩（app 名 / 密文 / 配色检测）」「验收收敛（`check` 为主 + 最多 1 轮 `render`）」三节。

**PPT 几何/段落两处 BUG 修复（v1.41）**：写文字不再压扁文本框——`textbox` / `text -Items` / `shape -Text` / `replace` / `format` 写前关掉 WPS 的「按文字缩放文本框」、写完回写 `Left/Top/Width/Height`（实测 `-H 48` 回读 48，`format` 后 330 pt 框仍 330 pt）；`\n` 现在是**真段落**（3 行就是 3 段，`needHeight` 按行算），但各命令返回的 `textAfter` 仍是单行摘要，证明多行要看 `read` 的 `text`；`text -Items` 严格**全有或全无**且错误点名条目与页码（`item 2 of 2 (slide 5): no shape named …`）；`read` 字体字段扩成 `font` / `fontFarEast` / `fontLatin` 三件套（不再返回空串），`format` 的 `readBack` 增加 `fontFarEast` 与 `h`。同一批简单任务复测：中位 **22 步 / 6.2 min**（v1.39 基线 41.5 步 / 10.6 min，**−47% / −42%**），读 helper 源码 **0 次**。回归：`tests\ppt\run_v141.ps1` **40/40 PASS**（`run_v140` 59/59、`run_v139` 35/35）。

**PPT 验收与套图再收口（v1.42）**：`read` 的每个有字形状再给 `textColor`（`#RRGGBB`，取不到 `null`）与 `bold`（`true`/`false`，混排 `null`）⇒ 验配色/加粗一次 `read` 搞定；`text` / `text -Items` 写文字**保留原字体/字号/加粗/字色**（不再被 WPS 重置成宋体、不必再补 `format`）；`image` 新增 `-Fit cover|contain`——`cover` 按目标框比例居中裁图再插（满幅不拉伸，1728×985 进 480×540 不变形）、`contain` 等比缩进框内居中（返回缩放后实际尺寸），结果多一个 `fit`；`woc.ps1` 的 BAD_ARGS 信封不再被控制台折行截成半句（去掉 `powershell.exe : …ps1 :` 前缀，`argv` 照旧回显）。第二轮复测 R4/R5/R6 = **15 / 14 / 10 步**（基线中位 41.5 步）。

**`font` 不再改几何 + 三条文档补齐（v1.43）**：`ppt font -Font X` 整稿换字体只换字形，换前换后 `Left/Top/Width/Height` 完全一致（旧版 WPS 会把框收缩到文字高度：330pt 正文框变 85.6pt、60pt 封面标题变 36.3pt，得重建框）；中文稿请给**中文字体**（`-Font Arial` 对中文会回落宋体）；`slide -At N` 的 N 就是新页页码（`-At 3` = 插到第 3 位），插页**不会**自动重排手摆页码，后移页要自己 `text -Items` 批量 +1；`restore` 是**文本级**回滚（几何/新增形状与页都不还原）。第三轮复测 R7/R8/R9 = 20 / 36 / 15 步（中位 20 步 / 3.0 min），R8 主要耗时即在"`font` 压扁几何 → 重建框"。

**文档收口（v1.44）**：`reference/ppt-presets.md` 开头指路——它只讲 `slide -Preset` 的版式数据契约，自由摆版面（插图/文本框/色条/`batch`）看 `reference/ppt-json.md`；补记字体真实边界：`text`/`text -Items` 保留的是**形状级**快照，原 run 缺 `<a:ea>` 或段内混排时中文仍按 WPS 回落显示（补一条 `format -Font 宋体` 钉住），且 `format -Font Arial` 对纯中文 run 是**静默 no-op**。第四轮复测（v1.43）R10/R11/R12 = 21 / 13 / 13 步，中位 **13 步 / 3.8 min**（基线 41.5 步 / 10.8 min）。

**Excel 大表提速（v1.45）**：`snapshot` / `write` / `fill` / `replace` / `diff` / `restore` 不再为每个非空格做 2 次 COM 往返取地址（实测 1.86 ms/格）——6 万格 `snapshot` **107 s → 2.5 s**，12 万格从 180 s 超时失败变成 **2.6 s**，60 万格 **3.6 s**，新旧快照逐格对账一致（56,136 格、文件字节数相同）；`restore` 与公式列上的 `clean` / `fillblanks` 改块写；外层命令要带 `-Mta`（每条命令 2.3 s → 0.67 s）；常驻 helper 忙时直接报 `DAEMON_BUSY`，不再起第二个进程把同一件事重做一遍。

**批次快照改日志（v1.46）**：`write` / `fill` / `replace` 的自动回滚记录只存本批写入的区域（真实 113 万格的表上每条 `write` 14.9 MB → 225 字节，`diff`/`restore -Since <批次>` 8.0/16.3 s → 0.7/9.3 s）；回滚范围随之收窄——只撤本批、不再清空别处新增的格，`diff` 也不再含公式联动。显式 `snapshot` 仍是整表快照，v1.45 及以前的批次文件仍可读。

**chart X 轴（v1.47）**：新增 `-XNumberFormat`（写 `Axes(1).TickLabels.NumberFormatLocal`——WPS 的 `NumberFormat` 设了不认、读回恒 `General`）、`-XAxisMin/-XAxisMax/-XMajorUnit`，Y 轴对称加 `-YNumberFormat/-YAxisMin/-YAxisMax/-YMajorUnit`（旧 `-NumberFormat/-AxisMin/-AxisMax` 仍是 Y 轴别名、行为不变）；新动作 `chart -Action axis -Index n` 改**已存在**的图，返回回读 `xAxis`/`yAxis`（`numberFormatLocal/min/max/majorUnit/hasTitle/title`），WPS 拒绝的项记 `notes` 不中断。实测散点图 `m"月"` + `-XMajorUnit 31` 出 3月…2月 共 12 个刻度。

**想验证"卡死是不是标记造成的"（v1.37）**：设 `WOC_HINT_OFF=1` 或建空文件 `%LOCALAPPDATA%\wps-office-cooperate\hint-off.txt`，三端就**只在文档内容区读写，完全不碰 WPS 的窗口标题/状态栏/可见性**（连自愈也停），读写命令照常可用；去掉即恢复。再设 `WOC_TRACE=1`（或 `trace-on.txt`）可把每次"写窗口/撤标记/自愈"记进 `trace-<app>.log`（毫秒时间戳）。实测对照：**零 helper 进程时双击打开 xlsx 也会让 `wps.exe` 崩在 `kprometheus.dll_unloaded`**（WPS 自身打开交接缺陷）；带标记关闭/撤标记实测 30–687 ms、0 崩溃——所以"关闭慢/重开空白"更可能来自 WPS 自身 + 脏文档关闭被晾住造成的僵尸窗口（`workbooks:[]` 但窗口还显示文件名 ⇒ 结束 `wps.exe` 重开）。

v1.0 由 `wps-word-cooperate`（v0.8）与 `wps-excel-cooperate`（v0.6）于 2026-10-25 合并而成。原 Word 版曾托管在合集 [my-doc-skills](https://github.com/freeskychenjun/my-doc-skills)，合并后该目录已移除，此处为唯一维护位置。

## 效果

一份用预设版式 + 主题一次生成的汇报稿（`render -Overview` 六页拼图，带页码），全部改动都发生在 WPS 窗口里：

![PPT 样例：封面色带 / 要点页项目符号 / 章节页色块 / 表格页 / 结束页](docs/example-ppt-overview.png)

Word 侧的修订与表格效果：

| 修订模式改写 | 表格与版式 |
|---|---|
| ![修订](docs/example-revisions.png) | ![表格](docs/example-table.png) |

## 入口

```
powershell -NoProfile -ExecutionPolicy Bypass -File <skill>\scripts\office.ps1 word|excel|ppt <命令> [参数]
```

`word.ps1` / `excel.ps1` / `ppt.ps1` 也可直接调用。输出一段 JSON：`{"ok":true,"result":{...}}` 或 `{"ok":false,"error":{"code":"...","message":"..."}}`。

**多任务（v1.20）**：一个会话里可同时布置「多章节 / 同章多任务 / 章节 + 全文任务」——子代理并行规划（零 COM），`scripts/tasks.ps1` 按段合并后，父代理作为唯一写者按「表格 → 文本批 → 格式 → unit → 批注」顺序提交（多章节从后往前）。见 [reference/multi-task.md](reference/multi-task.md)。

环境：Windows + WPS（没装微软 Office 也行）。首次调用用系统 `csc.exe` 编译 helper（约 1 秒，按源码哈希缓存）。

## 目录

```
SKILL.md               唯一权威说明（速查 + 铁律）
scripts/office.ps1     app 分发入口（word|excel|ppt）
scripts/word.ps1       Word 入口（原 wps.ps1）
scripts/excel.ps1      Excel 入口（原 et.ps1）
scripts/tasks.ps1      多任务协作辅助：split / merge / plan / selftest（并行规划、合并写回）
scripts/helper/word/   Word helper C# 源码（编译缓存按哈希）
scripts/helper/excel/  Excel helper C# 源码
reference/             workflows / multi-task / quirks / presets / ppt-json / changelog / encryption / acceptance
tests/                 回归测试（run_all.ps1 两层 runner；不随包分发）
publish.ps1            发布到部署目录（不带 tests/docs/tools）
```

## 发布

```
.\publish.ps1 -WhatIf     # 干跑：列出会复制/会被清理的文件，不动磁盘
.\publish.ps1            # 部署到 C:\Users\<user>\.agents\skills\wps-office-cooperate
.\publish.ps1 -Target d  # 部署到别处（父目录不是 skills 时需 -Force）
```

- 目标必须是 `…\skills\<name>` 形状（否则拒绝，`-Force` 显式放行）——脚本会递归清理目标里不属于包的文件，这条护栏防误传目录。
- 先 stage 到 `<target>.__staging` 再整体切换，中途失败不会留下半新半旧的部署。
- **新增要分发的 reference\* 文件必须登记到 `publish.ps1` 的 `$includes`**，否则部署目录缺文件（v1.34 新登记 `reference\ppt-presets.md`）。
- 发版五处同步（frontmatter `version` / SKILL.md 当前版本小节 / changelog 首条 / README / commit）见 [docs/release-checklist.md](docs/release-checklist.md)（仓库内，不随包分发）。

## 开发

- helper 是纯 C#5 单/多文件，改完直接跑 `word.ps1 status` / `excel.ps1 doctor`，源码哈希变了自动重编。
- **一条命令跑全部测试**：`tests\run_all.ps1`（`-SkipWps` = 只跑 fast 层，无需 WPS，CI 用）、`tests\run_all.ps1 -Layer wps`（三端真实 WPS 驱动器）；依赖与环境要求见 `tests\README.md`。
- `.ps1` 一律纯 ASCII + UTF-8 with BOM：`tests\check_encoding.ps1` 是编码门禁（fast 层会跑），防止 PS 5.1 按 ANSI 读中文出乱码。
- 测试基线在 `tests/word`（验收脚本 + 语料）、`tests/excel`（数据层回归 + 夹具生成器）、`tests/ppt`：
  - `tests/word/captions/check_captions.py` —— **表格编号体检的回归**（30 条断言）：`make_fixture.py` 生成 20 表 / 19 题注的语料（埋重号、跳号、格式混用、悬空引用、表后紧跟正文、缺题注），断言 `captions` 的清单与六类缺陷、`read` 的 `inTable` 边界与 `-SkipTableCells`、`scan.para`、`search` 段号校验与命中偏移；跑法 `python check_captions.py --verbose`；
  - `tests/word/check_normalize.py` —— **表格整备（plan/normalize）的回归**（A1–A9，`--static-only` 纯静态档 + 端到端档，夹具由 `make_normalize_fixture.py` 自给）；
  - `tests/excel/run_data.ps1` —— Excel 数据层回归（fill/chart/sort/deletewhere/fillblanks/table/sheet/replace/rows/cols，断言用 openpyxl 独立读回）；
  - `run_replace.ps1` —— `replace` 的 12 个场景（断言在 `check.py`，期望值由 python-pptx 独立算出，fixture 见 `make_deck.py`）；
  - `run_check.ps1` —— `check`/`outline` 的规则级断言（`check_check.py`；fixture 每页只埋一个缺陷、另留干净页专门验"不误报"）；
  - `run_deliver.ps1` —— `comment`/`export`/`picture` 的断言（`check_deliver.py`）；
  - `run_chapters.ps1` —— `split`/`merge` 的断言（`check_chapters.py`；每页有独立标题，顺序和丢页都查得出来；母版标记验"设计是否跟着拆出来"）；
  - `run_master.ps1` —— `master` 的 list/footer/layout/rebase 断言（`check_master.py`；模板稿带 `TPL-MARK` 母版标记，验 rebase 后内容确实穿上了模板）。
  - `local.config.json`（不提交）放本机的解密工具路径：**中文路径不能写进 .ps1**，PS 5.1 会按 ANSI 读成乱码。
- **版本历史只有一个出处**：[reference/changelog.md](reference/changelog.md)（v1.1 至今）；[reference/word-acceptance.md](reference/word-acceptance.md) / [reference/excel-acceptance.md](reference/excel-acceptance.md) 只记各版本验收记录。
