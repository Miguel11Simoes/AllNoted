# AllNoted launcher: starts the server (hidden) if needed, then opens the app in its own window.
$root = Split-Path -Parent $PSScriptRoot
$url = 'http://localhost:4280'

& (Join-Path $PSScriptRoot 'start-server.ps1')

# Wait until the server answers (first start can take a few seconds).
for ($i = 0; $i -lt 40; $i++) {
  if (Get-NetTCPConnection -LocalPort 4280 -State Listen -ErrorAction SilentlyContinue) { break }
  Start-Sleep -Milliseconds 250
}

# Open as an app window (no tabs, no address bar) with Chrome or Edge; fall back to the default browser.
$browsers = @(
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
)
$browser = $browsers | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
# If AllNoted is installed as a Chrome app, open that: it has its own taskbar entry with the AllNoted logo
# (a plain --app window is grouped under Chrome and shows the Chrome logo).
$appId = 'icoafifbdaoeglcfkanmmkjoflcmdeae'  # Chrome's id for http://localhost:4280/
$installed = Test-Path "$env:LOCALAPPDATA\Google\Chrome\User Data\Default\Web Applications\Manifest Resources\$appId"
if ($browser -and $installed -and $browser -like '*chrome.exe') { Start-Process $browser -ArgumentList "--profile-directory=Default", "--app-id=$appId" }
elseif ($browser) { Start-Process $browser -ArgumentList "--app=$url" }
else { Start-Process $url }
