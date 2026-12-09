@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 를 찾지 못했습니다.
  pause
  exit /b 1
)

node "%~dp0launch.mjs" --stop

exit /b 0
