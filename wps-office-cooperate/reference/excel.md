# Excel 任务指南（WPS 表格）

> 入口与通用安全规则见 [SKILL.md](../SKILL.md)。本文只放 Excel 任务的常用命令、数据/图表流程与恢复边界；完整命令说明、实测差异与故障见 [excel-quirks.md](excel-quirks.md)，多任务见 [multi-task-excel.md](multi-task-excel.md)。

命令前缀：`woc.ps1 excel <命令>`（完整调用形式见入口；`excel.ps1` 参数相同）。Excel 侧 COM 修改**不进撤销栈**且会清掉用户撤销记录，依赖 `expect` 锚点、`snapshot`/批次日志、`diff` 与回读核对，别指望 Ctrl+Z。**一个 ET 实例只开一个工作簿**；多工作簿任务必须串行。

## 命令速查

| 命令 | 参数 | 作用 |
|---|---|---|
| `doctor` | — | 自检：ProgID、进程、渲染能力、打开的工作簿 |
| `status` | — | 实例与工作簿清单（name / path / saved / readOnly / active）与工作表概况 |
| `open` | `-Doc <路径> [-Show] [-ReadOnly] [-NoHint]` | 已开复用，未开打开；只打开已存在文件，路径不存在报 `NOT_OPEN`，不会创建新簿 |
| `new` | `-Doc <路径> [-Show] [-Overwrite] [-NoHint]` | **显式新建**空白工作簿并落盘（按扩展名选格式）；已存在报 `EXISTS`，`-Overwrite` 才替换；目标在 WPS 打开时报 `IN_USE` |
| `read` | `-Doc <路径> [(-Sheet 名 \| -Range "Sheet1!A1:F40")] [-Profile]` | 不带选项=工作簿概览；带 Sheet=used range（值+公式）；>60 行或 >15 列自动列概况，要局部全量用 `-Range`。`-Profile` 给列统计、`look` 脏数据提示、日期列转 `yyyy-MM-dd` |
| `write` | `-Doc -Items <json>`（或单格 `-Cell B3 -Value x` / `-Formula "=..."`） | 原子批写入：`expect` 锚校验、失败回滚、逐格 before/after；批末一次重算；自动落本批日志 `preSnapshot`（`format:"journal"`） |
| `fill` | `-Doc -Range D2:D5000 [-Sheet] -Formula "=B2*C2"` | 整列填公式（首格+FillDown），大表必用；返回 `errors:[{cell,code}]` 与 `preSnapshot` |
| `replace` | `-Find "旧" [-Replace "新"]`（省略=删除）`[-Sheet] [-Range] [-Column 表头\|字母] [-Whole] [-MatchCase] [-Regex] [-DryRun] [-Max N] [-All]` | 内存块替换，不走 `Range.Replace`（WPS 会二次替换）；公式格永不写，数字/日期格不改成文本；返回 `changed`/`samples`/`formulaCellsSkipped`/`numericMatchesLeftAlone`/`preSnapshot` |
| `clean` | `-Column 表头\|C`（或 `-Columns "A,C"`）`[-To number\|date\|text] [-Casing upper\|lower\|proper] [-Remove "元,["] [-Map '{"是":"Y"}'] [-Year 2025] [-NoSpaces] [-NumberFormat]` | 列清洗：去空格/字样、大小写、映射、数字与日期转换；返回每列 `changed`/`notReadable`/`valuesNow`；公式格只写非公式 |
| `fillblanks` | `-Column 水位`（或 `-Columns`）`-With 0\|above\|mean\|median\|mode` | 补空格，公式列按块写 |
| `dedupe` | `[-Columns "站码,日期"] [-Range]` | 去重复行（键相同留第一行），真删行；删前 `snapshot` |
| `deletewhere` | `-Column 流量 -Cond "<" -Value 0`；`-Cond blank`；`-Cond in -InValues "a,b"` | 按条件删行（自底向上合并区间一次删）；`blank\|=\|<>|>\|<\|>=\|<=\|contains\|text\|error\|in` |
| `sort` | `-By "流量:desc,站码"`（或 `-Column 流量 -Order desc`）`[-NoHeader]` | 就地表排序，公式与格式随行 |
| `filter` | `-Column 站点 -InValues "…, …"`；`-Column 流量 -Criteria ">1000"`；`-Action clear` | 自动筛选（只隐藏不删），返回 `shown/total` |
| `copy` | `-Range A1:F21 -To "备份!A1" [-Values]` | 同簿复制区域（公式+格式；`-Values` 固化数值） |
| `addcol` | `-Header 流量2 -Formula "=D2*2"`（或 `-Value 0`）`[-After 流量] [-NumberFormat "0.0"] [-Values]` | 加一列并填满；同名表头=重填 |
| `pivot` | `-Range A1:F2000 -Rows 站点 [-Columns 月份] -Agg "流量:sum,水位:average" [-Filters] [-Group "日期:month\|quarter\|year"] [-SortBy "合计：流量:desc"] [-Name 透视表] [-To "某表!A3"]` | 透视表，结果网格随返回（前 40 行×14 列）；源区域每列需表头；`-Group` 日期原生分组可用，文本日期失败时按 `notes` 加辅助列 |
| `sheet` | `-Doc -Action list\|add\|rename\|delete\|activate [-Name] [-NewName]` | 工作表增删改名与激活 |
| `comment` | `-Action list`；加 `-Cell D5 (-Text \| -TextFile)`；删 `-Action delete -All` | 单元格批注；中文长文走文件 |
| `search` | `-Doc -Text <词> [-Sheet 名] [-Max 50] [-Case]` | 跨表找值与公式，返回命中格/值/公式；定位优先用 |
| `selection` | `-Doc <路径>` | 读用户当前选中区域；选在别的窗口报 `NOT_OPEN` |
| `rows` / `cols` | `-Doc [-Sheet] -Action insert\|delete -Index N [-Count M]` | 插删行列（先 `snapshot`，公式自动调整） |
| `render` | `-Doc [-Sheet] [-Range] -Out <目录> [-Width 1100] [-Overview] [-IncludeCharts]` | 区域 CopyPicture→PNG；`-IncludeCharts` 把该表全部浮动图表纳入；渲染前后保存/恢复剪贴板 |
| `chart` | 加：`-Range 数据区 [-Type column\|bar\|stacked\|stackedbar\|line\|smooth\|pie\|doughnut\|scatter\|scatterline\|area\|radar\|combo] [-Title] [-XTitle] [-YTitle] [-Y2Title] [-Secondary "系列名/序号"] [-Labels value\|percent] [-Legend bottom\|top\|left\|right] [-AxisMin/-AxisMax] [-NumberFormat] [-XNumberFormat] [-XAxisMin/-XAxisMax/-XMajorUnit] [-YNumberFormat] [-YAxisMin/-YAxisMax/-YMajorUnit] [-Anchor E2] [-Width 480] [-Height 300] [-Sheet]`；`-Action list [-All]`；`-Action delete\|move -Index n [-Anchor X] [-Width] [-Height]`；`-Action axis -Index n [轴参数]` | 原生图表。第 1 列=共用 X，第 2..N 列各一列系列（表头为系列名）；`-Type combo`+`-Secondary` 支持组合/次轴；返回 `occupancy`/`overlaps`。X 轴刻度写 `NumberFormatLocal`（WPS 的 `NumberFormat` 读回恒 `General`）；`axis` 改已存在图，返回 `xAxis`/`yAxis`，WPS 拒绝项记 `notes` 不中断 |
| `autofit` | `-Doc [-Sheet] [-Range]` | 列宽行高自适应 |
| `freeze` | `-Cell A2`；`-Action remove` | 冻结窗格 |
| `cformat` | `-Range D2:D500 -Rule ">" -Value 1000 [-FillColor "#FFC7CE"]`；`-Rule colorscale\|databar\|top\|bottom\|duplicate\|unique\|blank\|formula\|between\|clear` | 条件格式 |
| `validate` | `-Range H2:H200 -List "是,否,待定"` | 数据验证下拉（≤255 字符，值不含逗号） |
| `table` | `-Range A1:F21 [-Name 站点表] [-Style TableStyleMedium2]` | 建成 ListObject 表；表内不能 `filter` |
| `format` | `-Doc -Range A1:D1 [-Sheet]` + 格式项；多区域 `-Range "A4:E4;A13:E13;A27:E27"`；每块不同 `-Items <json>` | 字体/字号/加粗/颜色/填充/对齐/数字格式/列宽/行高/框线/换行；关掉用 `-NoBold/-NoItalic/-NoUnderline/-NoWrap` |
| `snapshot` | `-Doc [-Sheet 名1,名2] [-Out <路径>]` | 整表值+公式快照（没有 `-Tag`，那是 Word 参数）；大表用 `-Sheet` 限定；默认存 `%LOCALAPPDATA%`；`-Out` 可随文档走 |
| `diff` | `-Doc [-Since 快照路径\|last]` | 与快照比；`-Since` 为批次日志时只比本批区域（`format:"journal"`），不含公式联动；返回 `recalculated` 单列重算导致的值变 |
| `restore` | `-Doc [-Since 快照路径\|last] [-Cells "Sheet1!C2,Sheet1!E2"] [-KeepExtras]` | 还原到快照/批次日志状态；`-Cells` 选择性回滚；批次日志只写回本批写过区域、不清空别处新增；见下方冲突规则 |
| `calc` | `-Doc <路径>` | 全簿重算 |
| `save` | `-Doc [-As <路径>]` | 保存 / 另存（`.pdf` = 整簿导出 PDF）；另存后按新路径继续；仅用户要求或确认后执行 |
| `close` | `-Doc <路径> [-Save \| -Discard]` | 关闭；未保存关闭只能用明确 `-Save` 或 `-Discard`；未给且存在未保存改动时保留窗口并说明待决定项；无未保存改动可普通关闭；无其它簿时退出实例并回报进程数 |
| `finish` | `-Doc <路径> [-Note "改了什么"] [-Cell A1] [-Toast] [-Sound] [-Quiet] [-Force]` | 任务完成信号；保持工作簿打开，只清接管提示/协作意图，不保存、不关闭。**`-Cell` 有内容写入副作用**（目标格非空拒绝，`-Force` 覆盖），单纯收尾时省略；目标已关闭则报告并跳过，不回退到活动簿 |
| `hint` | `-Doc <路径> [-Text "正在做什么"] [-HintTag "〔AI接管中〕"] [-Bar "..."] [-Toast] [-Sound] [-Quiet] [-Clear] [-Tray]` | 接管提示；不写单元格、不落盘；表格状态栏可见；租约与退出机制同三端通用规则 |
| `batch` | `-Ops <json> -StopOnError` | 一次启动跑多条请求；写操作批次必须加 `-StopOnError`；见下方批量规则 |

