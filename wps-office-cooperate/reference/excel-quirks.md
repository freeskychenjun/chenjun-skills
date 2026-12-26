# WPS 表格 ≠ Excel：实测差异表（v0.1）

> **当前交互口径（2026-12 文档修订，未发版）**：下方历史实测条目保留原样；调用规则以 [SKILL.md](../SKILL.md) 与 [excel.md](excel.md) 为准。重点：`finish -Doc <路径>` 保持打开且不带 `-Cell`；`close` 的未保存关闭只用明确 `-Save` 或 `-Discard`；用户关闭后返回 `DOC_CLOSED`，不静默重开；写批次用 `batch -StopOnError`；`restore` 遇到归属不明或人工继续修改按冲突暂停，禁止整块覆盖。

本机实测环境：WPS Office **12.1.0.29161**（无微软 Office），`KET.Application`（注册为 `KET.Application.9`，`Excel.Application.12` 也被 WPS 接管指向同一引擎）能跑通 Excel 对象模型的常用子集，但"脾气"不同。下表每条都是 2026-10-24 在这台机器上跑出来的。

| 现象 | 实测表现 | 正确写法 |
|---|---|---|
| `Application.Name` 冒充 Excel | `Name="Microsoft Excel"`、`Version="12.0"`、`Build="29161"`、`Path=...\Kingsoft\WPS Office\...`（与 Writer 冒充 Word 同款） | 判断套件看 `Path`（含 `Kingsoft` 即 WPS）或 `Build`，**不要**看 `Name`/`Version` |
| ProgID 与附着 | `KET.Application` 可 `Marshal.GetActiveObject` 附着运行实例；`ET.Application` **未注册**（不存在这个 ProgID） | 附着/创建一律 `KET.Application`；本 skill 不用 `Excel.Application` 创建实例（装了真微软 Excel 的机器上会开错程序） |
| `xlSheetVisible = -1` 不是 1 | `ws.Visible` 返回 -1（Excel 枚举习惯），按 `==1` 判会把所有表读成隐藏 | 可见判定写 `vis=="1" || vis=="-1"` |
| `SaveAs` 之后工作簿换身份 | `save -As test.xlsx` 后 `FullName` 变成新路径，原来的 `test.csv` 身份消失，按旧路径 `close` 报 `NOT_OPEN` | 另存后一律按**新路径**继续操作；`status` 可查真身 |
| 写块数组必须 0 基、精确尺寸 | `Range.Value2 = new object[nr+1, nc+1]`（按读回的 1 基习惯造）**不报错但数据不落位** | 写：`new object[nr, nc]` 0 基精确尺寸；读回的 `Value2`/`Formula` 才是 1 基 `object[,]` |
| `Range.Text` 多格区域拿不到东西 | 多格 range 的 `Text` 返回空；单格才有显示文本 | before/after 用单格取；块写入的 after 靠 `read`/`render` 复核 |
| 渲染只能走剪贴板 | 表格没有 Word 的 `Pages(n).EnhMetaFileBits`；`Range.CopyPicture(1,2)` → 剪贴板 → GDI+ 存 PNG 可用（本 skill 的 `render`） | 渲染期间剪贴板内容会被清掉（渲染后主动 `Clipboard.Clear()`）；别在用户刚 Ctrl+C 的瞬间渲染 |
| `Image.FromFile` 持文件锁 | 缩放时在 `using` 内 `File.Delete(原png)` 会失败、返回旧路径 | 先释放源图再动文件 |
| 外部修改不进撤销栈 | COM 写入不产生撤销记录，且会清空用户已有的撤销历史 | 写前 `snapshot`；写后比对 before/after + `diff`；重要数据先 `save -As` 备份 |
| 关最后一份工作簿静默杀实例 | 与 Writer 同款：最后一个 workbook 关掉后实例已死但不抛异常 | 操作前校验 `Workbooks.Count`；`close` 在无工作簿时 `Quit()` 并回报进程数 |
| 每次 `CreateInstance` 都是新实例 | 与 Writer 同款 | 先 `GetActiveObject("KET.Application")` 附着，没有再创建 |
| PS 5.1 单元素数组经函数返回被展开 | `return @($parsed.items)` 单元素时调用方拿到标量，helper 报 "items must be an array" | 函数内 `return ,@(...)`；序列化后再由 helper 校验 |
| 透明加密环境下落盘为密文（环境相关，不是默认假设） | 在已启用 DGS 的机器上，`save` 出的 xlsx 头部 `17 DA 5F A0 16 33 CD 9A`，`zipfile` 报 BadZipFile；WPS 自己读写渲染一切正常 | 仅在已确认环境或返回明确提示时按 [encryption.md](encryption.md) 说明交付限制 |
| 公式跨保存持久、`Text` 反映计算值 | 写 `=AVERAGE(...)` 后立刻读 `Text`/`Value2` 即为算好的值；保存重开后公式与值都在 | 校验公式结果直接看 write 返回的 `after` |
| `SetSourceData` 对单列数据方向猜错 | 单列 range 传给 `Chart.SetSourceData` 会把**每一行当一个系列**（135 行=135 条线）；v0.4 实战首例踩中 | 建图用**显式系列**：`SeriesCollection().NewSeries()` 后分别设 `Values`/`XValues`/`Name`；add 返回 `seriesCount` 供核对；两列数据（时间+值）让横轴成为真时间轴 |
| 写入的日期字符串被自动转序列值 | `"2026-10-24 12:00"`、`"10-18 22:00"` 经 Value2 写入即变日期序列（read 回显 46319.5 之类） | 通常正合适（画图横轴可用）；显示需配 `-NumberFormat "yyyy-mm-dd hh:mm"`；要纯文本得前置 `'` 或事后把该格格式设为文本 |

| `Workbook.ActiveWindow` 常为 null | 簿不是当前活动簿时 `wb.ActiveWindow` 返回空，读 `.Caption` 抛异常（v1.11 探针）；`wb.Windows(1).Caption` 读写都正常 | 窗口标题统一走 `wb.Windows(1).Caption`，`ActiveWindow` 只当兜底 | 2026-10-30 v1.11 探针 |
| `Application.StatusBar` 在表格侧**可读写、且真的显示** | 赋值后能读回，且截图里状态栏出现 `AI 正在协作：…` 那行（Writer 侧只写不读也不渲染，别混）；写 `False` 交还 WPS | 接管提示 `hint` 用它显示"AI 正在做什么"；清空写 `false` | 2026-10-30 v1.11 探针 + 截图 |
| 窗口标题可写，且只影响窗口 | `wb.Windows(1).Caption = "〔AI接管中〕 <名>"`（WPS 12 标签页从右截断，标记放前面） 不改单元格、不进撤销栈、不改变 `saved` | `hint` 的接管标记；`close -Doc`/`finish -Doc` 写回 `wb.Name` 还原 | 2026-10-30 v1.11 探针 |

## 边界与未验证

- 只在 **12.1.0.29161** 上验证过；其它 WPS 版本先 `doctor` + 小工作簿试。
- 未验证：图表操作（v0.1 未做 chart 命令）、数据透视表、多单元格数组公式、合并单元格上的写行为、用户正在编辑同一格时的并发写入（BUSY 场景只映射了拒绝码）。
- `comment -Action delete` 只支持 `-All`（逐条删除留给下版）。
- `Excel.Application` 附着回退未启用：本机两者同引擎无差别，但装了真微软 Excel 的机器上行为未定，所以创建实例只认 `KET.Application`。

## v1.16 补充（2026-11-01 实测）

| 现象 | 实测表现 | 正确写法 |
|---|---|---|
| `Range.CopyPicture` **不含浮动图表** | 5 张图的表 `render -Range A1:H40`，PNG 里一张图都没有（单元格区域正常） | 用 `render -IncludeCharts`：helper 逐张 `ChartObject.CopyPicture` 取位图，按 `Left/Top/Width/Height`（px/点由基准图宽度自校准）合成到单元格图之上 |
| `ChartObject.CopyPicture(1,2)` 可用 | WPS 12 上直接取图表位图成功（`Chart.CopyPicture` 作兜底；`Chart.Export` 未采用——在已确认透明加密环境中 WPS 写盘可能被加密成密文，读不回来） | 取图一律走剪贴板，落盘由 helper 用 System.Drawing 完成 |
| 图表合成要避开"文件占用" | `Image.FromFile(scratch)` 还开着时往同一路径 `Save` 会报 GDI+ 一般性错误 | 单元格基准图先写临时文件，合成结果写最终路径，最后删临时文件 |
| `Workbooks.Add()` + `SaveAs` 造新簿可行 | `new` 落盘后立即 `saved:true`，后续 write/chart/render 全部正常 | 新簿走 `new`；`open` 对不存在的路径报 `NOT_OPEN`（不会替你新建） |
| `SaveAs` 到已存在且**正打开**的路径会失败 | 文件被 WPS 锁住，`File.Delete` 报"正由另一进程使用" | `new -Overwrite` 先 `FindOpen` 判占用，占用时报 `IN_USE`，让调用方先 `close` |

## v1.17 补充（2026-11-02，来自另一台机器的实战反馈）

