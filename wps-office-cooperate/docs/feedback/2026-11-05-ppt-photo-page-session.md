# 实战反馈：给汇报 PPT 加一页照片页（2026-11-05 会话）

> 来源：一次真实任务——「在 WorkBuddy 水文分析实战运用汇报-溪霞水库.pptx（21 页，960×540）最前面加一页：水库照片 + 一段简介」，最终 22 页、54 分钟、~78 个父代理步。
> 实测环境：部署目录 `C:\Users\Administrator\.agents\skills\wps-office-cooperate`（**v1.34**），WPS 12.1；本文按 **repo v1.38** 代码逐条复核过现状（`git log` 至 `fa82fdd`），标注「已修 / 未修」。
> 证据留存：`D:\DSH工作区\xixia-ppt\render-*\*.png`（各版渲染）、会话时间采样（16:54:47 → 17:47:14，约 41 s/步）。
> 结论先行：**PPT 操作从来不是瓶颈**——15 条命令、合计 <1.5 min（同机实测 `read` 2.66 s / `render` 2.80 s / 冷启动 `status` 6.59 s），54 min 里 90% 以上是「步与步之间等模型」。**所以这份清单的价值不在"把命令做快"，而在"把父代理步数砍掉、把返工点堵死"。**

---

## P0：会直接导致返工/假结论的 3 条

### P0-1 `textbox` 不继承主题字体、不归零边距（未修）
**现象**：在整套是微软雅黑的稿子里，`ppt textbox -Text ... -Size 13 -Color ...` 生成的正文**是宋体**，左侧还有 ~7.2 pt 默认内边距；与 `slide -Preset`/`grid`/`canvas` 生成的文字（Kinds.cs 里显式 `tr.Font.Name = Th.Font` + `Margin*=0`）观感明显不一致。本次为此多花 `format -Font 微软雅黑` ×4 条命令 + 一次渲染复核。
**根因**：`WppHelper.cs:1791 TextboxCmd` → `ApplyFont(tr, a)`（`WppHelper.cs:1082`）只在显式给了 `-Font` 时才写字体；`a.Str("font", null)` 为 null 就完全不写，落到 WPS 默认（宋体）。对比 `Kinds.cs:307-317`：先用 `Th.Font` 兜底、并 `MarginLeft/Right/Top/Bottom = 0`、`VerticalAnchor = 1`。
**建议改法**（约 10 行）：
1. `string font = a.Str("font", null) ?? DeckTheme.Load(p).Font;` 一并写 `Font.Name`/`NameFarEast`（与 Kinds 一致）；
2. 边距归零，或新增 `-Margin <pt>` 覆盖；
3. 返回值加 `font`、`margins` 回读，便于一次核对；
4. 将来若允许继承，至少返回 `fontInherited:true` 提示。
**验收**：新 fixture 上 `textbox` 不带 `-Font` → 回读 `Font.NameFarEast == theme.font`。

### P0-2 `notes` 在"无备注占位符"的稿上必失败，且错误码无区分（未修）
**现象**：`ppt notes -Doc X -Slide 1 -Text "…"` 连续两次返回
`{"ok":false,"error":{"code":"COM_ERROR","message":"could not write notes: 值不在预期的范围内。"}}`（WPS 12.1 / 本稿）。改用更短文本仍失败 ⇒ 不是长度问题，是结构问题（新建空白页没有备注占位符）。
**根因**：`WppHelper.cs:2089 NotesCmd` 直接写 `slide.NotesPage.Shapes.Placeholders(2)`，占位符不存在时 COM 抛 `0x800A0009`（"值不在预期的范围内"）。没有任何兜底或错误分类。
**建议改法**：
1. 先探测：遍历 `NotesPage.Shapes` 找 `PlaceholderFormat.Type == ppPlaceholderBody`（或 `HasTextFrame`）；
2. 找不到就 `NotesPage.Shapes.AddTextbox(...)` 建一个并命名 `woc-notes`，下次复用（幂等）；
3. 失败时报 **`NOTES_UNAVAILABLE`** 而不是裸 `COM_ERROR`，`message` 里给"已尝试 Placeholders(2)/AddTextbox"两条路与实际原因；
4. `-Clear` 同样要容忍占位符缺失（当前会抛）。
**验收**：`tests` 里用"空白版式新页" fixture 跑 notes add/list/clear 三连，全部 `ok:true`；老稿（有占位符）回归不变。

