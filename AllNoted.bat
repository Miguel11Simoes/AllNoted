@echo off
rem Starts the AllNoted server (hidden) if it is not running yet, then opens the app.
cd /d "%~dp0"
if not exist "node_modules" call npm install
if not exist "dist\index.html" call npm run build
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\launch.ps1"
