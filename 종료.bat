@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

rem 실행 엔진: 이 폴더의 runtime\node.exe → 없으면 설치된 Node.js
set "LARA_NODE=%~dp0runtime\node.exe"
if exist "%LARA_NODE%" goto engine_ready
set "LARA_NODE="
where node >nul 2>nul
if errorlevel 1 goto no_engine
set "LARA_NODE=node"
:engine_ready

rem 라라톡PC.bat 과 같은 데이터 폴더를 봐야 실행 중인 서버를 찾는다.
set "LARATALK_HOME=%USERPROFILE%\.raratalk-pc"
if exist "%USERPROFILE%\.laratalk-pc\" set "LARATALK_HOME=%USERPROFILE%\.laratalk-pc"
if not exist "%~dp0data\" goto home_ready
echo.>"%~dp0data\.write-test" 2>nul
if not exist "%~dp0data\.write-test" goto home_ready
del "%~dp0data\.write-test" >nul 2>nul
set "LARATALK_HOME=%~dp0data"
:home_ready

"%LARA_NODE%" "%~dp0launch.mjs" --stop
exit /b 0

:no_engine
echo Node.js 를 찾지 못했습니다. (runtime\node.exe 도, 설치된 Node.js 도 없습니다)
pause
exit /b 1