### P0-3 `theme` 无法观察现稿实际配色，`read` 也不返回 fill/字体（未修）
**现象**：本稿实际是深藏青 `#053B58` + 亮金 `#EDA103`（我从渲染 PNG 采样 3 次才拿到），但 `ppt theme -Doc X` 返回的是**默认模板** `#1F4E79/#C99700`，`themeSource: "defaults (no theme file and no wocTheme tag)"`。若 agent 照 `theme` 给的色值做新页，会与全稿撞色（本稿若用 #1F4E79 会明显偏蓝紫、与封面不同色）。`read` 只给形状名/几何/文本，也不给 fill 与字体。
**根因**：`WppHelper.cs:2338 ThemeCmd` 只走 `DeckTheme.Load/LoadWithSource`（读独立 JSON 或 tags），**没有任何 shape 级采样**；`ApplyThemeAll` 只做写入。
**建议改法**：
1. 新增 `theme -Detect`（或 `palette` 命令）：扫前 N 页（默认 20）所有形状，统计 `Fill.ForeColor.RGB`（跳过透明白/无填充）、占页面积权重，返回 `observed:{primary, accent, surface, textColor} / fonts:{title, body} / samples`；
2. 或者给 `read` 加 `-WithStyle`，每个形状附带 `fill/font/size/align`（可 `-Count` 限制）；
3. 在 `theme` 返回里明写 **`observedAvailable:false` + "本返回是默认模板，不等于本稿配色，需要采色请用 -Detect"**。
**验收**：新 fixture（故意用非默认配色）上 `theme -Detect` 返回的 `observed.primary` 与 fixture 实际色一致；老稿回归 `theme` 字段不变。

---

## P1：显著影响效率/判断的 4 条

### P1-1 `crop` 回写几何偏差可达 17%，文档口径「a few points」严重低估（未修）
**现象**：`ppt crop -Slide 1 -Path hero.jpg -L 380 -T 0 -W 580 -H 540 -Fit cover -Focus center` →
`boxActual: {l:380,t:0,w:676.6,h:540}`（**宽多 96.6 pt，右侧压出页面 96.6 pt**）、`cropReadBack: {left:206.34,right:206.34}`、`showsPercent:58`。`note` 里只写「may end up a few points off」。
**根因**：`Studio.cs:110 CropCmd` —— `pic.PictureFormat.CropLeft = (float)(cropL * scaledW)`（`Studio.cs:214`），`scaledW` 基于写入前的尺寸推算；WPS 每次写 crop 都会重排 frame（`Studio.cs:245` 读到 `frameW` 已变），于是"裁多少"和"框多宽"互相追不上，偏差随宽高比放大。
**建议改法**（按成本排序）：
1. **文档层**：把 SKILL.md `crop` 行的 ⚠️ 改成硬结论——「**要精确几何就别用 crop 插新图**：先用 GDI+/System.Drawing 预裁到目标比例，再 `image -L -T -W -H`；`crop` 只用于"改已有图片的取景"并在 `boxActual` 与请求框差 >2 pt 时人工复核」。这条能直接消掉本次的一次整页重建。
2. **代码层**：写入后若 `|boxActual.w - reqW| > 2`（或任意边），自动回写 `pic.Width/Height` 到请求值 **再重写一次 crop**（两轮迭代），仍不收敛就降级为"GDI+ 预裁临时文件 + 换图"并在返回里报 `readjusted:true`；
3. `note` 里把实测偏差百分比写出来（`driftPct`），不要只说 few points。
**验收**：新增 crop 用例（580×540 进 1728×985 源图）断言 `|boxActual - req| <= 2`，或 `readjusted:true`。

