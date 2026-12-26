# PPT 侧实测事实（WPS 演示）

> **当前交互口径（2026-12 文档修订，未发版）**：下方历史实测条目保留原样；调用规则以 [SKILL.md](../SKILL.md) 与 [ppt.md](ppt.md) 为准。重点：仅 `ppt open -Doc <路径> -Create` 才新建，普通 `open` 对不存在路径返回 `NOT_FOUND`；`finish -Doc <路径>` 保持打开；`close` 的未保存关闭只用明确 `-Save` 或 `-Discard`；用户关闭后返回 `DOC_CLOSED`，不静默重开；写批次用 `batch -StopOnError`；插删/重排页、重名形状或无法唯一匹配时暂停自动 `restore` 并报告冲突。

> 一条一行，只记**实测过**的结论；每条带日期与 WPS 版本。与 `word-quirks.md` / `excel-quirks.md` 同构。
> 版本口径：WPS 演示 **12.1.0.29161**（本机），画布 960×540，全部在 `%TEMP%` 自建新稿上测，不动用户文稿。
> 用途：写/改 `scripts/helper/ppt/*.cs` 前先扫一遍，避免重踩。

## 2026-11-02 · v1.29 版式能力（crop / smartart / connect / bg / anim / chart 扩展）

- `Shape.PictureFormat.CropLeft/CropTop/CropRight/CropBottom` 可读写；`Shape.CropLeft` 属性**不存在**（写它就报错）。值**按点解释**，不是 0..1 比例。
- **写 0..1 的比例等于没裁**：`CropTop=0.14` 存得进、读得回 `0.14`，但渲染完全不变（图被拉伸铺满框）。必须写 `比例 × 缩放后的宽/高`（点）。
- 裁切生效后**不要再改 `Width/Height`**：一改，WPS 把裁切"洗掉"（比例还在、渲染变回拉伸）。顺序必须"先定框尺寸 → 写裁切 → 只调 Left/Top"。
- 写裁切时 WPS 会对框重排一次，`boxActual` 与请求框有偏差（实测请求 480×270 → 实际 480×224；请求 320×180 → 320×313）。要比例精确用 `-Fit contain`（实测 1200×600 → 300×150 居中，精确）。
- `crop -Fit contain` 走 `LockAspectRatio=-1` + 先设宽、超高再设高 + 居中，实测精确，是"图不能裁"时的安全路径。
- `Shapes.AddSmartArt(layout, l, t, w, h)` **能建图形**（返回形状名"图示 1"），`Application.SmartArtLayouts.Count = 134`，**全部中文名**（基本流程 / 循环关系 / 层次结构…），`Id` 仍是 PowerPoint 的 urn 尾段（`process1`、`hProcess9`…）→ 英文关键字必须先映射成中文关键字再匹配。
- **SmartArt 节点不可写**：`Shape.SmartArt.AllNodes` 在 WPS 12.1 上抛 `E_FAIL`（个别布局 `0x80010105 RPC_E_SERVERFAULT`）；`node.TextFrame2 / TextFrame / Shapes(1).TextFrame` 三条路都失败，`AddNode(5)/AddNode(2)` 同样失败。结论：**SmartArt 只能建，不能逐条写文字**；要可控框图用 `shape` + `connect`。
- `Shapes.AddConnector(kind, beginX, beginY, endX, endY)` + `ConnectorFormat.BeginConnect(shape, site)` / `EndConnect` 可行：`BeginConnected/EndConnected` 回读 -1（true）；站点序号 上=1 左=2 下=3 右=4；`RerouteConnections()` 不报错。
- 连接线 `Line.EndArrowheadStyle = 2`（三角）写入后回读 2；`BeginArrowheadStyle` 回读 1（无箭头）→ `-Arrow both` 需读回确认（本机回读 begin=1，说明"双向"未真正生效，见 v1.29 已知问题）。
- `Slide.Background.Fill.UserPicture(png)` **可行**，`Fill.Type` 回读 6（picture）；`Fill.Solid()` + `ForeColor.RGB` 回读 1；`Slide.FollowMasterBackground = 0/-1` 可写。
- `Slide.Background.Fill.OneColorGradient(1,2,0.35)` **写不报错但 `Fill.Type` 仍回读 1**（solid）→ 渐变背景在 WPS 上不可信，纹理背景一律"生成 PNG + UserPicture"。
- `SlideShowTransition.EntryEffect = 3849`（fade）写入后回读 3849（一致）；`Duration` 可写。**只能证明写进去了，不能证明放映真播**（需 F5 人看）。
- `Slide.TimeLine.MainSequence.AddEffect(shape, 10, 0, 1|2)` 可行：4 个形状加 4 条，`MainSequence.Count` 0→4。同样只证明入队，不证明真播。
- `Shapes.AddChart(-415, …)`（xlRadar）**不报错、`Chart.ChartType` 回读 -415，但渲染出来是柱形图** → 雷达图在 WPS 是"名义支持"，别承诺。
- `Series.Trendlines().Add(-4132,1,0,0)` 可调用并返回 Trendline；`DisplayEquation/DisplayRSquared` 写入不报错但回读 false（`equationShown:false`）→ 趋势线**画得出、方程/R² 标注不可靠**。
- `Chart.ApplyDataLabels(2)` 可行（`dataLabels:true`）；`Chart.Legend.Position` 写入后回读一致（bottom=-4107 / right=-4152）。
- 既有图表硬约束不变：必须有窗口、只吃字面值、种子 3 系列、`SetSourceData` 被拒；`rangeNote` 会在 `SeriesCollection(1).Values` 读回异常时报"plots 0 points"，**数据其实写进去了**（`firstSeriesValues` 正确），属已知误报。
- `Shapes.AddShape` 出来的形状**默认名是中文**（"圆角矩形 1"/"椭圆 3"），`-Name` 参数在 v1.29 才被 `shape` 命令消费（此前静默丢弃）→ 给形状命名后 `connect` 才能按名找到。
- 旧版 `open` 不存在的路径会自动新建空稿（`slides:0`）；当前口径：普通 `open` 返回 `NOT_FOUND`，只有显式 `ppt open -Doc <路径> -Create` 才新建并保存。`open` 冷启动约 17 s，之后每命令 0.5–1.2 s；`chart` 每条 12–14 s（内嵌工作簿轮询）。
- 临时稿 `close` 后 `wpp` 进程数归 0（本机同机的 `wps.exe` 是别的任务的 Word 接管实例，别按映像名杀）。
- **`Shape.IsPlaceholder` 在 WPS 12.1 经 late binding 取不到**（2026-11-08 破案，v1.39 修）：C# `(int)sh.IsPlaceholder` 抛异常、PowerShell 里取到 null ⇒ 任何依赖它的判断恒 false（v1.38 及以前的 title/notes 占位符探测在 WPS 上一直是瞎的，快照里 `ph` 全为 0）。正解：读 `sh.PlaceholderFormat.Type`（Title=1、Body=2、Date=3、SlideNumber=13 等；普通形状取到 0 或抛异常）。v1.39 已统一收口到 `PlaceholderTypeOf()`。

## 2026-11-02 · v1.31 成品版式（cards/stats/timeline/process/compare/summary/gallery/split）

- **写 `TextFrame.AutoSize`（任何值）会把文本框压成 29 pt**：实测 `AddTextbox(1,l,t,w,h)` 之后写 `AutoSize = 0`，形状高度回读一律 29（标题框 52 → 29、卡片数字框 46 → 29、页码框 16 → 29 全都变 29），宽度和位置不受影响；后果是 `check` 的 `overflow` 规则拿 29 当框高，**满页报 blocker**（"text needs 33.6pt but the box is 29pt tall"）。做法：**不碰 `AutoSize`**，设完文字后把 `Left/Top/Width/Height` 再写一遍钉死。
- **`PictureFormat.Crop*` 的比例基数是"图片的自然尺寸"，不是当前框宽**：960×540 半页拦腰 480×540、900×900 方图按 `eL = overX/2` 写裁剪，实测框回读 492×540（少裁 12 pt），且 480+492 出页 → `check` 报 `outframe`。正确写法 `v = e × 自然宽 / 缩放后宽`（`自然宽` = `AddPicture` 之后立刻读到的 `pic.Width`），写完再 `check`：实测框**精确回到 480×540**、无越界。v1.29 的 `crop` 命令用的是"比例 × 缩放后尺寸"，因此它会**少裁几十点**（这正是 v1.29 记录的 480×270→480×224 偏差来源）。
- **页码必须用普通文本框**：`slide.HeadersFooters.SlideNumber.Visible` 在 WPS 演示上每页都显示 "1"（已知缺陷）。成品版式写 `n / 总数` 的普通文本框（命名 `pageNo`），代价是 `check -Rules pagenum` **每页都报 major "no visible slide number"**（判据就是那个占位符），交付时用 `-Config {"suppress":[{"rule":"pagenum"}]}` 抑制，别当成漏做。
- `check` 的 `overflow` 判据是**实测 `TextRange.BoundHeight` vs `Shape.Height`**（比值 > `overflowFactor` 1.05 + 2 pt 才算），所以框高一旦被 WPS 改错就会满屏误报；反过来，框高正确时它能抓出真溢出。
- **`audit` 的 `overlap` 会把"色块 + 落在块内的文字"逐对报出来**（8 页 72 条）：成品版式的卡片底色/面板按设计就压在文字下面，属已知误报，别按条数硬改；判据以 `check` 与 `render` 为准。
- `check` 的 `fontsize` 用 `profile` 的 `bodyMin`（汇报 14 pt）卡**所有**非标题非页脚文字，所以图注（10 pt）、小标签（13 pt）会报 major；要交就得 `-Config {"bodyMin":12}` 或按规则抑制。
- **失败版式必须整页回滚**：`BuildPreset` 半途抛异常时（例如 `ShapeD` 对 dynamic 的绑定失败）会把半成品页留在文稿里（下一档就错位一号，`slide 8` 变 `slide 9`）。v1.31 起 `BuildPreset` 捕获异常后 `slide.Delete()` 再抛。
- 版式几何在 **960×540 设计画布**上写死、按 `PageSetup.SlideWidth/Height` 双向缩放（`Sx = W/960`、`Sy = H/540`、字号取 `min(Sx,Sy)`），所以 4:3 稿不会把字挤出框；`slide -Preset` 的返回值已改为对象 `{preset,slide,shapes,overflowWarnings,fontSizeDrops,layout,...}`（v1.30 及以前是字符串）。

## 2026-11-03 · v1.32 canvas / grid / 形状图表 / reuse / 主题 Tags

