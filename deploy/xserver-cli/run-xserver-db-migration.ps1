<#
.SYNOPSIS
  X-Driver Secure Windows -> Xserver (sv10332.xserver.jp) MySQL 5.7.29 Migration Runner.
.DESCRIPTION
  - Prompts for the `tkdzap_xdriver` DB password with masked input (`Read-Host -AsSecureString`).
  - Never prints, logs, or saves the password on disk, in PowerShell history, or in process argv.
  - Streams credentials strictly over SSH STDIN to /home/tkdzap/apps/x-driver/cli/run-migration-from-stdin.sh,
    verifies mysql10034.xserver.jp / tkdzap_xdriver is EMPTY, updates /home/tkdzap/apps/x-driver/.env (chmod 600),
    applies the MySQL 5.7 compatible Prisma migration, restores the Phase 2 final encrypted backup
    (1 User, 8 XAccounts, 574 NormalPostStocks, 183 PostJobs, 137 PostLogs, 1 TargetAccount),
    runs READ-ONLY health-check (37/37 BYOK decryption check), and verifies PHP 8.3 PDO connectivity.
  - Keeps all 5 dispatch safety switches strictly `false`.
#>

[CmdletBinding()]
param(
  [string]$SshHost = "sv10332.xserver.jp",
  [int]$SshPort = 10022,
  [string]$SshUser = "tkdzap",
  [string]$DbHost = "mysql10034.xserver.jp",
  [string]$DbName = "tkdzap_xdriver",
  [string]$DbUser = "tkdzap_xdriver"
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
Write-Host " X-Driver Xserver Real DB Migration (MySQL 5.7.29)" -ForegroundColor Cyan
Write-Host "============================================================" -ForegroundColor Cyan
Write-Host "Web Server : $SshUser@$SshHost`:$SshPort"
Write-Host "MySQL Host : $DbHost`:3306"
Write-Host "DB / User  : $DbName / $DbUser"
Write-Host "Safety     : All 5 dispatch switches remain FALSE; aborts if DB is non-empty."
Write-Host ""

$secDbPass = Read-Host -Prompt "Enter DB password for $DbUser (hidden)" -AsSecureString
$dbPassPlain = Convert-SecureStringToPlain $secDbPass
if ([string]::IsNullOrWhiteSpace($dbPassPlain)) {
  Write-Error "DB password cannot be empty. Aborted."
  exit 1
}

$secR2Ak = Read-Host -Prompt "Optional R2_ACCESS_KEY_ID (hidden, press Enter to skip)" -AsSecureString
$r2AkPlain = Convert-SecureStringToPlain $secR2Ak
$r2SkPlain = ""
if (-not [string]::IsNullOrWhiteSpace($r2AkPlain)) {
  $secR2Sk = Read-Host -Prompt "Optional R2_SECRET_ACCESS_KEY (hidden)" -AsSecureString
  $r2SkPlain = Convert-SecureStringToPlain $secR2Sk
}

$payloadObj = @{
  dbHost = $DbHost
  dbName = $DbName
  dbUser = $DbUser
  dbPass = $dbPassPlain
  r2Ak   = $r2AkPlain
  r2Sk   = $r2SkPlain
}

$payloadJson = $payloadObj | ConvertTo-Json -Compress
$payloadB64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($payloadJson))

# Clear plaintext variables in memory immediately
$dbPassPlain = $null
$r2AkPlain = $null
$r2SkPlain = $null
$payloadObj = $null
$payloadJson = $null

$remoteRunnerPath = "/home/tkdzap/apps/x-driver/cli/run-migration-from-stdin.sh"
Write-Host ""
Write-Host "Connecting to $SshUser@$SshHost`:$SshPort ..." -ForegroundColor Yellow

$payloadB64 | ssh -p $SshPort "$SshUser@$SshHost" "/bin/bash $remoteRunnerPath"
$exitCode = $LASTEXITCODE
$payloadB64 = $null

if ($exitCode -ne 0) {
  Write-Error "Migration exited with code $exitCode. Check output above."
  exit $exitCode
}

Write-Host ""
Write-Host "SUCCESS: Xserver MySQL 5.7.29 (tkdzap_xdriver) migration and 37/37 BYOK verification completed!" -ForegroundColor Green
