# PPT 任务指南（WPS 演示）

> 入口与通用安全规则见 [SKILL.md](../SKILL.md)。本文只放 PPT 任务的常用命令、改稿/验收流程与恢复边界；JSON 速查卡见 [ppt-json.md](ppt-json.md)，预设版式字段见 [ppt-presets.md](ppt-presets.md)，完整命令说明与实测差异见 [ppt-quirks.md](ppt-quirks.md)，多任务见 [multi-task-ppt.md](multi-task-ppt.md)。

命令前缀：`woc.ps1 ppt <命令>`（完整调用形式见入口；`ppt.ps1` 参数相同）。PPT 无修订层、外部 COM 改动不进撤销栈，也不接受公式；靠快照/`prereplace`、锚点与回读、`diff` 核对。`render` 走剪贴板，PNG 由 helper 写盘。

## 命令速查

| 命令 | 参数 | 作用 |
|---|---|---|
| `doctor` | — | 自检：ProgID、wpp 进程、已开演示文稿 |
| `status` | — | 实例与文稿清单（name / path / saved / readOnly / slides / active） |
| `open` | `-Doc <路径> [-Show] [-ReadOnly] [-NoHint] [-Create]` | 已开复用，未开打开；**仅 `-Create` 才新建空稿并保存到该路径**。普通 `open` 对不存在路径返回 `NOT_FOUND`，绝不创建；只读请求永不创建；`-Create` 不能与 `-ReadOnly` 同用，且已存在文件不会被覆盖；路径有歧义/缺失时停下 |
| `read` | `-Doc <路径> [-From 1] [-Count 30]` | 逐页 layout + 形状（编号/名称/类型/占位符/`l/t/w/h`/文字前 160 字/`fill`/`font`/`fontFarEast`/`fontLatin`/`size`/`textColor`/`bold`）+ 备注；>30 页分页。验配色/字体/字号/粗细优先一次 `read`，不解包 XML、不扫像素 |
| `search` | `-Doc -Text <词> [-Max 50] [-Case]` | 跨页找文字，返回页号/形状名/片段 |
| `replace` | `-Doc -Find <词> [-Replace <新词>] [-Scope all\|slides\|groups\|tables\|notes\|footer\|master] [-Slides "1-5,8"] [-Regex] [-Case] [-Max 500] [-DryRun]`；批量 `-Items <json>` | 全稿查找替换（正文/组合/表格单元格/备注/页脚；母版默认不动，需 `-Scope master`）；写入前 `Characters()` 回读校验，不符进 `skipped`；自动存 `prereplace` 快照；`-Replace` 省略=删除 |
| `selection` | `-Doc <路径>` | 用户当前页与选中形状名（需窗口开着） |
| `slide` | `-Action add [-Preset <档位>] [-Title ...] [-Items <json>] [-Fit contain\|cover] [-L -T -W -H] [-At N]`；`-Action reuse -From <源页> [-At N] -Items <json>`；`-Action dup\|move\|delete -Index N [-At\|-To M]` | 预设版式建页（8 档成品版式+旧档位，见 [ppt-presets.md](ppt-presets.md)）或空白页；`-At N` 的 N 就是新页页码；插/挪页不会自动重排手摆页码；不带 `-Preset`=空白页（ppLayoutBlank/12）；`dup`/`reuse` 的 `-At` 可能尽力而为，核对返回 `added`/`warnings` |
| `split` | `-Doc -Chunks "1-20,21-45,46-80" -Out <目录> [-Prefix 名字] [-DryRun]` | 拆分册（整份复制再删页，保留设计；源稿不动）；区间必须从 1 起连续覆盖全稿，有空隙直接报错 |
| `merge` | `-Doc <目标稿> -Sources "a.pptx,b.pptx"` 或 `-Items <json: {"sources":[…]}>` `[-After N] [-DryRun]` | 合并多稿，来源页插到目标 `-After N` 后（默认末尾），插完关来源稿；每页保留原版式；返回 `from/to` |
| `text` | 单条 `-Slide N [-Shape 名\|-ShapeIdx n] (-Text \| -TextFile) [-Expect 原文开头]`；批量 `-Items <json>` | 改形状文字；v1.42 起保留原有字体/字号/加粗/字色；`expect` 不符整批不改（`ANCHOR_MISSING`）；默认解析到标题占位符否则第一个有字形状，建议显式 `-Shape`；多行需 `read` 校验，`textAfter` 只是单行摘要 |
| `textbox` | `-Slide N (-Text\|-TextFile) [-Name 名] [-L -T -W -H pt]` + 格式项（如 `-Font/-Size/-Bold/-Color/-Align/-Margin`） | 加文本框；不给 `-Font` 继承主题字体；内边距默认 0，`-Margin` 可调（`-1`=WPS 默认）；返回 `font/margins/fits/needHeight/boxHeight`；`fits:false` 就加高/减字号/缩文字 |
| `image` | `-Slide N -Path <图片> [-L -T] [-W/-H pt] [-Fit cover\|contain]` | 插图；`cover` 居中裁满框，`contain` 等比缩进框内居中；返回实际尺寸与 `fit`；路径含中文可走（helper 内部转 ASCII 临时目录） |
| `picture` | `-Action list [-Slides]`；`-Action replace -New <图> [-Match "name:X"\|"size:56x57"\|"pos:0,0" \| -Ids "12,3"] [-Slides] [-DryRun] [-FitInside] [-KeepCrop]` | 全稿换图/logo；`list` 先看清图与是否在组合；`replace` 沿用原几何，默认清旧裁剪；组合内的图只列不换（进 `skipped`） |
| `comment` | `-Action add -Slide N [-Shape 名] (-Text\|-TextFile) [-Author AI]`；批量 `-Items <json>`；`-Action list`；`-Action delete -Slide N (-Index n \| -All)` | PPT 批注；锚到形状时正文前自动加 `@形状名：`；WPS 会自摆钉位置，锚点写在文字里；批量失败整批回滚 |
| `export` | `-Format pdf\|png\|jpg\|md [-Slides "1-5,8"] [-Out <路径或目录>] [-Width 1600] [-Quality 88]` | 导出：`pdf` 用 `SaveCopyAs`，不改原稿身份；`png/jpg` 剪贴板→helper 写盘（明文）；`md` 同 `outline`。仅在确认环境/返回明确提示时说明 PDF 加密限制 |
| `table` | `-Slide N -Data <json: {"rows":[[...]]}> [-L -T -W -H] [-Size 14]` | 建表并填内容（首行默认加粗表头） |
| `shape` | `-Action add -Type rect\|roundrect\|ellipse [-L -T -W -H] [-Fill 颜色] [-Line 颜色] [-Text ...] [-Name 名]`；`-Action delete -Name <名>` | 画色块/圆角矩形/椭圆或按名删；只有三种类型，分隔线用 `-Type rect` + `-H 2–4`（`line` 报 `BAD_ARGS`）；`-Fill` 自 v1.40 真生效；`-Name` 是 `connect` 前提 |
| `crop` | `-Slide -Shape <图片名> [-Path <图>] [-Focus top\|center\|bottom\|left\|right] [-Fit cover\|contain] [-L -T -W -H] [-Name]` | 满版套图/人像裁切（单位是点不是比例）；默认保留上 1/5；裁掉 >60% 返回 `cut`；`-Path` + `cover` 回读偏差 >2 pt 自动转 GDI+ 预裁（`mode:"precrop"`）；像素级精确摆图先预裁再 `image -L -T -W -H`，必须 `render` 目检 |
| `smartart` | `-Action list [-Match <关键字>]`；`-Action add -Slide N -Preset <版式> -Items <json> [-L -T -W -H]` | 原生 SmartArt 占位；WPS 12.1 能建图但节点文字写不进（`nodes:0`+`note`）；可控框图用 `shape`+`connect` |
| `connect` | `-Slide N -FromShape <名> -ToShape <名> [-Kind straight\|elbow\|curve] [-Arrow none\|end\|both] [-Label <文字>] [-FromSide/-ToSide top\|left\|bottom\|right]` | 形状间拉线；边自动选；`BeginConnected/EndConnected` 回读真连；`-Arrow both` 起始箭头未必生效；`-From/-To` 是页码范围，连形状用 `-FromShape/-ToShape` |
| `bg` | `-Slide N\|-All [-Color #RRGGBB] [-Gradient [-Color]] [-Texture paper\|grid\|dot\|gradient] [-Image <图>] [-Reset]` | 页面背景/纹理（纹理=生成 PNG + UserPicture）；`-Gradient` 回读不可信，优先 `-Texture gradient`；`-Reset` 交还母版 |
| `anim` | `-Slide N\|-All [-Transition none\|fade\|push\|wipe\|split] [-Effect fade\|fly-in\|wipe\|zoom\|appear] [-OnClick] [-Duration 0.6]` | 切换/入场动画；只证明写入与回读，不证明放映真播；交付前人工 F5 看，`unsupported:true` 别当生效 |
| `format` | `-Slide N -Shape <名>` + 格式项（字体/字号/加粗/斜体/颜色/对齐/填充等） | 改文字格式，返回回读值 |
| `font` | `-Doc [-Font 宋体] [-From N] [-To M]` | 全稿统一字体（含组合/表格单元格），不动字号/颜色/加粗/版式/几何；中文稿给中文字体（`宋体`/`微软雅黑`），给 `Arial` 中文会回落或静默 no-op；换字体后必 `render -Overview` 查折行 |
| `notes` | `-Slide N (-Text\|-TextFile\|-Clear)`；不带载荷=只读 | 演讲者备注；返回 `notes{mode:placeholder\|textbox\|none,text,cleared,existed}`；空白版式自动用 `woc-notes` 文本框兜底；真失败码 `NOTES_UNAVAILABLE` |
| `view` | `-Slide N` | 窗口切到该页，不改内容 |
| `render` | `-Doc [-From 1] [-To 4] -Out <目录> [-Width 1100] [-NoSupersample]`；`-Overview`（≤24 页，6 页/图） | 逐页 EMF→PNG（每次最多 4 页），默认 2× 超采样，返回 `smallestFont`/`artifactHint`；`-Overview` 交付前总览；前后恢复剪贴板 |
| `theme` | `-Set <json 文件>` / `-Apply` / `-Reset` / `-Detect [-DetectPages n]` / 不带选项=查看 | 整稿风格（五色+字体+页脚页码+可选 accent2/surface/cardFill/cardRadius/sectionStyle）；`-Detect` 按面积采样本稿真实配色，采样后写主题 JSON 再 `-Set … -Apply`；`-Apply` 保留已有手摆页码；普通 `theme` 返回 `observedAvailable:false`，别把默认模板色当本稿配色 |
| `master` | `-Action list`；`-Action footer [-Text 页脚] [-PageNum] [-Date] [-SkipCover] [-Slides] [-Clear]`；`-Action layout -Layout 1..11 [-Slides] [-DryRun]`；`-Action rebase -Path <模板稿> -Out <新稿> [-Layout n] [-KeepTemplatePages] [-Slides]` | 版式/页脚/套外来模板；`list` 看现状；`layout` 只认 1..11 旧常量（`CustomLayout` 静默无效），换完必须 `render`；`rebase` 把本稿页搬进模板，源稿不动；模板与源尺寸不一致看 `warning` |
| `chart` | `-Action add -Slide N -Data <json> [-Type column\|barh\|line\|pie\|area\|doughnut\|scatter\|radar] [-Title] [-XTitle] [-YTitle] [-Legend] [-LegendPos bottom\|top\|left\|right\|corner] [-Trendline] [-DataLabels] [-L -T -W -H]`；`-Action list` | 原生可编辑图表（内嵌工作簿）；**必须有窗口**（先 `open -Show`）；只收字面值；最多 3 系列；`-Type radar` 名义支持（渲染成柱形）；建完必须 `render` 该页 |
| `audit` | `-Doc [-From/-To] [-MinFont 12]` | 机械体检（溢出、字号、越界、重叠、图过小、空页、无标题页）；人工老稿误报多，以 `render` 目检为准 |
| `check` | `-Doc [-Profile report\|review\|bid\|internal] [-Rules all\|overflow,outframe,…] [-MinSeverity info\|minor\|major\|blocker] [-Strict] [-IgnoreDecor] [-Config 规则.json] [-Out 报告.md\|.json] [-ExitCode]` | 交付前只读门禁；规则含 overflow/outframe/placeholder/fontsize/pagenum/title/contrast/density/image-small/empty/decor-outframe；返回 `summary`/`issues`/`suppressed`/`fonts`/`verdict`；`-ExitCode` 有 blocker 退出码 3；`-Config` 可抑制但 `suppressed` 单列；手动文本框页码 v1.40 起不误报 |
| `outline` | `-Doc [-Out 大纲.md\|.json]` | 导出大纲（标题+要点+备注）；`-Profile` 枚举须 ASCII 别名 `report/review/bid/internal` |
| `align` | `-Slide N -Mode left\|right\|top\|bottom\|center-h\|same-width\|same-height\|distribute-h\|distribute-v [-Shapes "a,b,c"]` | 对齐/等距/统一尺寸 |
| `zorder` | `-Slide N (-Name 名 \| -ShapeIdx n) [-Where front\|back]` | 置顶/置底 |
| `restore` | `-Doc [-Since 快照\|tag] [-Shapes "3!备注,4!title"]` | 文本级回滚（只退文字，不回滚版式/几何/新增形状/页）；`-Since prereplace` 退回上次 `replace` 前；见下方恢复冲突规则 |
| `snapshot` | `-Doc [-Tag 名]` | 文本级快照（每页形状名+文字，默认存 `%LOCALAPPDATA%`） |
| `diff` | `-Doc [-Since 快照\|tag]` | 与快照比文字变化与页增删；`indexShift` 只是位移估计，不能证明页序未变；`suspectShift:true` 时别信明细；冲突时暂停恢复 |
| `save` | `-Doc [-As <路径>]` | 保存 / 另存（`.pdf` 导出 PDF）；仅用户要求或确认后执行；自动剥离页面接管标记、写完补回 |
| `close` | `-Doc <路径> [-Save \| -Discard]` | 关闭；未保存关闭只能用明确 `-Save` 或 `-Discard`；未给且存在未保存改动时保留窗口并说明待决定项；无未保存改动可普通关闭；无其它稿时退出实例并回报进程数 |
| `finish` | `-Doc <路径> [-Note "做了什么"] [-Toast] [-Sound] [-Quiet]` | 任务完成信号；保持文稿打开，只清接管提示/协作意图，不保存、不关闭、不碰文稿内容；目标已关闭则报告并跳过，不回退到活动稿 |
| `hint` | `-Doc <路径> [-Text "正在做什么"] [-SlideMark\|-NoSlideMark] [-Toast] [-Sound] [-Quiet] [-Clear] [-Tray]` | 接管提示；默认零内容改动；`-SlideMark` 贴页面药丸（内容，Ctrl+S 会写入文件，save/export 前剥离、下一条命令可修复）；`-Clear`/`finish -Doc`/`close -Doc` 清理；租约与退出机制同三端通用规则 |
| `batch` | `-Ops <json> -StopOnError` | 一次启动跑多条请求；写操作批次必须加 `-StopOnError`；见下方批量规则 |