- **WPS 12.1 拒绝 `Presentation.Tags`**：`pres.Tags` 能取到对象，`Tags.Add("wocTheme", json)` 不抛错，但 `Tags.Count` 回读仍是 0、`Tags.Item(k)` 取不到、`Tags("wocTheme")` 也读不回 → 主题**只能留在本机文件**（`%LOCALAPPDATA%\wps-office-cooperate\ppt-themes\<hash>.json`），换机就丢。判据用 `ppt theme -Probe`（写一个探针 tag 再读回、最后删掉），实测 `supported:false`；`theme -Set` 的返回里也带 `tags.supported/note`，**如实说"没写进去"**，不假装。读主题的顺序因此是 **文件 → 文稿 tag → 内置默认**（`themeSource` 字段说明命中的是哪一层）。
- **`Slide.Duplicate()` 返回的对象上 `MoveTo()` 被静默忽略**：`dup = src.Duplicate()` 之后 `dup.MoveTo(n)` 不报错、slide 也不动；同一个 `pres.Slides.Item(k).MoveTo(n)` 在**独立的一次命令**里是可用的（`slide -Action move` 实测能把第 7 页搬到第 2 页）。改用 `pres.Slides.Item(dup.SlideIndex).MoveTo(n)` 仍然无效 → 一个请求内**刚复制出来的页搬不动**。因此 `slide -Action reuse` 的 `-At` 是尽力而为：返回 `added`（实际落在哪）、`requestedAt`，搬不动时进 `warnings`；要精确位置就再来一条 `slide -Action move -Index <added> -To <目标>`。
- **`BuildFreeform` + `ConvertToShape` 在 WPS 可用**：饼图扇区/圆环用多边形近似时，`Shapes.BuildFreeform(0, x, y)` + `AddNodes(0, 0, x, y, Missing, Missing, Missing, Missing)` 逐点建，**最后要把第一个节点再加一次**把环闭合（否则填充缺一块）；`ConvertToShape()` 出来的形状 `Type` 回读是 **5**（圆角矩形那个值），别拿它判断"没建成"。真失败时降级用 `AddShape(142)`（饼图）+ `Adjustments[1]/[2]` 写起止角。
- `Shapes.AddLine` 在 WPS 上稳定（图表坐标轴、折线分段、拟合线全用它，一次几十条没有失败），`Line.EndArrowheadStyle=2` 画箭头、`DashStyle=4` 画虚线；连线的 `ConnectorFormat.BeginConnect/EndConnect` 之后 `BeginConnected/EndConnected` **回读为 true**（-1），这是"线真的连到框上"的唯一可信判据。
- **文本框能当标签底板**：`AddTextbox` 之后 `Fill.Solid()` + `Fill.ForeColor.RGB` + `Line.Visible=0` 生效（`connect -Label` 早就这么干），连线标签这么做才不会被线穿过字。
- **PS 包装器的 `Read-Items-Json` 会拆掉顶层 `items` 键**（有 `items` 就只返回那个数组），canvas/grid/reuse 的文档对象（title + items/rows + edges + texts/images）会被拆散 → 新增 `Read-Items-Doc`（整对象当一个数组元素送给 helper，由 helper 的 `KDoc` 认领）。**给这几个命令写 JSON 时，顶层键别再叫 `items` 之外的任意名**都行（`items`/`rows` 都可以，包装器已按命令分派）。
- 图表刻度：**别用"数据范围 ±6% 留白"**，出来的刻度是 `-1.7 / 62.2 / 1914` 这种难看且会在正值轴上出现负数；改成 1/2/5×10^k 取整（`KNiceTicks`）后是 `0 / 100 / 200 / 300`、`500 / 1000 / 1500`，并且首末刻度标签改成左/右对齐，否则第一个 x 标签会压到 y 标签上。
- 图片/图表标签框的**高度要给够**：`KindPage.Text` 的溢出判据是 `行数×字号×1.32` 对框高，8.5 pt 的刻度标签塞进 11 pt 高的框必然报 `possible overflow`（满页几十条噪声）。给 14 pt 高 + 单元素字号阶梯就没噪声了。
- **同一对框之间的两条连线会重叠**：`from A to B` 与 `from B to A` 的中点完全一样，标签叠在一起。做法：页内记 `LabelSpots`，第二个标签自动下移 17 pt（`KDrawEdges`），标签再加白底。
- **`render` 在 `slide -Action reuse`（`Slide.Duplicate`）之后必崩**：症状是 `{"code":"INTERNAL","message":"The helper exited (code ) without writing a response."}`——helper 进程直接死掉、没有任何响应（逐页重试、重启 daemon 都无效）。根因是 **WPS 把刚复制的幻灯片留在剪贴板上**，而 v1.32 的 `ClipboardKeeper.Keep()`（helper/shared）在"保存用户剪贴板内容"时被这个 slide 格式拖崩。**判据与解法**：先 `Set-Clipboard -Value x` 用纯文本覆盖剪贴板，再 `render`，一次就过（本次实测：覆盖前 3 次全崩，覆盖后连续 3 次正常）。**修法（v1.32 当天已落地）**：① `ClipboardKeeper.Snapshot()` 改成**只接管简单格式**（text/unicode/html/rtf/csv/bitmap/filedrop/png），OLE/slide/嵌入文档一律跳过不读，且剪贴板里没有文本/图片/文件时整段跳过；② `slide -Action reuse` / `dup` 内部用 `ClipboardKeeper.Keep()+Sync()` 包住 `Duplicate()`，顺带把用户剪贴板内容还回去。修后实测：`reuse` 之后直接 `render` **不再需要先清剪贴板**（Lead 复跑 2 页一次成功，用户文本剪贴板原样保留）；旧写法"先 `Set-Clipboard`"只留作未知前置状态下的救急手段。
- 形状绘制图表的坐标轴、刻度、图例全是独立形状，`check` 的 `density`（单页 >40 形状）会被它们撑破：一张散点图约 45–60 个形状。要交就抑制 `density`，或把数据点减到 10 个以内。

## 2026-11-08 · v1.41 文字写入的两条 WPS 行为（几何 / 段落）

- **写文字或改字体后，WPS 会把文本框重新收缩到文字高度**（`TextFrame.AutoSize` 在 python-pptx 造的稿里是 `<a:spAutoFit/>`，WPS 打开后保持这个模式）：`textbox -H 48` 回读 **31.5**；`format -Font` 之后原本 330 pt 的正文框变成 **85.6**；`replace` 换成长文本也同样塌。表现极具误导性——用户以为"框是自己设的"，其实是 WPS 在每次 `TextRange.Text =` / 字体赋值后 re-fit。**正解（v1.41）**：写入前 `sh.TextFrame.AutoSize = 0` 并记住 `Left/Top/Width/Height`，写完再赋回（赋值本身还会触发一次 re-fit，所以顺序是「关自动、写文字、写几何、再确认自动关闭」）。v1.41 把这段收口成 `PinFrame()` / `RestoreFrame()`，接在 `textbox` / `text -Items` / `format` / `shape -Text` / `replace` 五处。
- **`TextRange.Text` 里的 LF 不是段落分隔**：PowerPoint 的段落标记是 **CR**（`\r`）。直接塞 `"a\nb"` 会被压成同一段（渲染成一个空格），所以 `textbox -Text "一\n二\n三"` 曾经回读成一行。**正解（v1.41）**：`NormalizeParagraphs()` 把 `\\n`（JSON 转义字面）/ 真 LF / CRLF 统一换成 `\r` 再写；顺带各命令的 `textAfter` 仍是 Clip 过的单行摘要（换行显示为空格），要证明多行必须看 `read` 的 `text`。
- **`text -Items` 是整批原子的**：pass1 先把所有 item 的形状全部解析一遍，任一条不存在就整批拒绝；这条行为本身是对的（避免只改一半），但 v1.40 及以前的错误消息只说 `no shape named "X"`，不说第几条/哪一页 ⇒ 调用方误以为是命令坏了。v1.41 起报 `item 2 of 2 (slide 5): no shape named "..." on that slide; read the slide to see shape names - no item was changed`。
- **`Font.Name` / `Font.NameFarEast` 是两个面**：只设西文时 `NameFarEast` 可能是空串（不是"字体丢了"）。v1.41 起 `read` 同时返回 `font`（中文字面，取不到才回落西文）/`fontFarEast`/`fontLatin`，`format` 的 `readBack` 也带 `fontFarEast` 与 `h`（改完高度可直接比对，不用再 read 一次）。
- **同一条命令里 `-Bold $true` 会 BAD_ARGS**：PS 5.1 把裸 `True` 当位置参数。开关要么只写 `-Bold`（switch），要么走 JSON `"bold":true`。
- **`font`（整稿换字体）同样会触发 AutoSize 重排**（v1.43 补）：`FontDeep` 只是给每个 run 赋 `Font.Name`/`NameFarEast`，WPS 也在每次赋值后 re-fit，于是整稿框高被压到文字高度（封面标题 60→36.3、正文 330→85.6），且**返回的 `shapes` 计数看不出这件事**。v1.43 给这条路径也接上 `PinFrame`/`RestoreFrame`；真机实测换 `宋体` 前后 60/30/40/330/20 五个框几何完全一致。另：给中文文本设 `Arial` 这类西文字体，WPS 会回落成宋体（`read` 的 `font` 与渲染都显示宋体）——中文稿请用中文字体。
- **`slide -At N` 的 N 就是新页页码**（`Slides.Add(N, ...)`，不是"第 N 页之后"）：加在第 2 页后要写 `-At 3`。另外插页**不会**重排稿子里手摆的页码文本框——`-Preset`/`-Action dup` 只写新页自己的页码，后移的老页要 `text -Items` 批量 +1。
- **`restore` 只回滚文字**：快照是文本级的，几何/字号/快照后新增的形状与页都不还原（返回的 `note` 也这么写）。别用它撤销插页或换字体带来的几何变化。插删/重排页面、重名形状或旧快照无法证明对应关系时暂停自动恢复并报告冲突，禁止按旧页码强写；`diff` 的 `indexShift` 只辅助展示。
- **`format -Font` 对纯中文 run 是静默 no-op**（v1.44 补记，第四轮复测 R11 实测）：给中文文本设 `Arial` 这类西文字体，WPS 会把 run 解析回原字体，`format` 的 `readBack` 与之后的 `read` 都显示原字体——**不报错**，容易误以为命令坏了。中文稿一律给中文字体（`宋体`/`微软雅黑`）。另：`text`/`text -Items` 保留的是**形状级**字体快照，原 run 缺 `<a:ea>`（python-pptx 稿常见）或段内混排多字体时，"中文看起来变回默认"是回落规则所致，补一条 `format -Font 宋体` 即可钉住。
- **C# `dynamic` 实参会把整条调用变成运行时绑定**（v1.41 踩到）：`PinFrame(Frame)` 里 `Frame` 是 `dynamic`，于是调用在运行时由 binder 解析；而 `TextSlot` 是 `Program` 的**嵌套私有类**，binder 从嵌套类上下文找不到外层的 `private static` 方法 ⇒ 抛 `RuntimeBinderException: Program.TextSlot does not contain a definition for PinFrame`（编译期完全合法，只有运行时炸，且被 `catch (Exception) { failed++; }` 吞掉，表现为"restore 报 0 restored / 13 failed"）。**正解**：把实参显式转 `(object)`（或把方法改成可访问/非动态路径），让编译期静态绑定。凡"helper 里某个方法明明存在却被说没有定义"的怪错，先查调用点有没有 dynamic 实参。


---

# 以下内容为 2026-12 从入口 SKILL.md 按原章节拆出的 PPT 详细说明（按需读），保留历史实测细节；当前交互口径以 SKILL.md 与 ppt.md 为准。

## 原 PPT 实测坑（2026-11-02，另一台机器 70 条命令实测报告）

## PPT 实测坑（2026-11-02，另一台机器 70 条命令的实测报告）

