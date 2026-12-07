# AllNoted: optional fast local transcription (faster-whisper, uses an NVIDIA GPU if present, else the CPU).
# Creates tools\whisper (a Python venv). Without it, AllNoted still transcribes locally with the built-in Whisper (slower).
# Usage: powershell -ExecutionPolicy Bypass -File scripts\setup-whisper.ps1 [-NoGpu]
param([switch]$NoGpu)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$venv = Join-Path $root 'tools\whisper'

$py = (Get-Command python -ErrorAction SilentlyContinue).Source
if (-not $py) { throw 'Python 3.10+ not found. Install it from https://www.python.org and tick "Add python.exe to PATH".' }

if (-not (Test-Path "$venv\Scripts\python.exe")) {
  Write-Host "Creating venv in $venv ..."
  & $py -m venv $venv
}
$vpy = "$venv\Scripts\python.exe"
& $vpy -m pip install --upgrade pip
& $vpy -m pip install faster-whisper
if (-not $NoGpu) {
  Write-Host 'Installing CUDA libraries (NVIDIA GPU) ...'
  & $vpy -m pip install nvidia-cublas-cu12 nvidia-cudnn-cu12 nvidia-cuda-nvrtc-cu12
}
Write-Host 'Done. Restart AllNoted; the large-v3-turbo model is downloaded on first use.'
