<#
.SYNOPSIS
  X-Driver Secure Windows -> Xserver (sv10332.xserver.jp) Cloudflare R2 Key Setup & Isolated Verification.
.DESCRIPTION
  - Prompts for R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY with masked input (`Read-Host -AsSecureString`).
  - Never prints, logs, or stores secrets on disk or command line.
  - Streams keys strictly over SSH STDIN into /home/tkdzap/apps/x-driver/.env (chmod 600).
  - Runs an isolated X-Driver-only R2 PUT/HEAD/GET/DELETE smoke test under `x-driver/_staging_verify/`
    without touching any existing X-Driver or Auto-Threads R2 files or CORS rules.
#>

[CmdletBinding()]
param(
  [string]$SshHost = "sv10332.xserver.jp",
  [int]$SshPort = 10022,
  [string]$SshUser = "tkdzap"
)

$ErrorActionPreference = "Stop"

function Convert-SecureStringToPlain([System.Security.SecureString]$Sec) {
  if ($null -eq $Sec -or $Sec.Length -eq 0) { return "" }
  $bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($Sec)
  try {
    return [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
  } finally {
    [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  }
}

Write-Host "============================================================" -ForegroundColor Cyan
Write-Host " X-Driver Secure Cloudflare R2 Key Setup (autothreadz-media)" -ForegroundColor Cyan
Write-Host "============================================================" -ForegroundColor Cyan
Write-Host "Target : $SshUser@$SshHost`:$SshPort (/home/tkdzap/apps/x-driver/.env)"
Write-Host "Prefix : x-driver/ ONLY (Auto-Threads media/ is never touched)"
Write-Host ""

$secAk = Read-Host -Prompt "Enter R2_ACCESS_KEY_ID (hidden)" -AsSecureString
$akPlain = Convert-SecureStringToPlain $secAk
$secSk = Read-Host -Prompt "Enter R2_SECRET_ACCESS_KEY (hidden)" -AsSecureString
$skPlain = Convert-SecureStringToPlain $secSk

if ([string]::IsNullOrWhiteSpace($akPlain) -or [string]::IsNullOrWhiteSpace($skPlain)) {
  Write-Error "Both R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY are required. Aborted."
  exit 1
}

$akPlain = $akPlain.Trim()
$skPlain = $skPlain.Trim()
if ($akPlain.Length -ne 32 -or $skPlain.Length -ne 64) {
  Write-Host ("[ABORT] Invalid key length detected (values hidden): R2_ACCESS_KEY_ID len={0} (expected 32), R2_SECRET_ACCESS_KEY len={1} (expected 64)." -f $akPlain.Length, $skPlain.Length) -ForegroundColor Red
  Write-Host "Tip: In Windows PowerShell, right-click or Ctrl+Shift+V pastes into Read-Host -AsSecureString cleanly. Existing .env was NOT modified." -ForegroundColor Yellow
  $akPlain = $null; $skPlain = $null
  exit 1
}

$payloadJson = (@{ r2Ak = $akPlain; r2Sk = $skPlain } | ConvertTo-Json -Compress)
$payloadB64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($payloadJson))
$akPlain = $null; $skPlain = $null; $payloadJson = $null

Write-Host ""
Write-Host "Updating Xserver .env (chmod 600) and running isolated x-driver/_staging_verify/ R2 check ..." -ForegroundColor Yellow

$payloadB64 | ssh -p $SshPort "$SshUser@$SshHost" "/bin/bash /home/tkdzap/apps/x-driver/cli/set-r2-keys-from-stdin.sh"
$rc = $LASTEXITCODE
$payloadB64 = $null

if ($rc -ne 0) {
  Write-Error "R2 setup/verification failed with exit code $rc."
  exit $rc
}

Write-Host ""
Write-Host "SUCCESS: R2 credentials configured and isolated PUT/HEAD/GET/DELETE verified!" -ForegroundColor Green
