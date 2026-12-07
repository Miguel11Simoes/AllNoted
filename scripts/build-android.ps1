# Builds the AllNoted Android app (WebView app + calendar widget) with the Android SDK tools (no Gradle needed).
# Output: public/allnoted.apk (served by the app at /allnoted.apk) and dist/ if built.
# Usage: powershell -ExecutionPolicy Bypass -File scripts\build-android.ps1 [-Server https://pc.tailnet.ts.net]
param([string]$Server)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$proj = Join-Path $root 'android'
$build = Join-Path $proj 'build'

# ---- tools ----
$sdk = @($env:ANDROID_HOME, $env:ANDROID_SDK_ROOT, "$env:LOCALAPPDATA\Android\Sdk") | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if (-not $sdk) { throw 'Android SDK not found (install Android Studio or set ANDROID_HOME).' }
$jdk = @($env:JAVA_HOME, 'C:\Program Files\Android\Android Studio\jbr') | Where-Object { $_ -and (Test-Path "$_\bin\javac.exe") } | Select-Object -First 1
if (-not $jdk) { throw 'JDK not found (Android Studio jbr or JAVA_HOME).' }
$bt = Get-ChildItem "$sdk\build-tools" -Directory | Sort-Object { [version]($_.Name -replace '[^\d.]', '') } | Select-Object -Last 1
$platform = Get-ChildItem "$sdk\platforms" -Directory | Where-Object { Test-Path "$($_.FullName)\android.jar" } | Sort-Object Name | Select-Object -Last 1
$androidJar = "$($platform.FullName)\android.jar"
$aapt2 = "$($bt.FullName)\aapt2.exe"; $d8 = "$($bt.FullName)\d8.bat"; $zipalign = "$($bt.FullName)\zipalign.exe"; $apksigner = "$($bt.FullName)\apksigner.bat"
$env:JAVA_HOME = $jdk; $env:Path = "$jdk\bin;$env:Path"
Write-Host "SDK $sdk | build-tools $($bt.Name) | $($platform.Name)"

# ---- server address baked in as default (editable in the app) ----
if (-not $Server) {
  try {
    $st = & tailscale status --json 2>$null | ConvertFrom-Json
    $Server = 'https://' + $st.Self.DNSName.TrimEnd('.')
  } catch { $Server = '' }
}
Write-Host "Default server: $Server"

# ---- clean ----
if (Test-Path $build) { Remove-Item $build -Recurse -Force }
New-Item -ItemType Directory -Force "$build\gen", "$build\classes", "$build\dex", "$build\src\app\allnoted" | Out-Null
@"
package app.allnoted;

final class Config {
    static final String DEFAULT_SERVER = "$Server";
    private Config() {}
}
"@ | ForEach-Object { [IO.File]::WriteAllText("$build\src\app\allnoted\Config.java", $_, (New-Object Text.UTF8Encoding $false)) }

function Invoke-Tool([string]$exe, [string[]]$toolArgs) {
  & $exe @toolArgs
  if ($LASTEXITCODE -ne 0) { throw "$([IO.Path]::GetFileName($exe)) failed ($LASTEXITCODE)" }
}

# ---- resources ----
$versionCode = [int]((Get-Date).ToUniversalTime() - [datetime]'2026-01-01').TotalMinutes
Invoke-Tool $aapt2 @('compile', '--dir', "$proj\res", '-o', "$build\res.zip")
Invoke-Tool $aapt2 @('link', '-o', "$build\base.apk", '-I', $androidJar, '--manifest', "$proj\AndroidManifest.xml",
  '--java', "$build\gen", '--min-sdk-version', '26', '--target-sdk-version', '36',
  '--version-code', "$versionCode", '--version-name', '1.0', "$build\res.zip")

# ---- code ----
$sources = @(Get-ChildItem "$proj\src", "$build\src", "$build\gen" -Recurse -Filter *.java | ForEach-Object { $_.FullName })
Invoke-Tool "$jdk\bin\javac.exe" (@('-nowarn', '-encoding', 'UTF-8', '--release', '11', '-classpath', $androidJar, '-d', "$build\classes") + $sources)
$classes = @(Get-ChildItem "$build\classes" -Recurse -Filter *.class | ForEach-Object { $_.FullName })
Invoke-Tool $d8 (@('--release', '--min-api', '26', '--lib', $androidJar, '--output', "$build\dex") + $classes)

# ---- package: add classes.dex, align, sign ----
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::Open("$build\base.apk", 'Update')
[void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, "$build\dex\classes.dex", 'classes.dex')
$zip.Dispose()
Invoke-Tool $zipalign @('-P', '16', '-f', '4', "$build\base.apk", "$build\aligned.apk")

$ks = Join-Path $proj 'allnoted.keystore'
if (-not (Test-Path $ks)) {
  Invoke-Tool "$jdk\bin\keytool.exe" @('-genkeypair', '-keystore', $ks, '-storepass', 'allnoted', '-keypass', 'allnoted',
    '-alias', 'allnoted', '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10000', '-dname', 'CN=AllNoted')
}
$out = Join-Path $root 'public\allnoted.apk'
Invoke-Tool $apksigner @('sign', '--ks', $ks, '--ks-pass', 'pass:allnoted', '--key-pass', 'pass:allnoted', '--out', $out, "$build\aligned.apk")
Invoke-Tool $apksigner @('verify', $out)
if (Test-Path "$root\dist") { Copy-Item $out "$root\dist\allnoted.apk" -Force }
Remove-Item "$root\public\allnoted.apk.idsig" -ErrorAction SilentlyContinue
Write-Host "APK: $out ($([math]::Round((Get-Item $out).Length / 1KB)) KB)"
