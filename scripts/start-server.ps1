# Starts the AllNoted server in the background (no window) unless it is already running.
$root = Split-Path -Parent $PSScriptRoot
$running = Get-NetTCPConnection -LocalPort 4280 -State Listen -ErrorAction SilentlyContinue
if (-not $running) {
  New-Item -ItemType Directory -Force (Join-Path $root 'data') | Out-Null
  Start-Process node -ArgumentList 'server/index.js' -WorkingDirectory $root -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $root 'data\server.log') -RedirectStandardError (Join-Path $root 'data\server-error.log')
  Start-Sleep -Seconds 2
}