### P1-2 `render` 的小字号浅色文字有栅格化伪影，会被误判成"文字阴影"（未修，属判图纪律）
**现象**：13 pt 浅色文字在 1400/1600/1900/2400 宽度渲染里都有 1 px 亮边 + 轻微重影，我据此判断为"文字效果"并做了 4 轮放大取证（13/15/17/28 pt 对照、有/无图片对照、TextFile/内联对照），**白花约 12 分钟**；最终 28 pt 同色文字清晰、原稿 12 pt 深色字也清晰 ⇒ 是 `Slide.Copy → EMF → ClipboardBitmap(width)` 的文本栅格化伪影，不是文档内容。
**根因**：`WppHelper.cs:2123 RenderPres` 走剪贴板 EMF，按目标宽度一次性栅格化；小字号 GDI 字形在深色底上抗锯齿时产生亮边，放大后更明显。
**建议改法**：
1. **文档层（必做）**：SKILL.md「PPT 视觉自检闭环」加一条判据——「**只有小字号发虚、同页大字号清晰 ⇒ 渲染伪影，不要据此改字色/字效**；要确认文字效果请 `text`/`format` 回读或放大到 ≥20 pt 再看」。
2. **代码层（可选）**：`render` 支持超采样——EMF 先按 `2×width` 栅格化再缩到目标宽（`-Supersample`，默认开），A/B 对比伪影是否消失；
3. 返回值加 `artifactHint`（当页面存在 <15 pt 文字时提示"小字可能有栅格化亮边"）。
**验收**：同一页 2× 超采样 A/B 图人工目检 + 记录在 `docs/`。

### P1-3 `diff` 在「前面插入/删除页」后按索引错位，噪声淹没真实改动（未修）
**现象**：插一页后 `diff -Since pre` 返回 `textChanges: 286`、`slidesAdded: 1`，逐条看**全是页码位移造成的假改动**（slide 2 的 before 是旧 slide 1 的文本……），真实改动只有新增页的 2 个文本框。我要人工读完 286 条才敢下"其余 21 页零改动"的结论。
**根因**：`WppHelper.cs:3006` 的 summary 只有 `slidesAdded/slidesRemoved/textChanges`，比对按 slide 序号一一对齐（`DiffCmd` 主体），没有做内容锚定或位移探测。
**建议改法**：
1. 先做**位移探测**：在 before/after 里找最长公共页序列（用每页标题文本做 key），得出 `indexShift` 并在 summary 返回；比对时按映射对页；
2. 或者至少返回 `suspectShift:true` + `hint:"页面序号变化，逐条 before/after 可能是位移假阳性，请用标题核对"`；
3. 文档：`diff` 行加「增删页后结果按索引错位，先看 `indexShift` 再读明细」。
**验收**：fixture「前插一页」→ `textChanges <= 2` 且 `indexShift == 1`。

### P1-4 `check` 把「装饰性出血形状」报成 blocker（未修，规则粒度）
**现象**：`check -Rules "overflow,outframe,placeholder"` 对本稿报 12 条 blocker，全部在**原有页面**：封面的 4 个装饰圆形（故意出血）、结语页 2 个装饰圆形、原稿几处文本框缺行高。本稿真正需要处理的 0 条——但"verdict: not ready: fix the blockers first"会误导 agent 去改用户的设计。
**建议改法**：
1. 新增规则 `decor-outframe`：**无文字、无图片、且尺寸 > 页面 15% 的纯色形状**超出页面时降级为 `info`（默认），`outframe` 只管"含内容的形状"；
2. 或加 `-IgnoreDecor`（默认开）与 `-Strict` 开关；
3. `verdict` 里区分「new issues」与「pre-existing」（可对比 `snapshot` 或传 `-Baseline <snapshot>`）。
**验收**：本稿同参数下 blocker 从 12 降到 0（装饰降 info），且 fixture "含内容的框出页" 仍报 blocker。

---

## P2：文档与体验层面的 6 条（都能立刻改 SKILL.md）