| 坑 | 实测表现 | 做法 |
|---|---|---|
| **页码占位符渲染成重复 "1"** | `master -Action footer -PageNum` 在本机 WPS 12 上每页都显示 "1"（占位符文本不随页更新） | 别用页码占位符；页脚写纯文字，或干脆不放页码 |
| **只有 `open -Create` 才新建** | 旧版 `ppt open` 遇到不存在的路径会新建并保存，路径写错就留下垃圾文件；当前口径：普通 `open` 对不存在路径返回 `NOT_FOUND`，仅 `-Create` 允许创建并返回 `how:"created"` | 打开已有稿必须核对路径存在；新建时显式写 `ppt open -Doc <新路径> -Create`；只读请求永不创建 |
| **未转义的 Windows 路径** | 手拼 JSON 时 `C:\Users\...` 里的 `\U`/`\A`/`\D` 被当非法转义，旧解析器**静默丢反斜杠** ⇒ `C:Users...`，再叠加"路径不存在就新建"就凭空多一份稿 | v1.19 起非法转义直接 `BAD_ARGS`；拼请求一律走 JSON 序列化器（`batch` 的 ops 文件也是） |
| **渲染成本 ~355 ms/页** | 3 页 1471 ms；`check` 全规则 970 ms/次；`read` 3 页 632 ms | 设计阶段渲一次 `-Overview`（6 页/图），之后**只渲改动页**；`check` 过程别跑，收尾跑一遍 `-MinSeverity blocker`；`read` 一次读全稿并缓存形状名 |
| **接管后窗口不可见**（v1.25 修） | 用 `open`（不带 `-Show`）接管用户已打开的演示时，窗口会被置为隐藏（`Windows.Count=0`/`Visible=false`），用户在 WPS 里看不到任何改动 | v1.25 起 `open` 默认显示并 `Activate()`；接管已有稿不要后台隐藏运行 |
| **标题标记会被切标签页清掉**（实测） | WPS 12 用共享窗口框（`PP12FrameClass`，属 `wps.exe`），`SetWindowText` 写的「〔AI接管中〕」在 COM 编辑/翻页/空闲后保持，但**用户切到别的标签页时 WPS 会重置标题** | 不是 bug：这样不会把标记挂到别的文档；下一条针对该稿的命令会自动补回（helper 里有 `TitleState` 记录，`hint -Clear`/`finish -Doc`/`close -Doc` 会停用） |
| **母版上的标记会被整幅大图盖住**（实测） | 第一版把「〔AI接管中〕」药丸加在 `SlideMaster`，实测封面这类**满版图片页**把母版形状整片遮住（母版在页面形状之下），渲染图上完全看不见 | v1.27 起改为**逐页贴、置顶**（`woc-ai-takeover-mark`）；如果自己做类似标记，别指望母版 |
| **页面标记是内容，不是窗口状态**（v1.28 定案） | 与标题标记不同，药丸是**形状**：用户自己按 Ctrl+S 会把它存进文件（实测：裸 COM `Save()` 后重开，徽章确实在文件里）；`save`/`export` 已在落盘前自动剥离、写完补回 | 默认**不贴**（`hint` 零改动）；要界面可见才 `-SlideMark`，收尾 `finish -Doc`/`hint -Clear`；万一被 Ctrl+S 存进去，**下一条命令自动修复**（`badgeRepaired:true`），只读文件给 `badgeDirty` |
| **daemon 必须保温** | 一次性模式 746 ms vs 保温 422 ms；`close` 掉最后一份文档后 daemon 自己退，下一条命令重新付 ~0.5 s | 一轮任务里别频繁 `close` 又重开；批量命令用 `batch`（一次启动跑一批） |
| **图片裁切单位是点，不是比例** | `PictureFormat.CropLeft=0.14` 会被存下、也读得回来，但**渲染完全不裁**（图被拉伸填满框）；且**裁完再改 `Width/Height` 会把裁切洗掉** | `crop` 内部已换算成「比例 × 缩放后尺寸（点）」并保证顺序（先定框→写裁切→只调 Left/Top）；自己写裸 COM 时照这个顺序。裁完 `boxActual` 可能与请求差几十点（480×270→480×224），**永远 `render` 目检** |
| **SmartArt 只能建不能改** | `Shapes.AddSmartArt` 成功（"图示 1"），但 `Shape.SmartArt.AllNodes` 读或写全部 `E_FAIL`/`RPC_E_SERVERFAULT`；`AddNode` 也不通 | 别承诺"在 SmartArt 里逐条写文字"。要可控框图：`shape -Name` 摆框 + `connect` 连线；`smartart` 只用来快速占位（返回 `nodes:0` + note） |
| **`-Arrow both` / `Fill.OneColorGradient` 回读不可信** | 双向箭头的起始箭头回读 `begin=1` 但实际不生效；`OneColorGradient` 写进去 `Fill.Type` 回读仍是 1（solid） | 需要渐变/纹理一律走 `bg -Texture`（生成位图再 `UserPicture`，fillType 回读 6 才是真生效）；箭头只信 `-Arrow end` |
| **`anim` 只证明写入，不证明放映** | `EntryEffect` 回读一致、`MainSequence` 条数增加，但**未在放映里验证** | 交付前 F5 人工看一眼；返回 `unsupported:true` 或 `matches:false` 时如实告诉用户"没设上"，别写"已加动画" |
| **成品页的 `check` 噪声（v1.40 大部分消失）** | 新版式页码是**普通文本框**（WPS 页码占位符每页显示 "1"，不可用）。v1.40 起手摆页码（1–3 位纯数字、位于页面下缘 ≥75% 高度、非图片非占位符）不再按正文判 `fontsize`、并算作"可见页码"满足 `pagenum` ⇒ 这两类不再误报（同一份稿 major 15→1）；仍会报的是 `gallery` 图注 10pt < 正文 14pt 这类**真·小字** | 只需 `-Config '{"bodyMin":12}'` 收掉图注门槛（或把图注调到 12pt）；**不必再 suppress `pagenum`** |
| **`TextFrame.AutoSize` 别碰**（实测） | 给文本框写一次 `AutoSize` 会把框**压成约 29pt 高**（WPS 按文字重算，宽度信息丢失），随后 `check` 满屏 overflow | 写文字**不要**设 AutoSize；写完回写 `Left/Top/Width/Height` 保持几何（`Kinds.cs` 的实现即如此） |
| **`Shape.IsPlaceholder` 经 late binding 不可用**（v1.39 破案） | WPS 12.1 下 `(int)sh.IsPlaceholder` 抛异常又被吞掉 ⇒ **恒 false**：`title`/`notes` 占位符探测在 WPS 上一直是"瞎"的（表现为"页上明明有标题却找不到 title 占位符"、`notes` 写不进）。这是 v1.38 及以前占位符逻辑的系统性缺陷，不是稿的问题 | 占位符类型必须读 `sh.PlaceholderFormat.Type`（1 标题 / 2 正文 / 3 日期…；普通形状返回 0 或抛异常）；自己写裸 COM 时也别用 `IsPlaceholder` |


## 原 PPT 命令速查完整说明

## PPT 命令速查