| 现象 | 实测表现 | 正确写法 |
|---|---|---|
| `wb.ActiveSheet` **不可靠** | 同一分钟内 `open` 报 Sheet2 active、下一条命令看到 Sheet1；窗口显示与 `ActiveSheet` 也会不一致（反馈方 3 表工作簿实测）。它是 `chart`/`render`/`write` 无 `-Sheet` 时的兜底目标 | v1.17 起统一走 **`wb.Windows(1).ActiveSheet`**，取不到才退回 `wb.ActiveSheet`；要确定性就永远显式带 `-Sheet` |
| 包装层**静默丢弃参数** | v1.16 及更早：`chart` 分支没转发 `$Sheet`，图表永远建到 ActiveSheet，还返回 `ok:true`；`chart list/delete` 同样绑 ActiveSheet ⇒ 落错表后无法自救（反馈方为此耗 ~6 min，最后用裸 COM 删图） | v1.17：chart 全部 action 转发 `-Sheet`；新增 `chart -Action list -All` 跨表扫描；并对所有命令做**参数消费校验**（stderr `WARN ignored parameter ...`） |
| cmd.exe 层**改写参数** | `woc.cmd excel fill -Formula "=A15^1.5"` → 子进程收到 `A151.5`；`"=1+1"` → `1+1`。`^` 是 cmd 转义符，以 `=` 开头的裸 token 也会丢 `=`。**batch 内部无法修复**（拿到时已坏） | 用 **`scripts\woc.ps1`**（PowerShell→PowerShell，不经 cmd 解析）；或直接 `powershell -Mta -File excel.ps1`；公式内容走 `-Items` JSON |
| PowerShell **双引号插值**吃 `$` | `-Formula "=$B$5*2*SQRT(2*$B$6)*B15"` 里 `$B`/`$6` 被当变量 → `=*5*2*SQRT(2**6)*B15`，WPS 报 `0x8FE3000B`（不是语法错，是 HRESULT，很难看出） | 含 `$` 的公式用**单引号** `-Formula '=$B$5*...'` |
| `chart` 建完**无法移动/缩放**（v1.16 及更早） | 尺寸写死 `Add(left, top, 480, 300)`；125% 缩放下 480 pt ≈ 800 px，放在右侧会被窗口裁掉，只能删了重建（反馈方重建 2 轮 4 张图） | v1.17：`-Width/-Height` + `-Action move -Index n [-Anchor X] [-Width] [-Height]`；实操建议图表默认放内容下方，别放右侧 |
| `chart` **只能单系列**（v1.16 及更早） | 取「第一列=x、最后一列=值」，`-Range A14:E25` 只画一列 | v1.17：第 2..N 列各一条系列（表头作系列名、多系列自动出图例），并支持 `-XTitle/-YTitle` |
| 没有「激活工作表」原语（v1.16 及更早） | `sheet` 只有 list/add/rename/delete，agent 只能裸 COM `Worksheets.Item(n).Activate()`（违反铁律 0） | v1.17：`sheet -Action activate -Name X` |

## v1.18 补充（2026-11-02，三端参数校验 + 颜色通道 + 窗口归属）

| 现象 | 实测表现 | 正确写法 |
|---|---|---|
| **`-Color` / `-FillColor` 红蓝互换**（v0.1–v1.17 一直存在） | COM 的 `Font.Color` / `Interior.Color` 低 24 位是 **BGR**（`R + G*256 + B*65536`），而旧 `ColorFrom` 返回的是 System.Drawing 的 ARGB 掩码（RGB），于是 `-Color "#FF0000"` 渲染成**蓝色**、`"#0000FF"` 渲染成**红色**。2026-11-02 用红/蓝/绿三格对照图抓到的；Word 侧 `WpsHelper.cs` 一直是 `r + g*256 + b*65536`（正确），只有 Excel 侧写反 | v1.18 已改为 `r \| (g<<8) \| (b<<16)`；写颜色前想核对可读回 `Range.Font.Color`（纯红应为 **255**，纯蓝 **16711680**） |
| **WPS 12 的窗口属于 `wps.exe`，不是 `et.exe`** | 另一台机器实测（1536×864 / 125%）：`et.exe` 存在但 `MainWindowHandle = 0`；真正带窗口的是 `wps.exe`。想用 `PrintWindow` / `GetWindowRect` 抓整窗必须先按 `wps.exe` 找窗口 | 抓窗：`Get-Process wps | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1`；但**优先用 `render -IncludeCharts`**，不要截屏 |
| 窗口尺寸 ≠ 屏幕尺寸 | 125% 缩放下 480 pt ≈ 800 px；1536 px 宽的屏，A–F 列占 ~1030 px，右侧只剩 ~500 px ⇒ 按 `-Anchor G4` 建 480×300 的图会被窗口右缘裁掉 | 图表默认放**内容下方**（A 列起）；或用 `chart -Width/-Height` 缩到 ≤400 px 再放右侧 |
| 参数被静默丢弃 | 包装层把 `$PSBoundParameters` 转成 JSON，绑定了却没转发进 request 的参数会**无声消失**（`chart -Sheet` 就这样把图建到了活动表） | v1.18 起三端共用 `scripts\param-check.ps1`：未消费参数在 **stderr** 打 `WARN ignored parameter -X for command "Y"`；`WOC_NO_PARAMCHECK=1` 可关 |

## v1.20 补充（2026-11-02，数据操作 / 透视表 / 成品感 / 图表次轴实测；WPS 12.1.0.29161）

| 现象 | 实测表现 | 正确写法 |
|---|---|---|
| **`Range.Columns(c).NumberFormat` 整列格式不一致时返回 Null** | 表头是 `General`、数据格是 `@`/`yyyy-mm-dd` 时整列取回空，于是"按显示格式判日期"整列判定失败、日期被当序列号（45717）返回 | 先取整列；为 Null 就抽样第 2 / 中间 / 末格 `Cells(r,c).NumberFormat`（每列 3 次 COM），过半数命中 `[ymd年月日]` 且非 `0.0`/`General` 才算日期列 |
| **单列块写必须含表头格** | `Columns(c).Value2 = new object[rows,1]` 若 `[0,0]` 留空，**表头被写空**（实测 `clean`/`fillblanks` 曾把 C1 "level" 清掉） | 0 基数块的第一格填回 `grid[1,c]`；每次冒烟都回读 A1/表头 |
| **`PivotCaches().Create` 只能两参** | `Create(1, source)` + `cache.CreatePivotTable(dest, name)` 两参可行；3/4 参报错。结果读 `TableRange1`（实测 wai zhou 合计 **5100** 正确） | 不写具名 4 参；默认落新表 A3；`AddDataField(field, caption, -4157)`（count -4112 / avg -4106 / max -4136 / min -4139） |
| 透视表源区域有空表头即拒 | 点名列字母抛 `BAD_ARGS`（透视表要求每列都有名字） | 先补表头；`DataRange.Cells(1,1).Group(Periods:[…])` 按月/季/年分组失败只记 NOTE 不抛错 |
| **`ws.Sort` 排序可用** | `SortFields.Clear/Add(Key,SortOn:0,Order,DataOption:0)` + `SetRange` + `Header=1` + `Apply()` 实测降序生效；排序**带着公式与格式一起搬**（`=D2*2` 跟着行走） | 用 `ws.Sort`，不要"读出来排完写回"（后者会破坏公式联动） |
| **`AutoFilter` + `SpecialCells(12)` 可用** | `AutoFilter(Field, Criteria1: string[], Operator: 7)` 生效；`SpecialCells(12).Cells.Count - 1` 数可见行正确（实测 4/20） | 筛选是**隐藏**不是删除；`filter -Action clear`（`ShowAllData` + `AutoFilterMode=false`）复原 |
| **`ListObjects.Add` 可用** | `ListObjects.Add(1, range, Type.Missing, 1)` 建表成功；`table.Name`/`TableStyle` 可写；重复调用需 `app.Intersect` 判"这块已是表" | 表名唯一且不含空格；只改样式时不要重建 |
| **`Windows(1)` 冻结窗格可用** | `ws.Activate()` → 关旧冻结/拆分 → `ScrollRow/Column=1` → `SplitRow/SplitColumn` → `FreezePanes`，回读 `splitRow=1, freezePanes=true` | 三道重试（窗口非活动时 WPS 拒绝）；`-Action remove` 置 `FreezePanes=false, Split=false` |
| **`FormatConditions` 便捷方法全部可用** | `Add(1,5,"=1000")`、`AddColorScale(3)`、`AddDatabar()`、`AddTop10()`、`AddUniqueValues()`、`Type:10`(blank)、`between`(Type 1 + Formula2) 逐条实测 `count` 递增 1→6 | 阈值规则的 `Formula1` 要写成 `="文本"` 或 `=数字`；`clear` 走 `FormatConditions.Delete()` |
| **`Validation.Add(3,1,1,"a,b,c")` 可用** | 下拉列表落地；列表值是逗号拼接，**>255 字符或值本身含逗号会坏** | 本命令已拦 255 上限并报错；值含逗号属未做缺口 |
| **组合图 + 次坐标轴可用，`Axes(2,2)` 首次可能为 Null** | 先建完所有系列，再逐条 `SeriesCollection(k).ChartType=65` / `AxisGroup=2`；`chart.Axes(2,2)` 第一次取回 Null，重试 2 次可得；双轴、右轴刻度 0–160、图例位置、数据标签实测全部生效 | 标题按 dsh-office `4736-4753` 重试：第 3 次（attempt==2）改 `SetElement(2)` 再设 `ChartTitle.Text` |
| `render -Overview` 拼图可行 | 每表 `UsedRange.CopyPicture` 出临时 PNG → GDI+ 拼 2 列 + 表名标签；两表实测 **1260×595** | 临时子目录 `out\overview-parts` 拼完即删；缩略图按 `-Width/2` 算格宽 |
| **关掉同一实例里最后一份工作簿会连坐** | 冒烟时先 `close` 无关簿，随后对测试簿的每条命令都报 `DOC_CLOSED`（整个实例已退出） | 同一实例只留一份在用工作簿；先 `save`，或随时 `open` 重新打开 |
| 经 cmd/PowerShell 传**空字符串**会变成"缺参数" | `excel write -Cell C5 -Value ""` 报 `Missing an argument for parameter 'Value'` | 清空格改用 `write -Items`（JSON 里 `"value":""`） |
| **表（ListObject）覆盖区域内 `Range.AutoFilter` 报 `E_ACCESSDENIED`（0x80070005）** | 先 `table` 建了 A1:F21，再 `filter -Column site -InValues …` → `UnauthorizedAccessException: 拒绝访问`；同一区域的 `sort`/`dedupe`/`deletewhere`/`fillblanks` 全部正常（实测 2026-11-02） | 先筛选再建表，或先删表；helper 已把该异常翻成 `COM_ERROR` 并说明原因（不要在表内反复试 filter） |

