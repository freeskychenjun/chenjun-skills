<#
.SYNOPSIS
  把 baidu-netdisk 技能包发布到 DSH 实际加载的技能目录（仅在确认后正式发布）。

.DESCRIPTION
  单向发布：本仓库的 baidu-netdisk\ → 默认 C:\Users\<用户>\.agents\skills\baidu-netdisk。

  只有白名单里的内容会被发布（SKILL.md / scripts\ / references\ / evals\）；
  开发材料（dev\、tests\、README.md、publish.ps1 自身、.gitignore）留在仓库里，不发布。

  用镜像方式同步（robocopy /MIR），因此目标目录里不属于技能包的文件会被删除。
  发布前会解析真实路径（包括 junction），拒绝目标与源码相同、互相包含、文件系统根、
  未经 -ConfirmNonStandardTarget 确认的非标准目标，以及非空的非 baidu-netdisk 技能目录。
  解析或校验不通过一律停止；DryRun 也只读，不会创建目标。

  默认要求 git 工作树干净，以保证「发布出去的内容 == 某个确定的提交」，便于追溯与回滚。
  确有需要时用 -AllowDirty 跳过该检查（会在输出里显著标注为未提交状态）。

.PARAMETER DryRun
  只列差异，不实际写入；仍需通过同样的目标保护检查。

.PARAMETER AllowDirty
  允许在 git 工作树有未提交改动时发布。

.PARAMETER ConfirmNonStandardTarget
  显式确认一个不是默认 ~\.agents\skills\baidu-netdisk 的目标。
  目前只应配合临时目录与 -DryRun 做验证；没有这个开关，非标准目标在写前即被拒绝。

.PARAMETER Target
  发布目标目录，默认 ~\.agents\skills\baidu-netdisk。

.EXAMPLE
  # 仅对新建的临时目标做只读演练（确认开关仅用于非默认隔离目录）
  powershell -File publish.ps1 -DryRun -Target "$env:TEMP\baidu-skill-dryrun" -ConfirmNonStandardTarget
  powershell -File publish.ps1 -DryRun     # 检查默认目标；正式发布须另行获授权
#>
[CmdletBinding()]
param(
  [switch]$DryRun,
  [switch]$AllowDirty,
  [switch]$ConfirmNonStandardTarget,
  [string]$Target = (Join-Path $env:USERPROFILE '.agents\skills\baidu-netdisk')
)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch {}

$root  = Split-Path -Parent $MyInvocation.MyCommand.Path   # 本脚本所在目录 = 技能包根
$items = @('SKILL.md', 'scripts', 'references', 'evals')   # 白名单：只有这些会被发布

function Say($m) { Write-Host $m }
function Head($m) { Write-Host ""; Write-Host "== $m" -ForegroundColor Cyan }

