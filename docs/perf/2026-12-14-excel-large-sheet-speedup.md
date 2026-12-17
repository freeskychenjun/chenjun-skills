# Excel 大表在线处理提速研究

> 日期：2026-12-14 · 对象：wps-office-cooperate v1.44（研究时）→ **v1.45（已实施）** · 结论：**是快照的锅；修复后大表快照类命令从分钟级/超时失败降到 2.5–7 秒**

## 实施状态（v1.45，2026-12-14）

用户确认后已把方案落到正式源码（**未提交 git**）：

| 方案项 | 状态 | 位置 |
|---|---|---|
| P0 快照取址本地化 | ✅ 已实施 | `scripts/helper/excel/EtHelper.cs` `CaptureBook` |
| P0 外层命令带 `-Mta` | ✅ 文档已改 | `SKILL.md` 完整可跑形式 + 调用铁律 |
| P1 `restore` 块写 | ✅ 已实施 | `EtHelper.cs` `BuildRestoreRuns` / `ParseA1` / `WriteValue` |
| P1 守护进程忙时不回退一次性进程 | ✅ 已实施（`DAEMON_BUSY`） | `scripts/woc-app-common.ps1` + 三端 `-ExePath` |
| P1 `clean` / `fillblanks` 公式列块写 | ✅ 已实施 | `scripts/helper/excel/EtData.cs` |
| P1 `search` 命中地址本地化（研究时新发现） | ✅ 已实施 | `EtHelper.cs` `SearchBook` |
| P2 `write` 块写不取 `Text` | ✅ 已实施 | `EtHelper.cs` `WriteCells` |
| P3 `snapshot -Sheet` 假告警 | ✅ 已实施 | `scripts/excel.ps1` `$paramCommandSkips` |
| P2 批次快照改「日志式」 | ✅ 已实施（v1.46，用户确认后） | `EtHelper.cs` `BatchJournal` / `DiffJournal` / `RestoreJournal`；`EtReplace.cs` |

最终代码上的实测（文档写法、外层 STA 约 2.2 s/条）：

| 量级 | `snapshot` | `write` 改 1 格 | `diff` | `restore` |
|---|---|---|---|---|
| 6 万格 | 2.6 s（原 106.7 s） | 2.8 s（原 105.6 s） | 2.7 s（原 117.7 s） | 2.8 s（原 114.1 s） |
| 12 万格 | 2.6 s（原 180 s 超时；放宽超时 225.0 s） | 2.5 s（原 206 s 超时；223.8 s） | 2.9 s（原 239.1 s） | 2.7 s（原 237.0 s） |
| 60 万格 | 3.7–4.5 s（原外推约 18 min） | 4.1–4.5 s | 6.9–7.0 s | 6.8–7.0 s |

其它实测：`restore` 4,000 个差异格 23.4 s → 0.73 s（写回阶段约 9.3 s → 约 0.1 s）；6 万格上 2,000 格块 + 100 条公式的 `restore` 106.3 s → 1.3 s；`search` 60 万格 50,032 命中 133.8 s → 6.4 s。

验证：`tests\run_all.ps1 -Layer fast` 10/10；`tests\excel\run_data.ps1` **228 PASS / 0 FAIL / 0 SKIP**；`tests\excel\multi-task\check_tasks.ps1` 15/15；新旧两版 A/B 对照（边界 / 公式混排 / 大块恢复 / 恢复性能 / search）全部一致；`DAEMON_BUSY` 端到端复现。验收记录 → `reference/excel-acceptance.md`「v1.45」，实测表 → `reference/excel-quirks.md`「v1.45 补充」。

### 真实文件验证（2026-12-14，用户提供的 `乐平枢纽径流调节过程.xlsx` 的副本）

6.63 MB、3 张表（调节过程 16077×33、库容曲线 40×7、调度图计算 16081×37）、676,349 个非空格、约 40 万个公式、584 处合并单元格，文件里缓存的公式结果与公式算出来的不一致（陈旧）。

| 命令 | v1.44 | v1.45 |
|---|---|---|
| `snapshot`（默认 180 s 超时） | **181.2 s → TIMEOUT**（用户昨天遇到的问题） | 5.0 s |
| `open` / `read` 概况 / `read` 表 | 未测（读路径本来就是整块读） | 6.5 / 2.4 / 4.4 s |
| `write` 改 1 格（自动批次快照 338,108 格） | 同样会超时 | 11.7 s |
| `diff` | 同样会超时 | 8.0 s（`totalChanges:3222`，其中 `recalculated:3221`） |
| `restore` | 同样会超时 | 16.3 s（改「公式没变的格不重写」之前是 83.8 s） |

