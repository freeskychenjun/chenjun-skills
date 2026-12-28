# Sync the current snapshot of `dev` to the `public` branch and push it as GitHub `main`.
# The public repo only ever holds snapshot commits (no development history): early history
# contained real hydrological data that must not be published.
#   .\sync_public.ps1           -> commit the snapshot (if anything changed) and push
#   .\sync_public.ps1 -WhatIf   -> show what would change, touch nothing
# Pure ASCII source on purpose (PS 5.1 parses UTF-8-without-BOM comments as ANSI).
param([switch]$WhatIf)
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
git checkout -q public
try {
    git read-tree -u --reset dev
    git diff --cached --quiet; $changed = ($LASTEXITCODE -ne 0)
    $sha = (git rev-parse --short dev)
    if ($changed) { git commit -q -m ("sync from dev " + $sha); Write-Output ("committed snapshot of dev " + $sha) }
    git push -q origin public:main
    if ($changed) { Write-Output "pushed -> https://github.com/freeskychenjun/single-html-report (main)" } else { Write-Output "pushed (no changes)" }
} finally {
    git checkout -q dev
}
