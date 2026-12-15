@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

rem ── 이 판은 Microsoft Edge 로 전용 창을 연다 ─────────────────────────
rem  Chrome 이 막혀 있거나 Edge 로 열고 싶은 PC 에서 이 파일을 두 번 누른다.
rem  로그인·오늘 일정·작업 보관함은 "라라톡PC.bat" 과 똑같은 폴더를 쓴다
rem  (두 파일을 번갈아 눌러도 이어집니다. 켜져 있는 서버도 그대로 씁니다).
rem  Edge 가 없는 PC 라면 알아서 Chrome 으로 넘어갑니다.
set "LARATALK_BROWSER=edge"

rem ── 실행 엔진 고르기 ─────────────────────────────────────────────────
rem  무설치(포터블) 판은 이 폴더의 runtime\node.exe 로 켠다. 없으면 설치된 Node.js 를 쓴다.
set "LARA_NODE=%~dp0runtime\node.exe"
if exist "%LARA_NODE%" goto engine_ready
set "LARA_NODE="
where node >nul 2>nul
if errorlevel 1 goto no_engine
set "LARA_NODE=node"
:engine_ready

rem ── 개인 데이터 폴더 고르기 ────────────────────────────────────────
rem  이 폴더에 data 폴더가 있고 쓸 수 있으면 그 안에 로그인·일정·명함을 둔다(USB 에 담아 다녀도 그대로).
rem  data 폴더가 없으면 .raratalk-pc 를 쓴다(기존 .laratalk-pc 가 있으면 우선 사용).
set "LARATALK_HOME=%USERPROFILE%\.raratalk-pc"
if exist "%USERPROFILE%\.laratalk-pc\" set "LARATALK_HOME=%USERPROFILE%\.laratalk-pc"
if not exist "%~dp0data\" goto home_ready
echo.>"%~dp0data\.write-test" 2>nul
if not exist "%~dp0data\.write-test" goto home_ready
del "%~dp0data\.write-test" >nul 2>nul
set "LARATALK_HOME=%~dp0data"
:home_ready

rem 시작할 때마다 GitHub 의 새 버전을 조용히 확인한다(인터넷이 없으면 그냥 넘어간다).
"%LARA_NODE%" "%~dp0update.mjs" --quiet

"%LARA_NODE%" "%~dp0launch.mjs"

if errorlevel 1 (
  echo.
  echo  라라톡 PC 를 시작하지 못했습니다.
  echo  로그: %LARATALK_HOME%\raratalk.log
  echo.
  pause
)
exit /b 0

:no_engine
echo.
echo  실행할 Node.js 를 찾지 못했습니다.
echo.
echo  · 무설치(포터블) 판:  runtime\node.exe 가 들어 있는 폴더째로 압축을 풀었는지 확인해 주세요.
echo      (zip 을 풀면 runtime 폴더와 라라톡PC.bat 이 같은 폴더에 있어야 합니다.)
echo  · 직접 설치한 Node.js 로 쓰는 경우:  https://nodejs.org 의 LTS(22 이상)를 설치해 주세요.
echo.
pause
exit /b 1