## v1.31 补充（2026-11-02，内存块替换 / 透视表日期分组实测；WPS 12.1.0.29161）

| 现象 | 实测表现 | 正确写法 |
|---|---|---|
| **`Range.Replace` 会把刚替换进去的文本再替换一遍** | `P` → `P-` 落到 `P--`（同一调用内二次命中）。dsh-office `helper/OfficeHelper.cs:5045-5065` 实测同源；本机 WPS 12.1.0.29161 一样 | **不要用 `Range.Replace`**。`replace` 走"块读一次 → 本地逐格替换 → 块写一次"：遍历原始字符串、游标移到插入文本**之后**，`PP → P-P-`（单遍），并顺带给出 `samples[].before/after`、`byColumn`、`-DryRun` 清单 |
| 逐格写回会触发整簿重算 | 几百格一次一格的 `Value2` 写入，WPS 每写一次重算一次 | 写回期间 `PerfOn()`（`Calculation=-4135` + `ScreenUpdating=false`），一次性重算；连续列合并成一行 run 用 1×N 块写（0 基精确尺寸） |
| **数字列里的"匹配"不能改成文本** | `-Find "0" -Replace "9"` 打 `10/20/30` 这类数字列时，若按文本重写，整列会从数字变文本（后续求和、排序、图表全变味） | v1.31 起**只替换字符串格**：数字/日期/布尔/错误格只计数（`numericMatchesLeftAlone` + `numericNote`），不写 |
| 公式格不能写值 | 块写会把 `=D2*2` 变成静态值 | 一次读 `Range.Formula`（1 次 COM）判断哪些格以 `=` 开头，这些格跳过并计入 `formulaCellsSkipped`（实测 5/5 跳过） |
| **WPS 原生支持透视表按日期分组** | `PivotField.DataRange.Cells(1,1).Group(Start:true,End:true,Periods:[false×4,月,季,年])` **可用**：24 个月数据 → 12 / 4 / 2 个行项，合计 8580 不变（月 110…1320、季 660/1650/2640/3630、年 780/7800，均与手算一致） | 直接用原生 `-Group "日期:month\|quarter\|year"`，**不需要**辅助列降级；`Periods` 是 7 元素布尔数组，`xlMonth=4 / xlQuarter=3 / xlYear=2` 的位置分别对应第 5/6/7 位 |
| 文本日期分组会抛中文异常 | `@` 格式的 `2024-01-15` 走 `Group()` 抛 `选定区域不能分组。`（连异常都不抛的混合列也可能静默不分组） | 分组前后各读一次 `PivotTable.RowRange.Rows.Count`，行项数没变少即判 `groupMode:"failed"` 并给出辅助列配方；`-Group` 省略时 `groupMode:"none"` |
| 辅助列（降级路线）实测可用 | `=YEAR(A2)` 逐行公式列做 `-Rows` → 2024 780 / 2025 7800 / 总计 8580，与手算一致 | 辅助列 `年份 =YEAR(日期)`、`月份 =TEXT(日期,"yyyy-mm")`、`季度 ="Q"&ROUNDUP(MONTH(日期)/3,0)`；**它是透视表的数据源，建完不能删**；多年度"季"要年+季两列 |
| `addcol`/`fill` 的公式是**整块同一份** | `body.Formula = "=YEAR(A2)"` 对整列写同一串，不会像手工填充那样按行相对引用（实测：整列都是 `=YEAR(A2)`） | 需要逐行不同公式时走 `write -Items`（每格一条 `formula`），或先写 `=YEAR(A2)` 再在 WPS 里填充；`replace`/`pivot` 的辅助列配方要按这条来 |

## v1.46 补充（2026-12-14，批次快照改日志）

| 现象 | 实测表现 | 正确写法 |
|---|---|---|
| **每条 `write` 都落一份整表批次快照**（v1.45 及以前） | 真实 113 万格的表：每条 `write` 的 `batchN.json` 14.9 MB（一张大表），20 条 write 就是 300 MB；`diff` / `restore` 对着它每次都要整表读一遍（8.0 s / 16.3 s） | v1.46 起批次记录只存本批写入的区域（`format:"journal"`，真实文件上 225 字节）；`diff -Since <批次>` 0.7 s、`restore -Since <批次>` 9.3 s |
| 日志的回滚范围比整表快照窄 | `restore -Since <批次>` 只写回本批写过的区域，**不清空**批次之后别处新增的格；`diff -Since <批次>` 只比这些区域，公式联动不在其中 | 只想撤本批就用批次日志；要「连别处新增的一起清掉」或要看联动，先 `snapshot` 再干活、用 `-Since last` |
| `-Cells` 点名的格不在日志里 | 批次日志只知道本批写过的区域 | 这种格不动，报在 `notInJournal`；要按格回滚到更早的状态用整表 `snapshot` |
| 旧的整表批次文件 | v1.45 及以前落盘的 `batchN.json` 没有 `entries` 字段 | 仍可 `diff` / `restore`（按字段识别格式） |

## v1.45 补充（2026-12-14，大表提速实测；WPS 12.1.0.29690）

起因：用户反馈"在线处理数据量大的 Excel 文档总是很慢"。定位到快照 `CaptureBook` 对**每个非空单元格**做 2 次 COM 往返取地址，于是 `snapshot` / `write` / `fill` / `replace` / `diff` / `restore` 的成本都是 O(非空格数) 而不是 O(表数)。下表每条都是在这台机器上跑出来的，夹具是 `docs/perf/make_big.py` 生成的合成簿（`Big` 表 N 行 × 12 列、最后一列是公式）。