> 所有命令支持 `-TimeoutSec <秒>`（默认 180）。常规流程不使用 `quit`：仅当确认实例中没有打开的文件时才允许退出；绝不按映像名批量杀进程。

## JSON 速查卡与批量

需要写 `batch` / `text -Items` / `format` / `slide -Items` 时，先看 [ppt-json.md](ppt-json.md) 照抄，不要 grep helper 源码找参数。最小示例（一次进程启动摆一张图+图注）：

```json
{"ops":[
  {"cmd":"image","doc":"D:\\稿.pptx","slide":3,"path":"D:\\图.jpg","l":0,"t":0,"w":480,"h":540},
  {"cmd":"textbox","doc":"D:\\稿.pptx","slide":3,"text":"图注","l":504,"t":404,"w":420,"h":96,"size":14}
]}
```

```powershell
woc.ps1 ppt batch -Ops ops.json -StopOnError
```

- `batch` 外层是 `{"ops":[...]}`，每个 op 是完整 helper 请求（自带 `cmd` 和 `doc`）；路径写绝对（wrapper 只解析 `doc` 相对路径）；`serve` 与嵌套 `batch` 不要放进去。
- 写批次必须带 `-StopOnError`：首个失败后保留已成功项、其余标记 `skipped`，顶层 `ok:false`、退出码 2，并增加 `skippedCount`。逐项看 `ops[].ok`、`failedCount` 并回读；通用 `batch` 不保证整批回滚；不要把 `save`/`close`/`quit` 放进编辑批次。写入失败/超时/断连后停止后续写入；若结果可能已送达（含 `outcome:"unknown"`），先回读目标形状/`diff`，禁止盲目重发。
- **v1.41 三条**：① `textbox`/`text -Items`/`shape -Text` 里的 `\n` 是真段落（`slide -Preset split` 的 `text` 例外会压成空格，多行用 `points`）；各命令 `textAfter` 只是单行摘要，证明多行看 `read` 的 `text`。② `text -Items` 全有或全无，错误点名 `item N of M (slide K)`。③ `read` 看 `fill`/`font`/`fontFarEast`/`fontLatin`/`size`/`textColor`/`bold` 验收；`-Bold $true` 会 `BAD_ARGS`，只写 `-Bold` 或 JSON `"bold":true`。

