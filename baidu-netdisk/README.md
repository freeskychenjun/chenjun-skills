# baidu-netdisk skill

通过持久化的浏览器会话操作百度网盘（pan.baidu.com）：查找/列出文件、下载、上传、创建/检查分享、筛选到期记录和撤销分享。本目录是技能的源码与唯一真源，再单向发布到本机 agent 实际加载的技能目录。

## 安装与依赖

```bash
git clone https://github.com/freeskychenjun/chenjun-skills.git
# 将 baidu-netdisk 目录复制到或挂接到你的技能目录，例如 ~/.agents/skills/baidu-netdisk
```

需要 Node.js，以及由 `scripts/lib/pw.cjs` 动态解析的本机 `playwright-core`。解析顺序是：标准模块解析 → agent-browser 自带 → 常见全局位置。技能不自带 `node_modules`、不自动安装依赖；找不到时退出 20 并给出安装提示。**本目录的自动化测试不启动真实浏览器、不访问网络，也不读取真实登录数据。**

## 当前能力（v6，保留旧 CLI 命令）

| 类别 | 命令 |
|---|---|
| 会话 | `verify` · `pan.cjs login`（仅指引）· `pan-login-headed.cjs`（用户在可见窗口自行登录） |
| 查找 | `list [all|video|audio|doc|other|bt]` · `search`（索引召回，可能截断）· `search-dir`（按 `/api/list` 分页递归）· `resolve`（关键词或精确路径/ID） |
| 下载 | `download` · `download-dir [--recursive] [--skip-existing] [--concurrency=4]` |
| 上传 | `upload [--force]` · `upload-dir [--force]` |
| 分享 | `share`（单文件，默认 7 天）· `share-dir`（先预览）· `shares` · `share-cancel`（单条、多条、`--expired` 都要先预览）· `share-check`（匿名检查） |

完整参数、安全流程和退出码以 [SKILL.md](SKILL.md) 为准。`--json` 在 stdout 只输出一个对象并带 `command`、`exitCode`；默认日志和机器输出都脱敏，完整链接与提取码只在受限本机结果文件里。

主要行为边界：

- **完整优先**：`list all` / `search-dir` / 内部目录读取使用分页、稳定 ID 去重和可信结束标记。重复页、超时、达到页数上限或扫描错误都标不完整；不完整时阻断写入，只报告已知结果。`search` 达到召回上限不会声称全量；非 `all` 分类按页面数字值导航（`video=1, audio=2, doc=4, other=6, bt=7, all=all`）。常驻 `s-pan-list-loading` 容器不算加载；可见文件行且无活动 loading/skeleton 可直接接受；空态则必须同时有主表可靠空态、无活动 loading/skeleton，以及本分类 `/api/categorylist` 成功且 `info:[]` 的证据并连续稳定，导航后初始空态不能直接当空。接口与 DOM 矛盾报 `nav-inconsistent`，超时 `nav-not-ready`，回落别的分类 `nav-mismatch`，均不是正确分类结果、不输出最终清单。结果仍是部分、不可靠清单（`scanComplete:false`，退出 6）。图片分类仍不支持。
- **精确目标**：关键词解析逐词分别查 `/api/search`，按 `路径+fs_id` 去重后在本地对文件名做 AND 收窄；只有索引完整且唯一精确命中才继续，再以父目录的完整分页列表核对路径、ID、名称与大小。同名、截断、父目录同名多 ID、歧义都停。完整遍历只用于显式目录范围（例如 `search-dir`），不是关键词解析的静默兜底。`--remote-path=/绝对路径 [--fs-id=ID]` 直接解析父目录并核对同一快照。
- **有界并发与等待**：`search-dir` / `download-dir` 的目录遍历使用有界任务池（`--concurrency` 只接受 `1/2/4/8`，默认 4；其他值在启动前报错）；只读失败有限次退避，写操作不自动盲重试。场景用条件轮询和总超时，HTTP 请求及响应体读取也由中止信号限时（默认 30 秒），不再依赖旧的固定长等待或无限挂起。
- **结果验证**：下载先写同目录隐藏临时文件，共享校验器按大小、已知文件头、错误页/截断进行检查，通过后安全落盘，默认不覆盖旧文件。上传同时核对实际目录、空目录和新增 ID，旧 ID 不算新增；目标不存在（`errno=-9`）时创建并重新完整列举后上传，其他错误仍阻断。独立 `share-check` 未给目标名时以验证被接受且列表成功为正证；创建后复核另有错码拒绝证据，否则为未知。
- **一次性确认**：`share-dir` 与所有 `share-cancel` 先只读预览（退出 9）。计划绑定本次完整范围、操作与时效，只可消费一次；执行时必须同时带 `--yes` 和本次预览的 `--plan=<planId>`，不会回退借用最近一次计划。同一范围再次生成预览会使旧计划失效（`plan-superseded`），必须使用最新预览的计划 ID。执行前重新核对全部目标，过期、范围或任一目标变化都不执行，而是返回新的只读预览供重新确认。写入逐条保存，未知不误报成功；`verified ⊆ created`。非 JSON 预览会列出目标、范围、计划期限与后果；歧义 `resolve` 会列出脱敏候选路径、ID、大小。
- **参数与运行环境**：参数在启动浏览器前预检（退出 2）。`verify` 区分未登录、空盘、只读接口异常与 profile 占用；profile 同目录互斥，不让并发报错误导用户重新登录。

## 目录结构