| 命令 | 参数 | 作用 |
|---|---|---|
| `doctor` | — | 自检：ProgID 安装/在跑、wpp 进程数、开着的演示文稿 |
| `status` | — | 实例与文稿清单（name / path / saved / readOnly / slides / active） |
| `open` | `-Doc <路径> [-Show] [-ReadOnly] [-NoHint] [-Create]` | 已开则复用；未开则打开已存在文件；**仅 `-Create` 才新建空稿并保存到该路径**，普通 `open` 对不存在路径返回 `NOT_FOUND`，只读永不创建；返回 slides 与 slideSize。接管标记：`open` 只打窗口标题，**每页的页面标记由 `hint` 贴** |
| `read` | `-Doc [-From 1] [-Count 30]` | 逐页：layout + 形状清单（编号/名称/类型/占位符/l/t/w/h/文字前 160 字/**`fill`/`font`/`fontFarEast`/`fontLatin`/`size`/`textColor`/`bold`**）+ 备注；>30 页自动分页（**验配色/字体/加粗就靠这几个字段，一次 read 就够，别解包/扫像素**；`size` 混排时取首 run 字号；`textColor` 取不到为 `null`、`bold` 混合 run 为 `null`；字体三件套 v1.41、`textColor`/`bold` v1.42） |
| `search` | `-Doc -Text <词> [-Max 50] [-Case]` | 跨页找文字：返回 页号/形状名/片段 |
| `replace` | `-Doc -Find <词> [-Replace <新词>] [-Scope all\|slides\|groups\|tables\|notes\|footer\|master] [-Slides "1-5,8"] [-Regex] [-Case] [-Max 500] [-DryRun]`；**批量：`-Items <json>`** | **全稿查找替换**（Word 侧 `revise`、Excel 侧 `write` 的对等能力）：扫**正文 / 组合内部 / 表格单元格 / 备注页 / 页眉页脚**；**母版默认不动**，要改必须显式 `-Scope master`（一改波及全稿）。默认**忽略大小写**（`-Case` 区分）、`-Regex` 支持 `$1`；**每处写入前用 `Characters()` 回读校验**，不符进 `skipped` 绝不盲写；返回逐处 `before→after`+`context`，并自动存 `prereplace` 快照，`restore -Since prereplace` 一键盘回滚。`-Replace` 省略 = 删除匹配 |
| `selection` | `-Doc` | 用户当前所在页与选中的形状名（需窗口开着） |
| `slide` | `-Action add [-Preset <档位>] [-Title ...] [-Items <json>] [-Fit contain\|cover] [-L -T -W -H] [-At N]`；`-Action reuse -From <源页> [-At N] -Items <json>`；`-Action dup\|move\|delete -Index N [-At\|-To M]` | **预设版式建页**（几何随文稿尺寸自适应；预设文本框已命名 title/subtitle/number/body/left/right，后续 `-Shape` 直达）。**v1.31 新增 8 种成品版式**（`cards`/`stats`/`timeline`/`process`/`compare`/`summary`/`gallery`/`split`，数据走 `-Items <json>`，中文走 JSON 文件；标题可放 `-Title` 或 JSON 里的 `title`）：统一带标题、色杠、页脚与**普通文本框页码**（不用 WPS 页码占位符——那玩意儿每页显示 "1"），返回 `{preset,shapes[],overflowWarnings[],fontSizeDrops[]}`，**`overflowWarnings` 非空就改数据或换档位**。**v1.32 再补**：`canvas`（自由版面，给坐标 + `edges` 用 `AddConnector` 真连到形状边）、`grid`（结构化版面，按 `rows`/`span` 排，**不用给坐标**）、`-Action reuse`（复制页后按形状名换字换图，页码自动改成「新页号 / 总页数」）。**每档 `-Items` 字段契约、示例 JSON、item 类型与限制 → [reference/ppt-presets.md](ppt-presets.md)**；旧的 `title\|section\|bullets\|two\|end` 仍可用。**不带 `-Preset` = 空白页**（`ppLayoutBlank`，旧常量版式 12）：要"整页自由摆"就一条命令开页，别手搓 textbox×6；要"半页图半页字"也别手搓，用 `-Preset split`/`gallery`。**`-At N` 的 N 就是新页页码**（`-At 3` = 插到第 3 位，即原第 2 页之后；不写则追加到末尾）。⚠️ 插页/挪页**不会**自动重排稿里手摆的页码文本框——后移的页要自己 `text -Items` 批量 +1（`-Preset`/`-Action dup` 建的新页只写"它自己"的页码，其余页不动） |
| `split` | `-Doc -Chunks "1-20,21-45,46-80" -Out <目录> [-Prefix 名字] [-DryRun]` | **拆分册**：每个区间存成一个独立文稿（`<前缀>-part01.pptx`…），**源稿不动**。区间必须从 1 起连续覆盖全稿——**有空隙直接报错**（静默丢页比报错更贵）。新稿的页尺寸先按源稿设好再粘贴，否则整册被缩放 |
| `merge` | `-Doc <目标稿> -Sources "a.pptx,b.pptx"` 或 `-Items <json: {"sources":[…]}>` `[-After N] [-DryRun]` | **合并多稿**：把来源稿的页依次插到目标稿 `-After N` 之后（默认追加到末尾），插完关掉来源稿。**每页保留它原来的版式**；要全篇统一外观再跑 `theme -Apply`，交付前跑 `check`。返回 `from/to` 页码范围，撤销就删这段再保存 |
| `text` | 单条：`-Slide N [-Shape 名\|-ShapeIdx n] (-Text \| -TextFile) [-Expect 原文开头]`；**批量：`-Items <json>`** | 改形状文字；**v1.42 起只换文字、不动格式**——原有字体/字号/加粗/字色全部保留（旧版会被 WPS 重置成宋体，还要补一条 `format`）；`expect` 锚校验不符则**整批一条不改**（`ANCHOR_MISSING`）；默认解析到标题占位符，否则第一个有字形状——**强烈建议显式 -Shape**；每条返回 before/textAfter，**立刻比对** |
| `textbox` | `-Slide N (-Text\|-TextFile) [-Name 名] [-L -T -W -H pt]` + 格式项 | 加文本框（`-Name` 命名，后续定位用；中文字体/字号/对齐一起给）。**v1.39**：不给 `-Font` 继承该稿主题字体（不再落 WPS 宋体）；内边距默认 0，`-Margin <pt>` 改（`-1` = WPS 默认）；返回 `font/margins/fits/needHeight/boxHeight`，**`fits:false` 就加 `-H`、减 `-Size` 或缩文字** |
| `image` | `-Slide N -Path <图片> [-L -T] [-W/-H pt] [-Fit cover\|contain]` | 插图（缺省居中）；返回最终尺寸；**v1.42 `-Fit`**（配 `-W`/`-H`，至少给一个）：`cover`=先按目标框比例居中裁源图再插（满幅、不拉伸：1728×985 进 480×540 不再变形）、`contain`=等比缩到框内居中（返回缩放后的实际尺寸），结果多一个 `fit` 字段；传其它值报 `BAD_ARGS`。图占页宽 <20% 时提醒字母可能太小。**路径含中文也行**：内部先拷到 ASCII 临时目录再插（`AddPicture` 不认非 ASCII 路径） |
| `picture` | `-Action list [-Slides "1-5"]`；`-Action replace -New <图> [-Match "name:X"\|"size:56x57"\|"pos:0,0" \| -Ids "12,3"] [-Slides] [-DryRun] [-FitInside] [-KeepCrop]` | **全稿换 logo / 换效果图**：`list` 先看清有哪些图（页/形状/路径/几何/是否链接/是否在组合里），`replace` 按 `-Match` 或 `-Ids` 选中后**沿用原几何**换图（先插新图→还原位置尺寸→再删旧图），并**默认清掉旧裁剪**（新图通常不该继承旧图的裁切）。`-FitInside` 改成"等比缩进原框内"、`-KeepCrop` 保留旧裁剪。链接图走 `LinkFormat` 直接换源、几何不动。⚠️ **组合内的图只列不换**：子形状坐标是组合局部坐标，COM 拿不到 chOff/chExt，硬换会把 logo 丢到别处——这类会进 `skipped` 并说明原因 |
| `comment` | `-Action add -Slide N [-Shape 名] (-Text\|-TextFile) [-Author AI]`；**批量：`-Items <json>`**；`-Action list`；`-Action delete -Slide N (-Index n \| -All)` | **PPT 批注**（与 Word 侧对齐）：锚到形状时自动在正文前加 `@形状名：`。⚠️ WPS 会自己摆批注钉位置（传 100,100 读回 5,5），**所以锚点信息必须写在文字里**，判据就是 `list` 里能读到 `@形状名`。批量中途失败**整批回滚**（`rolled back N`） |
| `export` | `-Format pdf\|png\|jpg\|md [-Slides "1-5,8"] [-Out <路径或目录>] [-Width 1600] [-Quality 88]` | **交付导出**：`pdf` 走 `SaveCopyAs(...,32)`（真 PDF，且**不改打开中文稿的身份**）；`png/jpg` 走剪贴板→helper 写盘（**明文**，页范围生效）；`md` 直接出大纲（等于 `outline`）。⚠️ PDF 是否加密取决于部署环境；仅在实际返回 `encrypted:true` 或已确认透明加密环境时提示并按单位流程处理 |
| `table` | `-Slide N -Data <json: {"rows":[[...]]}> [-L -T -W -H] [-Size 14]` | 建表并填内容（首行默认加粗表头） |
| `shape` | `-Action add -Type rect\|roundrect\|ellipse [-L -T -W -H] [-Fill 颜色] [-Line 颜色] [-Text ...] [-Name 名]`；`-Action delete -Name <名>` | 画色块/圆角矩形/椭圆（可带字）；或按名删形状。**`-Name` 是 `connect` 的前提**。**只有这三种类型**：分隔线/装饰线用**高度 2–4 pt 的 `rect`**（`-Type line` 现在直接 `BAD_ARGS`，不再静默画成椭圆）；**`-Fill` 自 v1.40 起真生效**（旧版被 `Solid()` 重置成白），改完用同页 `read` 看 `fill` 验收 |
| `crop` | `-Slide -Shape <图片名> [-Path <图>] [-Focus top\|center\|bottom\|left\|right] [-Fit cover\|contain] [-L -T -W -H] [-Name]` | **满版套图/人像裁切**：`cover`=铺满裁溢出（默认），`contain`=完整显示居中；默认 `focus` = 水平居中 + **垂直保留上 1/5**（人像保头），裁掉 >60% 时返回 `cut` 点名。⚠️ **单位是点不是比例**（写 0.14 会被存下但渲染不裁）；**裁完不要再改 W/H**（会洗掉裁切）；返回 `box`/`boxActual`/`cropReadBack`，**必须 `render` 目检**。**v1.39 硬结论：像素级精确摆图别用 crop 插新图 —— 先 GDI+ 预裁到目标比例，再 `image -L -T -W -H`（`image` 的 `size` 与请求一致）**；`crop -Path` + `cover` 回读与请求差 >2 pt 时自动转 GDI+ 预裁换图（`mode:"precrop"`/`readjusted:true`/`drift*`=0/`cropReadBack*`=0，不会留双图），未触发时 `mode:"comcrop"`+warning，偏差 >2 pt 人工复核 |
| `smartart` | `-Action list [-Match <关键字>]`；`-Action add -Slide N -Preset <版式> -Items <json> [-L -T -W -H]` | 原生 SmartArt：`-Preset` 认 process/cycle/hierarchy/org/pyramid/venn/list/matrix/funnel/target/gear/timeline/arrow 等英文关键字、中文关键字或版式全名（134 种，中文名）；`-Items` 每项 `{text,children}`。⚠️ **本机 WPS 12.1 能建图形但节点文字写不进**（`SmartArt.AllNodes` E_FAIL）⇒ 返回 `nodes:0` + `note`；要可控框图用 `shape` + `connect` |
| `connect` | `-Slide N -FromShape <名> -ToShape <名> [-Kind straight\|elbow\|curve] [-Arrow none\|end\|both] [-Label <文字>] [-FromSide/-ToSide top\|left\|bottom\|right]` | **形状之间拉连接线**（v1.29，框图用）：边自动选（左右相邻→右接左，上下相邻→下接上），`BeginConnected/EndConnected` 回读判真连；返回 `connected.begin/end` 与 `warning`（未真连时线不跟随框移动）。⚠️ **`-From/-To` 是页码范围**，连线两端只能用 `-FromShape/-ToShape`；`-Arrow both` 的起始箭头在 WPS 未必生效 |
| `bg` | `-Slide N\|-All [-Color #RRGGBB] [-Gradient [-Color]] [-Texture paper\|grid\|dot\|gradient] [-Image <图>] [-Reset]` | **页面背景/纹理**：纹理=生成一张 1600×900 PNG 再 `Background.Fill.UserPicture`（不碰 COM 纹理填充，WPS 上真生效）；`-Gradient` 写入不报错但 `Fill.Type` 回读仍 1 ⇒ **不可信，优先 `-Texture gradient`**；`-Reset` 交还母版 |
| `anim` | `-Slide N\|-All [-Transition none\|fade\|push\|wipe\|split] [-Effect fade\|fly-in\|wipe\|zoom\|appear] [-OnClick] [-Duration 0.6]` | **切换与入场动画**：返回 `transition.matches`（写入=回读）、`MainSequence` 前后条数、`unsupported`。⚠️ **只能证明写进去了，不能证明放映真播**——要交付就 F5 人看一眼；`unsupported:true` 别当成生效 |
| `format` | `-Slide N -Shape <名> `+ 格式项 | 改文字格式（字体/字号/加粗/斜体/颜色/对齐/填充），返回回读值 |
| `font` | `-Doc [-Font 宋体] [-From N] [-To M]` | **全稿统一字体**：逐页扫所有文字（**含组合内部与表格单元格**），只写 `Font.Name`+`NameFarEast`，**不动字号/颜色/加粗/版式**；返回 `shapes`/`groups`/`tables`/`failed` 与样例。**v1.43**：也不再改文本框几何（长度/高度保持不变；旧版 WPS 会把框收缩到文字高度，330pt 的正文框会变成 85.6pt）。⚠️ 中文文本请给**中文字体**（`宋体`/`微软雅黑`）；给 `Arial` 这类西文字体时中文会被 WPS 回落成宋体，回读与目检都对不上。⚠️ 换字体常使**字身变宽而多折行**，跑完必须 `render -Overview` 复核，个别挤爆的框用 `format -Size` 收一档 |
| `notes` | `-Slide N (-Text\|-TextFile\|-Clear)`；**不带载荷 = 只读** | 读写演讲者备注。**v1.39**：返回 `notes{mode:placeholder\|textbox\|none,text,cleared,existed}`（`none`=这页本来没备注，不报错）；空白版式先探 NotesPage 占位符、没有就建 `woc-notes` 文本框兜底（幂等复用，占位符写失败也自动降级）；真失败码 `NOTES_UNAVAILABLE` |
| `view` | `-Slide N` | 把 WPS 窗口切到那一页（唯一"跟随"手段，不动内容） |
| `render` | `-Doc [-From 1] [-To 4] -Out <目录> [-Width 1100]`；**总览：`-Overview`（每次 ≤24 页，6 页拼一张并带页码）** | 逐页 EMF→PNG（**每次最多 4 页**）；写盘者是 helper，**明文可看**；`-Overview` 是"交付前过一遍全稿"的经济方式。**v1.32：render / export png\|jpg 前后会保存/恢复你的剪贴板**（`Slide.Copy` 用完不吞你复制的内容，恢复内容不进 Win+V 历史）。**v1.39**：默认 **2× 超采样**（EMF 先 2× 栅格化再降回原宽，**输出尺寸不变**），`-NoSupersample` = v1.38 逐字节同路径；返回 `supersampled{enabled,factor,rasterWidth,outputWidth}`/`width`/`smallestFont`，本页最小字号 <15 pt 给 `artifactHint`——**只有小字发虚 = 渲染伪影，别改字色/字效** |
| `theme` | `-Set <json 文件>` / `-Apply` / `-Reset` / `-Detect [-DetectPages n]` / 不带选项=查看 | **整稿风格打底**：primary/accent/title/text/muted 五色 + font/titleFont + footer（页脚文字）+ pageNumber + skipFooterOnCover；**v1.31 新增可选 token**：`accent2`（次强调色）、`surface`（卡片底色基色，默认 `#F2F5F9`）、`cardFill`（卡片底色，缺省跟随 `surface`）、`cardRadius`（卡片圆角 pt，默认 12）、`sectionStyle`（章节页样式 `solid\|side\|band\|number`，缺省 `side`）；旧主题文件缺字段自动取默认值。`-Set` 存到该文稿主题文件（%LOCALAPPDATA%\wps-office-cooperate\ppt-themes），之后所有预设页自动跟随；`-Apply` 把已有页的字体/配色刷一遍并补页脚页码（**落在深色色块上的文字自动改白**）。**v1.39 `-Detect`**：按画面面积加权采本稿**真实配色**（默认前 20 页，`-DetectPages` 可调），返回 `observed{primary,accent,surface,textColor,*Share}`+`fonts`+`samples[≤8]`；拿到后写成主题 JSON 再 `-Set … -Apply` 让新页与老页一致。普通 `theme`/`-Set`/`-Apply` 明写 `observedAvailable:false`+hint——**别拿默认模板色（#1F4E79/#C99700）当本稿配色**。**v1.40**：`-Apply` 给已有页刷配色/字体时会**保留页面上已有的手摆页码**（底部纯数字文本框），只给缺页码的页补，返回 `applied.pageNumbersKept`（保留页数）——手排过页码的稿放心 `-Apply`，不会叠出两层页码 |
| `master` | `-Action list`；`-Action footer [-Text 页脚] [-PageNum] [-Date] [-SkipCover] [-Slides] [-Clear]`；`-Action layout -Layout 1..11 [-Slides] [-DryRun]`；`-Action rebase -Path <模板稿> -Out <新稿> [-Layout n] [-KeepTemplatePages] [-Slides]` | **版式 / 页脚 / 套外来模板**。`list` 给出设计、版式清单与每页现状；`footer` 批量页脚+页码+日期（封面可跳过，`-Clear` 全清）；`layout` 批量换版式；`rebase` **以外来模板为底，把本稿的页搬进去**，内容页继承模板的母版与版式，模板自带的示例页默认删掉。⚠️ 换版式**只能用 `-Layout 1..11` 旧常量**（`Slide.CustomLayout = 对象` 在 WPS 里静默无效，`ApplyTemplate` 返回成功但什么都不做）；换完必须 `render` 看有没有丢占位符内容 |
| `chart` | `-Action add -Slide N -Data <json> [-Type column\|barh\|line\|pie\|area\|doughnut\|scatter\|radar] [-Title] [-XTitle] [-YTitle] [-Legend] [-LegendPos bottom\|top\|left\|right\|corner] [-Trendline] [-DataLabels] [-L -T -W -H]`；`-Action list` | **原生可编辑图表**（不是图，是图表对象）：数据经图表**内嵌工作簿**写入，所以读者能就地改数、换类型、重设样式；`-Trendline`（`equationShown` 看方程/R²）、`-DataLabels`、`-LegendPos` 可用。⚠️ **必须有窗口**（`open -Show` 之后再画）、只收**字面值**、最多 3 系列、**`-Type radar` 是"名义支持"**（回读 -415 但渲染成柱形）——**5 条 WPS 硬约束与建图配方见下方「原生图表」一节，别在这里试第三种写法** |
| `audit` | `-Doc [-From/-To] [-MinFont 12]` | **机械体检**：文字溢出文本框、字号过小、形状越出页面、形状重叠（装饰色块除外）、图片 <20% 页宽、空页、无标题页。返回到 页/形状/类型/细节。⚠️ **人工制作的老稿误报率高**：整幅背景色块会报"重叠/越界"，标题用普通矩形会报"无标题页"，页面 logo 会报"图过小"——这些是设计意图，**结论以 `render` 目检为准**，audit 只当线索清单 |
| `check` | `-Doc [-Profile report\|review\|bid\|internal] [-Rules all\|overflow,outframe,…] [-MinSeverity info\|minor\|major\|blocker] [-Strict] [-IgnoreDecor] [-Config 规则.json] [-Out 报告.md\|.json] [-ExitCode]` | **交付前门禁**（audit 的判据版，**只读零风险**）：每条发现带 rule + 严重度（blocker/major/minor/info）+ fix 建议，返回 `summary`/{`issues`}/{`suppressed`}/`fonts`/`verdict`。规则库：`overflow` 文字撑破框、`outframe` 出页面、`placeholder` 残留"单击此处添加"、`fontsize` 标题<28/正文<14/脚注<10（按 profile 变）、`pagenum` 非封面缺页码/封面有页码、`title` 标题字号不一致、`contrast` 对比度<4.5:1、`density` 单页>300 字或>40 形状、`image-small` 图<20% 页宽、`empty` 空页。`-Config` 可覆盖阈值 + 按 `slide`/`shape`/`rule` 白名单抑制（抑制项**单列**在 `suppressed`，不消失）；`-ExitCode` 有 blocker 时返回码 3（给 CI/脚本用）；`-Out` 出 markdown 或 json 报告。**v1.39**：新规则 `decor-outframe`（无文字/非图片/有填充/面积 >15% 的出界形状降 `info`，默认生效）——**12 条封面装饰圆 blocker → 0**，不用改稿；`-Strict` 回到 v1.38（装饰出血也算 blocker）、`-IgnoreDecor` 显式开，返回新增 `strict`/`ignoreDecor`。**v1.40**：手摆文本框页码（1–3 位纯数字、页面下缘 ≥75% 高度）不再被判 `fontsize`/`pagenum`（同一稿 major 15→1），不必再 suppress `pagenum` |
| `outline` | `-Doc [-Out 大纲.md\|.json]` | **导出大纲**：每页标题 + 要点 + 备注（按上→下、左→右的阅读序）。给"AI 写讲稿"这条链路供料：命令只负责抽取，写讲稿交给模型，`notes` 写回。⚠️ **`-Profile` 必须用 ASCII 别名** `report/review/bid/internal`（枚举值不是中文；中文**内容**走命令行没问题，见文首「参数写法」） |
| `align` | `-Slide N -Mode left\|right\|top\|bottom\|center-h\|same-width\|same-height\|distribute-h\|distribute-v [-Shapes "a,b,c"]` | 对齐/等距分布/统一尺寸（`-Shapes` 省略=该页全部形状）；返回每个形状的最终几何 |
| `zorder` | `-Slide N (-Name 名 \| -ShapeIdx n) [-Where front\|back]` | 置顶/置底（图片压字时用） |
| `restore` | `-Doc [-Since 快照\|tag] [-Shapes "3!备注,4!title"]` | **文本级回滚**：只把**文字**退回快照状态——版式、几何、字号、快照后新增的形状/页**都不还原**（也别指望用它撤销插页/改字体）。`-Since prereplace` = 退回上一次 `replace` 之前（含组合/表格/备注/页脚）。改坏了先回滚再想别的；**插删/重排页面、重名形状或无法唯一匹配时暂停自动恢复、报告冲突、零写入** |
| `snapshot` | `-Doc [-Tag 名]` | 存文本级快照（每页形状名+文字，默认存 %LOCALAPPDATA%\wps-office-cooperate\ppt-snapshots） |
| `diff` | `-Doc [-Since 快照\|tag]` | 与快照比：哪页哪个形状的文字变了（before→after）、页增删。**v1.39**：前插/删页不再把后面每页都报成改动——用页键（标题文本，否则第一个非空文本）在 −5..+5 找位移，**先看 `summary.indexShift`，为 0 才按页号直读**；位移≠0 时 `changed[].slide` 是当前页号、另给 `slideBefore`（快照页号），`suspectShift:true` 时别信明细。**这里只说明 diff 展示口径：`indexShift=0` 不能证明页序未变，`restore` 仍须按冲突规则暂停/核对，不得据此强行写回** |
| `save` | `-Doc [-As <路径>]` | 保存 / 另存（`.pdf` = 导出 PDF） |
| `close` | `-Doc <路径> [-Save \| -Discard]` | 关闭；未保存关闭只用明确 `-Save` 或 `-Discard`；未给且存在未保存改动时保留窗口并说明待决定项；无未保存改动可普通关闭；最后一份时退出实例，回报 wpp 进程数 |
| `finish` | `-Doc <路径> [-Note "做了什么"] [-Toast] [-Sound] [-Quiet]` | 完成信号；保持文稿打开，只清接管提示/协作意图，不保存、不关闭、不触碰文稿内容；目标已关闭则报告并跳过，不回退到活动稿 |
| `hint` | `-Doc <路径> [-Text "正在做什么"] [-SlideMark\|-NoSlideMark] [-Toast] [-Sound] [-Quiet] [-Clear] [-Tray]` | **接管提示**：气泡/托盘图标 + 窗口标题标记+ **按需的页面标记（v1.27 引入、v1.28 改为 opt-in）**。**默认零改动**，响应 `inAppHint` 说明"要界面可见加 `-SlideMark`"；`-SlideMark` 逐页贴「〔AI接管中〕」并返回 `slideMarkCount` + `slideMarkWarning`；`-NoSlideMark`/`-Clear` 移除；`save`/`export` 落盘前自动剥离；**用户 Ctrl+S 造成的污染由下一条命令自动修复**（`badgeRepaired:true`，只读文件给 `badgeDirty`）。COM 标题仍不可写 → `captionSupported:false`。**v1.35 租约**：静默超过 `WOC_HINT_LEASE_MS`（默认 120 s）后标题前缀与页面药丸由常驻 helper 自动撤掉（只清显示、不清意图），下一条命令自动补回；`serve stop`/租约过期同样会清，且**过期后 helper 进程退出（v1.36）** |

所有命令都可用 `-TimeoutSec <秒>`（默认 180）；超时返回 `TIMEOUT`，多半是 WPS 弹了对话框。


## 原 PPT JSON 速查卡 / 套版图 / 成品版式 / 图文 / textbox / notes / theme

### PPT JSON 速查卡（先看这里，别去读源码）

**铁律：要用 `batch` / `text -Items` / `format` / `slide -Items` 时，先打开 [reference/ppt-json.md](ppt-json.md) 照抄；不要去 grep helper 的 C# 源码找参数。** v1.40 审计：不信文档去读源码找参数，单次烧 **0–14 步（中位 9）**，是最大的空转源；速查卡里每个片段都是完整可存盘执行的 JSON，并给了返回值和判成功标准。

最小示例（一次进程启动摆一张图 + 一条图注）：

```json
{"ops":[
  {"cmd":"image","doc":"D:\\稿.pptx","slide":3,"path":"D:\\图.jpg","l":0,"t":0,"w":480,"h":540},
  {"cmd":"textbox","doc":"D:\\稿.pptx","slide":3,"text":"图注","l":504,"t":404,"w":420,"h":96,"size":14}
]}
```
```powershell
woc.ps1 ppt batch -Ops ops.json -StopOnError
```

全部片段（`image` / `textbox` / `shape -Action add` / `text -Items` / `format` / `slide -Preset split|gallery` / `slide -Action dup` / `save` / `close`）、5 条常见组合、「一次 `read` 验收」见 [reference/ppt-json.md](ppt-json.md)。`batch` 的外层是 `{"ops":[...]}`，**每个 op 就是一条完整 helper 请求**（自己带 `cmd` 与 `doc`），路径写绝对（wrapper 只对 `doc` 做相对路径解析）；`batch` 能跑任意普通命令（`open`/`read`/`check`/`render`/`snapshot`…），**`serve` 与嵌套 `batch` 除外**。

> **v1.41 三条必记**：① `textbox` / `text -Items` / `shape -Text` 里的 `\n` 是**真段落**（`slide -Preset split` 的 `text` 例外，仍会压成空格，多行用 `points` 数组）；各命令返回的 `textAfter` 只是**单行摘要**，证明多行看 `read` 的 `text`。② `text -Items` **全有或全无**，错误会点名 `item N of M (slide K)`。③ `read` 可看 `fill` / `font` / `fontFarEast` 验配色字体；`-Bold $true` 会 `BAD_ARGS`（只写 `-Bold` 或走 JSON `"bold":true`）。

**环境硬规矩（都是实测踩出来的，别试）**：

- **app 名只有 `ppt`**：`woc.ps1 ppt …`；没有 `powerpoint` 这个 app 名。
- **不要**用 python/zipfile/openpyxl 直读 WPS 保存过的文件来验证：在已确认的透明加密环境中，被 WPS 保存过的 `.pptx` 落盘可能是密文——这是环境行为，不是文件损坏；未确认环境时不要推断加密。读内容用 `read`（COM）、`theme -Detect`、`render`；需要交给别人或离线读取时，按 [encryption.md](encryption.md) 与单位批准流程处理。**不要**花步数读文件头判断加不加密。
- **验配色/字体 = 一次 `read`**（v1.40 起每个 shape 多 `fill`/`font`/`size`，v1.41 起字体扩成 `font`/`fontFarEast`/`fontLatin` 三件套、`format` 的 `readBack` 带 `h`，见下方 `read` 行）；要看整稿配色用 `theme -Detect`（面积加权采真实画面色）。**不要**自己解包 XML 或扫像素算颜色。
- **`shape` 没有 `-Type line`**：分隔线 = `-Type rect` + `-H 2–4`（写 `line` 现在直接 `BAD_ARGS`）。
- **`-Fill` 自 v1.40 起真生效**（v1.1–v1.39 在 WPS 上被 `Solid()` 重置成白）：`shape -Action add -Type rect … -Fill "#EDA103"` 之后，同页 `read` 该形状应显示 `"fill":"#EDA103"`。

**验收收敛（v1.40 审计：自证 8–18 步是第二大空转）**：

- **`check`（`summary.blocker:0`）是主判据**；要门禁就 `check -MinSeverity blocker -ExitCode`。
- **`render` 至少 1 次、至多 1 轮**：要目检就一次 `-Overview`（6 页拼一张）或只渲 ≤4 页；**别逐页来回渲、别反复放大取证**（小字亮边先看 `smallestFont`/`artifactHint`）。
- `diff -Since <快照>` 只在需要证明改动范围时用。
- **「关掉重开再渲染比对像素」只在怀疑没落盘时做**（正常交付不需要）。

### 套版图 / 框图 / 背景（v1.29，实测可跑）

```powershell
# 满版人像（保头）+ 右侧半页图（保下沿）+ 图表完整显示
ppt crop -Doc deck.pptx -Slide 1 -Path portrait.jpg -L 0 -T 0 -W 960 -H 540 -Focus top
ppt crop -Doc deck.pptx -Slide 2 -Shape "图片 3" -L 480 -T 0 -W 480 -H 540 -Focus bottom
ppt crop -Doc deck.pptx -Slide 2 -Path chart.png -L 40 -T 360 -W 480 -H 150 -Fit contain

# 框图：先 shape -Name 摆框，再 connect 拉线（边自动选，也可 -FromSide/-ToSide 强制）
ppt shape -Doc deck.pptx -Slide 3 -Type roundrect -L 80 -T 80 -W 200 -H 90 -Text 数据层 -Name BoxA -Fill #1F4E79
ppt shape -Doc deck.pptx -Slide 3 -Type roundrect -L 620 -T 320 -W 200 -H 90 -Text 应用层 -Name BoxB
ppt connect -Doc deck.pptx -Slide 3 -FromShape BoxA -ToShape BoxB -Kind elbow -Arrow end -Label 接口

# 背景/纹理（-All 整稿；不给 -Slide 也默认整稿，与其它命令不同）
ppt bg -Doc deck.pptx -All -Texture paper
ppt bg -Doc deck.pptx -Slide 1 -Texture grid -Color #F2F6FB
ppt bg -Doc deck.pptx -All -Reset
```

**纪律**：三类改动都要 `snapshot` 打底（PPT 无撤销栈）；每步之后 `render` 抽页目检；`crop` 的 `cut` 字段点名"裁掉超过 60% 的图"必须看，必要时改 `-Focus` 或 `-Fit contain`。

#### 精确摆放图片的硬结论（v1.39）

**要像素级精确摆放图片，别用 `crop` 插新图**——先用 GDI+ 把源图预裁到目标比例，再 `image -L -T -W -H`（`image` 返回的 `size` 与请求一致，是精确通道）。`crop` 仍是"改**已有图片**取景"的正确通道，但 WPS 每次写 `Crop*` 都会**重排 frame**，实测 `-Path` 1728×985 源图进 `-W 580 -H 540 -Fit cover` 回读 `boxActual.w=676.6`（右侧压出页面 96.6 pt，driftPct≈17%）——不是旧文档说的"a few points"。

- v1.39 起 `crop -Path <图> -Fit cover` 在回读几何与请求差 **> 2 pt** 时**自动降级为 GDI+ 预裁换图**：返回 `mode:"precrop"`、`readjusted:true`、`driftX/driftY/driftPct` 归 0、`cropReadBack*` 全 0，且先删旧图再插新图（不会留下双图；删旧图失败才报 `COM_ERROR`）。
- 未触发（偏差 ≤2 pt）时 `mode:"comcrop"`，可能带 `warning`（WPS 把裁切读回 0 / frame 偏移 N%）。**回读偏差 >2 pt 一律人工复核**，交付前 `render` 目检。
- 已有图片换取景仍用 `crop -Shape <图片名>`；`-Focus`/`-Fit` 语义不变（`cover` 铺满裁溢出、`contain` 完整显示居中、默认 focus 保头）。

### 成品版式建页 / 自由版面 / 结构化版面 / 复用页（v1.31–v1.32）

八档成品版式 `cards` / `stats` / `timeline` / `process` / `compare` / `summary` / `gallery` / `split`（v1.31，数据走 `-Items <json>`）；v1.32 再补 `canvas`（自由版面，给坐标 + `edges` 用 `AddConnector` 真连到形状边）/ `grid`（结构化版面，按 `rows`/`span` 排，不用给坐标）/ `slide -Action reuse`（复制页后按形状名换字换图），以及形状绘制图表（`scatter` 含 OLS 拟合线+方程+R²、`curve`、`pie`、`doughnut`）。

**每档的 `-Items` 字段契约、逐档示例 JSON、返回值与已知限制 → [reference/ppt-presets.md](ppt-presets.md)**（v1.34 从主文档下沉）。速记三条：中文只放 JSON 文件里（别塞命令行）；`overflowWarnings` 非空就别交（删字或换档）；图片裁切走 GDI+ 预裁，**别碰 `PictureFormat.Crop*`**（WPS 按点解释、改宽高会把裁切换掉）。

### 加一页"图+文" / 一轮改动合成一次进程启动（v1.39）

实测里最贵的一段活是"加一页照片页"：手搓空白页 + 6 条独立命令（每条一次进程启动 ~2.8 s）。最短路径是**预设版式一条命令**，或**`batch` 一次进程启动跑完整批**：

```powershell
# A) 要"半页图 + 半页字"：直接上预设版式（标题/正文/图片/左右一次摆好）
ppt slide -Doc 稿.pptx -Action add -Preset split -At 1 -Items 图片页.json
# B) 要完全自由的整页：不带 -Preset 就是空白页（ppLayoutBlank / 版式 12），再用 batch 一次摆完
woc.ps1 ppt batch -Ops ops.json -StopOnError
```

```json
{"title":"水文站网布设","text":["1956 年设站，集水面积 1520 km²","实测最大流量 2248 m³/s（2020 年）"],"image":"D:\\照片\\站房.jpg","side":"right"}
```
```json
{"ops":[
  {"cmd":"slide","action":"add","at":1,"doc":"D:\\稿.pptx"},
  {"cmd":"image","slide":1,"path":"D:\\照片\\站房.jpg","l":480,"t":0,"w":480,"h":540,"doc":"D:\\稿.pptx"},
  {"cmd":"textbox","slide":1,"text":"水文站网布设","l":48,"t":48,"w":420,"h":64,"size":32,"bold":true,"doc":"D:\\稿.pptx"},
  {"cmd":"textbox","slide":1,"text":"1956 年设站，集水面积 1520 km²","l":48,"t":140,"w":420,"h":120,"size":16,"doc":"D:\\稿.pptx"}
]}
```

- `batch` 三端通用（v1.19）：ops 文件 = `{"ops":[{…helper 请求…}]}`，每条 op 就是一条命令的请求体（`cmd` + 与 JSON 请求同名的参数键，`doc` 用绝对路径）。**技能内写批次必须加 `-StopOnError`**：首个失败后保留已成功项、其余 `skipped`，顶层 `ok:false`、退出码 2，新增 `skippedCount`；逐项检查 `ops[].ok`/`failedCount` 并回读。通用 `batch` 不保证整批回滚；不要把 `save`/`close`/`quit` 放进编辑批次；写入失败/超时/断连后停止后续写入，结果未知（含 `outcome:"unknown"`）先回读/`diff`，禁止盲目重发。
- 实测 5 条命令 1982 ms → 891 ms（每条 op 35–204 ms）；一次工具调用能摆完的页面别拆成 6 次。
- 摆完 `render` 那一页目检；**精确几何用 `image -L -T -W -H`，`crop` 是"改取景"通道**（见上）。

### `textbox`：默认字体 / 内边距 / 溢出预判（v1.39）

```powershell
ppt textbox -Doc 稿.pptx -Slide 1 -Text "1956 年设站，集水面积 1520 km²" -L 48 -T 140 -W 420 -H 120 -Size 16
ppt textbox -Doc 稿.pptx -Slide 1 -Text "注：数据来源《江西省水文年鉴》" -Size 10 -L 48 -T 470 -W 500 -H 24 -Margin 2
```
```json
{"added":"文本框 7","slide":1,
 "font":{"name":"微软雅黑","nameFarEast":"微软雅黑","size":16,"inherited":true},
 "margins":{"l":0,"t":0,"r":0,"b":0},
 "fits":false,"needHeight":186.4,"boxHeight":120,
 "note":"text needs about 186.4pt in a 120pt box - enlarge -H, drop -Size or shorten the text"}
```

- **不给 `-Font` = 继承该稿 DeckTheme 字体**（同时写 `Font.Name` 与 `NameFarEast`，中英文都跟主题走），不再落 WPS 默认宋体；`font.inherited:true` 表示来自主题、`false` 表示你显式给了 `-Font`。实测默认主题字体是微软雅黑。
- **内边距默认归零**（v1.38 及以前留 WPS 默认约 7.2 pt，与 `slide -Preset` 生成的文字左对齐不齐）；要留白用 `-Margin <pt>` 四边同时设；`-Margin -1`（或 JSON `"margin":-1`）= 保留 WPS 默认约 7.2 pt，不传 = 归零。
- **`fits` 是文字容量估算**：按字号与框宽算 `needHeight`，与 `boxHeight` 比（留 2% 余量）。`fits:false` 时 `note` 直接给行动建议：加 `-H`、减 `-Size` 或缩短文字。**`fits:true` 也不代表版式好看**（估算不是排版），关键页仍要 `render` 目检。
- 写文字时 helper 不设 `TextFrame.AutoSize`（设了会把框压成约 29 pt 高），写完回填几何——这条别在外面重复做。

### `notes`：读写备注，空白版式也能写（v1.39）

```powershell
ppt notes -Doc 稿.pptx -Slide 3                          # 只读：这页有没有备注、内容是什么
ppt notes -Doc 稿.pptx -Slide 3 -TextFile 备注.txt        # 写（长文本/中文走文件）
ppt notes -Doc 稿.pptx -Slide 3 -Clear                    # 清
```
```json
{"slide":3,"notes":{"mode":"textbox","text":"1956 年设站，集水面积 1520 km²…","cleared":false,"existed":true},
 "note":"notes stored in the textbox; save the deck with save to keep them"}
```

- **不带 `-Text/-TextFile/-Clear` = 只读**，返回 `notes{mode,text,cleared,existed}`：`mode:"placeholder"` 写在该页 NotesPage 的正文占位符里；`"textbox"` 写在兜底文本框 `woc-notes` 里；`"none"` = 这页本来就没有备注（**不报错**，`existed:false`）。
- **空白版式不再必失败**：v1.38 及以前直接写 `NotesPage.Shapes.Placeholders(2)`，没有备注占位符的页（`slide -Action add` 不带 `-Preset` 新建的页、部分外来模板页）必报 `0x800A0009 值不在预期的范围内`。现在先探测 NotesPage 的 body 占位符，找不到就建名为 `woc-notes` 的文本框兜底（**幂等复用**，第二次写不会叠新框）；写占位符失败也会自动降级重试一次。
- `-Clear` 在"本来就没有备注"的页返回 `ok:true` + `notes.mode:"none"` + `cleared:false`（不是错误）。
- 真失败码是 `NOTES_UNAVAILABLE`（message 会说明已尝试占位符与 `woc-notes` 两条路及实际原因）；看到裸 `COM_ERROR` 说明不是这条链路。
- 备注是讲稿：`outline` 会把它一起导出，写完再 `outline` 可核对；它不上页面，不影响 `check` 的版面规则。

### `theme -Detect`：采本稿真实配色（v1.39）

```powershell
ppt theme -Doc 稿.pptx -Detect                    # 采样前 20 页
ppt theme -Doc 稿.pptx -Detect -DetectPages 6     # 只采前 6 页（长稿更快）
```
```json
{"detected":true,"observedAvailable":true,
 "observed":{"primary":"#053B58","accent":"#EDA103","surface":"#FFFFFF","textColor":"#1A1A1A",
             "primaryShare":0.412,"accentShare":0.073,"surfaceShare":0.386},
 "fonts":{"title":"微软雅黑","body":"微软雅黑"},
 "samples":[{"hex":"#053B58","count":11,"share":0.41,"role":"primary"},{"hex":"#EDA103","count":4,"share":0.07,"role":"accent"}],
 "slidesScanned":20,"shapesScanned":86,"fillsSampled":41}
```

- **为什么需要**：不带选项的 `theme` 读的是**主题文件/默认模板**，不是这稿画面上真正的颜色。默认模板是水利深蓝 `#1F4E79` + 金 `#C99700`，拿它做新页会与老页撞色（实测稿实际是 `#053B58` + `#EDA103`，从渲染 PNG 采样 3 次才拿到）。
- 采样口径：扫 `-DetectPages` 页（默认 20）里**可见且有填充**的形状，按**面积加权**；很浅的填充（相对亮度 ≥0.85）归 `surface`，最重的深色为 `primary`，饱和度最高且与 primary 可区分的为 `accent`；文字色按字数加权。缺某个角色时 `fallbackKeys` 点名，`samples` 最多 8 条。
- **拿到 `observed` 之后的标准动作**：把 `{primary,accent,surface,textColor,font,titleFont,…}` 写成主题 JSON → `theme -Set 主题.json -Apply`（刷已有页的字体/配色并补页脚页码）⇒ 新页与老页才是一套色。
- 普通 `theme` / `theme -Set` / `theme -Apply` 现在都明写 `observedAvailable:false` + `observedHint`（"这是主题文件/默认模板，不是本稿实际画面，要采色请 `theme -Detect`"）——看到这两个键就别拿返回色值当本稿配色。


## 原 text -Items / replace / chart / master / split / merge / picture / comment / export

### `text -Items` 批量格式

```json
{"items":[
  {"slide":4,"shape":"title","expect":"谢谢","text":"谢谢聆听"},
  {"slide":3,"shape":"备注","text":"集水面积 1520 平方公里"}
]}
```

- `shape` 用 `read` 里看到的名称（预设页的形状已命名）；不填则解析到标题占位符，否则第一个有字形状。
- `expect` 可选但强烈建议：该形状当前文字必须**以它开头**，不符即整批拒绝。
- 中途 COM 出错会按序回滚已改项（"rolled back N item(s)"）。

### `replace` 用法与边界（**批量改字必读**）

```powershell
# 一条规则
ppt replace -Doc 稿.pptx -Find "2024" -Replace "2025" -DryRun      # 先只看清单
ppt replace -Doc 稿.pptx -Find "2024" -Replace "2025"
# 多条规则一次跑（批内按顺序，后一条看到前一条的结果）
ppt replace -Doc 稿.pptx -Items 规则.json
```
```json
{"items":[
  {"find":"2024","replace":"2025","label":"年份"},
  {"find":"XX水利水电勘测设计院","replace":"中铁水利水电规划设计集团"},
  {"find":"(\\d{4})年(\\d{1,2})月","replace":"$1年$2月","regex":true,"label":"日期规范化"}
]}
```

- **返回什么**：`scanned`（扫了多少页/形状/组合/表格单元格/备注/页脚/文字槽）、`changed`、`shapesTouched`、`hits[]`（`slide/where/shape/path/start/before/after/context`）、`skipped[]`（带 `reason`：`cross-paragraph` / `unverified-span`）、`preSnapshot`。
- **`-DryRun` 先跑**：`changed` 就是"会改几处"，`applied:false`，**不落盘、不写快照**，`diff` 为空。给人看清单就是这个模式。
- **跨 run 命中能改**（"2024"被拆成两个格式不同的 run 也能替换），靠的是写入前 `Characters(start,len)` 回读比对；**跨段落命中一律跳过**（`cross-paragraph`），因为替换会把两段并成一段，宁可不改。
- **保格式**：替换后把 span 首字符的字体（字号/latin/中文字体/粗体/斜体/下划线/颜色）回填到新文字，且**只回填真正不同的项**。原因：WPS 在 span 覆盖整段 run 时会拿**后面**那个 run 的字体，实测 26pt 绿字会被写成 16pt 灰字——不回填就是肉眼可见的掉格式。
- **母版默认不动**：`-Scope` 默认 `slides,groups,tables,notes,footer`。改母版就 `-Scope master`（会扫 SlideMaster + 全部 CustomLayouts），**改完必须 `render -Overview`**，因为措辞会出现在每一页。
- **页脚只在已显示时改**：`HeadersFooters` 里隐藏的页脚会被跳过——为了改一个词而把页脚翻出来显示，等于偷偷改了版式。
- **幂等**：同一条命令跑第二次 `changed:0`；`changed:0` 且 `skipped` 为空时返回里会提示先查 `-Case`/`-Scope`/全角半角。
- **回滚**：`restore -Doc -Since prereplace` 把**整批**退回（含组合/表格/备注/页脚）。快照是"上一次 replace 之前"的那份，连跑两批只会留最后一批的。

### 原生图表（`chart`）

```powershell
ppt open -Doc 稿.pptx -Show            # 必须有窗口，否则 AddChart 报 NO_WINDOW；稿件须已存在，路径不存在返回 NOT_FOUND
ppt chart -Doc 稿.pptx -Slide 3 -Data 数据.json -Type column -Title "实测流量" -YTitle "m³/s" -XTitle "年份"
ppt chart -Doc 稿.pptx -Action list    # 已有图表清单（类型/系列/几何）
```
```json
{"categories":["2020","2021","2022"],
 "series":[{"name":"流量","values":[1200,1580,2248]},
           {"name":"设计值","values":[1100,1500,2100]}]}
```
- **为什么用图表而不是贴图**：数据留在稿子里，读者能改数、切类型、重设样式；`outline`/`check` 也照常工作。
- **WPS 的硬约束**（都实测过）：① 只在**有窗口**的稿里能建图表；② 只收**字面值**，公式不生效；③ `Series.Values` 写了不落盘，只有写内嵌工作簿才算数；④ `SetSourceData` 被拒，点数/系列数靠**增删工作表行**和删多余系列来对齐；⑤ `NewSeries` 不可用，超过种子（3）的系列会被告知未写入。
- 建完 **必须 `render` 那一页**：默认几何是"页宽 55%×页高 45% 居中"，字号偏小是常态，必要时 `-W/-H` 调大或 `format` 调字号。

### 套外来模板与批量页脚（`master`）

```powershell
ppt master -Doc 稿.pptx                                  # list：设计/版式清单 + 每页版式与页脚状态
ppt master -Doc 稿.pptx -Action footer -Text "中铁水利 · 2025" -PageNum -SkipCover
ppt master -Doc 稿.pptx -Action footer -Clear            # 全清（页码、页脚、日期）
ppt master -Doc 稿.pptx -Action layout -Layout 6 -Slides "2-9"   # 换版式（旧常量）
ppt master -Doc 外单位稿.pptx -Action rebase -Path 我们的模板.pptx -Out 套好模板.pptx -Layout 6
```
- **套模板的方向很重要**：把**内容页粘进模板稿**，内容才继承模板的母版；反过来往空白稿里粘只会把你的设计丢掉（实测）。`rebase` 走的就是前者，源稿不动。
- **`-Layout` 只认 1..11 旧常量**（1 标题页、2 标题和文本、3 节标题、4 两栏、5 比较、6 仅标题、7 空白、8 带标题内容、9 带题注图片、10 竖排标题、11 竖排标题和文本）。传 `CustomLayout` 对象在 WPS 里**静默不生效**。
- **页脚/页码是"每页占位符"**：开了以后每页会多出 `页脚占位符`／`灯片编号占位符` 两个形状（WPS 不写 `<p:hf>`）。所以开页脚会改变每页的形状数，`check -density` 会跟着变。
- **换版式会重排占位符**：`layout` 返回每页 `shapesBefore/shapesAfter` 与 `layoutBefore/layoutAfter`，形状变少的页会进 `warnings`——那正是内容可能掉的地方，必须 `render` 复核。
- 模板与源稿尺寸不一致时，`rebase` 会给 `warning`：形状只按绝对坐标搬，大页内容塞进小页会溢出。

### 分册拆分与多稿合并（`split` / `merge`）

```powershell
# 80 页拆 5 个分册：区间必须连续覆盖全稿，有缺口直接报错
ppt split -Doc 总报告.pptx -Chunks "1-16,17-32,33-48,49-64,65-80" -Out 分册\ -Prefix 上册
ppt split -Doc 总报告.pptx -Chunks "1-16,17-32" -Out 分册\ -DryRun     # 先看计划

# 三个县的稿合成一份（路径含逗号或不好写时走 JSON）
ppt merge -Doc 汇总.pptx -Sources "a县.pptx,b县.pptx,c县.pptx"
ppt merge -Doc 汇总.pptx -Items sources.json      # {"sources":["a.pptx","b.pptx"]}
ppt merge -Doc 汇总.pptx -Sources a.pptx -After 1 # 插到第 1 页之后，而不是末尾
```
- **别用 `Slides.InsertFromFile`**：本机实测它会**把目标稿清成 0 页**。这里走的是 `Slide.Copy()` + `Slides.Paste()`。
- **拆分册不能靠粘贴**：跨文稿粘贴**不带设计**（母版标记会丢）——所以 `split` 是"整份复制再删区间外的页"，设计、版式、备注母版全部保留（测试用母版标记逐份验过）。
- **页尺寸是"每份文稿"的属性**：合并时新页进目标稿会按目标稿尺寸摆放，源稿与目标稿尺寸不同要留神溢出。
- 拆/合都是**新建或追加**，不做破坏性覆盖：`split` 不动源稿，`merge` 只在目标稿插入，返回 `from/to` 页码，撤销就是删这一段。
- 合出来的稿**每页保留原版式**，所以外观可能花——要统一再 `theme -Apply`，交付前 `check`。

### `picture` / `comment` / `export` 三条常用链路

```powershell
# 全稿换 logo：先看清有哪些图，再按需替换
ppt picture -Doc 稿.pptx                       # list：页/形状/几何/链接/是否在组合里
ppt picture -Doc 稿.pptx -Action replace -New 新logo.png -DryRun
ppt picture -Doc 稿.pptx -Action replace -New 新logo.png -Match "size:56x57"

# 校审意见落到页面上（批量，失败整批回滚）
ppt comment -Doc 稿.pptx -Items 意见.json -Author AI
ppt comment -Doc 稿.pptx -Action list
ppt comment -Doc 稿.pptx -Action delete -Slide 4 -All

# 交付
ppt export -Doc 稿.pptx -Format pdf -Out 稿.pdf
ppt export -Doc 稿.pptx -Format png -Slides "1-2" -Out 图\ -Width 1600
ppt export -Doc 稿.pptx -Format md  -Out 稿.md
```
```json
{"items":[
  {"slide":4,"shape":"note1","text":"数据来源需补充：《江西省水文年鉴》2020—2024。"},
  {"slide":1,"text":"封面色带建议加深一档。"}
]}
```

- **换图的正确姿势**：`list` → 挑 `-Match`/`-Ids` → `-DryRun` 看清单 → 真跑 → `render` 目检。新图纵横比不同时，**几何沿用旧图**意味着画面被拉伸，这点只有肉眼能判。
- **组合内的图只列不换**（`skipped.reason = "inside a group"`）：子形状坐标是组合局部坐标，COM 不给 chOff/chExt，硬换必然丢位置。要换请先在 WPS 里把它移出组合。
- **批注锚点写在文字里**（`@形状名：…`）：WPS 会自己摆钉位置，`Left/Top` 传 100,100 读回 5,5，靠坐标对不上的东西不算锚点。
- **导出 PDF 的落盘限制**：仅在返回 `encrypted:true` 或已确认透明加密环境时提示，发人前按单位流程处理（见 `reference/encryption.md`）。


## 原 check / 装饰出血 / render / diff / 验收闭环 / 典型工作流 / 故障排查

### `check` 用法（交付前必跑，只读）

```powershell
ppt check -Doc 稿.pptx                                  # 全规则，出分级清单
ppt check -Doc 稿.pptx -MinSeverity blocker -ExitCode    # 门禁：有 blocker 就失败（返回码 3）
ppt check -Doc 稿.pptx -Profile bid                      # 投标场合：正文下限抬到 18pt
ppt check -Doc 稿.pptx -Config 院标规则.json -Out check.md
```
```json
{"titleMin":28,"bodyMin":14,"footMin":10,"densityChars":300,"densityShapes":40,
 "contrastMin":4.5,"overflowFactor":1.05,"imageWidthPct":20,
 "suppress":[{"slide":7,"shape":"背景 1"},{"rule":"contrast","slide":12}]}
```

- **严重度分级**，交付前只看 `blocker`：`blocker` = 撑破框 / 出页面 / 残留占位符；`major` = 字号过小 / 缺页码 / 空页 / 标题字号不一致；`minor` = 对比度 / 密度 / 图过小。
- **误报控制靠 `-Config` 白名单**：设计意图（整幅背景块、页脚小字、故意的小 logo）用 `slide`/`shape`/`rule` 抑制，被抑制的**列在 `suppressed` 里**而不是消失——下一篇同模板稿就能复用同一份配置。
- **`verdict`** 直接给结论：`not ready:` / `readable but rough:` / `mechanically clean`。
- **别把它当审美判据**：它只说"机械上能不能交"，内容对不对、好不好看仍要 `render` 目检。
- ⚠️ **查不出"缺字体"**：实测 WPS 在打开时就把不存在的字体替换成已装的（fixture 里 `Definitely-Not-Installed-Font` 经 COM 读回来是 `Arial`），信息在我们看到之前就没了。`fonts` 只报"WPS 解析成了什么"，换机前请在有目标字体的机器上打开看一眼——这条限制作为 `limits` 字段随结果返回，不假装能查。

#### 装饰性出血：`decor-outframe`（v1.39，默认生效）

`outframe` 只管"含内容的出界"；**无文字、非图片、有填充、面积 > 页面 15%** 的出界形状判为装饰性出血，规则名 `decor-outframe`、严重度 `info`，**不计入 blocker**。实测稿 12 条 blocker 全是封面/结语的装饰圆，本版改完 `blocker:0`——**看到 `decor-outframe` 的 `info` 不用改稿**。

```powershell
ppt check -Doc 稿.pptx                                   # 默认：装饰出血降 info
ppt check -Doc 稿.pptx -Rules "outframe,decor-outframe"   # 逗号列表整体加引号
ppt check -Doc 稿.pptx -Strict                            # 回到 v1.38：装饰出血也算 blocker
```
```json
{"strict":false,"ignoreDecor":true,
 "summary":{"blocker":0,"major":1,"minor":2,"info":12,"total":15},
 "issues":[{"slide":1,"rule":"decor-outframe","severity":"info",
            "detail":"shape runs 96.6pt past the page edge … decorative fill: no text, no picture, covers 41% of the slide, so a bleed is intended; pass -Strict …"}]}
```

- `-Strict` = 装饰出血也当 blocker（v1.38 行为，给"必须零越界"的场合）；`-IgnoreDecor` 显式开（默认已开）。两个都给时 `-Strict` 优先。
- 返回新增 `strict` / `ignoreDecor` 字段；`-Rules` 可显式写 `decor-outframe`。规则库现为 `outframe / decor-outframe / overflow / placeholder / fontsize / contrast / image-small / empty / density / pagenum / title`。
- **"12 条 blocker 全是封面装饰圆"的正确流程**：先看 `issues[].rule` —— `decor-outframe` + `info` 一律不动；只有 `outframe` + `blocker`（含文字/图片的框出页）才改稿。**别照着 `verdict:"not ready"` 去删用户的设计。**

### `render`：2× 超采样与判图纪律（v1.39）

```powershell
ppt render -Doc 稿.pptx -From 2 -To 2 -Out 渲图\                 # 默认 2× 超采样
ppt render -Doc 稿.pptx -From 2 -To 2 -Out 渲图\ -NoSupersample   # 退回 v1.38 一次性栅格化
```
```json
{"slides":["…\\渲图\\slide-2.png"],"width":1100,
 "supersampled":{"enabled":true,"factor":2,"rasterWidth":2200,"outputWidth":1100},
 "smallestFont":13.0,
 "artifactHint":"small text (13 pt) may show a 1px bright edge / soft halo in this PNG; … confirm with text/format read-back or re-render at >=20 pt"}
```

- **默认真 2× 超采样**：EMF 先按 2× 输出宽度栅格化（上限 4000 px），再 `HighQualityBicubic` 降采样回原输出宽度（默认 1100，上限 2400）——**输出尺寸与 v1.38 完全一致**，只是抗锯齿更好。`-NoSupersample` 走与 v1.38 **逐字节相同**的一次性栅格化（做 A/B 或复现老图时用）。
- 返回 `width`（输出宽度）、`smallestFont`（本页最小字号）、`supersampled{enabled,factor,rasterWidth,outputWidth}`；本页最小字号 < 15 pt 时给 `artifactHint`。
- **判图纪律（P1-2 的原场景，别重犯）**：13 pt 浅色字在 PNG 里有 1 px 亮边 + 轻微重影，曾被误判成"文字阴影"，为验证白花约 12 分钟——实际是 `Slide.Copy → EMF → ClipboardBitmap` 的栅格化伪影。规则：**先看 `smallestFont`/`artifactHint`，只有小字发虚、同页大字清晰 ⇒ 渲染伪影，别据此改字色/字效**；要确认文字效果用 `text`/`format` 回读，或把该页放大到 ≥20 pt 再渲一次。
- 每次最多渲 4 页；`-Overview` 每次 ≤24 页、6 页拼一张。PNG 由 helper 写盘，是明文。

### `diff`：前插/删页后的页号位移（v1.39）

```powershell
ppt snapshot -Doc 稿.pptx -Tag pre
ppt diff -Doc 稿.pptx -Since pre
```
```json
{"summary":{"slidesBefore":21,"slidesNow":22,"slidesAdded":1,"slidesRemoved":0,
            "textChanges":2,"indexShift":1,"suspectShift":false,"pagesCompared":21,"pageKeysMatched":21},
 "changed":[{"slide":2,"slideBefore":1,"shape":"title","before":"封面","after":"溪霞水库"}],
 "indexShift":1,"suspectShift":false}
```

- **先看 `summary.indexShift`，为 0 才按页号直读 before/after**。位移探测用"页键"——标题占位符文本，没有标题就用第一个非空文本——在 −5..+5 内找严格更优位移；前插一页时 v1.38 的 286 条假改动现在只剩真实 2 条。**这只用于展示差异，不是恢复授权：插删/重排页面或重名形状时暂停自动 restore，不能凭 `indexShift=0` 认定页序未变。**
- 位移 ≠ 0 时：`changed[].slide` 是**当前**页号，另给 `slideBefore`（快照页号）；`pageKeysMatched` 是匹配上的页数。
- `suspectShift:true` = 探到的位移不可信（匹配页太少，多半整稿大改/标题全变了）⇒ 改用 `read` 逐页核对，别信逐条 before/after。
- `textChanges` 只统计文字变化，不含形状/样式；页增删看 `slidesAdded/slidesRemoved`。

### PPT 验收闭环（收敛版，v1.40；**本轮真的改动过这份稿才走**）
前提是本轮确实动过这份稿（新建、改文字、换主题、调版式都算）。**只是连上、只是读、只是查，不走这一步**（见铁律 7）。**自证有预算**：v1.40 审计里 8–18 步花在自证上，是第二大空转源。顺序固定：

1. **`check -Doc`** —— 主判据，看 `summary.blocker:0`（门禁加 `-MinSeverity blocker -ExitCode`）；`major`/`minor` 逐条判断是不是真问题（人工老稿误报多），别按条数硬修。
2. **`render` 恰好 1 轮** —— 二选一：`-Overview -Out <目录>`（每 6 页拼一张）通看一遍，或只渲改动到的 ≤4 页（`-From N -To M`）。**不要逐页来回渲、不要为一个怀疑反复放大取证**（小字发虚先看 `artifactHint`/`smallestFont`：只有小字有亮边/重影 = 栅格化伪影，别据此改字色/字效）。
3. **验配色/字体/加粗不靠 `render`** —— 一次 `read` 看 shapes 的 `fill`/`font`/`fontFarEast`/`size`/`textColor`/`bold`，比看图准；改完字体想看框有没有被压扁，看 `format` 返回的 `readBack.h`（v1.41 起写文字不再改几何）；`text`/`text -Items` 改完文案，`font` 不变也由这一次 `read` 同时证明（v1.42）。
4. 修（`text` / `align` / `table` / `theme -Apply` / `format`）→ `save`。**修完不必再整轮 render**：再 `check` 一次 blocker 为 0 即可；只有改动跨多页时才补渲那几页（仍算同一轮）。
5. **`diff -Since <快照>` 只在要证明改动范围时用**；**「关掉重开再渲染比对像素」只在怀疑没落盘时做**（`save` 返回了 `saved` 路径就说明已落盘，正常交付不需要）。

**能力不同时的降级**：当前模型能读图 → 第 2 步必须真看（`read_image`）；读不了图（某些模型不声明图像输入）→ 只能依赖 `check`/`audit` 并把 `render` 结果路径交给用户看，**不要**声称"已核对版式"。

### PPT 典型工作流

1. **新建汇报稿**：`status` → `open -Doc 新路径 -Create -Show`（仅 -Create 新建）→ 可选 `theme -Set 主题.json`（一次定型：主色/字体/页脚）→ `slide -Preset title ...`（封面）→ `slide -Preset bullets -Items 提纲.json`（目录页）→ 逐节 `slide -Preset section -Number 01`。
2. **填充内容页**：`slide -Preset bullets` 打骨架（正文占 25%–75%，下方留给表格/图）→ `table -Data 表.json`（默认 90% 页宽、y=62%）→ `image -Path 图.png` → 每页 `render` 目检。
3. **改已有稿**：`read` 拿形状名 → `text -Items`（带 expect）批量改 → 比对 textAfter → `render` 抽查。
   **同一个词散落在几十页时不要用 `text` 逐条改**：`replace -Find ... -Replace ... -DryRun` 先出清单，确认后再去掉 `-DryRun` 跑一遍（一次覆盖正文/组合/表格/备注/页脚），`diff` 验收，改坏了 `restore -Since prereplace`。
4. **收拾版式**：`align` 对齐/等距、`zorder` 修压字、`audit` 兜底；要统一字体用 `font -Font <字体>`（一次全稿，含组合/表格），**换字体后必 `render -Overview` 查折行溢出**，挤爆的框用 `format -Size` 收一档。
5. **人机接力**：`snapshot -Tag r1` → 干活 → `diff -Since r1` 看人改了什么；改坏 `restore -Since r1`。
6. **收尾**：`theme -Apply`（统一配色页脚）→ `check -MinSeverity blocker`（交不交得出去）→ `audit` → `render -Overview` **看一眼** → 用户确认后才 `save`（按实际返回说明交付限制）→ `finish -Doc <路径>` 保持打开（汇报完成信号）；只有用户明确要求关闭时才 `close -Doc <路径>`（未保存关闭需明确 `-Save` 或 `-Discard`，汇报进程数）。

## PPT 故障排查

| 错误码 / 现象 | 怎么办 |
|---|---|
| `NO_APP` | 没装 WPS 演示或 KWPP COM 没注册；手动开一次 WPS 演示再试。 |
| `NOT_OPEN` / `DOC_CLOSED` | 语义同 Excel：`-Doc` 路径与实际不符先 `status`；协作中被关闭不要静默重开，先问用户。**用户自己关掉后想继续**，直接 `open -Doc <同一路径>` 即可（显式 open 会重新打开并刷新标记） |
| `replace` 返回 `changed:0` | 依次排查：`-Case`（默认忽略大小写，你反而可能想要区分）、`-Scope`（母版/备注/页脚默认是否在范围内）、全角半角与原稿是否一致、`-Slides` 是否限窄了。返回里的 `note` 会给出这条提示 |
| `replace` 的 `skipped[].reason=cross-paragraph` | 匹配跨了段落标记（替换会把两段并成一段）；缩小 `-Find` 或手工改这两处 |
| `replace` 的 `skipped[].reason=unverified-span` | 写入前回读到的不是原匹配文字（通常是合并单元格被重复寻址，或用户同时手改了）；**没写入是好事**，`read` 后手工补 |
| `ANCHOR_MISSING` | 形状当前文字与 `expect` 不符（人刚改了/定位错形状）。整批没改，重新 `read` 核对形状名。 |
| `DAEMON_BUSY`（v1.45） | 常驻 helper 进程还在，但没有应答这一条请求：它还卡在上一条请求里，或被 WPS 对话框挡在 COM 调用里。**不再回退到一次性进程**重做一遍（`Start-Daemon` 仍会按原设计试拉常驻 helper，连不上就几秒内自行退出）——等上一条命令结束、关掉对话框，或 `serve -Action reset` 后重发。 |
| `render` 报 `COM_ERROR`（clipboard） | 多半是弹了对话框占住剪贴板，或刚 Copy 完还没就绪。关掉对话框重试。 |
| 同页形状重名（旧稿"文本框 1"满天飞） | `-Shape` 会命中第一个；用 `-ShapeIdx`（read 里的 i 列）或先 `format` 不行就 `textbox -Name` 加命名框替代。 |
| 图片插入后糊/字小 | `render` 目检；图小于页宽 20% 时结果里会点名提醒。 |
| `NOTES_UNAVAILABLE` | `notes` 全链路都没写进去（NotesPage body 占位符与 `woc-notes` 兜底文本框都失败）。`message` 里带已尝试的路径与实际原因；页还在就直接建一个 `textbox -Name woc-notes` 写文字兜底，或换一页试。**只读模式不会报这个码**：没有备注返回 `mode:"none"`。 |
| stdout 为空 + 非 0 退出码 | **先怀疑参数绑定，不是文档问题**：命令名/参数名拼错、`-Rules "a,b"` 这类逗号列表被拆成多个位置参数、枚举值没写 ASCII 别名。v1.39 起 `woc.ps1` 会补一行 `{"ok":false,"error":{"code":"BAD_ARGS","message":…,"argv":[…]}}`——看 `argv` 里参数长什么样；走 `woc.cmd`/直接调 `*.ps1` 时仍只有 stderr。 |
| wpp.exe 变多 | 同其它 app：`status` 看实例，只清无窗口实例，汇报数字。 |

---