这一轮又暴露并修掉一处：`restore` 原先把三千多条**公式没变**的联动格原样重写（83.8 s），现在不写（16.3 s），`diff` 用 `recalculated` 把"公式没变、只是重算"的格单独计数。回滚后 `diff` 仍有的 3,202 处全是这一类——文件缓存陈旧，重算后对不上，不是回滚失败。

副作用：这张表一次显式 `snapshot` 落 33.9 MB 到 `%LOCALAPPDATA%\wps-office-cooperate\excel-snapshots\<key>\`。每条 `write` 另落 14.9 MB 的整表批次快照（20 条 write 就是 300 MB）——**v1.46 已改成只存本批写入区域的日志**：同一文件上 225 字节，`write` 11.7 s → 10.1 s，`diff`/`restore -Since <批次>` 8.0/16.3 s → 0.7/9.3 s；代价是回滚范围收窄（只撤本批、不清空别处新增的格，`diff` 不含公式联动）。

## 一、结论

1. **慢的根源就是快照**，而且不只是慢：`snapshot` / `write` / `fill` / `replace` / `diff` / `restore` 全部共用 `CaptureBook`，而它**对每一个非空单元格做 2 次 COM 往返**去取地址（`scripts/helper/excel/EtHelper.cs:2625`）。本机实测 **1.86 ms/非空格**。
2. **超过约 10 万格就不是慢，是失败**：包装层守护进程读超时 180 s（`scripts/woc-app-common.ps1:283`），实测 12 万格的 `snapshot` 182 s 后报 `TIMEOUT`，`write` 206 s 后报 `TIMEOUT`；而且超时后包装层会**悄悄回退到一次性进程把同一件事重做一遍**，两个 helper 同时压 WPS。
3. **修复只有几行**：单元格地址本来就等于「UsedRange 原点 + 偏移」，本地算即可，不必问 COM。补丁见 `capturebook-local-address.diff`（`git apply --check` 通过）：
   - 6 万格：`snapshot` 106.7 s → 2.50 s，`write` 105.6 s → 2.38 s，`diff` 117.7 s → 2.56 s，`restore` 114.1 s → 2.60 s（**43×–46×**）
   - 12 万格：原版 TIMEOUT 失败 → 补丁版 2.5–2.9 s 全部成功
   - 60 万格：补丁版 `snapshot` 3.57 s / `write` 3.53 s / `diff` 4.79 s / `restore` 4.64 s（原版按实测单价外推约 18 分钟/条）
   - 正确性：新旧两版快照逐格对账 **56,136 格完全一致**，文件字节数相同（1,160,096 B）
4. **修复后剩下的头号开销不是数据量，是进程启动**：按文档写法每条命令约 2.3 s，其中约 1.5 s 是外层 PowerShell 缺 `-Mta` 的 STA 公寓初始化税；外层加 `-Mta` 降到 0.67 s，直接调 `excel.ps1 -Mta` 降到 0.42 s。

## 二、实测数据

环境：本机 WPS 表格 12.1.0.29690（`KET.Application`，`status` 回报的 build）、PowerShell 5.1、守护进程模式（默认）。
夹具：`docs/perf/make_big.py` 生成的合成簿——`Big` 表（表头 + N 行 × 12 列，最后一列是公式）+ `Small` 表（30×4）。每条命令端到端计时（`docs/perf/time.ps1`：包装层 + 守护进程 + COM）。

| 非空格量级（Big 表） | 命令 | 原版 v1.44 | 补丁版 | 倍数 |
|---|---|---|---|---|
| 6 万格（5000×12） | `snapshot` | 106.7 s | 2.50 s | 43× |
| 6 万格 | `write` 改 1 格（自动批次快照） | 105.6 s | 2.38 s | 44× |
| 6 万格 | `diff` | 117.7 s | 2.56 s | 46× |
| 6 万格 | `restore` | 114.1 s | 2.60 s | 44× |
| 6 万格 | `read -Sheet Big`（概况） | 2.38 s | 2.42 s | — |
| 12 万格（10000×12） | `snapshot` | **182.2 s → TIMEOUT 失败**（`-TimeoutSec 600` 实测 225.0 s） | 2.56 s | 失败 → 成功 |
| 12 万格 | `write` 改 1 格 | **206.0 s → TIMEOUT 失败**（放宽超时 223.8 s） | 2.52 s | 失败 → 成功 |
| 12 万格 | `diff` / `restore` | 默认 180 s 同样 TIMEOUT（放宽超时 239.1 s / 237.0 s） | 2.85 s / 2.69 s | 约 85× |
| 60 万格（50000×12） | `snapshot` | 未测（外推 ≈ 18 min） | 3.57 s | ≈ 300× |
| 60 万格 | `write` 改 1 格 | 未测 | 3.53 s | — |
| 60 万格 | `diff` / `restore` | 未测 | 4.79 s / 4.64 s | — |
| 60 万格 | `read -Sheet Big`（概况） | 未测 | 3.90 s | — |

单价：原版 (106.7 − 2.4) s ÷ 56,136 非空格 ≈ **1.86 ms/格**，即每次 COM 往返约 0.93 ms；补丁版 60 万格纯工作约 1.3 s ≈ **2 µs/格**。

超时后的连带行为（12 万格实测）：`snapshot` 超时后守护进程仍卡在 COM 循环里；下一条 `write` 连不上管道，包装层回退到一次性进程重做整份批次快照（`scripts/woc-app-common.ps1:294-313`），180 s 后被 kill 再报 TIMEOUT——期间 `et.exe` 与两个 `EtHelper.exe` 同时满载。

## 三、根因

调用链（全部落到同一个函数）：

| 命令 | 入口 | 触发快照的位置 |
|---|---|---|
| `snapshot` | `SnapshotBook` | `EtHelper.cs:2659` → `CaptureBook` |
| `write` | `WriteCells` | `EtHelper.cs:1951` → `BatchSnapshot` → `CaptureBook`（**每条 write 自动拍**） |
| `fill` | `FillFormula` | `EtHelper.cs:2060` → `BatchSnapshot` |
| `replace` | `EtReplace.cs:274` | `BatchSnapshot` |
| `diff` | `DiffBook` | `EtHelper.cs:2718` → `CaptureBook` |
| `restore` | `RestoreBook` | `EtHelper.cs:2784` → `CaptureBook` |

`CaptureBook`（`EtHelper.cs:2594-2636`）里，值和公式已经是两次整块读取（`ReadValues(range)` / `range.Formula`），唯独地址是逐格问的：

```csharp
cells[(string)range.Cells[i, j].Address[false, false]] = cell;   // 每个非空格 2 次 COM 往返
```

所以成本是 O(非空格数) × 2 × COM 往返，而不是 O(表数)。`write` 改一个格子也要为整张表付这份钱（批次快照覆盖被写的整张表）。

## 四、已验证的修复（P0）

补丁：`docs/perf/capturebook-local-address.diff`（只改 `CaptureBook` 的取址方式；**已应用到正式源码**，文件保留作研究阶段记录，对当前源码不再可重复应用）。

```csharp
int row0 = (int)range.Row, col0 = (int)range.Column;      // 每张表多 2 次 COM
string[] letters = new string[cols + 1];
for (int j = 1; j <= cols; j++) letters[j] = ColLetter(col0 + j - 1);
...
cells[letters[j] + rowText] = cell;                        // 本地拼 "C2"
```

验证方式：同一份 6 万格夹具，原版与补丁版各 `snapshot -Out` 一次，`docs/perf/compare_snap.py` 逐格比对——表名、used range、每个格键、每个值与公式**全部一致**（56,136 格），两个 JSON 文件字节数相同。补丁未改动任何对外行为：快照格式、返回字段、`diff`/`restore` 语义都不变。

## 五、修复后剩下的瓶颈（按影响排序）

1. **每条命令的固定开销（约 2.3 s）**——实测（`docs/perf/overhead.ps1`）：

   | 调用方式 | 实测 |
   |---|---|
   | 文档写法 `powershell -NoProfile … -File scripts\woc.ps1 excel status` | 2.12–2.37 s |
   | 外层加 `-Mta` | 0.67–0.68 s |
   | 直接 `powershell -Mta … -File scripts\excel.ps1 status` | 0.40–0.44 s |
   | `batch -Ops` 一次跑 5 条（外层仍是 STA） | 2.31 s |
   | 裸 PowerShell 启动：STA / `-Mta` | 1564 ms / 91 ms |

   `woc.ps1` 只给**内层**子进程加 `-Mta`（`scripts/woc.ps1:53`），外层调用进程仍按 STA 启动；SKILL.md 的「完整可跑形式」也没带 `-Mta`。数据量修好之后，这条税就是小命令工作流的主要成本。
2. **`restore` 逐格写回**（`EtHelper.cs:2878-2915`）：每个差异格 4 次 COM（先 `ws.Range(addr).Formula` 存旧值 2 次 + 写 2 次），而旧值其实已经在内存里的 `now` 快照中（`EtHelper.cs:2784`），**存旧值那 2 次是冗余的**。按 0.93 ms/次算，1 万个差异格约 36 s；连续格合并成块写可再降一个量级。
3. **`write` 每个目标 2 次 `Range.Text`**（`EtHelper.cs:1974, 1984`）取 before/after：多格区域的 `Text` 本来就拿不到东西（`reference/excel-quirks.md`），块写时是纯浪费。
4. **数据清洗在公式列上退化为逐格**：`clean` 每行 3 次 COM（`EtData.cs:498-506`），`fillblanks` 每个空格 2 次（`EtData.cs:633`）。5 万行公式列约 135 s。
5. **超时回退放大**（`woc-app-common.ps1:285-286, 294-313`）：守护进程「忙」与「不在」无法区分，忙时回退到一次性进程会把负载翻倍并让两条都超时。应先 ping 判定：守护进程在但忙 → 直接报 BUSY/TIMEOUT，不重做。
6. **`snapshot -Sheet` 的假告警**：`scripts/param-check.ps1:45-50` 按 `sheet` 找键，而快照命令把它写进 `sheets`（`scripts/excel.ps1:519`），于是每次都报 `WARN ignored parameter -Sheet`——参数其实生效了（实测只拍 Small 表 2.5 s）。给 `snapshot` 命令加一条 `Sheet` 的命令级豁免即可。

## 六、建议的落地顺序（实施情况见文首「实施状态」）

| 优先级 | 事项 | 预期收益 | 风险 |
|---|---|---|---|
| P0 | 应用 `capturebook-local-address.diff` | 快照类命令 43×–300×；10 万格以上从失败变可用 | 低：已逐格对账；需跑 Excel 回归 |
| P0 | 文档与调用约定：外层命令带 `-Mta`（或直接调 `excel.ps1`） | 每条命令 2.3 s → 0.67 s / 0.42 s | 无（外层不用 COM） |
| P1 | `restore` 去掉冗余旧值读取 + 连续格块写 | 大量差异格时 3–10× | 中：回滚路径要重写 |
| P1 | 守护进程忙时不回退一次性进程 | 消除「双进程重做」 | 低 |
| P1 | `clean` / `fillblanks` 公式列改块写 | 公式列 5 万行 135 s → 数秒 | 中：公式保护逻辑要保留 |
| P2 | `write` 块写时不再取 `Text` | 每目标省 2 次 COM | 低（返回值 before/after 语义要说明） |
| P2 | 批次快照改「日志式」（只存被写区域，不存整表） | `write` 与表大小脱钩（60 万格省约 1.3 s/次） | **语义变化**：回滚范围从整表收窄到本批；需用户决策 |
| P3 | 修 `snapshot -Sheet` 假告警 | 少一条误导性 stderr | 无 |

## 七、风险与必须回归的用例

- 补丁不改变快照格式与语义，风险集中在**地址推导的边界**：合并单元格（值只在左上格，其余格本就为空被跳过）、`UsedRange` 为单格、以及应用被设成 R1C1 引用样式（旧的 COM 取址会给出 `R2C3` 这类键，新代码恒为 A1——对 `restore -Cells "Sheet1!C2"` 反而更稳）。夹具里没有合并单元格，**这一条要在真实表上再看一眼**。
- 改源码后至少跑：`tests/excel/run_data.ps1` 的 `13-snapshot`（表范围快照的 diff/restore 隔离）与 `14-restore`（`-Cells` 选择性回滚），`tests/excel/multi-task/check_tasks.ps1`（snapshot → diff 归因），以及 `tests/excel/check_data.py` 全量。
- 不要为了提速削弱快照：Excel 侧没有修订层，Ctrl+Z 撤不回 Agent 的改动，快照是唯一回滚手段。P2 的「日志式批次快照」是**收窄范围**（只撤本批），不是去掉；是否接受应由使用者决定。

## 八、复现方法

```powershell
New-Item -ItemType Directory -Force .tmp | Out-Null
python docs\perf\make_big.py --out .tmp\mid.xlsx --rows 5000 --cols 12
powershell -NoProfile -ExecutionPolicy Bypass -File docs\perf\time.ps1 -Doc <绝对路径>\.tmp\mid.xlsx
# A/B：把 scripts 复制一份并打上补丁，再把 -Woc 指过去
powershell -NoProfile -ExecutionPolicy Bypass -File docs\perf\time.ps1 -Doc <绝对路径>\.tmp\mid.xlsx -Woc <副本>\woc.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File docs\perf\overhead.ps1 -Doc <绝对路径>\.tmp\mid.xlsx
python docs\perf\compare_snap.py old.json new.json
```

## 九、没有验证的事（截至 v1.45 实施完成）

- 真实文件只用**副本**测了核心命令（没有跑用户昨天那条完整工作流，也没有在原件上操作）；其余仍是合成夹具。
- 60 万格的**原版**耗时仍是按 6 万格实测单价**外推**的（约 18 分钟/条），没有实跑；12 万格已用 `-TimeoutSec 600` 实跑。
- `restore` 在**上万差异格**下的耗时没有测（最大实测 4,000 格）。
- Word / PPT 侧没有回归（包装层只加了 `-ExePath` 透传与忙时判定）。
- 只在本机 WPS 12.1.0.29690 上测过；单次 COM 往返 0.93 ms 这个单价在别的机器上会不同。
