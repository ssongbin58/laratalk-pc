@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  Node.js 가 설치되어 있지 않습니다.
  echo  https://nodejs.org 에서 LTS 버전을 설치한 뒤 다시 실행해 주세요.
  echo.
  pause
  exit /b 1
)

rem 시작할 때마다 GitHub 의 새 버전을 조용히 확인한다(인터넷이 없으면 그냥 넘어간다).
node "%~dp0update.mjs" --quiet

node "%~dp0launch.mjs"

if errorlevel 1 (
  echo.
  echo  라라톡 PC 를 시작하지 못했습니다.
  echo  로그: %USERPROFILE%\.laratalk-pc\laratalk.log
  echo.
  pause
)

exit /b 0