## 环境与操作硬规则

- **app 名只有 `ppt`**；`powerpoint`/`pptx` 报 `BAD_ARGS`。
- **验证配色/字体=一次 `read`**；看整稿配色用 `theme -Detect`。不要为验配色解包 XML、用 python-pptx/zipfile 读文件或扫像素。仅在确认透明加密环境时才按返回判断密文限制，不默认推断；见 [encryption.md](encryption.md)。
- **`shape` 没有 `-Type line`**：分隔线用 `rect` + `-H 2–4`。
- **`-Fill` 生效**：`shape -Action add -Type rect … -Fill "#EDA103"`，用同页 `read` 验 `fill`。
- **文本几何**：写文字/改格式/换字体不设 `TextFrame.AutoSize`，helper 会回填几何；`read`/`format` 的 `readBack.h` 可核对。
- **字体**：中文给中文字体；`text`/`text -Items` 保留形状级字体快照，混排或缺 `<a:ea>` 时中文可能按 WPS 回落，必要时 `format -Font 宋体` 钉住；`format -Font Arial` 对纯中文 run 可能静默 no-op。
- **`read` 字段**：`l/t/w/h` 是字符串、`type` 是数字字符串、`ph` 是 `title`/`body`/数字/`null`；`textColor`/`bold` 混排取首 run 或 `null`；验版式几何看 `l/t/w/h`。