| 现象 | 实测表现 | 正确写法 |
|---|---|---|
| **快照逐格取地址**（v1.44 及以前） | `range.Cells[i,j].Address[false,false]` 每个非空格 2 次 COM 往返，实测 **1.86 ms/格**：6 万格 `snapshot` 106.7 s、`write` 改 1 格 105.6 s（每条 write 自动拍整表批次快照）、`diff` 117.7 s、`restore` 114.1 s；12 万格四条全部撞包装层 180 s 读超时直接 `TIMEOUT`（`-TimeoutSec 600` 实测 225.0 / 223.8 / 239.1 / 237.0 s） | v1.45 改为整块读值与公式 + 本地拼地址（`range.Row`/`range.Column` + `ColLetter`）：6 万格 2.50 / 2.38 / 2.56 / 2.60 s，12 万格 2.56 / 2.52 / 2.85 / 2.69 s，60 万格 3.57 / 3.53 / 4.79 / 4.64 s。新旧快照逐格对账 56,136 格一致、文件字节数相同 |
| **超时后回退一次性进程把负载翻倍**（v1.44 及以前） | 守护进程忙时连不上管道，包装层回退到一次性 helper 重做同一件事：12 万格实测 `snapshot` 超时后，下一条 `write` 又起一个 `EtHelper.exe` 跑了 206 s 再超时，两个 helper 同时压 `et.exe` | v1.45 起发现本构建的 helper 进程还在就直接报 `DAEMON_BUSY`（退出码 2），不再回退一次性进程重做（实测：3 万写项的 `write -TimeoutSec 3` 占住守护进程后，下一条 `status` 25 s 后报 `DAEMON_BUSY`；期间 `Start-Daemon` 试拉的 2 个常驻 helper 连不上、约 4 s 内自行退出）；等上一条结束、关掉对话框，或 `serve -Action reset` |
| **`restore` 逐格写回**（v1.44 及以前） | 每个差异格 `ws.Range(addr)` + 读旧 `Formula` + 写 = 4 次 COM | v1.45 把相邻同类的格（公式与值分开）合并成块：每块 3 次 COM，写前仍读一次旧 `Formula`，中途失败按块回滚；单格保持标量写入 |
| **`search` 逐命中取地址**（v1.44 及以前） | 每个命中 `used.Cells[i,j].Address` 2 次 COM 往返，`-Max` 给大时是 O(命中数)：60 万格搜常见词（50,032 命中）实测 **133.8 s** | v1.45 命中地址本地算（原点 + 偏移）：同一查询 **6.4 s**，命中数与首格一致。默认 `-Max 50` 时本来就便宜，给大 `-Max` 前先想清楚要多少 |
| **`clean` / `fillblanks` 在公式列上逐行问 `HasFormula`**（v1.44 及以前） | `clean` 每个变化行 3 次 COM、`fillblanks` 每个空格 2 次 | v1.45 一次整列 `Formula` 读判定公式格（`=` 开头，或错误码——与 `replace` 同口径），连续的非公式格 / 空格按块写回 |
| **公式没变的格也会被 `restore` 重写**（v1.45 之前） | 改 1 个来水值会联动三千多个公式格，`restore` 把它们原样重写一遍：真实 113 万格、40 万公式的表上回滚 1 格实测 **83.8 s**，而且重写同一公式也回不到快照里的旧缓存值 | v1.45 起公式没变的格不写，同一文件 **16.3 s**；`restored` 只数真正改过内容的格 |
| **文件里缓存的结果陈旧时，回滚后 `diff` 不会归零** | 真实文件实测：回滚后 `diff` 仍报 3,202 处，全是"公式没变、值变了"——文件存的公式结果与公式算出来的不一致，重算后自然对不上 | v1.45 起 `diff` 用 `recalculated` 把这类格单独计数并给一句 `recalculatedNote`；判断回滚是否成功看 `restored` 和非 `recalculated` 的那部分 |
| **大表的快照文件很大** | 真实 113 万格的表：一次 `snapshot` 落 **33.9 MB**，每条 `write` 的自动批次快照再落 **14.9 MB**（一张大表）——20 条 write 就是 300 MB，堆在 `%LOCALAPPDATA%\wps-office-cooperate\excel-snapshots\<key>\` | 需要时手工清那个目录；「批次快照只存本批写入区域」能同时解决体积与耗时（见 `docs/perf/` 研究报告，**未做**） |
| **多格区域取 `Range.Text` 是浪费** | WPS 对多格区域返回空串（见 v0.1），`write` 每个目标仍取 before/after 两次 | v1.45 只对单格取 `Text`；块写的 before/after 仍为空，用 `read`/`diff` 复核 |
| **外层 PowerShell 缺 `-Mta` 的 STA 税** | 裸启动 STA 1564 ms vs `-Mta` 91 ms；`powershell -File scripts\woc.ps1 …` 整条 2.3 s，外层加 `-Mta` 0.67 s，直接 `excel.ps1 -Mta` 0.42 s | 外层命令也带 `-Mta`（SKILL.md 的完整可跑形式已补） |
| `snapshot -Sheet` 的假告警 | `param-check` 按 `sheet` 找请求键，而快照命令写的是 `sheets`，每次报 `WARN ignored parameter -Sheet`；参数其实生效（只拍指定表 2.5 s） | v1.45 给 `snapshot` 命令加 `Sheet` 豁免 |

**边界已 A/B 对照**（同一夹具分别跑 v1.44 与 v1.45，逐条命令的 JSON 与每张快照逐格比对）：合并单元格、单格 used range、稀疏块、错误值、布尔值、文本以 `=` 开头、返回空串的公式——全部一致，restore 后逐格回到快照。**真实文件**（副本，113 万格 / 676,349 非空格 / 40 万公式 / 584 处合并单元格 / 缓存结果陈旧）已实测核心命令：v1.44 `snapshot` 181.2 s 超时，v1.45 全流程 0.8–16.3 s。**没有验证的**：用户昨天那条完整工作流；`docs/perf/` 里的研究报告列了完整清单。

## v1.47 补充（2026-12-14，chart 的 X 轴实测；WPS 12.1.0.29690）

| 现象 | 实测表现 | 正确写法 |
|---|---|---|
| **`Axes(1).TickLabels.NumberFormat` 设了不认** | 写 `NumberFormat` 不报错，但读回恒为 `General`；同一属性走 `NumberFormatLocal` 才真生效且可回读（实测 `m"月"` → 刻度显示 3月/4月…，回读 `m"月"`） | X/Y 轴刻度格式一律写 **`NumberFormatLocal`**；v1.47 的 `-XNumberFormat` / `-YNumberFormat` 已固定走它，回读也只报 `numberFormatLocal` |
| **`-NumberFormat` 只打数值(Y)轴** | 建散点图时传 `-NumberFormat "m月d日"`：Y 轴刻度变成日期格式（回读 `m"月"d"日"`），X 轴仍是 `G/通用格式` | 要管 X 轴用 `-XNumberFormat`（配 `-XAxisMin/-XAxisMax/-XMajorUnit`）；旧的 `-NumberFormat/-AxisMin/-AxisMax` 保留为 Y 轴别名、行为不变 |
| **`-Type line` 会把第 1 列当数据系列** | 折线图把数据区第 1 列也当成系列（Y 轴被撑到 0–18000），所以「折线图 + 类别轴」替代不了散点的 X 轴刻度 | 要按日期序列号刻度出月标签，用 `-Type scatter` / `scatterline`（数值 X 轴）+ `-XNumberFormat` |
| **`ChartObjects.Item(1)` 在 PowerShell 里报错** | `$ws.ChartObjects.Item(1)` 报「PSMethod 不包含名为 Item 的方法」 | 写 `$ws.ChartObjects(1)`（helper 内部用 `ws.ChartObjects().Item(n)`） |
| 未显式设刻度时回读的 min/max 不可信 | 自动刻度的轴上 `MinimumScale` / `MaximumScale` 读回 `0` / `2.5` 这类占位值，显式设过才回读真值 | 只在显式传了 `-XAxisMin/-XAxisMax/-YAxisMin/-YAxisMax` 时才信回读值；类别轴（折线/柱形）没有刻度，WPS 拒绝时记 `notes` 不中断 |


---

# 以下内容为 2026-12 从入口 SKILL.md 按原章节拆出的 Excel 详细说明（按需读），保留历史实测细节；当前交互口径以 SKILL.md 与 excel.md 为准。

## 原 Excel 命令速查完整说明

## Excel 命令速查

| 命令 | 参数 | 作用 |
|---|---|---|
| `doctor` | — | 自检：ProgID 安装/在跑、进程数、渲染能力、打开的工作簿 |
| `status` | — | 在跑的实例与工作簿清单（name / path / saved / readOnly / active），工作表概况 |
| `open` | `-Doc <路径> [-Show] [-ReadOnly] [-NoHint]` | 已开则复用，未开则打开（只打开已存在文件；路径不存在报 `NOT_OPEN`，显式新建用 `new`）；返回工作表清单与各自 usedRange。**v1.11 起自动给窗口标签打「〔AI接管中〕」接管标记**（`hint.caption`；用 `wb.Windows(1).Caption`，WPS 表格里 `wb.ActiveWindow` 常为 null） |
| `new` | `-Doc <路径> [-Show] [-Overwrite] [-NoHint]` | **新建空白工作簿并落盘**：`Workbooks.Add` + `SaveAs`（.xlsx/.xls/.csv/.xlsm 按扩展名选格式），已打开并打接管标记。文件已存在时拒绝（`EXISTS`），`-Overwrite` 才替换；**目标正开在 WPS 里则拒绝**（`IN_USE`，先 `close`）。`open` 对不存在的路径报 `NOT_OPEN`，要造新表用这条，**不要**再自己写 openpyxl |
| `read` | `-Doc` `[(-Sheet 名 \| -Range "Sheet1!A1:F40")] [-Profile]` | 不带选项=工作簿概览；带 Sheet=读该表 used range（值 + 公式）；`>60 行或 >15 列`自动改列概况，要局部全量用 `-Range`。**v1.29 概况增强**：每列多了 `letter/header`、`numbers/dates/texts/blanks/errors`、`dateFrom/dateTo`、`farAbove`（离群 q3+3·IQR、命中 ≤5% 才报）、`distinct/topValues/repeats`，以及 **`look:[…]`**（`n with stray spaces`、`n number(s) written as text`、`n date(s) written as text`、`mixed numbers and text`、`n error value(s)`）；顶层加 `dataRows/emptyRows/duplicateRows`；**日期列按 `NumberFormat` 判定、值直接从序列号转成 `yyyy-MM-dd`**；错误值改成 `#DIV/0!`/`#N/A`/`#REF!` 等可读码。**拿到概况先看 `look`，再决定跑哪条 `clean`** |
| `write` | `-Doc -Items <json>`（或单格 `-Cell B3 -Value x / -Formula "=..."`） | **批量写**（见下）：原子批、`expect` 锚校验、中途失败回滚，每格返回 before→after；**批内自动挂起重算+屏幕刷新，批末一次重算**（大表写几千格不产生重算风暴）。**v1.45**：多格区域不再空取 `Range.Text`（WPS 本来就返回空串），块写的 before/after 仍为空，用 `read`/`diff` 复核。**v1.46**：自动回滚记录 `preSnapshot` 只含本批写入的区域（`format:"journal"`），不再整表落盘；`restore -Since <它>` 只撤本批、不清空别处新增的格 |
| `fill` | `-Doc -Range D2:D5000 [-Sheet] -Formula "=B2*C2"` | **整列填公式**：首格写一次 + 原生 FillDown（2000 行约 2 秒，含进程启动）；比逐格 write 快几个量级，大表必用。**v1.29 起返回 `errors:[{cell,code}]`**（写完即告 `#DIV/0!` 这类错误格，不用等用户发现）。**v1.46**：`preSnapshot` 是只含填充区域的日志（v1.45 及以前是整表） |
| `replace` | `-Find "旧" [-Replace "新"]`（省略 = 删除）`[-Sheet] [-Range A1:F200] [-Column 表头\|字母] [-Whole] [-MatchCase] [-Regex] [-DryRun] [-Max N] [-All]` | **内存块替换**：一次块读 → 本地逐格替换 → 只写真正变化的格，**绝不走 `Range.Replace`**（WPS 会在刚写进去的文本上二次替换，`P→P-` 得 `P--`；我们单遍扫描，实测 `PP→P-P-`）。返回 `scanned/changed/byColumn/samples/formulaCellsSkipped/numericMatchesLeftAlone/truncated` + `preSnapshot`（可 `diff -Since`/`restore -Since`；**v1.46** 起是只含被改行的日志，不再整表）。**公式格永不写**；**数字/日期格不改成文本**（`-Find 0` 想改数字列会给 `changed:0` + `numericMatchesLeftAlone:N`）；`-DryRun` 与实跑同一套判据；规则不自匹配时幂等（第二次 `changed:0`） |
| `clean` | `-Column 表头\|C`（或 `-Columns "A,C"`）`[-To number\|date\|text] [-Casing upper\|lower\|proper] [-Remove "元,["] [-Map '{"是":"Y"}'] [-Year 2025] [-NoSpaces] [-NumberFormat]` | **清洗列**：去多余空格（含全角/制表符）、去指定字样、大小写、取值改名；`-To number` 认 `¥1,299`/`89元`/`10%`/`12 件`，`-To date` 认 `2025/3/1`/`2025.03.01`/`20250301`/`2025年3月1日`/`3月1日`（**年份取整列众数**，可用 `-Year` 指定）。返回每列 `changed`/`notReadable`（读不成的格 + 前 5 个地址与原文）/`valuesNow`；**有公式的列只写非公式格**（v1.45：公式格由一次整列 `Formula` 读判定，连续的非公式格按块写回，不再逐行问 `HasFormula`） |
| `fillblanks` | `-Column 水位`（或 `-Columns`）`-With 0\|above\|mean\|median\|mode` | **补空格**：填固定值 / 上一格 / 均值 / 中位数 / 众数（报告附表"同上"高频）；公式列按连续段块写（v1.45） |
| `dedupe` | `[-Columns "站码,日期"] [-Range]` | **去重复行**：键列相同（省略 = 整行相同）只留第一行；**真删行**，删前 `snapshot` |
| `deletewhere` | `-Column 流量 -Cond "<" -Value 0`；`-Cond blank`（省略 `-Column` = 删整行为空的行）；`-Cond in -InValues "a,b"` | **按条件删行**：`blank\|=\|<>\|>\|<\|>=\|<=\|contains\|text\|error\|in`；**自底向上合并区间一次 `Delete`**（不是逐行删），返回删了哪些行 |
| `sort` | `-By "流量:desc,站码"`（或 `-Column 流量 -Order desc`）`[-NoHeader]` | **就地表排序**：公式与格式随行走，不破坏联动 |
| `filter` | `-Column 站点 -InValues "外洲,李家渡"`；`-Column 流量 -Criteria ">1000"`；`-Action clear` | **自动筛选**：只隐藏不删除，返回 `shown/total`；`-Action clear` 复原 |
| `copy` | `-Range A1:F21 -To "备份!A1" [-Values]` | **复制区域**：公式+格式一起；`-Values` 固化数值且**不重解析文本**（20250301 不会变数字）。只做同簿 |
| `addcol` | `-Header 流量2 -Formula "=D2*2"`（或 `-Value 0`）`[-After 流量] [-NumberFormat "0.0"] [-Values]` | **加一列并填满**：同名表头 = 重填；`-Values` 固化结果；返回错误格 |
| `pivot` | `-Range A1:F2000 -Rows 站点 [-Columns 月份] -Agg "流量:sum,水位:average" [-Filters] [-Group "日期:month\|quarter\|year"] [-SortBy "合计：流量:desc"] [-Name 透视表] [-To "某表!A3"]` | **透视表**：结果网格**随返回值一起回**（`rows:[[行号,值…]]`，前 40 行 × 14 列），不用再 `read`；默认新建工作表「透视表」落在 A3。源区域每列必须有表头。**v1.31**：`-Group` 已实测——WPS 12.1 **原生支持**按日期分月/季/年（24 行实测：月 110…1320 总计 8580、季 660/1650/2640/3630、年 780/7800，全与手算一致），返回 `groupMode`（`none\|native\|failed`）+ `group{field,by,mode}`；**文本日期会失败**（WPS 抛「选定区域不能分组。」）→ `failed` + `notes` 给降级配方（加 `=YEAR()`/`TEXT(日期,"yyyy-mm")`/`"Q"&ROUNDUP(MONTH()/3,0)` 辅助列再按辅助列透视；辅助列是数据源、建完不能删） |
| `sheet` | `-Doc -Action list\|add\|rename\|delete\|activate [-Name] [-NewName]` | 工作表增删改名 + **`activate`把某张表变成活动表**（用户看得见、且依赖 ActiveSheet 的老操作也跟它走）；以前只能裸 COM `Worksheets.Item(n).Activate()` 逃生 |
| `comment` | `-Action list`；加：`-Cell D5 (-Text "短文" \| -TextFile <txt>)`；删：`-Action delete -All` | 单元格批注（校审指认用；中文长文走文件避开引号转义） |
| `search` | `-Doc -Text <词> [-Sheet 名] [-Max 50] [-Case]` | **找格**：跨表搜值和公式，返回命中格/值/公式（定位用这个，别整表 read）。**v1.45**：命中格地址本地计算，`-Max` 给大时不再逐命中问 COM（60 万格 5 万命中 134 s → 6.4 s） |
| `selection` | `-Doc` | **读用户当前选中的区域**：sheet/range/行列数/值（≤400 格直接带值）——用户说"就改我选的这块"时用；选在别的窗口报 NOT_OPEN |
| `rows` / `cols` | `-Doc [-Sheet] -Action insert\|delete -Index N [-Count M]` | 插入/删除 N 起的 M 行（列）——结构编辑；**先 snapshot**（可回滚），公式由表格自动调整 |
| `render` | `-Doc [-Sheet] [-Range] -Out <目录> [-Width 1100]` **`[-IncludeCharts]`** | 区域 `CopyPicture(xlScreen)` → PNG。**语义（v1.17 实测修正）**：图里**会**包含与该区域相交的浮动图表（A1:H52 有两张图 → 都拍到；A1:H10 无重叠 → 一张也没有），但**不含区域之外的**图表。`-IncludeCharts` 把视图自动扩到覆盖该表**全部**图表再出图（返回 `chartsIncluded` 与每张图 `left/top`）——有图表的表用它，**一次成图，不要再截桌面**。**v1.32：render 前后会保存/恢复你的剪贴板**（`CopyPicture` 用完不吞你复制的内容，且恢复的内容不进 Win+V 历史） |
| `chart` | 加：`-Range 数据区 [-Type column\|bar\|line\|pie\|scatter\|scatterline\|area\|combo]（完整枚举见下「画散点 / 关系曲线」） [-Title] [-XTitle] [-YTitle] [-Y2Title] [-Secondary "系列名/序号"] [-Labels value\|percent] [-Legend bottom\|top\|left\|right] [-AxisMin/-AxisMax] [-NumberFormat] [-Anchor E2] [-Width 480] [-Height 300] **[-XNumberFormat] [-XAxisMin/-XAxisMax/-XMajorUnit] [-YNumberFormat] [-YAxisMin/-YAxisMax/-YMajorUnit]**；`-Action list [-All]`；`-Action delete\|move -Index n [-Anchor X] [-Width] [-Height]`；**`-Action axis -Index n [轴参数]`** | 建原生图表。**v1.17**：① 第 1 列=x，**第 2..N 列各一条系列**（表头作系列名，多系列自动出图例）——「Q–H 族曲线」一张图即可；② 尺寸可调（默认 480×300 pt）；③ 建完可 `move` 挪位/缩放；④ `list -All` 跨表列出全部图表与几何信息；⑤ `-Sheet` 已正确转发。**v1.29**：⑥ `-Type combo` + `-Secondary` = **组合图/次坐标轴**（过程线+雨量柱，水文刚需）；⑦ `-Labels/-Legend/-AxisMin/-AxisMax/-NumberFormat`；⑧ 返回 **`occupancy:"G22:N41"`（占地区域）与 `overlaps:[…]`（与已有图重叠硬提示）**——放下张图前先看它；⑨ WPS 组合图刚改完系列类型时设标题会被拒，helper 已按 dsh-office 口径**重试 3 次再退 `SetElement`**；⑩ **所有系列共用第 1 列 X（不支持每系列独立 X）**——两条曲线 X 量级不同请分两张图，见下「画散点 / 关系曲线」。**v1.47**：⑪ X 轴刻度用 `-XNumberFormat`（写 `Axes(1).TickLabels.NumberFormatLocal`——WPS 的 `NumberFormat` 设了不认、读回恒 `General`）、`-XAxisMin/-XAxisMax/-XMajorUnit`；Y 轴对称加 `-YNumberFormat/-YAxisMin/-YAxisMax/-YMajorUnit`，旧 `-NumberFormat/-AxisMin/-AxisMax` 仍是 Y 轴别名、行为不变；⑫ `-Action axis -Index n` 改**已存在**的图（不用删了重建），返回回读 `xAxis`/`yAxis`（`numberFormatLocal/min/max/majorUnit/hasTitle/title`），WPS 拒绝的项记 `notes` 不中断 |
| `autofit` | `-Doc [-Sheet] [-Range]` | 列宽行高自适应 |
| `freeze` | `-Cell A2`（冻结其上方与左侧）；`-Action remove` 取消 | **冻结窗格**：长表滚动看表头用 |
| `cformat` | `-Range D2:D500 -Rule ">" -Value 1000 [-FillColor "#FFC7CE"]`；`-Rule colorscale\|databar\|top\|bottom\|duplicate\|unique\|blank\|formula\|between\|clear` | **条件格式**：阈值着色/色阶/数据条/前 N/重复值/空值/公式；`-Rule clear` 清空该区域规则 |
| `validate` | `-Range H2:H200 -List "是,否,待定"` | **数据验证下拉**（v1.29，≤255 字符、值里不能含逗号；区域源未做） |
| `table` | `-Range A1:F21 [-Name 站点表] [-Style TableStyleMedium2]` | **建成 ListObject 表**：纹行 + 筛选箭头 + 列名可当名字用；已是表则只改样式/名字。⚠️ 表内不能 `filter`（见下方限制表） |
| `format` | `-Doc -Range A1:D1 [-Sheet] + 格式项`；**多区域：`-Range "A4:E4;A13:E13;A27:E27"`（分号，v1.17）**；**每块不同格式：`-Items <json>`（v1.18，见下）** | 字体/字号/加粗/颜色/填充/对齐/数字格式/列宽/行高/框线/换行。一次调用排完整版，别再逐块串行（实测 26 次 ≈ 20 s）。**关掉某项用 `-NoBold/-NoItalic/-NoUnderline/-NoWrap`**（不要写 `-Bold:$false`）。**v1.18 起 `-Color`/`-FillColor` 的 RGB 通道已修正**（之前红蓝互换） |
| `snapshot` | `-Doc [-Sheet 名1,名2] [-Out <路径>]` | 存工作表的值+公式快照（默认全部表；大表用 `-Sheet` 限定范围，diff/restore 也只在该范围内比对/回滚，不碰未覆盖的表；默认存 %LOCALAPPDATA%，`-Out` 随文档带走）。**没有 `-Tag`**——那是 Word 侧参数，Excel 别照抄，传了会报参数绑定错误。**v1.45**：改为整块读 + 本地算地址（原来每个非空格 2 次 COM 往返），6 万格 107 s → 2.5 s，10 万格以上不再撞 180 s 超时；**v1.46**：`write`/`fill`/`replace` 的自动回滚记录不再走整表快照，而是只存本批写入区域的日志（`format:"journal"`）；本条 `snapshot` 仍是整表快照 |
| `diff` | `-Doc [-Since 快照路径\|last]` | 和快照比：哪些格改了（before→after，含公式联动）、哪些增删——**人改的和 Agent 改的都算**。**v1.45**：返回多一个 `recalculated`——公式没变、只是重算导致值变的格数（上游改动，或文件里缓存的结果本就陈旧）；这类格 `restore` 不写。**v1.46**：`-Since` 指向批次日志时只比本批写过的区域（返回 `format:"journal"`），公式联动不在其中 |
| `restore` | `-Doc [-Since 快照路径\|last] [-Cells "Sheet1!C2,Sheet1!E2"] [-KeepExtras]` | **一键撤回**：把工作簿还原到快照状态（只改有差异的格；快照后新增的非空格默认清空，`-KeepExtras` 保留）。`-Cells` = **选择性回滚**，只还原点名的格（快照中没有的点名格清空），其余一切——包括人改的——原样保留。只还原内存，`diff` 验证后再决定 `save`；要放弃改动用显式 `close -Discard`。恢复前核对目标归属与人工继续修改；有冲突暂停并报告，禁止整块覆盖（当前口径见 excel.md）。**v1.45**：相邻同类的格合并成块写回（每格 4 次 COM → 每块 3 次），中途失败仍按块回滚；**公式没变的格不重写**（重写同一公式也回不到旧缓存值，值由命令末尾的整簿重算决定）——实测 40 万公式的表上回滚 1 格 83.8 s → 16.3 s，`restored` 只数真正改过内容的格。**v1.46**：`-Since` 指向批次日志时只写回本批写过的区域，**不清空**别处新增的格（`-KeepExtras` 照收但不起作用）；`-Cells` 点名而日志里没有的格不动，报在 `notInJournal`；没读下旧内容的区域报在 `notCaptured` |
| `calc` | `-Doc` | 全簿重算 |
| `save` | `-Doc [-As <路径>]` | 保存 / 另存（.xlsx/.xls/.csv/.xlsm；`.pdf` = 整簿导出 PDF） |
| `close` | `-Doc <路径> [-Save \| -Discard]` | 关闭；未保存关闭只用明确 `-Save` 或 `-Discard`；未给且存在未保存改动时保留窗口并说明待决定项；无未保存改动可普通关闭；无其它工作簿时退出实例，回报进程数 |
| `finish` | `-Doc <路径> [-Note "改了什么"] [-Cell A1] [-Toast] [-Sound] [-Quiet] [-Force]` | **任务完成信号**：保持工作簿打开，只清接管提示/协作意图，不保存、不关闭、不触碰工作簿内容；`-Cell` 有内容写入副作用（目标格非空拒绝，`-Force` 覆盖），单纯收尾时省略；目标已关闭则报告并跳过，不回退到活动簿 |
| `hint` | `-Doc <路径> [-Text "正在做什么"] [-HintTag "〔AI接管中〕"] [-Bar "..."] [-Toast] [-Sound] [-Quiet] [-Clear] [-Tray]` | **接管提示**（v1.11 / v1.12 加 `-Tray`）：改窗口标题 + 写状态栏一行 + 默认弹托盘气泡，**不写单元格、不落盘**。`open` 自动打标签，`finish -Doc`/`close -Doc` 自动还原；表格的 `Application.StatusBar` 可读写且实测会显示这行字，`-Clear` 时写 `false` 把状态栏交还 WPS。`-Tray` 加常驻托盘图标（悬停看进度、右键还原）。**v1.35 租约**：静默超过 `WOC_HINT_LEASE_MS`（默认 120 s）自动还原、AI 恢复发命令时自动补标（意图与显示分离，`finish -Doc`/`close -Doc`/`-Clear` 才清意图）；**v1.36 起静默过期后 helper 进程也退出**，不留残余自动化客户端 |

所有命令都可用 `-TimeoutSec <秒>`（默认 180）；超时返回 `TIMEOUT`，说明 WPS 大概率弹了对话框。


## 原 Excel 侧已知限制 / 画散点 / 调用姿势 / 逃生通道 / 视觉纪律 / 数据流程

### Excel 侧已知限制（v1.17 实测，先读再动手）

| 限制 | 实测表现 | 正确做法 |
|---|---|---|
| `render` 的图表语义 | `Range.CopyPicture(xlScreen)` 画的是「这块区域在屏幕上的样子」：**与该区域相交的浮动图表会被拍进去**（2026-11-02 实测 A1:H52 两张图都在、A1:H10 一张都没有），**区域之外的图表永远不在图里** | 图表的表一律 `render -IncludeCharts`（把视图扩到覆盖全部图表）；只渲染表格时**别把图表圈进 `-Range`**，否则会重复画 |
| `chart` 数据**必须同表** | `dynamic data = ws.Range(dataRef)` 不走跨表解析，`"其他表!A1:B9"` 不可靠 | 辅助数据放在**同一工作表**（例如右侧 AG:AQ，字号 8 弱化并标注"勿删"） |
| `chart` 的系列约定（**共用 X**） | 第 1 列 = **所有系列共用**的 x 轴，第 2..N 列各一条系列，**第 1 行是系列名**（v1.17 起多系列；v1.16 及更早只取最后一列）；helper 给每条系列写的是**同一个** `XValues`，**不支持每系列独立 X** | 单列数据 = 一条系列（无 x 轴）；要「一族曲线」就按 x + 多值列排好；**两条曲线 X 量级不同时不要插值合成一张图，分两张**（否则一条被压扁、还多了假数据点） |
| `format -Borders` 只认 `grid` / `thick` / `none` | 其他值会静默当 `grid`；**v1.16 起对角线（XlBordersIndex 5/6）恒被清空**，不会再把表格画成大 X（v1.15 及更早有此 BUG） | 表格框线用 `-Borders grid`（细）/`thick`（粗）/`none`（清） |
| `render` 的宽度上限 | `-Width` 低于 100 不缩放；超大区域按 `-Width` 等比缩放 | 想看全貌用 `-Width 1200~1600`，别一次要 4000 |
| **一个 ET 实例同时开两个工作簿会挂起**（v1.20 实测，非本次改动引入） | `open` 第二个工作簿时 WPS 12 的 `Workbooks.Open` 不返回（等 30 s+ 无响应；之后实例里剩一个空名幽灵工作簿，后续命令报 `DOC_CLOSED`/`E_FAIL`，只能结束 `et.exe` 重来）；用 `-Show`、走 daemon/一次性、先关再开都复现，部署版 v1.20b 同样复现 | **一个实例只开一个工作簿**：多工作簿任务必须串行（`close` 前一份再 `open` 下一份），不要把两个工作簿并存当并行 |
| **`Range.NumberFormat` 整块多列返回 Null**（实测） | `ws.Range("A1:C9").NumberFormat` 在 WPS 上得 Null，取 `.GetType()` 直接崩；只有**单列**能拿到 String | 判日期/格式一律**按列取**（整列格式不一致时再回退抽样单元格）；`read -Profile` 已按这个口径实现 |
| **块写必须 0 基、尺寸精确、单列要含表头格**（实测） | 数组尺寸差一格 WPS 静默不落位；单列块不含表头格会把表头写空 | 新命令（`clean`/`addcol`/`fillblanks`…）内部已遵守；自己写裸 COM 时同样规矩 |
| **表（ListObject）内不能 `Range.AutoFilter`**（实测） | 在 `table` 建出的表区域上调 `AutoFilter` 报 `E_ACCESSDENIED`；同区域 `sort`/`delete`/`fill` 正常 | 要在表内筛选：先 `table` 不建表、用普通区域 `filter`；已建表则删表后再筛（命令里已把这句翻成明确报错） |
| **`pivot` 的 `Create` 只能两参**（实测） | `PivotCaches().Create(1, range)` 可用；照 VBA 写四参/三参会报「找不到 Create 的重载」 | 命令内部已固定两参；`CreatePivotTable(dest,name)` 同样两参 |
| **`pivot -Group` 原生分组 / 次轴刻度** | v1.31 实测按月/季/年分组可用；文本日期会失败并给降级配方；次坐标轴刻度/数字格式未验证 | 分组先小样本看 `notes`；次轴刻度目前只能接受默认或手工调 |
| **组合图刚改完系列类型时设标题会被拒**（实测） | WPS 在图表还在排版时拒绝 `HasTitle/ChartTitle`，直接 `SetElement` 也有概率失败 | helper 已**重试 3 次再退 `SetElement`**（照 dsh-office 的做法）；调用方不需要做任何事，但看到 `title` 为空就重跑一次 |

### 画散点 / 关系曲线（图表类型与共用 X）

- **类型枚举**：`-Type` 合法值 = `column`（默认）/`bar`/`stacked`/`stackedbar`/`line`/`smooth`/`pie`/`doughnut`/`scatter`（纯散点，只有点）/`scatterline`（**带数据标记的散点线**，库容曲线、水位流量关系这类「点＋连线」用它）/`area`/`radar`/`combo`。传错时报错会列出全部合法值，不用猜、也不用去翻 `.cs`。
- **共用 X 是硬限制**：`-Range` 第 1 列是所有系列**共用**的 X，第 2..N 列各一条系列；helper **不支持每系列独立 X**。两条曲线 X 量级不同（如两座水库库容 0–1.5 万 / 0–0.7 万 m³）就**分两张图**，不要插值合并成一张（会压扁一条、还多出假数据点）。
- **竖排两列数据的配图**（高程一列、库容一列）：先在**同一工作表**右侧建辅助块（跨表 `-Range` 不解析），例如 `H1:I40` = 表头 + X/Y 两列，字号 8 弱化并在旁边标「绘图数据·勿删」；再 `chart -Action add -Doc <路径> -Sheet 库容曲线 -Range "H1:I40" -Type scatterline -Anchor H59 -Width 842 -Height 595`（数据区写**同一表内**地址，带表名的跨表引用不可靠）。
- **尺寸**：A4 横向 1:1 出图用 `842×595 pt`（√2:1），屏上预览用默认 480×300；返回值带 `occupancy`/`overlaps`，放第二张前先看，放不下先 `-Action move`。
- **核对**：`render -Doc X -IncludeCharts -Out <目录>` 一次拿到「单元格 + 全部图表」的 PNG，再用 `read` 看这张图；不要截桌面、不要为看一张图滚屏翻页。

### 调用姿势（v1.17，踩过的坑）

1. **优先 `woc.ps1`，不是 `woc.cmd`**：`woc.cmd` 走 cmd.exe，`=A15^1.5` 会被改成 `A151.5`、前导 `=` 会被吃掉，`fill/write -Formula` 基本全废（另一台机器实测，浪费 3 min）。`woc.ps1` 是 PowerShell→PowerShell，`= ^ & | > $` 原样到达：
   ```powershell
   & <skill>\scripts\woc.ps1 excel fill -Doc X.xlsx -Sheet Sheet1 -Range "B15:B25" -Formula "=A15^1.5"
   ```
2. **公式里的 `$` 在 PowerShell 双引号里会被插值**（`"=$B$5*2"` → `=*5*2`，WPS 报 `0x8FE3000B` 这种诡异 HRESULT）。**含 `$` 的公式用单引号** `-Formula '=$B$5*2*SQRT(2*$B$6)*B15'`；含 `=`/`^` 又不方便转义时，走 `-Items <json>` 文件。
3. **中文一律走 JSON 文件**（`write -Items`、`comment -TextFile`），不要塞进命令行——`woc.cmd` 那条路还受 OEM 代码页影响。
4. **参数被静默忽略会告警（三端通用，v1.18）**：`scripts\param-check.ps1` 被 Word/Excel/PPT 三个包装器共用，对「绑定了却没进 request」的参数在 stderr 打 `WARN ignored parameter -X for command "Y"`。看到就说明这条命令不吃该参数（v1.16 前是静默丢弃，`chart -Sheet` 就是这么丢的）。显式传默认值（`-From 1`、`-Index 0`）不会误报；`WOC_NO_PARAMCHECK=1` 可整轮关掉。
5. **颜色通道（Excel 侧 v1.18 修）**：`-Color`/`-FillColor` 之前红蓝互换（COM 要 BGR，旧代码给 RGB），现在 `#FF0000` 就是红色。若历史脚本里颜色看起来"反了"，按新行为重跑即可。
6. **多条命令用 `batch`，别一条一个工具调用**：`woc.ps1 <app> batch -Ops ops.json -StopOnError`，一次进程启动跑完整批。实测本机 5 条命令 1982 ms → 891 ms（每条 op 35–204 ms）；命令越多差距越大。
   - `ops.json` 里是**helper 级请求**（不是命令行参数名），每条形如 `{"cmd":"...", <请求字段>}`，`doc` 可写相对路径（会转绝对）。
   - 常用映射：写单元格 `{"cmd":"write","doc":X,"items":[{"sheet":"S","cell":"A1","value":1}]}`；格式 `{"cmd":"format","doc":X,"range":"A1:A2","bold":true}`；建图 `{"cmd":"chart","doc":X,"action":"add","range":"A1:B2","type":"line","anchor":"D2"}`；读 `{"cmd":"read","doc":X,"sheet":"S","range":"A1:A2"}`。
   - **写批次必须加 `-StopOnError`**：首个失败后保留已成功结果、其余标记 `skipped`，顶层 `ok:false`、退出码 2，并增加 `skippedCount`；逐项检查 `ops[].ok`/`failedCount` 并回读。通用 `batch` 不保证整批回滚；不要把 `save`/`close`/`quit` 放进编辑批次。写入失败/超时/断连后停止后续写入；结果未知（含 `outcome:"unknown"`）先回读目标/差异，禁止盲目重发。
   - 适合"搭一页 PPT / 排一张表"这种 10–30 条小命令的场景；单条命令用普通 CLI 就行。

