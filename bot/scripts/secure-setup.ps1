# Moves the bot's secrets into one locked-down folder: D:\obsid\secrets
# Only your Windows account (and SYSTEM, for backups) can open it.
# Safe to run more than once. It never deletes anything; it tells you what to delete yourself.
#
# Run from the bot folder:
#   powershell -ExecutionPolicy Bypass -File scripts\secure-setup.ps1

$ErrorActionPreference = "Stop"
$root    = "D:\obsid"
$secrets = Join-Path $root "secrets"
$wallets = Join-Path $secrets "wallets"
$bot     = Split-Path $PSScriptRoot -Parent

function Step($msg) { Write-Host "`n== $msg" -ForegroundColor Cyan }
function Done($msg) { Write-Host "   OK  $msg" -ForegroundColor Green }
function Note($msg) { Write-Host "   !!  $msg" -ForegroundColor Yellow }

Step "Create $secrets"
New-Item -ItemType Directory -Force $wallets | Out-Null
Done "folders ready"

Step "Lock it to your account"
$me = "$env:USERDOMAIN\$env:USERNAME"
# Remove inherited permissions, then allow only you and SYSTEM (S-1-5-18).
icacls $secrets /inheritance:r /grant:r "${me}:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" | Out-Null
Done "only $me and SYSTEM can open $secrets"

Step "Bot settings and keys (.env)"
$target = Join-Path $secrets "aitrader.env"
$sources = @(@((Join-Path $bot ".env"), (Join-Path $root ".env")) | Where-Object { Test-Path $_ })
if (Test-Path $target) {
  Done "$target already exists"
  foreach ($s in $sources) { Note "$s still exists too. The bot reads it first. Delete it once the bot works: Remove-Item `"$s`"" }
} elseif ($sources.Count -gt 0) {
  Move-Item $sources[0] $target
  Done "moved $($sources[0]) -> $target"
  foreach ($s in $sources | Select-Object -Skip 1) { Note "another copy at $s. Delete it: Remove-Item `"$s`"" }
} else {
  Note "no .env found. Copy bot\.env.example to $target and fill it in."
}

Step "Old pump.fun burner wallet"
$walletTarget = Join-Path $wallets "pump-wallet.json"
$walletSources = @(@((Join-Path $bot "pump-wallet.json"), (Join-Path $root "pump-wallet.json")) | Where-Object { Test-Path $_ })
if (Test-Path $walletTarget) {
  Done "$walletTarget already exists"
  foreach ($s in $walletSources) { Note "another copy at $s. Delete it once you've checked the one in secrets: Remove-Item `"$s`"" }
} elseif ($walletSources.Count -gt 0) {
  Move-Item $walletSources[0] $walletTarget
  Done "moved $($walletSources[0]) -> $walletTarget"
} else {
  Done "none found (fine if you never made one)"
}

Step "Alpaca keys file for the Python scripts"
$alpacaOld = Join-Path $root "Obsidian\shush\alpaca_keys.txt"
$alpacaNew = Join-Path $secrets "alpaca_keys.txt"
if (Test-Path $alpacaNew) {
  Done "$alpacaNew already exists"
} elseif (Test-Path $alpacaOld) {
  Copy-Item $alpacaOld $alpacaNew
  Done "copied to $alpacaNew"
  Note "after the Python test works, delete the old copy: Remove-Item `"$alpacaOld`""
} else {
  Note "no keys file at $alpacaOld (skip if you keep it elsewhere)"
}
if (Test-Path $alpacaNew) {
  setx ALPACA_KEYS_FILE $alpacaNew | Out-Null
  Done "ALPACA_KEYS_FILE now points there (open a new PowerShell window for it to apply)"
}

Step "What's in the secrets folder"
Get-ChildItem -Recurse -File $secrets | ForEach-Object { Write-Host "   $($_.FullName)" }

Write-Host "`nNext: run 'npm run check' to confirm the bot still finds everything." -ForegroundColor Cyan