## 恢复与冲突（必须遵守）

- **`restore` 只承诺文本**：文本级快照只回滚文字，版式、几何、字号、快照后新增的形状/页都不还原；别用它撤销插页、换字体或改版式。
- **插删/重排页面后暂停自动恢复**：普通 `snapshot`/`restore` 按页码+形状名写回。前插/中插/删除/调序页面，或存在同名标题/重名形状时，页码对应关系可能已变；即使 `diff` 的 `indexShift=0` 也不能证明页序未变。此时暂停自动 `restore`，先人工核对差异；需要恢复时在副本上验证，不要直接写原稿。
- **无法唯一匹配就零写入**：重复标题、重名形状、旧快照或标题被修改后无法证明对应关系时，停止自动恢复并报告冲突清单；`indexShift` 和 `-5..+5` 位移只是展示辅助，不是写入授权。恢复报告只承诺文本，版式/几何/新增对象另行核对。
- **`replace` 回滚**：`replace` 自动存 `prereplace` 快照，`restore -Since prereplace` 退整批；连跑两批只留最后一批的 `prereplace`；跨段落命中会被 `skipped`，不要强行改。
- **统一停止条件**：`ANCHOR_MISSING`、`text -Items` 任一条失败、目标形状/页被用户改动、文档关闭、`suspectShift:true` 或冲突，停止后续写入并报告；不覆盖、不盲目重试。用户中途关闭后返回 `DOC_CLOSED`，不静默重开；确认后显式 `open -Doc` 再重读锚点。