> 所有命令支持 `-TimeoutSec <秒>`（默认 180）。常规流程不使用 `quit`：仅当确认实例中没有打开的文件时才允许退出；绝不按映像名批量杀进程。

## 已知限制（先读再动手）

| 限制 | 表现 | 做法 |
|---|---|---|
| 图表数据必须同表 | `Range` 跨表解析不可靠 | 辅助数据放同一工作表，标注“勿删” |
| 图表共用 X | 第 1 列是所有系列共用 X，第 2..N 列各一条系列；不支持每系列独立 X | 量级不同的曲线分两张图，不插值合并 |
| `format -Borders` 只认 `grid`/`thick`/`none` | 其它值静默当 `grid`；对角线恒清空 | 用这三个值 |
| `render` 图表语义 | 只拍与区域相交的浮动图表；区域外永远不在图里 | 图表表用 `-IncludeCharts`；只渲染表格时不要把图表圈进 `-Range` |
| 一个 ET 实例只开一个工作簿 | 第二个 `open` 可能挂起，留下幽灵工作簿，后续 `DOC_CLOSED`/`E_FAIL` | 多工作簿串行：关闭前一个再开下一个 |
| `Range.NumberFormat` 整块多列返回 Null | 只有按列取才可靠 | 判日期/格式按列；`read -Profile` 已按此实现 |
| 块写 0 基、尺寸精确 | 自行写裸 COM 时尺寸差一格会静默不落位；单列块缺表头格会清空表头 | 走 `write`/`clean` 等命令，不自行块写 |
| 表（ListObject）内不能 `AutoFilter` | 表区域 `filter` 报 `E_ACCESSDENIED`；sort/delete/fill 正常 | 需要筛选时用普通区域或不建表 |
| `pivot` Create 只能两参 | 多参会报找不到 Create 重载 | 命令已固定；`-Group` 支持原生月/季/年，文本日期按 `notes` 降级 |
| 次坐标轴刻度/数字格式未验证 | 组合图/次轴系列类型可用；次要轴刻度与格式不要假设已支持 | 需要精调先小样本核对返回，或手工在 WPS 调 |
| 组合图刚改系列类型时设标题可能被拒 | WPS 排版中拒绝 `HasTitle` | helper 已重试后降级；看到 `title` 为空可复核或重跑一次 |

