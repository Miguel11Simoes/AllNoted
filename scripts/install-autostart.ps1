# Makes the AllNoted server start automatically when you log in to Windows,
# so the phone can sync and deadline notifications are sent.
$root = Split-Path -Parent $PSScriptRoot
$startup = [Environment]::GetFolderPath('Startup')
$shell = New-Object -ComObject WScript.Shell
$lnk = $shell.CreateShortcut((Join-Path $startup 'AllNoted server.lnk'))
$lnk.TargetPath = 'powershell.exe'
$lnk.Arguments = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$root\scripts\start-server.ps1`""
$lnk.WorkingDirectory = $root
$lnk.WindowStyle = 7
$lnk.Save()
Write-Host "AllNoted will start automatically at login. (Remove: delete 'AllNoted server' from $startup)"
