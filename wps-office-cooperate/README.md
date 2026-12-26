# wps-office-cooperate

在 Windows 的 **WPS 文字 / 表格 / 演示**里实时连接、检查或编辑用户正开着的文档：agent 通过 COM 操作同一份活文档，改动当场出现在 WPS 窗口里。只走 WPS（`KWPS.Application` / `KET.Application` / `KWPP.Application`），不要求安装微软 Office。

> 当前仓库基线 **v1.47（开发基线）**。本分支含协作保护和指令拆分，**尚未发版**；版本历史见 [reference/changelog.md](reference/changelog.md)。

## 快速入口

主入口统一为 `woc.ps1`（外层也必须带 `-Mta`）：

```powershell
powershell -Mta -NoProfile -ExecutionPolicy Bypass -File "<skill>\scripts\woc.ps1" word status
```

通用形式：

```powershell
powershell -Mta -NoProfile -ExecutionPolicy Bypass -File "<skill>\scripts\woc.ps1" <word|excel|ppt> <命令> [参数]
```

- `<skill>` 为安装目录；`word.ps1` / `excel.ps1` / `ppt.ps1` 参数相同，可直接调用；`office.ps1` 是兼容旧入口的转发别名，不再作为主示例。
- `woc.ps1` 不经过 cmd.exe，公式/`^`/`&`/`$` 原样到达；`woc.cmd` 只适合简单参数，`fill/write -Formula` 等不要走 cmd.exe。
- app 名只有 `word` / `excel` / `ppt`（`office` 仅旧别名）；`powerpoint` / `pptx` 等一律 `BAD_ARGS`。
- 输出一段 JSON：`{"ok":true,"result":{...}}` 或 `{"ok":false,"error":{"code":"...","message":"..."}}`，失败退出码通常 2（`check*` 门禁为 3）。
- 首次调用会用系统 `csc.exe` 编译 helper（按源码哈希缓存）；所有命令支持 `-TimeoutSec <秒>`（默认 180）。

## 关键保护与收尾口径

1. **先 `status`，再动手**：先确认实例、完整路径、是否只读/未保存；只连接/接管时做到 `status → open → 报摘要` 就停，不扫全文、不 render、不保存、不关闭。
2. **默认留窗**：任务结束默认调用 `finish -Doc <路径>`（三端都要求指定目标），保持文档打开，只清接管提示/协作意图并返回完成信号，不保存、不关闭、不碰内容；目标已关闭时报告并跳过，不回退到活动稿。
3. **显式关闭才关闭**：只有用户明确要求才 `close -Doc <路径>`。未保存关闭只能用明确 `-Save`（保存后关闭）或 `-Discard`（丢弃后关闭）；未给且存在未保存改动时保留窗口并说明待决定项，不静默丢弃；已无未保存改动可普通关闭。Excel 的 `finish -Doc` 若带 `-Cell` 会写状态格，单纯收尾时省略。
4. **只读/缺失路径不创建**：普通 `open` 只打开已存在文件，缺失或有歧义就停下；PPT 只有 `ppt open -Doc <路径> -Create` 才新建空稿并落盘，只读请求永不创建；Excel 新建用显式 `new`；Word 不通过 `open` 新建。
5. **用户关稿即停**：Word / Excel / PPT 在协作期间若文档被用户关闭，后续命令统一返回 `DOC_CLOSED`，不静默重开、不写其它稿；用户确认后显式 `open -Doc` 并重读锚点，旧批次不能直接续跑。常规流程不使用 `quit`；仅当确认实例中没有打开的文件时才允许退出，绝不按映像名批量杀进程。
6. **写批次用 `batch -StopOnError`**：技能内所有写操作批次必须带 `-StopOnError`。首个失败后保留已成功项、其余标记 `skipped`，顶层 `ok:false`、退出码 2，并增加 `skippedCount`；逐项检查 `ops[i].ok`、`failedCount` 并回读。通用 `batch` 不保证整批回滚，不要把 `save`/`close`/`quit` 放进编辑批次；同一对 `revise`/`write`/`text -Items` 的原子承诺不能套到 `batch`。
7. **失败即停，不盲目重发**：写入失败、超时、断连或返回 `outcome:"unknown"` 时停止后续写入；客户端超时不代表 COM 已取消。若请求可能已送达，先回读目标区域/差异，等 WPS 恢复后确认，禁止盲目重发。
8. **冲突暂停**：锚点/`expect` 不符、目标被用户改动/关闭、PPT 插删/重排页面或重名形状无法唯一对应、Excel 恢复时当前值与写入前/写后证据不符或日志归属不明，均停止该目标后续操作并报告，禁止覆盖或强行重试。PPT 普通 `restore` 只承诺文本；Excel `restore` 只恢复本批且未被别人继续改的单元格，旧日志默认只预览。
9. **保存与交付**：`save` 仅在用户要求或确认后执行；`save` 会清空 Word 撤销栈，格式类改动要先 `render`/用户确认复核。透明加密是环境相关事实，**不要默认所有环境都有**：仅在已确认部署环境或保存返回明确提示时，按实际返回与 [reference/encryption.md](reference/encryption.md) 说明交付限制，不依赖特定机器上的外部解密脚本。

