<#
.SYNOPSIS
  把 baidu-netdisk 技能包发布到 DSH 实际加载的技能目录。

.DESCRIPTION
  单向发布：  本仓库的 baidu-netdisk\   →   C:\Users\Administrator\.agents\skills\baidu-netdisk

  只有白名单里的内容会被发布（SKILL.md / scripts\ / references\ / evals\）；
  开发材料（dev\、README.md、publish.ps1 自身、.gitignore）留在仓库里，不发布。

  用镜像方式同步（robocopy /MIR），因此**目标目录里不属于技能包的文件会被删除**。
  这是刻意的：目标目录是"编译产物"，应当与技能包完全一致，否则你无法确定 agent 读到的到底是哪一版。

  默认要求 git 工作树干净，以保证「发布出去的内容 == 某个确定的提交」，便于追溯与回滚。
  确有需要时用 -AllowDirty 跳过该检查（会在输出里显著标注为未提交状态）。

.PARAMETER DryRun
  只列出差异，不实际写入。

.PARAMETER AllowDirty
  允许在 git 工作树有未提交改动时发布。

.PARAMETER Target
  发布目标目录，默认 ~\.agents\skills\baidu-netdisk。

.EXAMPLE
  powershell -File publish.ps1 -DryRun     # 先看会改什么
  powershell -File publish.ps1             # 正式发布
#>
[CmdletBinding()]
param(
  [switch]$DryRun,
  [switch]$AllowDirty,
  [string]$Target = (Join-Path $env:USERPROFILE '.agents\skills\baidu-netdisk')
)

$ErrorActionPreference = 'Stop'

$root  = Split-Path -Parent $MyInvocation.MyCommand.Path   # 本脚本所在目录 = 技能包根
$items = @('SKILL.md', 'scripts', 'references', 'evals')   # 白名单：只有这些会被发布

function Say($m) { Write-Host $m }
function Head($m) { Write-Host ""; Write-Host "== $m" -ForegroundColor Cyan }

# ---------- 1. 源检查 ----------
Head "源检查"
foreach ($it in $items) {
  if (-not (Test-Path -LiteralPath (Join-Path $root $it))) { throw "技能包缺少 $it，拒绝发布: $root" }
}
Say "源码: $root"
Say "发布项: $($items -join ', ')"
Say "目标: $Target"

# ---------- 2. git 工作树检查 ----------
Head "git 工作树"
$commit = '(非 git 仓库)'
$dirty  = @()
Push-Location -LiteralPath $root
try {
  $isRepo = $false
  try { $isRepo = ((& git rev-parse --is-inside-work-tree 2>$null) -eq 'true') } catch { $isRepo = $false }
  if ($isRepo) {
    $dirty  = @(git status --porcelain -- . 2>$null)
    $commit = (& git rev-parse --short HEAD 2>$null)
    if ($dirty.Count -gt 0) {
      Say "!! 工作树有 $($dirty.Count) 处未提交改动："
      $dirty | Select-Object -First 20 | ForEach-Object { Say "     $_" }
      if (-not $AllowDirty) {
        throw "工作树不干净，拒绝发布。先提交，或显式加 -AllowDirty。"
      }
      Say "!! -AllowDirty 已指定：本次发布内容不对应任何提交，事后无法追溯。"
      $commit = "$commit + 未提交改动"
    } else {
      Say "干净。HEAD = $commit"
    }
  } else {
    Say "!! 本目录还不是 git 仓库（建议 git init，否则无版本追溯）"
  }
} finally {
  Pop-Location
}

# ---------- 3. 组装技能包（白名单 -> 临时暂存目录） ----------
Head "组装"
$stage = Join-Path ([System.IO.Path]::GetTempPath()) ("baidu-skill-stage-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $stage | Out-Null

try {
  foreach ($it in $items) {
    $srcPath = Join-Path $root $it
    $dstPath = Join-Path $stage $it
    if ((Get-Item -LiteralPath $srcPath).PSIsContainer) {
      Copy-Item -LiteralPath $srcPath -Destination $dstPath -Recurse -Force
    } else {
      Copy-Item -LiteralPath $srcPath -Destination $dstPath -Force
    }
  }

  # ---------- 4. 差异（自己算，避免解析 robocopy 输出） ----------
  function Get-Tree($r) {
    $h = @{}
    if (Test-Path -LiteralPath $r) {
      Get-ChildItem -LiteralPath $r -Recurse -File -Force | ForEach-Object {
        $rel = $_.FullName.Substring($r.Length).TrimStart('\')
        $h[$rel] = (Get-FileHash -LiteralPath $_.FullName -Algorithm MD5).Hash
      }
    }
    return $h
  }

  Head "差异"
  $a = Get-Tree $stage
  $b = Get-Tree $Target

  $added   = @($a.Keys | Where-Object { -not $b.ContainsKey($_) })
  $removed = @($b.Keys | Where-Object { -not $a.ContainsKey($_) })
  $changed = @($a.Keys | Where-Object { $b.ContainsKey($_) -and $b[$_] -ne $a[$_] })

  Say ("新增 {0} · 修改 {1} · 删除 {2}" -f $added.Count, $changed.Count, $removed.Count)
  $added   | Sort-Object | ForEach-Object { Say "  + $_" }
  $changed | Sort-Object | ForEach-Object { Say "  ~ $_" }
  $removed | Sort-Object | ForEach-Object { Say "  - $_   (目标目录独有，将被删除)" }

  if (($added.Count + $changed.Count + $removed.Count) -eq 0) {
    Head "结果"
    Say "目标已是最新，无需发布。"
    exit 0
  }

  if ($removed.Count -gt 0) {
    Say ""
    Say "!! 注意：上面标 - 的文件只存在于目标目录（可能是别的 agent 直接改在目标里的）。"
    Say "!!       发布是镜像语义，它们会被删除。若其中有需要保留的改动，请先搬回仓库目录。"
  }

  if ($DryRun) {
    Head "DryRun"
    Say "仅列出差异，未写入。去掉 -DryRun 即可正式发布。"
    exit 0
  }

  # ---------- 5. 发布 ----------
  Head "发布"
  robocopy $stage $Target /MIR /NFL /NDL /NJH /NJS /NP /R:1 /W:1 | Out-Null
  $rc = $LASTEXITCODE
  if ($rc -ge 8) { throw "robocopy 失败，退出码 $rc" }
  Say "robocopy 退出码 $rc（0-7 为成功）"

  # ---------- 6. 校验 ----------
  Head "校验"
  $c = Get-Tree $Target
  $onlySrc = @($a.Keys | Where-Object { -not $c.ContainsKey($_) })
  $mismatch = @($a.Keys | Where-Object { $c.ContainsKey($_) -and $c[$_] -ne $a[$_] })
  $extra = @($c.Keys | Where-Object { -not $a.ContainsKey($_) })

  Say ("技能包 {0} 个文件 / 目标 {1} 个文件" -f $a.Count, $c.Count)
  if ($onlySrc.Count -or $mismatch.Count -or $extra.Count) {
    Say "!! 校验未通过：缺失 $($onlySrc.Count) / 内容不一致 $($mismatch.Count) / 多余 $($extra.Count)"
    $onlySrc + $mismatch + $extra | Sort-Object -Unique | Select-Object -First 20 | ForEach-Object { Say "     $_" }
    exit 1
  }
  Say "✔ 目标与技能包逐文件 MD5 一致"

  Head "完成"
  Say "已发布 commit: $commit"
  Say "目标: $Target"
  Say "提示：技能目录的重新扫描可能需要新会话才生效。"
} finally {
  if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue }
}