## 画散点 / 关系曲线

- **类型枚举**：`column`（默认）/`bar`/`stacked`/`stackedbar`/`line`/`smooth`/`pie`/`doughnut`/`scatter`（只有点）/`scatterline`（带标记的散点线）/`area`/`radar`/`combo`。传错会列出合法值。
- **竖排两列配图**（高程、库容）：先在同一工作表右侧建辅助块（如表头+X/Y 两列，字号 8 弱化并标注“绘图数据·勿删”），再 `chart -Action add -Doc <路径> -Sheet 库容曲线 -Range "H1:I40" -Type scatterline -Anchor H59 -Width 842 -Height 595`（数据区用同一表内地址）。
- A4 横向 1:1 出图用 `842×595 pt`，屏上预览用默认 480×300；先看返回 `occupancy`/`overlaps`，放不下先 `-Action move`。
- **核对**：`render -Doc <路径> -IncludeCharts -Out <目录>` 一次拿单元格+全部图表 PNG；不截桌面。

## 调用姿势与批量

1. **主入口用 `woc.ps1`**：`woc.cmd` 走 cmd.exe 会吃掉前导 `=`、把 `^` 当转义符，`fill/write -Formula` 会坏；`woc.ps1` 是 PowerShell→PowerShell，公式原样到达。
2. **公式含 `$` 用单引号**：`-Formula '=$B$5*2*SQRT(2*$B$6)*B15'`；双引号会插值成 `=*5*...`，WPS 报 HRESULT。含 `=`/`^` 不便转义时走 `-Items` JSON。
3. **中文内容走 JSON/文本文件**（`write -Items`、`comment -TextFile`）；命令行参数是 UTF-16，中文内容本身可传，但 JSON 更稳。
4. **参数被静默忽略会告警**：包装器对“绑定了却没进 request”的参数在 stderr 打 `WARN ignored parameter -X for command "Y"`；见到就说明该命令不吃该参数（`WOC_NO_PARAMCHECK=1` 可关告警）。
5. **颜色**：`-Color`/`-FillColor` 按 `#RRGGBB`（v1.18 起通道已修）。
6. **写批次**：`woc.ps1 excel batch -Ops ops.json -StopOnError`。ops 是 helper 级请求（`{"cmd":"write","doc":...}`），`doc` 可相对路径（wrapper 转绝对），其它路径写绝对。返回 `{count,totalMs,okCount,failedCount,skippedCount,ops:[{i,ms,ok,result|error}]}`；严格模式首个失败后保留已成功项、其余 `skipped`，顶层 `ok:false`、退出码 2，并增加 `skippedCount`。通用 `batch` 不保证整批回滚；写操作后逐项检查 `ops[].ok`、`failedCount` 并回读。**不要把 `save`/`close`/`quit` 放进编辑批次**。写入失败/超时/断连后停止后续写入；若结果可能已送达（含 `outcome:"unknown"`），先回读目标区域/`diff`，禁止盲目重发。
7. **合法逃生通道**：只读探测或纯窗口操作可以裸 `Marshal.GetActiveObject('KET.Application')`，但任何写单元格/改结构/改格式仍必须走 skill。