1. **`slide -Action add` 不带 `-Preset` = 加一张空白页（`ppLayoutBlank`）**——这是"自定义整页"的最短路径（本次实际用法），但 SKILL.md 速查表没写，只有"已开则复用/未开则新建"。建议在 `slide` 行补一句：`-Action add [-At N]` 不给 `-Preset` 即空页（版式 12），配合 `bg`+`image`+`shape`+`textbox` 手搓整页；**并同时给一条反例警告**：手搓 6 条命令 vs 预设 1 条命令（见 P2-2）。
2. **PPT 侧缺"加一页图片页"的模板化写法**：`slide -Action add -Preset split -Items split.json`（`{"title","text","image","side"}`）一条命令就能出"半页满版图 + 半页文字"，比手搓 image+shape+textbox×4 省 5 步；本次没用是因为我没意识到它就是"照片+简介"的形态。建议在「PPT 典型工作流」加一句：**"要一页图+文，先试 `split`/`gallery`，不要手搓"**。
3. **`batch` 在 PPT 章节完全没提**：`scripts/ppt.ps1:177` 早已支持 `batch -Ops ops.json`（v1.19 起），但 SKILL.md 的 PPT 速查表/工作流只字未提，导致本次整页构建是 6 次独立进程启动（每次 ~2.8 s）。建议在「PPT 典型工作流」给一条 `batch` 示例（建页 → image → textbox×3 一次跑完）。
4. **中文参数的警告说得过宽**：SKILL.md 写「中文参数别走命令行（PS 5.1 会把 `-Profile 投标` 变成乱码），中文一律走 JSON 文件」。本次实测 **`-Font 微软雅黑`、`-Color "#053B58"`、中文 `-Doc` 路径全部正常**（`format` 回读 `font: 微软雅黑` 已验证）。真正的坑是：① `ValidateSet` 枚举值（如 `-Profile`）必须用 ASCII 别名；② **逗号分隔列表必须整体加引号**——`-Rules overflow,outframe,placeholder` 经 PowerShell 函数 `@args` 展开会被拆成 3 个位置参数，内层脚本报 `A positional parameter cannot be found that accepts argument 'outframe'`，**stdout 为空**（正是文档里"形态①"，但只有在真踩时才知道要加引号）。建议把这条收窄成两句话 + 给正确/错误示例。
5. **`woc.ps1` 对"内层参数绑定失败"没有兜底 JSON**：本次 `-Rules` 那次的 stdout 完全为空、stderr 是 PowerShell 宿主文本；v1.34 说明里说 `woc.ps1` 会补 `BAD_ARGS` JSON，但只覆盖 `woc.ps1` 自己绑定失败的情形。建议把**子进程退出码≠0 且 stdout 非 JSON** 也包成 `{"ok":false,"error":{"code":"BAD_ARGS","message":"…","argv":[…]}}`（argv 回显最关键，能一眼看出逗号被拆）。
6. **`shape -Action add` 只有 rect/roundrect/ellipse**，画"金色分隔短线"只能拿 46×4 的细矩形凑（本次做法，效果可接受）。若不想加 `line` 类型，至少在文档里写"分隔线用高度 2–4 pt 的矩形"，避免 agent 去试 `-Type line` 再失败。

---

## 给下个版本的验收/回归建议（`tests\` 里加，fast 层即可）

| 用例 | 断言 |
|---|---|
| textbox 默认字体 | 不带 `-Font` → 回读 `NameFarEast == DeckTheme.font`（新 fixture：非默认字体稿） |
| textbox 溢出 | 超长文本 → 返回 `fits:false` 或 `needHeight>boxHeight`（对齐 presets 的 `fontSizeDrops` 语义） |
| notes 无占位符 | 空白新页 `notes -Text` → `ok:true`（自动补 textbox）；失败时码为 `NOTES_UNAVAILABLE` |
| crop 几何 | 580×540 请求 → `|boxActual-req| <= 2` 或 `readjusted:true` |
| theme -Detect | 非默认配色 fixture → `observed.primary` 命中实际色 |
| diff 前插页 | `slidesAdded:1` + `indexShift:1` + `textChanges<=2` |
| check 装饰出血 | 装饰圆形出页 → `info`；含内容的框出页 → `blocker` |

## 不建议改的（本次也观察到"不是问题"）
- **COM 单条命令的时延**：`read` 2.66 s / `render` 2.80 s 已是常驻 daemon 后的水平，继续优化对整任务影响 <2%。
- **`open` 复用实例、`hint` 打标记、`save` 后进程数**：本次全部正常（wpp 全程 1 个，无残留）。
- **`image` 的精确几何**：`image -L -T -W -H` 实测 `size:{w:580,h:540}` 与请求一致，是"精确摆放"的正确通道——问题只在文档没有把它抬成 crop 的替代方案。

## 一句话给主文档
> 这次 54 min 里只有 1.5 min 花在 PPT 上。要压时间就压**父代理步数**：加一页 → 预设/`batch` 一条命令；配色别信 `theme` 先 `-Detect`；精确摆图别用 `crop` 用 `image`；渲染小字发虚别当文字效果。