function Get-BaiduNormalizedPath([string]$InputPath) {
  if ([string]::IsNullOrWhiteSpace($InputPath)) { throw 'publish-path-empty' }
  $full = [IO.Path]::GetFullPath($InputPath)
  $rootPart = [IO.Path]::GetPathRoot($full)
  if (-not $full.TrimEnd('\').Equals($rootPart.TrimEnd('\'), [StringComparison]::OrdinalIgnoreCase)) {
    $full = $full.TrimEnd('\')
  }
  return $full
}

function Test-BaiduSamePath([string]$A, [string]$B) {
  return $A.TrimEnd('\').Equals($B.TrimEnd('\'), [StringComparison]::OrdinalIgnoreCase)
}

function Test-BaiduInsidePath([string]$Child, [string]$Parent) {
  $c = $Child.TrimEnd('\')
  $p = $Parent.TrimEnd('\')
  return $c.StartsWith($p + '\', [StringComparison]::OrdinalIgnoreCase)
}

if (-not ('BaiduSkillNativePath' -as [type])) {
  Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public static class BaiduSkillNativePath {
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern IntPtr CreateFileW(string path, uint access, uint share, IntPtr security,
    uint disposition, uint flags, IntPtr template);

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern uint GetFinalPathNameByHandleW(IntPtr handle, StringBuilder buffer, uint length, uint flags);

  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool CloseHandle(IntPtr handle);

  public static string Resolve(string path) {
    IntPtr handle = CreateFileW(path, 0, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero);
    if (handle == new IntPtr(-1)) return null;
    try {
      StringBuilder buffer = new StringBuilder(512);
      uint length = GetFinalPathNameByHandleW(handle, buffer, (uint)buffer.Capacity, 0);
      if (length == 0) return null;
      if (length >= buffer.Capacity) {
        buffer = new StringBuilder((int)length + 1);
        length = GetFinalPathNameByHandleW(handle, buffer, (uint)buffer.Capacity, 0);
        if (length == 0 || length >= buffer.Capacity) return null;
      }
      string value = buffer.ToString();
      if (value.StartsWith("\\\\?\\UNC\\", StringComparison.OrdinalIgnoreCase)) value = "\\\\" + value.Substring(8);
      else if (value.StartsWith("\\\\?\\", StringComparison.Ordinal)) value = value.Substring(4);
      return Path.GetFullPath(value);
    } finally {
      CloseHandle(handle);
    }
  }
}
'@
}

function Get-BaiduExistingCanonical([string]$PathToResolve) {
  $item = Get-Item -LiteralPath $PathToResolve -Force
  if (-not $item.PSIsContainer) { throw "publish-path-not-directory: $PathToResolve" }
  $resolved = [BaiduSkillNativePath]::Resolve($PathToResolve)
  if ([string]::IsNullOrWhiteSpace($resolved)) { throw "publish-path-resolve-failed: $PathToResolve" }
  return $resolved
}

# 对尚不存在的目标，解析最近存在祖先的真实路径，再拼回缺的各级名称。
function Get-BaiduCanonicalPath([string]$InputPath) {
  $full = Get-BaiduNormalizedPath $InputPath
  if (Test-Path -LiteralPath $full) { return Get-BaiduExistingCanonical $full }
  $tail = @()
  $cur = $full
  for ($i = 0; $i -lt 256; $i += 1) {
    if (Test-Path -LiteralPath $cur) { break }
    $parent = [IO.Path]::GetDirectoryName($cur)
    $leaf = [IO.Path]::GetFileName($cur)
    if ([string]::IsNullOrWhiteSpace($parent) -or [string]::IsNullOrWhiteSpace($leaf)) {
      throw "publish-target-ancestor-unresolved: $InputPath"
    }
    $tail = @($leaf) + $tail
    $cur = $parent
  }
  if (-not (Test-Path -LiteralPath $cur)) { throw "publish-target-ancestor-unresolved: $InputPath" }
  $base = Get-BaiduExistingCanonical $cur
  foreach ($leaf in $tail) { $base = [IO.Path]::Combine($base, $leaf) }
  return [IO.Path]::GetFullPath($base)
}

# ---------- 1. 源检查与目标防护（必须在创建暂存目录/任何写入之前） ----------
Head "源检查"
foreach ($it in $items) {
  if (-not (Test-Path -LiteralPath (Join-Path $root $it))) { throw "技能包缺少 $it，拒绝发布: $root" }
}
$sourceReal = Get-BaiduCanonicalPath $root
$targetLexical = Get-BaiduNormalizedPath $Target
$targetReal = Get-BaiduCanonicalPath $Target
$defaultTarget = Get-BaiduNormalizedPath (Join-Path $env:USERPROFILE '.agents\skills\baidu-netdisk')

Say "源码: $root"
Say "源码真实路径: $sourceReal"
Say "发布项: $($items -join ', ')"
Say "目标: $targetLexical"
Say "目标真实路径: $targetReal"

if (Test-BaiduSamePath $sourceReal $targetReal) {
  throw "publish-target-equals-source: 目标解析后等于源码目录，拒绝镜像。"
}
if (Test-BaiduInsidePath $targetReal $sourceReal) {
  throw "publish-target-inside-source: 目标位于源码目录内，拒绝镜像。"
}
if (Test-BaiduInsidePath $sourceReal $targetReal) {
  throw "publish-target-contains-source: 目标是源码的上级目录，拒绝镜像。"
}
$targetRootPart = [IO.Path]::GetPathRoot($targetReal)
if (Test-BaiduSamePath $targetReal $targetRootPart) {
  throw "publish-target-filesystem-root: 目标不能是磁盘根目录。"
}
if (-not (Test-BaiduSamePath $targetLexical $defaultTarget) -and -not $ConfirmNonStandardTarget) {
  throw "publish-target-not-confirmed: 非默认技能目录须显式加 -ConfirmNonStandardTarget；默认只应配合临时目录 -DryRun 验证。"
}
if (-not ($targetReal.StartsWith($defaultTarget.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase) -or (Test-BaiduSamePath $targetReal $defaultTarget))) {
  Say "!! 正在使用非默认目标；已由 -ConfirmNonStandardTarget 显式确认。"
}
if (Test-Path -LiteralPath $targetReal) {
  $existingTarget = Get-Item -LiteralPath $targetReal -Force
  if (-not $existingTarget.PSIsContainer) { throw "publish-target-not-directory: $targetReal" }
  $existingChildren = @(Get-ChildItem -LiteralPath $targetReal -Force)
  if ($existingChildren.Count -gt 0) {
    $marker = Join-Path $targetReal 'SKILL.md'
    $looksLikeSkill = $false
    if (Test-Path -LiteralPath $marker -PathType Leaf) {
      try { $looksLikeSkill = [IO.File]::ReadAllText($marker).Contains('name: baidu-netdisk') } catch { $looksLikeSkill = $false }
    }
    if (-not $looksLikeSkill) {
      throw "publish-target-not-skill-directory: 非空目标必须是已安装的 baidu-netdisk 技能目录（SKILL.md 需含 name: baidu-netdisk），否则拒绝镜像。"
    }
  }
}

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
  $b = Get-Tree $targetReal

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
  robocopy $stage $targetReal /MIR /NFL /NDL /NJH /NJS /NP /R:1 /W:1 | Out-Null
  $rc = $LASTEXITCODE
  if ($rc -ge 8) { throw "robocopy 失败，退出码 $rc" }
  Say "robocopy 退出码 $rc（0-7 为成功）"

  # ---------- 6. 校验 ----------
  Head "校验"
  $c = Get-Tree $targetReal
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
  Say "目标: $targetLexical"
  Say "提示：技能目录的重新扫描可能需要新会话才生效。"
} finally {
  if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue }
}