## 数据与格式 JSON

### `write` 的 items 格式

```json
{"items":[
  {"sheet":"数据","cell":"E1","value":"avg"},
  {"sheet":"数据","cell":"E2","formula":"=AVERAGE(C2:C3)"},
  {"cell":"'汇总'!A1","value":"合计"},
  {"sheet":"数据","cell":"F1:G2","values":[[1,2],[3,4]]},
  {"sheet":"数据","cell":"C2","value":1875.5,"expect":"1850.5"}
]}
```

- 三种写法：`value`（标量）、`formula`（`=` 开头）、`values`（二维块，尺寸与区域一致）。定位用 `cell` 或 `range`，表名用 `sheet` 或 `"Sheet名!A1"`（特殊字符用单引号）。
- `expect` 强烈建议：当前显示文本必须完全相等，不符即 `ANCHOR_MISSING` 且整批一条不改。
- 整批原子：全部校验通过才开写；中途 COM 失败会按捕获的旧 Formula 逐格还原（“rolled back N cell(s)”）。多格区域 before/after 可能为空，用 `read`/`diff` 复核。

### 数据活儿流程（概况 → 清洗 → 分析 → 成品感）

```powershell
woc.ps1 excel read -Doc 数据.xlsx -Sheet 数据 -Profile
woc.ps1 excel clean -Doc 数据.xlsx -Sheet 数据 -Column 金额 -To number
woc.ps1 excel clean -Doc 数据.xlsx -Sheet 数据 -Column 日期 -To date -Year 2025
woc.ps1 excel clean -Doc 数据.xlsx -Sheet 数据 -Columns "站点" -NoSpaces
woc.ps1 excel fillblanks -Doc 数据.xlsx -Sheet 数据 -Column 水位 -With above
woc.ps1 excel dedupe -Doc 数据.xlsx -Sheet 数据 -Columns "站码,日期"
woc.ps1 excel replace -Doc 数据.xlsx -Sheet 数据 -Column 单位 -Find "水利局" -Replace "水利水电勘测设计院" -Whole -DryRun
woc.ps1 excel replace -Doc 数据.xlsx -Sheet 数据 -Column 单位 -Find "水利局" -Replace "水利水电勘测设计院" -Whole
woc.ps1 excel pivot -Doc 数据.xlsx -Sheet 数据 -Range A1:F2000 -Rows "站点" -Columns "月份" -Agg "流量:sum,水位:average" -Name 站点月汇总
woc.ps1 excel freeze -Doc 数据.xlsx -Sheet 数据 -Cell A2
woc.ps1 excel cformat -Doc 数据.xlsx -Sheet 数据 -Range D2:D500 -Rule ">" -Value 1000 -FillColor "#FFC7CE"
woc.ps1 excel validate -Doc 数据.xlsx -Sheet 数据 -Range H2:H200 -List "是,否,待定"
woc.ps1 excel table -Doc 数据.xlsx -Sheet 数据 -Range A1:F21 -Name 站点表
```