## 三端能力

- **Word（WPS Writer）**：修订模式批量改写（`revise`，原子批+`expect` 锚点）、批注、页面/表格渲染、字体与排版、样式/页面设置、表格整备（`table -Action plan|normalize`）、题注编号体检（`captions`）、题注/图片/目录/参考文献/域刷新、LaTeX→原生 OMML 公式、原生脚注、单位上标批量修（`unit`）、快照/`diff`/交接单/`undo`。文字改动默认走修订；格式类改动不进修订，保存前需用户确认。详见 [reference/word.md](reference/word.md)。
- **Excel（WPS 表格）**：批量写值/公式（`write` 原子批+`expect`）、整列 `fill`、内存块 `replace`、数据操作（`read -Profile`/`clean`/`fillblanks`/`dedupe`/`deletewhere`/`sort`/`filter`/`copy`/`addcol`/`pivot`/`freeze`/`cformat`/`validate`/`table`）、区域/图表渲染（`render -IncludeCharts`，自动恢复剪贴板）、图表（组合图/次轴、v1.47 起 X/Y 轴刻度与 `chart -Action axis`）、行列/工作表结构编辑、单元格批注、整表快照与批次日志（`diff`/`restore`，`-Cells` 选择性回滚，冲突暂停）。详见 [reference/excel.md](reference/excel.md)。
- **PPT（WPS 演示）**：整稿主题（`theme`/`theme -Detect` 采本稿真实配色）、预设版式建页（8 档成品版式+旧档位+`canvas`/`grid`/`reuse`）、形状级改文字（`text -Items` 批量、保留格式与几何）、全稿查找替换（`replace` 自动 `prereplace` 快照）、原生图表、版式/页脚/套外来模板（`master`）、拆分册/合并多稿（`split`/`merge`）、套图裁切/全稿换图、批注、导出（PDF/PNG/JPG/MD）、`check` 交付前门禁（规则分级+`-Config` 白名单）、`render` 2× 超采样与总览、文本级 `snapshot`/`diff`/`restore`（恢复冲突暂停）。详见 [reference/ppt.md](reference/ppt.md)；JSON 速查卡见 [reference/ppt-json.md](reference/ppt-json.md)，预设版式契约见 [reference/ppt-presets.md](reference/ppt-presets.md)。

## 接管提示

`open` 会默认给窗口标签/标题加「〔AI接管中〕」标记（纯窗口状态，不写文档）；`hint -Doc <路径> -Toast` 弹一句说明，`hint -Text` 更新进度（Writer 状态栏只写不渲染，表格可见），`-Tray` 加托盘图标，PPT 只有显式 `-SlideMark` 才贴逐页内容药丸（save/export 前自动剥离，Ctrl+S 污染会自动修复）。`finish -Doc`/`close -Doc`/`hint -Clear` 会还原标记并清协作意图；租约静默 120 s 后常驻 helper 自动还原并退出（v1.35/v1.36），下一条命令可自动补标。详细机制与边界见 [reference/workflows.md](reference/workflows.md) 与各端 quirks。

## 多任务

一个会话里可同时布置多章节/多区域/多文档任务：子代理并行规划（零 COM），`scripts/tasks*.ps1` 按段/区域合并冲突仲裁，父代理作为唯一写者按顺序提交。Word 见 [reference/multi-task.md](reference/multi-task.md)，Excel 见 [reference/multi-task-excel.md](reference/multi-task-excel.md)，PPT 见 [reference/multi-task-ppt.md](reference/multi-task-ppt.md)，跨 app 波次调度见 [reference/multi-task-session.md](reference/multi-task-session.md)。合并出的冲突需先解决；写批次带 `-StopOnError`，默认不保存，完成后 `finish -Doc` 留窗。

## 参考文档

