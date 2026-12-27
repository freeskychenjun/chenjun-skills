# baidu-netdisk skill

通过持久化的浏览器会话操作百度网盘（pan.baidu.com）：浏览/搜索网盘文件、下载、上传、创建分享链接（含提取码）。

本目录是 `baidu-netdisk` 技能的源码与**唯一真源**，已并入 [chenjun-skills](../) monorepo。
技能内容在本目录开发、用 git 做版本管理，然后**单向发布**到本机 agent 实际加载的技能目录：

```
<仓库>\baidu-netdisk\                                ← 源码（本目录，git 管理）
            │
            │  publish.ps1         （白名单镜像发布）
            ▼
C:\Users\Administrator\.agents\skills\baidu-netdisk\ ← 发布产物（agent 实际读这里）
```

**为什么要分开**：技能目录会被多个 agent 直接读写；没有版本管理时，谁改了什么无从追溯、也无法回滚。
把「开发」与「发布」分开之后，任何一版技能都能对应到一个确定的提交。

## 安装

```bash
git clone https://github.com/freeskychenjun/chenjun-skills.git
# 把 baidu-netdisk 目录复制到（或 junction 到）你的技能目录：
#   Claude Code / DSH / pi:  ~/.agents/skills/baidu-netdisk
```

也可以直接用仓库自带的 `publish.ps1` 发布到本机 `~/.agents/skills/baidu-netdisk`（见下文「开发 → 发布」）。

## 技能能力一览（v5，14 条命令）

| 类别 | 命令 |
|---|---|
| 查找 | `list [分类]` · `search <关键词...> [--ext] [--path]`（**多关键字 AND**）· `search-dir <网盘目录> <关键词...>`（**权威遍历**，无 500 召回上限）· `resolve <名称>` |
| 下载 | `download <名称> [目录]` · `download-dir <网盘目录> [--recursive] [--skip-existing]` |
| 上传 | `upload <文件> [目录] [--force]` · `upload-dir <本地目录> [目标] [--force]`（保持结构） |
| 分享 | `share <名称> [有效期] [提取码]` · `share-dir <目录> [--yes]` · `shares [--expiring/--invalid]` · `share-cancel <id.../[--expired]> [--yes]` |
| 会话 | `verify` · `pan-login-headed.cjs`（登录）· `share-check.cjs <链接> [提取码]` |

完整用法、安全纪律与坑见 **`SKILL.md`** 与 **`references\`**（那是发布给 agent 读的，最权威）。

## 目录结构

```
.
├── SKILL.md               # ★ 技能主文件（触发描述 + 工作流 + 安全纪律 + 验证元纪律）
├── scripts\               # ★ pan.cjs（命令入口）/ pan-login-headed.cjs / share-check.cjs / lib\pw.cjs
├── references\            # ★ internals.md（接口地图）/ pitfalls.md（坑集）
├── evals\evals.json       # ★ 评测用例
├── publish.ps1            # ★ 发布脚本（白名单镜像 → 技能目录；干净工作树看门狗 + MD5 校验）
├── dev\                   # 开发期脚本，保留备查（不发布）
│   ├── tree.cjs           #   只读打印远端目录树（校验批量操作用）
│   ├── probe-*.cjs        #   各类只读侦察（能力/分类导航/上传行为/mkdir/分享记录字段…）
│   ├── share-cancel.cjs / cleanup-tests.cjs   # 测试产物的撤销与清理（白名单硬匹配）
│   ├── test-ext-regex.cjs #   「取文件真实源码求值」的正则测试法（避免重打引入转义偏差）
│   └── legacy\            #   已被 skill 取代的旧版，仅供考古
├── .gitignore
└── README.md
```

带 ★ 的是会被发布给 agent 的内容（`publish.ps1` 的白名单：`SKILL.md` / `scripts` / `references` / `evals`）。
其余（`dev\`、`README.md`、`publish.ps1` 自身、`.gitignore`）是开发材料，留在仓库里不发布。

**已被 git 忽略**（`.gitignore`）：`browser-profile\`（**含登录凭据**）、`shots\`、`downloads\`、
`backup-skill-*\`、`*.log`、`share-result.json`、`search-result.json`、`dev/_*_test_/` 等测试夹具、`eval-workspace/`。

## 开发 → 发布

```powershell
cd "<仓库>\baidu-netdisk"

# 1) 改 SKILL.md / scripts\ / references\ / evals\ 下的内容
# 2) 提交（publish 默认要求工作树干净）；优先显式 add 具体文件，别盲目 add -A
git add SKILL.md scripts references ; git commit -m "..."

# 3) 先看会改什么（推荐）
powershell -File publish.ps1 -DryRun

