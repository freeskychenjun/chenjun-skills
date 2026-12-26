# run_lifecycle.ps1 - collaboration-close lifecycle regression for the Word side.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File tests\word\run_lifecycle.ps1
#
# Exercises DOC_CLOSED, finish without fallback/reopen, close -Save/-Discard guards,
# save-as marker migration and quit refusal. Cleanup closes only the temporary test
# copies and never calls quit. Assertions live in check_lifecycle.py.
[CmdletBinding()]
param([string]$PythonExe = 'python')
$ErrorActionPreference = 'Stop'
& $PythonExe (Join-Path $PSScriptRoot 'check_lifecycle.py')
exit $LASTEXITCODE