## 常用操作要点

### `replace`（批量改字）

```powershell
woc.ps1 ppt replace -Doc 稿.pptx -Find "2024" -Replace "2025" -DryRun
woc.ps1 ppt replace -Doc 稿.pptx -Find "2024" -Replace "2025"
woc.ps1 ppt replace -Doc 稿.pptx -Items 规则.json
```

- 返回 `scanned`/`changed`/`shapesTouched`/`hits[]`/`skipped[]`/`preSnapshot`。`-DryRun` 只出清单，不落盘、不写快照。
- 跨 run 命中靠 `Characters()` 回读校验，跨段落跳过；替换后回填原字体等格式；母版默认不动（`-Scope master` 要 `render -Overview` 复核）；隐藏页脚跳过；同规则第二次 `changed:0`。
- 返回 `changed:0` 先查 `-Case`/`-Scope`/`-Slides`/全半角；`skipped[].reason` 为 `cross-paragraph` 或 `unverified-span` 时不要强行重试，`read` 后处理。

### 版式、图表、模板、拆合与导出

- **图文页**：半页图+半页字优先 `slide -Preset split`/`gallery`；自由版面看 [ppt-json.md](ppt-json.md)；`image -Fit cover|contain` 控制裁切；`crop` 只适合改已有图片取景，精确像素先预裁再 `image -L -T -W -H`。
- **图表**：`open -Show` 后 `chart -Action add`（必须有窗口、只收字面值、最多 3 系列、`SetSourceData` 被拒、`NewSeries` 不可用）；建完 `render` 该页，默认几何字号可能偏小，用 `-W/-H` 或 `format` 调。
- **母版/页脚/模板**：`master -Action list` 看现状；`footer` 页脚页码日期，`-Clear` 全清；`layout -Layout 1..11` 换版式后必须 `render`；`rebase` 方向是“内容页搬进模板稿”，源稿不动，尺寸不一致看 `warning`。
- **拆分/合并**：`split` 区间连续覆盖全稿，整份复制保留设计；`merge` 用 `Slide.Copy`+`Paste`（不要 `Slides.InsertFromFile`，会清空目标稿），每页保留原版式；拆合都是新建/追加，不覆盖源稿。
- **换图**：`picture -Action list` → 选 `-Match`/`-Ids` → `-DryRun` → 真跑 → `render`；组合内图只列不换；链接图直接换源。
- **批注**：`comment -Items` 锚点写在文字里（`@形状名：`），失败整批回滚；`list` 复核。
- **导出**：`export -Format pdf|png|jpg|md`；PNG/JPG 是明文，PDF 落盘是否加密取决于环境/返回，交付前按实际提示确认。

