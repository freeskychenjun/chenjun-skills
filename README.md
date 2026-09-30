# 百度网盘 skill · 开发项目

这里是 **`baidu-netdisk` 技能的开发目录与唯一真源（source of truth）**。

技能内容（`skill/`）在本目录开发、用 git 做版本管理，然后**单向发布**到 DSH 实际加载的技能目录：

```
D:\DSH工作区\百度网盘\skill\                          ← 源码（本仓库，git 管理）
            │
            │  tools\publish.ps1   （镜像发布）
            ▼
C:\Users\Administrator\.agents\skills\baidu-netdisk\  ← 发布产物（agent 实际读这里）
```

**为什么要分开**：技能目录会被多个 agent 直接读写；没有版本管理时，谁改了什么无从追溯、也无法回滚。
把「开发」与「发布」分开之后，任何一版技能都能对应到一个确定的提交。

## 目录结构

```
.
├── skill\                 # ★ 技能源码 —— 只放会被发布的内容
│   ├── SKILL.md           #   技能主文件（触发描述 + 工作流 + 安全纪律）
│   ├── scripts\           #   pan.cjs / pan-login-headed.cjs / share-check.cjs / lib\pw.cjs
│   ├── references\        #   internals.md（接口地图）/ pitfalls.md（坑集）
│   └── evals\evals.json   #   测试用例
├── tools\
│   └── publish.ps1        # ★ 发布脚本（镜像 skill\ → 技能目录，含校验）
├── dev\                   # 开发期的一次性脚本（探测/诊断/打通），保留备查
│   └── legacy\            #   已被 skill\ 取代的旧版，仅供考古
├── .gitignore
└── README.md
```

**不属于源码、且已被 git 忽略**（`.gitignore`）：`browser-profile\`、`shots\`、`downloads\`、
`backup-skill-*\`、`*.log`、`share-result.json`。

## 开发 → 发布

```powershell
cd "D:\DSH工作区\百度网盘"

# 1) 改 skill\ 下的源码
# 2) 提交（publish 默认要求工作树干净）
git add -A ; git commit -m "..."

# 3) 先看会改什么（推荐）
powershell -File tools\publish.ps1 -DryRun

# 4) 正式发布（发布后自动逐文件 MD5 校验）
powershell -File tools\publish.ps1
```

发布是**镜像**语义：目标目录里不属于源码的文件会被删除。`-DryRun` 会把这类文件标成 `-` 让你先看清楚。

若工作树有未提交改动，`publish.ps1` 会**拒绝发布**（除非显式 `-AllowDirty`）——
这样"发布出去的东西"总能对应到一个提交，出问题才有得回滚。

## 运行时数据不在本目录

技能运行时的数据（登录 profile、下载、截图、`share-result.json`）默认在 **`%USERPROFILE%\.dsh\baidu-pan`**，
可用环境变量 `BAIDU_PAN_HOME` 覆盖。

这是刻意的：`browser-profile` 里含 `BDUSS`/`STOKEN` 等 cookie，**等同于账号钥匙**，
放在技能目录或版本库里都是隐患。

本目录下那个 193 MB 的 `browser-profile\` 是**迁移前的遗留副本**（登录态已迁到 `~/.dsh/baidu-pan`），
已被 git 忽略。确认不需要后可以删除。

## ⚠️ 注意事项

1. **`browser-profile/` 绝不要提交**，也不要把技能目录打包发给别人。
   撤销授权：百度网盘 App → 我的 → 设置 → 账号管理 → 账号安全管理 → 授权管理。
2. **发布是单向的**：如果有人（或另一个 agent）直接改了发布目标里的文件，
   下次 `publish.ps1` 会把这些改动**删掉**。`-DryRun` 的 `-` 行就是在提醒这件事。
   正确做法是把改动搬回 `skill\` 再发布。
3. **改了技能内容后重新扫描可能不生效**，新会话才会加载新版（技能目录的扫描时机由 DSH 决定）。
4. 调试脚本放 `dev\`，不要放 `skill\`——`skill\` 里的东西会原样发布给 agent 看。
5. **本机只有 Windows PowerShell 5.1（没有 `pwsh` 7）**，因此：
   - 调用脚本用 `powershell -File ...`，**不是** `pwsh -File ...`。
   - **任何含中文的 `.ps1` 必须存成 UTF-8 带 BOM。** 5.1 会把无 BOM 的文件按 ANSI(GBK) 解析，
     中文变乱码并直接语法报错（本项目的 `publish.ps1` 就踩过一次，报错形如
     `Say "鐩爣宸叉槸鏈€鏂?` → `Missing closing ')'`）。
     转换办法（`write` 类工具通常写的是无 BOM 的 UTF-8）：

     ```powershell
     $p = 'tools\publish.ps1'
     $t = [System.IO.File]::ReadAllText($p, [System.Text.UTF8Encoding]::new($false))
     [System.IO.File]::WriteAllText($p, $t, [System.Text.UTF8Encoding]::new($true))
     ```

     校验前 3 字节应为 `EF BB BF`；也可用
     `[System.Management.Automation.Language.Parser]::ParseFile()` 做语法自检。