- [reference/word.md](reference/word.md) / [reference/excel.md](reference/excel.md) / [reference/ppt.md](reference/ppt.md)：按任务阅读的常用命令、最小例子、安全与恢复边界。
- [reference/workflows.md](reference/workflows.md)：Word 详细分步教程、表格整备、单位上标、接管提示、忙重试与剪贴板礼仪。
- [reference/word-quirks.md](reference/word-quirks.md) / [reference/excel-quirks.md](reference/excel-quirks.md) / [reference/ppt-quirks.md](reference/ppt-quirks.md)：WPS COM 实测差异、详细说明与故障排查（含从入口拆出的完整参考）。
- [reference/ppt-json.md](reference/ppt-json.md)：PPT JSON 速查卡；[reference/ppt-presets.md](reference/ppt-presets.md)：预设版式字段契约。
- [reference/encryption.md](reference/encryption.md)：透明加密环境与交付限制（环境相关，非默认假设）。
- [reference/changelog.md](reference/changelog.md)：唯一版本历史；[reference/word-acceptance.md](reference/word-acceptance.md) / [reference/excel-acceptance.md](reference/excel-acceptance.md)：历史验收记录。

## 效果

一份用预设版式 + 主题一次生成的汇报稿（`render -Overview` 六页拼图，带页码），全部改动都发生在 WPS 窗口里：

![PPT 样例：封面色带 / 要点页项目符号 / 章节页色块 / 表格页 / 结束页](docs/example-ppt-overview.png)

Word 侧的修订与表格效果：

| 修订模式改写 | 表格与版式 |
|---|---|
| ![修订](docs/example-revisions.png) | ![表格](docs/example-table.png) |

## 目录

```
SKILL.md               任务入口（≤12 KiB；触发边界、决策表、主入口、写前保护、报错停止条件、链接）
scripts/woc.ps1        主入口：<word|excel|ppt> 分发（woc.cmd 为简单 cmd 兼容壳）
scripts/office.ps1     旧入口兼容别名
scripts/word.ps1       Word 包装器（兼容直接调用）
scripts/excel.ps1      Excel 包装器（兼容直接调用）
scripts/ppt.ps1        PPT 包装器（兼容直接调用）
scripts/tasks*.ps1     多任务协作辅助（split / merge / plan / selftest / 波次调度）
scripts/helper/        三端 C# helper 源码（按源码哈希编译缓存；纯 ASCII + C#5）
reference/             任务指南、quirk 实测、workflows、ppt-json/presets、多任务、encryption、changelog/acceptance
docs/                  截图（随包分发）与开发文档（borrow/perf/release-checklist，不随包分发）
tests/                 离线/真机回归测试（不随包分发）
publish.ps1            发布到部署目录（不带 tests 与开发文档）
```

## 发布

```powershell
.\publish.ps1 -WhatIf     # 干跑：列出会复制/会被清理的文件，不动磁盘
.\publish.ps1            # 部署到 C:\Users\<user>\.agents\skills\wps-office-cooperate
.\publish.ps1 -Target d  # 部署到别处（父目录不是 skills 时需 -Force）
```

- 目标必须是 `…\skills\<name>` 形状，否则拒绝（`-Force` 显式放行）——脚本会清理目标里不属于包的文件，防止误传目录。
- 先 stage 到 `<target>.__staging` 再整体切换，中途失败不会留下半新半旧部署。
- **新增要分发的 `reference\*` 文件必须登记到 `publish.ps1` 的 `$includes`**；本次已登记 `reference\word.md` / `reference\excel.md` / `reference\ppt.md`（未发版）。
- 发版五处同步（frontmatter `version` / 版本说明 / changelog 首条 / README / commit）按仓库内 `docs/release-checklist.md`（开发文档，不随包分发）执行；当前基线 v1.47，本次未发版。

## 开发与测试

- helper 是纯 C#5 单/多文件，改完直接跑 `word.ps1 status` / `excel.ps1 doctor`，源码哈希变了自动重编。
- **一条命令跑全部测试**：`tests\run_all.ps1`（`-SkipWps` 只跑 fast 层，无需 WPS）；`tests\run_all.ps1 -Layer wps` 为三端真实 WPS 驱动器；环境见 `tests\README.md` 与 `requirements-dev.txt`。
- `.ps1` 一律纯 ASCII + UTF-8 with BOM：`tests\check_encoding.ps1` 是编码门禁（fast 层会跑），防止 PS 5.1 按 ANSI 读中文出乱码。
- 测试基线在 `tests/word`、`tests/excel`、`tests/ppt`；`tests/run_all.ps1 -Layer wps -List` 可列出驱动而不运行 WPS。
- 版本历史只有一个出处：[reference/changelog.md](reference/changelog.md)。