### `check` 与 `render` 验收

- `check` 是交付前只读门禁：`summary.blocker:0` 为主判据；可用 `check -MinSeverity blocker -ExitCode`（有 blocker 退出码 3）；`-Profile report|review|bid|internal`；误报用 `-Config` 白名单抑制（`suppressed` 单列，不隐藏）。装饰性出血（无文字/非图片/有填充/面积 >15% 页面的出界形状）默认降为 `info`（规则 `decor-outframe`），`-Strict` 回到 blocker；`-IgnoreDecor` 默认已开。手动文本框页码（1–3 位数字、页面下缘 ≥75%）默认不误报 `fontsize`/`pagenum`；`check` 查不出缺字体（WPS 打开时已替换），限制在 `limits` 返回。
- `render` 默认 2× 超采样，返回 `smallestFont`/`artifactHint`；小字发虚先看这两个字段，别误判字色/字效；`-NoSupersample` 可 A/B。`render`/`export png|jpg` 恢复用户剪贴板。
- **验收收敛（只在本轮真的改过稿时走）**：① `check -Doc <路径>` 看 blocker；② `render` 恰好 1 轮（`-Overview` 或只渲改动页 ≤4 页）；③ 验配色/字体/加粗靠一次 `read`，几何看 `l/t/w/h` 与 `format.readBack.h`；④ 按结果修复后再 `check`，只有跨多页改动才补渲；⑤ `diff` 只在需要证明改动范围时用；“关掉重开再比对像素”只在怀疑未落盘时做。模型不能读图时把 `render` 路径交给用户看，不声称已目检。
- 典型工作流：**新建** `status` → `open -Doc <新路径> -Create -Show` → `theme -Set`/`-Detect` → `slide -Preset` 建页 → 填内容 → `read`/`render` 复核；**改已有稿** `status` → `open -Doc <已存在路径> -Show`（缺失则停）→ `read` 拿形状名 → `text -Items`/`replace` 等 → 比对返回 → `render`/`check`；**收尾** 用户确认后 `save`（仅要求时）→ `finish -Doc <路径>` 保持打开；用户明确关闭时才 `close -Doc <路径>`（未保存关闭仅 `-Save` 或 `-Discard`）。

