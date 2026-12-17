# run_journal.ps1 - batch-journal behaviour regression for the Excel side (v1.46).
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File tests\excel\run_journal.ps1
#
# write / fill / replace store only the ranges they write (a "batch journal"). This proves that
# diff and restore work on exactly those ranges, that a human edit elsewhere survives a restore,
# that restore counts only the cells that really differ, and that the full snapshot path is
# unchanged. The assertions live in check_journal.py; this driver only runs it and passes the exit
# code on, so tests\run_all.ps1 discovers it like every other wps-layer test.
#
# Pure ASCII on purpose: Windows PowerShell 5.1 parses .ps1 as ANSI.
[CmdletBinding()]
param([string]$PythonExe = 'python')
$ErrorActionPreference = 'Stop'
& $PythonExe (Join-Path $PSScriptRoot 'check_journal.py')
exit $LASTEXITCODE
