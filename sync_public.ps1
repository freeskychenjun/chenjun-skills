# Publish the current snapshot of `dev` to GitHub through the chenjun-skills monorepo.
# The public repo only ever holds snapshot commits (no development history): early history
# contained real hydrological data that must not be published.
#   .\sync_public.ps1                    -> commit the snapshot on `public`, subtree-pull it into
#                                           chenjun-skills (single-html-report/) and push `main`
#   .\sync_public.ps1 -WhatIf            -> show what would change, touch nothing
#   .\sync_public.ps1 -Monorepo <path>   -> chenjun-skills checkout (default: ..\chenjun-skills)
# Pure ASCII source on purpose (PS 5.1 parses UTF-8-without-BOM comments as ANSI).
param([switch]$WhatIf, [string]$Monorepo = "")
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root
$cur = (git branch --show-current)
if ($cur -ne 'dev') { throw "run this from the 'dev' branch (current: $cur)" }
$dirty = @(git status --porcelain)
if ($dirty.Count -gt 0) { throw "working tree has uncommitted changes; commit or stash first" }
if ($WhatIf) {
    # Read-only: never checkout/read-tree in -WhatIf mode
    $d = @(git diff --stat public dev)
    if ($d.Count -gt 0) { $d | Select-Object -Last 5 } else { Write-Output "nothing to sync" }
    exit 0
}
if (-not $Monorepo) { $Monorepo = Join-Path (Split-Path -Parent $root) 'chenjun-skills' }
if (-not (Test-Path -LiteralPath $Monorepo -PathType Container)) { throw "chenjun-skills checkout not found at '$Monorepo' (pass -Monorepo <path>)" }
$Monorepo = [System.IO.Path]::GetFullPath($Monorepo)
$monoBranch = (git -C $Monorepo branch --show-current)
if ($monoBranch -ne 'main') { throw "chenjun-skills checkout '$Monorepo' must be on main (current: $monoBranch)" }
$monoDirty = @(git -C $Monorepo status --porcelain)
if ($monoDirty.Count -gt 0) { throw "chenjun-skills checkout '$Monorepo' has uncommitted changes; commit or stash first" }
$sha = (git rev-parse --short dev)
git checkout -q public
try {
    git read-tree -u --reset dev
    git diff --cached --quiet; $changed = ($LASTEXITCODE -ne 0)
    if ($changed) { git commit -q -m ("sync from dev " + $sha); Write-Output ("committed snapshot of dev " + $sha) } else { Write-Output "snapshot already current" }
} finally {
    git checkout -q dev
}
# Publish through the chenjun-skills monorepo (single-html-report/ subtree)
git -C $Monorepo subtree pull --prefix=single-html-report $root public -m ("Update single-html-report to dev " + $sha)
if ($LASTEXITCODE -ne 0) { throw "subtree pull failed in '$Monorepo'; resolve conflicts there, commit, then git push origin main" }
git -C $Monorepo push origin main
if ($LASTEXITCODE -ne 0) { throw "push failed from '$Monorepo'; local main is updated, push again when the network is back" }
Write-Output "pushed -> https://github.com/freeskychenjun/chenjun-skills (main, single-html-report/)"