## 常见错误与处置

| 错误码 / 现象 | 处置 |
|---|---|
| `NO_APP` | 没装 WPS 演示或 KWPP COM 未注册；手动开一次演示再试 |
| `NOT_OPEN` / `NOT_FOUND` | `-Doc` 路径与实际不符或文件不存在；先 `status`；路径缺失停下，不自动创建；新建必须显式 `open -Create` |
| `DOC_CLOSED` | 协作期间被关闭；不静默继续；用户确认后显式 `open -Doc` 并重读锚点 |
| `ANCHOR_MISSING` | 形状文字与 `expect` 不符；整批未改；重新 `read` 核对形状名 |
| `BAD_ARGS`（`-Bold $true` 等） | 参数绑定失败；看 `argv`；布尔开关只写 `-Bold` 或 JSON `"bold":true`，逗号列表整体加引号 |
| `DAEMON_BUSY` | helper 忙或卡 COM；等上一条结束/关对话框，或 `serve -Action reset` 后重发 |
| `render` 报 `COM_ERROR`（clipboard） | 多半有对话框占剪贴板或 Copy 未就绪；关对话框重试；如刚 `reuse`/`dup` 后异常，可先覆盖剪贴板为纯文本再试（旧版救济，现已内置保护） |
| 同页形状重名 | `-Shape` 命中第一个；用 `-ShapeIdx`（read 的 `i`）或先命名/改用 `textbox -Name` |
| `NOTES_UNAVAILABLE` | 备注占位符与 `woc-notes` 都失败；看 message；可建 `textbox -Name woc-notes` 兜底或换页 |
| 图片插入糊/字小 | `render` 目检；图小于页宽 20% 返回提醒 |
| 进程变多 | `status` 看实例，只清无窗口自建实例，绝不按映像名杀，汇报数字 |
| 更完整排查 | 见 [ppt-quirks.md](ppt-quirks.md) |


按 `-Shapes` 选择性恢复时，`2!title` 的 2 指快照中的页码。插页后先查 `diff` 确认目标。