### skill 没覆盖时：合法逃生通道

「一份文档一条通道」针对的是**改内容**，不是**看一眼**。以下操作允许直接 `Marshal.GetActiveObject('KET.Application')`，因为不碰数据：

- 只读探测（读 `ActiveWindow.ScrollRow`、窗口标题、可见性等 skill 不回报的状态）；
- 纯窗口操作（滚动到某行、截图、置前）——但优先用 `render -IncludeCharts`；
- **任何写单元格 / 改结构 / 改格式仍然必须走 skill**（否则撤销栈、快照、diff 全断，且与用户的操作打架）。

v1.17 已经把最常触发的两处逃生需求做成命令（`sheet -Action activate`、`chart -Action list -All`），如果还遇到必须裸 COM 的场景，请当作 skill 缺口反馈。

### 视觉核对纪律（省步数，也是 v1.16 的由来）

2026-11-01 一次「新建 Excel + 讲宽顶堰公式」的会话跑了 80 步 / 53.7 min，其中约 24 步（30%）耗在**截图 → 裁剪 → 放大 → 再看**上，还有一批 `SetForegroundWindow`/`mouse_event` 抢窗口的 P/Invoke。归因是当时的 `render` 不含区域外的图表，只能整屏截图。现在按下面做：

1. **有图表的表：一条 `render -IncludeCharts` 就够**，它同时给出单元格与全部图表；**不要**再截桌面、不要滚轮翻页、不要用 Win32 API 抢前台。
2. **目检最多 2~3 次**：写完内容看一次、改完版式看一次、交付前看一次。**不要**每改一处就重截一次。
3. 需要看细节时用 **`-Range` 框小区域 + `-Width` 放大**，不要截 1920×1080 整桌面——整屏截图会让后续每一步都变慢（图像累积进上下文，实测每步从 27 s 涨到 40~80 s）。
4. 没有图表的表：`render -Range` 直接出区域图，比截图清晰且不含桌面噪音。