# 4) 正式发布（发布后自动逐文件 MD5 校验）
powershell -File publish.ps1
```

发布是**镜像**语义：目标目录里不属于技能包（白名单）的文件会被删除。`-DryRun` 会把这类文件标成 `-` 让你先看清楚。

若工作树有未提交改动，`publish.ps1` 会**拒绝发布**（除非显式 `-AllowDirty`）——
这样"发布出去的东西"总能对应到一个提交，出问题才有得回滚。

## 运行时数据不在本目录

技能运行时的数据（登录 profile、下载、截图、`share-result.json`、`shares.json`、`search-result.json`）
默认在 **`%USERPROFILE%\.dsh\baidu-pan`**，可用环境变量 `BAIDU_PAN_HOME` 覆盖。

这是刻意的：`browser-profile` 里含 `BDUSS`/`STOKEN` 等 cookie，**等同于账号钥匙**，
放在技能目录或版本库里都是隐患。

迁移前遗留的旧开发目录里那个数百 MB 的 `browser-profile\`（登录态已迁到 `~/.dsh/baidu-pan`）
已被 git 忽略，确认不需要后可以删除。

## ⚠️ 注意事项

1. **`browser-profile/` 绝不要提交**，也不要把技能目录打包发给别人。
   撤销授权：百度网盘 App → 我的 → 设置 → 账号管理 → 账号安全管理 → 授权管理。
2. **发布是单向的**：如果有人（或另一个 agent）直接改了发布目标里的文件，
   下次 `publish.ps1` 会把这些改动**删掉**。`-DryRun` 的 `-` 行就是在提醒这件事。
   正确做法是把改动搬回 `SKILL.md` / `scripts\` / `references\` / `evals\` 再发布。
3. **改了技能内容后重新扫描可能不生效**，新会话才会加载新版（技能目录的扫描时机由 DSH 决定）。
4. 调试脚本放 `dev\`，不要放白名单目录（`scripts\` / `references\` / `evals\` / `SKILL.md`）——白名单里的东西会原样发布给 agent 看。
5. **不能并发调用本 skill 的脚本**：同一 `browser-profile` 同时只能有一个 Chromium 实例，
   并发会因 profile 锁失败，且**报的是假的「会话已失效」**（真因是锁冲突，别去重新登录）。
   需要并发（如对照评测）时，给每个 run 独立的 `BAIDU_PAN_HOME` + profile 副本；
   同时给每个 run **独立的输出目录**（两个评测 run 曾因共享桌面路径互相覆盖文件）。
6. **本机只有 Windows PowerShell 5.1（没有 `pwsh` 7）**，因此：
   - 调用脚本用 `powershell -File ...`，**不是** `pwsh -File ...`。
   - **任何含中文的 `.ps1` 必须存成 UTF-8 带 BOM。** 5.1 会把无 BOM 的文件按 ANSI(GBK) 解析，
     中文变乱码并直接语法报错（本项目的 `publish.ps1` 就踩过一次，报错形如
     `Say "鐩爣宸叉槸鏈€鏂?` → `Missing closing ')'`）。同一坑已复发两次——
     写完含中文的 `.ps1` **立刻**做下面两步，不要等运行时才发现：

     ```powershell
     # 1) 转 UTF-8 with BOM（write 类工具通常写的是无 BOM 的 UTF-8）
     $p = 'publish.ps1'
     $t = [System.IO.File]::ReadAllText($p, [System.Text.UTF8Encoding]::new($false))
     [System.IO.File]::WriteAllText($p, $t, [System.Text.UTF8Encoding]::new($true))
     # 2) 立刻语法自检
     $err = $null
     [void][System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path $p), [ref]$null, [ref]$err)
     if ($err.Count) { $err | Select-Object -First 5 | ForEach-Object { $_.Message } } else { 'OK' }
     ```

     校验前 3 字节应为 `EF BB BF`。
   - PowerShell 字符串里 `\"` 不是转义（反引号才是）；含引号/反引号的多行文本用 here-string `@'...'@`。

## 版本沿革

| 版本 | 内容 |
|---|---|
| init | 项目化：skill 源码 + git + publish.ps1 发布管线（基线取自已发布版） |
| v2 | pi agent 加入 search/resolve；修 `--ext` 正则转义、`list` 分类落地（分类值实测：video=1/audio=2/doc=4/other=6/bt=7，图片是独立 timeline 视图不支持） |
| v3 | 批量三件套 download-dir / upload-dir / share-dir；发现**百度同名冲突会静默加时间戳改名**（故 upload-dir 逐文件核对文件名、绝不盲目 mkdir） |
| v4 | 分享管理 shares / share-cancel；失效判据 `expiredType === -1`（绝不能用 `lastExpireTime === 0`） |
| 评测后修复 | 源文件被删的第二种死法（`typicalPath` 不以 `/` 开头；`typicalCategory` 不是有效判据）、shares.json 全量快照不被筛选覆盖、剩余天数改用服务器 servertime |
| 多关键字 | `search 四方井 报告`（AND；逐词召回取并集，实测整串召回会漏） |
| 500 上限 | pi agent 实测发现 `/api/search` **每词召回上限 500 条**（撞限静默截断，AND 会漏文件）⇒ `apiSearch` 加 `capped` 检测与显式警告；新增 `search-dir` 走 `/api/list` 权威遍历（8 并发 + bdstoken 缓存，863 目录 162s） |
| v5 | 下载魔数校验白名单补 OLE2（老版 .doc/.xls/.ppt 不再误报校验失败） |
| monorepo | 并入 chenjun-skills；目录对齐 monorepo 约定：`SKILL.md`/`scripts`/`references`/`evals` 提到技能根，`publish.ps1` 移到根并改为白名单发布 |

两轮对照评测的结论：对强 agent，本 skill 的价值是**效率与护栏**（省 3~18 倍探索、消除已知弯路、
安全闸、零副作用），**不是能力门槛**——详见 `~/.dsh/workspace/reference/百度网盘接入.md` §九/§十。