```
.
├── SKILL.md                 # ★ 触发描述、决策表、确认/退出码与安全规则
├── scripts/                 # ★ 发布给 agent 的入口与实现
│   ├── pan.cjs              #   薄入口，调用真实 CLI 模块
│   ├── share-check.cjs      #   匿名分享检查 CLI
│   ├── pan-login-headed.cjs #   用户自行扫码/登录的可见窗口脚本
│   └── lib/                 #   pan-cli / pan-service / pan-core / walk / share-verify
│                            #   file-validator / plan-store / paths / pw
├── references/              # ★ internals.md 接口地图；pitfalls.md 坑集
├── evals/evals.json         # ★ v6 合成评测，不含真实链接/提取码/个人资料
├── publish.ps1              # 白名单镜像发布、源码/目标防护、DryRun、哈希核对
├── tests/                   # 离线回归测试（不发布，无真实 I/O 外部边界）
├── dev/                     # 开发期旧脚本，保留备查（不发布）
├── .gitignore
└── README.md                # 本开发说明（不发布）
```

带 ★ 的内容进入发布白名单：`SKILL.md`、`scripts/`、`references/`、`evals/`。`tests/` 中用替身替代浏览器、接口、时钟等外部边界，实际运行入口、服务、校验器与文件写入路径；它们是可重复的离线回归门，**不是真实网盘验证**。

## 数据目录与隐私

默认运行时目录为 `%USERPROFILE%\.dsh\baidu-pan`，可用 `BAIDU_PAN_HOME` 覆盖；与登录脚本沿用同一个默认。`browser-profile/` 含登录凭据，绝不能提交、复制给他人或打包发布。下载、可选截图、逐项账本（`download-ledger.json`、`upload-ledger.json`、`share-ledger.json`、`share-results.json`）、确认计划 `confirmation-plans/` 和分享清单（`share-result.json`、`share-list.json`、`share-list.md` 等）也属于运行时产物，已由 `.gitignore` 兜底（忽略不会移除已跟踪文件）。

分享链接与提取码是敏感交付物；只能从受限清单按用户授权范围转交，不粘贴到普通日志、公开工单或无关会话。清理只作用于本次明确归属的临时文件，`*.part` 临时名不与旧文件混用，永不清理登录目录。

## 离线测试与验证

```powershell
# 语法检查（示例：对全部脚本与测试逐个检查）
Get-ChildItem scripts,tests -Recurse -Include *.cjs -File | ForEach-Object { node --check $_.FullName; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE } }

# 全量离线回归；不启动真实浏览器、不联网
node --test tests/*.test.cjs

# 仅验证发布脚本的解析/防护（Windows 上实际调用 PowerShell 5.1，也只写临时目录）
node --test tests/publish-guard.test.cjs
```

测试覆盖 R1–R7：不完整分页/同名/ID 不猜、队列有界并发、下载临时文件与完整性、上传实际目录/空目录/旧 ID/未知保存、匿名正反证据与未知、撤销及批量分享一次确认和确认后变化、不可信页面不输入。另含参数预检、退出码、脱敏、路径契约、最终产物与发布防护。红绿证据记录在实现过程与最终交付说明里；勿将夹具通过写成真实网盘已通过。

## 开发 → 发布

**本仓库改造步骤不包含实际发布。** 正式发布只在主会话另行授权后执行；以下保留原流程供维护者使用。

1. 修改白名单内容并先跑离线测试；提交由维护者按仓库约定完成，勿自动 `git add -A`。
2. `publish.ps1` 默认要求源码工作树干净，除非显式 `-AllowDirty`；目标是严格的技能目录（需有有效 `SKILL.md`，默认目标名为 `baidu-netdisk`）。
3. 默认目标之外的临时目录 DryRun 必须显式确认：`powershell -File publish.ps1 -DryRun -AllowDirty -ConfirmNonStandardTarget -Target <临时技能目录>`。新建临时目标时放一份最小的有效技能说明供结构校验，不能指向源码或包含源码。
4. 脚本解析真实路径，拒绝目标等于/位于源码内/包含源码，也处理 junction 回指；`-DryRun` 只读并列出镜像会删除的非白名单文件。正式发布前人工确认无意外删除或敏感样例。
5. 发布为白名单镜像：目标中不在技能包的旧文件会被删除；`-DryRun` 的删除标记要逐项看。默认目标使用真实发布前仍须谨慎；回退代码不会撤销已创建的分享。

本机发布脚本用 **Windows PowerShell 5.1（`powershell -File`，不是 `pwsh`）**。含中文的 `.ps1` 文件必须是 UTF-8 BOM（`EF BB BF`），修改后先做 `[System.Management.Automation.Language.Parser]::ParseFile(...)` 语法自检；无 BOM 会被按 GBK 解析并出错。`publish.ps1` 已带 BOM，`tests/publish-guard.test.cjs` 同时检查字节与 PS5.1 可解析性。

## 版本沿革

| 版本 | 内容 |
|---|---|
| init/v2 | 项目化与基础 skill 源码/发布管线；search/resolve 与 list 分类映射。 |
| v3/v4 | 批量三件套；发现同名冲突静默改名；分享记录与失效判断。 |
| v5 | 下载魔数补 OLE2；并入 monorepo 并改根目录白名单发布。 |
| v6（本次离线改造） | 服务/CLI/验证器拆分接线；R1–R7 防护与回归；分页完整性、有界目录并发、条件等待、共享下载校验、真实上传差集、一次性确认、匿名正反证据；脱敏日志、参数预检、`--json` 单对象；合成评测、文档同步、发布防护与 UTF-8 BOM。**仅模拟边界验证，未进行真实网盘验证、未发布。** |