### 数据活儿怎么干（v1.29：概况 → 清洗 → 分析 → 成品感）

```powershell
# 1) 先看概况：look 告诉你哪列脏、dateColumns 哪列是日期（值已转 yyyy-MM-dd）
& scripts\woc.ps1 excel read -Doc 数据.xlsx -Sheet 数据 -Profile

# 2) 清洗（先 save -As 备份或 snapshot；每步都会报 changed/notReadable）
& scripts\woc.ps1 excel clean -Doc 数据.xlsx -Sheet 数据 -Column 金额 -To number
& scripts\woc.ps1 excel clean -Doc 数据.xlsx -Sheet 数据 -Column 日期 -To date -Year 2025
& scripts\woc.ps1 excel clean -Doc 数据.xlsx -Sheet 数据 -Columns "站点" -NoSpaces
& scripts\woc.ps1 excel fillblanks -Doc 数据.xlsx -Sheet 数据 -Column 水位 -With above
& scripts\woc.ps1 excel dedupe -Doc 数据.xlsx -Sheet 数据 -Columns "站码,日期"
# 文字更正/统一叫法：内存块替换（先 -DryRun 看清单），公式格与数字格不会被改动
& scripts\woc.ps1 excel replace -Doc 数据.xlsx -Sheet 数据 -Column 单位 -Find "水利局" -Replace "水利水电勘测设计院" -Whole -DryRun
& scripts\woc.ps1 excel replace -Doc 数据.xlsx -Sheet 数据 -Column 单位 -Find "水利局" -Replace "水利水电勘测设计院" -Whole

# 3) 分析：透视表结果直接回，不用再 read
& scripts\woc.ps1 excel pivot -Doc 数据.xlsx -Sheet 数据 -Range A1:F2000 `
    -Rows "站点" -Columns "月份" -Agg "流量:sum,水位:average" -Name 站点月汇总

