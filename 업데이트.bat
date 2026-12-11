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

rem 개인 데이터 폴더: 이 폴더의 data\ → 없으면 %USERPROFILE%\.raratalk-pc (기존 .laratalk-pc 우선)
set "LARATALK_HOME=%USERPROFILE%\.raratalk-pc"
if exist "%USERPROFILE%\.laratalk-pc\" set "LARATALK_HOME=%USERPROFILE%\.laratalk-pc"
if not exist "%~dp0data\" goto home_ready
echo.>"%~dp0data\.write-test" 2>nul
if not exist "%~dp0data\.write-test" goto home_ready
del "%~dp0data\.write-test" >nul 2>nul
set "LARATALK_HOME=%~dp0data"
:home_ready

echo.
echo  GitHub 에서 라라톡 PC 새 버전을 확인합니다...
echo  · 프로그램 파일만 바뀝니다. 로그인·일정·명함은 그대로입니다.
echo  · 포터블 판은 실행 엔진(runtime\)·데이터(data\) 폴더를 건드리지 않습니다.
echo.
"%LARA_NODE%" "%~dp0update.mjs" --force

echo.
pause
exit /b 0

:no_engine
echo.
echo  실행할 Node.js 를 찾지 못했습니다. (runtime\node.exe 가 없고, 설치된 Node.js 도 없습니다)
echo  무설치 판은 runtime\node.exe 가 들어 있는 폴더째로 압축을 풀어 주세요.
echo.
pause
exit /b 1
