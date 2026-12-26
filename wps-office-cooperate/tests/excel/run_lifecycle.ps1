# run_lifecycle.ps1 - collaboration-close lifecycle regression for the Excel side.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File tests\excel\run_lifecycle.ps1
#
# Exercises DOC_CLOSED, finish without reopen, close -Save/-Discard guards, save-as marker
# migration and quit refusal. Cleanup closes only temporary test workbooks; never calls quit.
[CmdletBinding()]
param([string]$PythonExe = 'python')
$ErrorActionPreference = 'Stop'
& $PythonExe (Join-Path $PSScriptRoot 'check_lifecycle.py')
exit $LASTEXITCODE