**纪律**：`clean`/`deletewhere`/`dedupe` 是真改真删（行号会变），先 `snapshot`，需要留底先 `save -As`；每步看返回的 `changed/notReadable/deleted/errors`；`pivot` 结果直接回，图表数据要同表。`-Casing` 是大小写，`-Case` 是搜索开关；`-Cond` 是条件，`-InValues` 是 in 列表。

### `format` 的 items 格式（每块不同格式）

```json
{"items":[
  {"sheet":"Sheet1","range":"A1:C1","bold":true,"size":"16","fillColor":"#D9E1F2","halign":"center","borders":"grid"},
  {"sheet":"Sheet1","range":"A2:C5","numberFormat":"0.00","borders":"grid"},
  {"sheet":"Sheet1","range":"A2:A5","color":"#C00000","bold":true},
  {"sheet":"Sheet1","range":"A7:C7","font":"黑体","size":"12","italic":true}
]}
```

每块字段与命令行格式项同名（`font/size/bold/italic/underline/color/fillColor/halign/valign/wrap/numberFormat/colWidth/rowHeight/borders`）；`range` 内可用分号并多个区域；关掉某项用 JSON `false`，命令行用 `-NoBold/-NoItalic/-NoUnderline/-NoWrap`。返回 `{items:[{sheet,ranges:[{range,applied}]}],count:n}`；每块无格式项报 `BAD_ARGS`。