# 4) 成品感：冻结表头 / 条件格式 / 下拉 / 建表
& scripts\woc.ps1 excel freeze -Doc 数据.xlsx -Sheet 数据 -Cell A2
& scripts\woc.ps1 excel cformat -Doc 数据.xlsx -Sheet 数据 -Range D2:D500 -Rule ">" -Value 1000 -FillColor "#FFC7CE"
& scripts\woc.ps1 excel validate -Doc 数据.xlsx -Sheet 数据 -Range H2:H200 -List "是,否,待定"
& scripts\woc.ps1 excel table -Doc 数据.xlsx -Sheet 数据 -Range A1:F21 -Name 站点表
```

**纪律**：`clean`/`deletewhere`/`dedupe` 是**真改真删**（`deletewhere`/`dedupe` 行号会变），先 `snapshot`，需要留底先 `save -As`；每步之后看返回的 `changed/notReadable/deleted/errors`，不要连跑五条再回来看；`pivot` 新建表放分析结果（默认名「透视表」，A3 起），**图表数据要同表**（跨表不可靠）。
**参数命名约定**（避免与既有开关撞车）：大小写用 `-Casing`（`-Case` 是搜索开关）、条件用 `-Cond`、in 列表用 `-InValues`、图表轴上下限用 `-AxisMin/-AxisMax`（`-Max` 已存在）。


## 原 write / format JSON 与大表纪律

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

- 三种写法：`value`（标量）、`formula`（以 `=` 开头，交给表格算）、`values`（二维块，尺寸必须与 `range` 一致）。
- 定位：`cell` 单格或 `range` 区块；工作表用 `sheet` 字段，或直接写 `"Sheet名!A1"` 引用（名字带空格/特殊字符用单引号包住）。
- `expect` 可选但强烈建议：该格**当前显示文本**必须与它完全相等才动手，不符即 `ANCHOR_MISSING`、**整批一条不改**——防编号漂移、防"人刚改了这格"。
- 整批原子：全部校验通过才开写；万一中途 COM 报错，已写的格用捕获的旧 Formula **逐格还原**，错误信息里写"rolled back N cell(s)"。

### `format` 的 items 格式（v1.18，每块不同格式）

分号多区域（`-Range "A1:E1;A5:E5"`）只能共用**一套**格式项；要「表头加粗蓝底、数值 0.00、第一列红字」这种**每块不同**的排版，用 `-Items`：

```json
{"items":[
  {"sheet":"Sheet1","range":"A1:C1","bold":true,"size":"16","fillColor":"#D9E1F2","halign":"center","borders":"grid"},
  {"sheet":"Sheet1","range":"A2:C5","numberFormat":"0.00","borders":"grid"},
  {"sheet":"Sheet1","range":"A2:A5","color":"#C00000","bold":true},
  {"sheet":"Sheet1","range":"A7:C7","font":"黑体","size":"12","italic":true}
]}
```

- 每块字段与命令行格式项同名（`font/size/bold/italic/underline/color/fillColor/halign/valign/wrap/numberFormat/colWidth/rowHeight/borders`），可写 `sheet`，`range` 里还能再用分号并多个区域。
- 关掉某项用 `false`（JSON 里是布尔，不受 `powershell -File` 参数解析限制）；命令行侧对应 `-NoBold/-NoItalic/-NoUnderline/-NoWrap`。
- 返回 `{"items":[{sheet, ranges:[{range, applied}]}], count:n}`；某块没有格式项直接 `BAD_ARGS`。
- 每条返回 `before`/`after`（写入前后该格显示文本）——**立刻比对**，能第一时间发现写错位置。
- **撤销**：表格的 COM 修改不进撤销栈且会清掉用户自己的撤销记录——写前 `snapshot`、写后看 before/after，别指望 Ctrl+Z。

### 大表效率纪律（几千行以上必读）

1. **连续数据拼成 `values` 块**一次写（`{"cell":"A1:F5000","values":[...]}`），绝不逐格 item；
2. **整列公式用 `fill`**，不用 write 逐行；
3. **快照限定范围** `snapshot -Sheet 数据表`，避免几十 MB 的全簿快照；
4. 读大表交给自动概况（>60 行自动列概况+头尾样本），要局部全量用 `-Range`；
5. write/restore 已自动挂起重算+屏幕刷新、批末一次重算，无需手动干预。


## 原 Excel 格式项 / 典型工作流 / 故障排查

## Excel 格式项（`format`）

| 参数 | 取值 | 说明 |
|---|---|---|
| `-Font` / `-Size` | `仿宋` / `12` | 字体 / 字号（磅） |
| `-Bold` `-Italic` `-Underline` | 开关 | 只写开关表示打开；关闭用 `-NoBold/-NoItalic/-NoUnderline`，不要写 `-Bold:$false` |
| `-Color` `-FillColor` | `"#C00000"` / `"#DDEBF7"` | 字色 / 底色 |
| `-HAlign` | `left\|center\|right\|justify` | 水平对齐 |
| `-VAlign` | `top\|center\|bottom` | 垂直对齐 |
| `-Wrap` | 开关 | 自动换行 |
| `-NumberFormat` | `"0.00"` / `"0.0%"` / `"yyyy-mm-dd"` | 数字格式 |
| `-ColWidth` / `-RowHeight` | `12` / `20` | 列宽（字符）/ 行高（磅） |
| `-Borders` | `grid\|thick\|none` | 全边框 / 粗边框 / 去边框 |

## Excel 典型工作流

1. **接管**：`status` → `open -Show` → `read`（概览）→ 需要数据时 `read -Sheet X` 或 `read -Range "X!A1:F200"`。
2. **定位**：`search -Text` 拿命中格与上下文（全文找格，取代整表 read 翻找）；用户说"就改我选中的这块"时用 `selection` 直接拿他选中的区域。
3. **改表**：`write`/`fill` **每次自动先落 pre-batch 快照**（返回值 `preSnapshot.path`，无需手动 snapshot）→ 比对每条 before/after → `diff -Since <path>` = 本批改动归因 → `render` 抽查 → 用户看过再 `save`。改坏了 `restore -Since <path>` 整批回滚，或 `restore -Since <path> -Cells "表!C2"` 只撤点名格（人改的其它格不受影响）。
4. **改结构**：`rows`/`cols` 插删行列（**先 snapshot**，结构命令暂无自动快照）→ `fill` 补公式 → `read` 复核。
5. **校审指认**：`comment -Cell D5 -Text "..."`（或批量逐条加）→ `render` 看角标 → `comment -Action list` 复核。
6. **排版**：`format`（表头加粗+填充+居中+边框）→ `autofit` → `render` 复看。
7. **新表**：`sheet -Action add -Name 汇总` → `write`（引用写 `'汇总'!A1`）→ `calc` → `render`。
8. **图表**：`chart -Action add -Type line -Range 数据 -Title ... -Anchor E2` → `render -IncludeCharts` 目检 → 不满意 `-Action delete` 重来。**散点 / 关系曲线（`scatterline`）、共用 X 限制、A4 尺寸与辅助数据块**见上文「画散点 / 关系曲线」。

## Excel 故障排查

| 错误码 / 现象 | 怎么办 |
|---|---|
| `NO_APP` | 没装 WPS 或 KET COM 没注册。手动开一次 WPS 表格再试；`doctor` 里 `apps.wpsEt.installed=false` 说明这台机器没有。 |
| `NOT_OPEN` | `-Doc` 与实际打开的工作簿不是同一路径（另存过身份会变：`save -As` 之后按新路径操作）。先 `status` 把 `path` 原样复制过来。 |
| `DOC_CLOSED` | **工作簿在协作期间被关闭了**（很可能是用户手动关的，未保存的改动随关闭丢失）。**不要静默继续**：先向用户确认，确需继续就显式 `open -Doc` 重新接管。skill 记住了接管过的工作簿（attachment marker），从关闭到显式 open 之间的任何命令都会得到这个错误，而不是悄悄把文件复活 |
| `READONLY` | 文件被占用或只读打开。让用户关掉占用程序或另存，不要强写。 |
| `ANCHOR_MISSING` | `expect` 与该格当前显示不符（人刚改了 / 定位错表）。整批没改，重新 `read`/`write` 核对。 |
| `BUSY` / `TIMEOUT` | 用户正在单元格里输入、或有对话框挡着。**v1.32 起 helper 装了 OLE 消息过滤器**：WPS 拒绝调用时自动以 150 ms 间隔重试、最多 **6 s**，仍不行才报 `BUSY`——看到它就说明"等过 6 秒还忙"，等用户停手再发。Excel 忙码另补了 `0x800AC472`。 |
| `DAEMON_BUSY`（v1.45） | 常驻 helper 进程还在，但没有应答这一条请求：它还卡在上一条请求里（v1.44 及以前大表快照动辄 100 s+，最容易撞上），或被 WPS 对话框挡在 COM 调用里。**不再回退到一次性进程**重做一遍（`Start-Daemon` 仍会按原设计试拉常驻 helper，连不上就几秒内自行退出）——等上一条命令结束、关掉对话框，或 `serve -Action reset` 后重发。 |
| 文件打不开/读不出 | 在已确认透明加密的环境中多半是密文且无白名单进程可读；让用户在 WPS 里打开一次或按单位批准的流程处理。未确认环境时不要推断加密，也不依赖特定机器上的外部脚本。 |
| `write` 报 rolled back | 批中途 COM 失败已自动还原；看错误信息，通常用户正好在编辑。重试或分小批。 |
| 中文乱码 | 控制台代码页问题；本 skill 输出已是 UTF-8，若外层管道乱码，先 `[Console]::OutputEncoding=[Text.Encoding]::UTF8`。 |
| et.exe 变多 | 中途异常没 `close`。`status` 看实例，只清理无窗口实例，汇报数字。 |
| `replace` 返回 `changed:0` 但有 `numericMatchesLeftAlone` | 命中的是数字/日期格（如 `-Find 0` 想改 `10/20/30`）。**这是有意的**：把数字列悄悄变成文本列比"没改到"更坏 | 要改数值就用 `clean -To number`、`write`，或对整列做 `format`；确实要改成文本，先 `clean -To text` 再 `replace` |
| `pivot -Group` 返回 `groupMode:"failed"` + 「选定区域不能分组。」 | 日期列是**文本**（`@` 格式的 `2024-01-15`），WPS 拒绝按日期分组——这是 WPS 行为，不是本 skill 的问题 | 按返回 `notes` 的降级配方：`addcol -Header 年份 -Formula '=YEAR(A2)'` / `=TEXT(A2,"yyyy-mm")` / `="Q"&ROUNDUP(MONTH(A2)/3,0)`，再用辅助列做 `pivot -Rows 年份`。辅助列是数据源，**建完不能删** |
| `replace` 的规则第二次还命中 | 替换串里包含查找串（`P`→`P-`、`0`→`00`）时，再跑一次必然再命中——这是规则性质 | 一次调用只插一遍（`PP→P-P-`，不会 `P--`）；要幂等就把规则写成不自匹配的形式（如 `表1`→`表一`），或先 `snapshot`/`diff` 对账 |

---
