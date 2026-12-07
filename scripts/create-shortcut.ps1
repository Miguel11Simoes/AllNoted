# Creates the AllNoted app shortcut (Desktop + Start menu) with the AllNoted icon.
# Usage:  powershell -ExecutionPolicy Bypass -File scripts\create-shortcut.ps1 [-Logo path\to\logo.png]
# -Logo: a square PNG (ideally 512x512). It becomes the shortcut icon and the app icon (phone + window).
param([string]$Logo)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Add-Type -AssemblyName System.Drawing

function Resize-Png([string]$src, [int]$size, [string]$dst) {
  $img = [System.Drawing.Image]::FromFile($src)
  $bmp = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode = 'HighQualityBicubic'; $g.SmoothingMode = 'HighQuality'; $g.PixelOffsetMode = 'HighQuality'
  $g.Clear([System.Drawing.Color]::Transparent)
  $g.DrawImage($img, 0, 0, $size, $size)
  $g.Dispose(); $img.Dispose()
  $bmp.Save($dst, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
}

if ($Logo) {
  $Logo = (Resolve-Path $Logo).Path
  Resize-Png $Logo 512 (Join-Path $root 'public\icon-512.png')
  Resize-Png $Logo 192 (Join-Path $root 'public\icon-192.png')
  Write-Host 'App icons updated in public/. Run "npm run build" so the app uses them.'
}

# Build a multi-size .ico (PNG-compressed entries) from the 512 icon.
$src = Join-Path $root 'public\icon-512.png'
# The file name carries a hash of the icon: Windows caches shortcut icons by path, so a new name forces a refresh.
$hash = (Get-FileHash (Join-Path $root 'public\icon-32.png') -Algorithm SHA256).Hash.Substring(0, 8).ToLower()
Get-ChildItem $root -Filter 'AllNoted*.ico' | Remove-Item -Force
$ico = Join-Path $root "AllNoted-$hash.ico"
$sizes = 16, 24, 32, 48, 64, 128, 256
$pngs = foreach ($s in $sizes) {
  # Crisp per-size renders of the vector logo (public/icon-<size>.png) when present.
  $crisp = Join-Path $root "public\icon-$s.png"
  if (Test-Path $crisp) { , [IO.File]::ReadAllBytes($crisp) } else {
    $tmp = [IO.Path]::GetTempFileName()
    Resize-Png $src $s $tmp
    $bytes = [IO.File]::ReadAllBytes($tmp); Remove-Item $tmp
    , $bytes
  }
}
$ms = New-Object IO.MemoryStream
$w = New-Object IO.BinaryWriter $ms
$w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
  $s = $sizes[$i]; $len = $pngs[$i].Length
  $w.Write([byte]($s % 256)); $w.Write([byte]($s % 256)); $w.Write([byte]0); $w.Write([byte]0)
  $w.Write([uint16]1); $w.Write([uint16]32); $w.Write([uint32]$len); $w.Write([uint32]$offset)
  $offset += $len
}
foreach ($p in $pngs) { $w.Write($p) }
[IO.File]::WriteAllBytes($ico, $ms.ToArray()); $w.Dispose()

# Shortcut: runs the launcher hidden.
$shell = New-Object -ComObject WScript.Shell
$targets = @(
  (Join-Path ([Environment]::GetFolderPath('Desktop')) 'AllNoted.lnk'),
  (Join-Path ([Environment]::GetFolderPath('Programs')) 'AllNoted.lnk')
)
foreach ($t in $targets) {
  $lnk = $shell.CreateShortcut($t)
  $lnk.TargetPath = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
  $lnk.Arguments = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$root\scripts\launch.ps1`""
  $lnk.WorkingDirectory = $root
  $lnk.IconLocation = "$ico,0"
  $lnk.WindowStyle = 7
  $lnk.Description = 'AllNoted'
  $lnk.Save()
}
# Ask Windows to refresh its icon cache.
try { & "$env:SystemRoot\System32\ie4uinit.exe" -show } catch {}
Write-Host "Shortcut created on the Desktop and in the Start menu, with icon $ico"
Write-Host 'To pin: Start menu > AllNoted > right-click > Pin to taskbar.'