### 大表效率纪律（几千行以上）

1. 连续数据拼成 `values` 块一次写，绝不逐格 item。
2. 整列公式用 `fill`，不用 `write` 逐行。
3. 快照限定范围 `snapshot -Sheet 数据表`，避免全簿大文件。
4. 读大表用 `-Profile` 或局部 `-Range`；写/restore 自动挂起重算与屏幕刷新，批末一次重算。

## Excel 格式项（`format`）

| 参数 | 取值 | 说明 |
|---|---|---|
| `-Font` / `-Size` | `仿宋` / `12` | 字体 / 字号（磅） |
| `-Bold` `-Italic` `-Underline` | 开关 | 只写开关表示打开；关闭用 `-NoBold/-NoItalic/-NoUnderline`，不要写 `-Bold:$false` |
| `-Color` `-FillColor` | `"#C00000"` / `"#DDEBF7"` | 字色 / 底色 |
| `-HAlign` | `left\|center\|right\|justify` | 水平对齐 |
| `-VAlign` | `top\|center\|bottom` | 垂直对齐 |
| `-Wrap` | 开关 | 自动换行（关闭用 `-NoWrap`） |
| `-NumberFormat` | `"0.00"` / `"0.0%"` / `"yyyy-mm-dd"` | 数字格式 |
| `-ColWidth` / `-RowHeight` | `12` / `20` | 列宽（字符）/ 行高（磅） |
| `-Borders` | `grid\|thick\|none` | 全边框 / 粗边框 / 去边框 |

## 恢复与冲突（必须遵守）

- **单批自动回滚**：`write`/`fill`/`replace` 返回 `preSnapshot.path`（本批写入区域的日志，`format:"journal"`）。改坏了先 `diff -Doc <路径> -Since <preSnapshot.path>` 核对，再决定 `restore -Since <preSnapshot.path>`；需要加 `-Cells "表!C2"` 时按点名单格回滚，避免整块覆盖。
- **日志范围**：批次日志只覆盖本批写入区域，不清理别处新增；不含公式联动。要看公式联动或整簿变化，使用显式 `snapshot` 后 `diff`/`restore -Since last`。
- **归属校验**：日志默认按工作簿路径分目录，但显式传入其它簿或旧日志时仍须核对工作簿标识/归属；归属不明、缺少写入前或写后证据的旧日志，按冲突处理或只做预览，禁止直接写入。
- **人工继续修改**：只恢复“本批写过且之后没有被别人继续改”的单元格。若当前值既不是写入前值也不是写后值（公式按公式本身比较，重算结果不算人工编辑），视为冲突；有冲突时暂停恢复，列出冲突清单让用户决定，禁止整块覆盖或强行写回。
- **结构改动**：插删行列、改表名等结构操作先 `snapshot`；恢复前核对当前表结构和地址，不能确认对应关系就暂停，必要时在副本上验证。
- **统一停止条件**：返回冲突、`ANCHOR_MISSING`、目标关闭、写入结果未知或人工改动都停止后续写入并报告；不盲目重试/重发。

## 典型工作流

1. **接管**：`status` → `open -Doc <路径> -Show`（不存在时停下，不自动创建；新表用显式 `new`）→ `read` 概览 → 需要数据再 `read -Sheet` / `-Range`。
2. **定位**：`search -Text` 找格与上下文；用户说“就改我选的这块”用 `selection`。
3. **改表**：`write`/`fill` 自动落批次日志（返回值 `preSnapshot.path`）→ 比对 before/after → `diff -Since <path>` 归因 → `render` 抽查 → 用户确认后 `save`。改坏了按上方恢复与冲突规则处理。
4. **改结构**：`rows`/`cols` 插删行列（先 `snapshot`）→ 重读 → 再写值/公式。
5. **校审指认**：`comment -Cell` → `render` 看角标 → `comment -Action list` 复核。
6. **排版**：`format` → `autofit` → `render`。
7. **新表**：`sheet -Action add -Name 汇总` → `write` → `calc` → `render`；新建整个工作簿用 `new`。
8. **图表**：`chart -Action add ...` → `render -IncludeCharts` 目检；改已存在图的轴用 `chart -Action axis -Index n ...` 并核对 `xAxis`/`yAxis` 与 `notes`。
9. **收尾**：用户确认后 `save`；默认 `finish -Doc <路径>` 保持打开（不带 `-Cell`）。用户明确要求关闭时才 `close -Doc <路径>`，未保存关闭仅 `-Save` 或 `-Discard`。

## 常见错误与处置

| 错误码 / 现象 | 处置 |
|---|---|
| `NO_APP` | 没装 WPS 或 KET COM 未注册；手动开一次表格，查 `doctor` |
| `NOT_OPEN` | 路径与实际打开不一致（另存后按新路径）；先 `status`；`open` 不创建新簿 |
| `DOC_CLOSED` | 协作期间被关闭（用户或显式关闭）；不静默继续；用户确认后显式 `open -Doc`；不自动复活 |
| `READONLY` | 被占用或只读；问用户，不强写 |
| `ANCHOR_MISSING` | `expect` 与当前显示不符；整批未改；重新 `read` 核对 |
| `BUSY` / `TIMEOUT` | 用户编辑中或对话框挡着；等用户停手/关对话框，不连发 |
| `DAEMON_BUSY` | helper 忙或卡 COM；等上一条结束/关对话框，或 `serve -Action reset` 后重发 |
| `write` 报 rolled back | 批中途失败已自动还原；看错误，通常用户正在编辑，重试或分小批 |
| `replace` 返回 `changed:0` 但有 `numericMatchesLeftAlone` | 命中数字/日期格，有意不改成文本；要改数值用 `clean -To number`/`write`，或先 `clean -To text` 再替换 |
| `pivot -Group` 返回 `groupMode:"failed"` | 日期列是文本；按 `notes` 加 `=YEAR()`/`=TEXT()`/季度辅助列后按辅助列透视；辅助列建完不能删 |
| `replace` 第二次还命中 | 规则自匹配；一次调用只插一遍，需幂等就改规则或先 `snapshot`/`diff` |
| 进程变多 | 先 `status`；只清无窗口自建实例，绝不按映像名杀进程；汇报进程数 |
| 更完整排查 | 见 [excel-quirks.md](excel-quirks.md) |
