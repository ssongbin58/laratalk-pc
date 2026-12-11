@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

rem ── 실행 엔진 고르기 ─────────────────────────────────────────────────
set "LARA_NODE=%~dp0runtime\node.exe"
if exist "%LARA_NODE%" goto engine_ready
set "LARA_NODE="
where node >nul 2>nul
if errorlevel 1 goto no_engine
set "LARA_NODE=node"
:engine_ready

rem ── 개인 데이터 폴더 (라라톡PC.bat 과 같은 곳을 본다) ────────────────
set "LARATALK_HOME=%USERPROFILE%\.raratalk-pc"
if exist "%USERPROFILE%\.laratalk-pc\" set "LARATALK_HOME=%USERPROFILE%\.laratalk-pc"
if not exist "%~dp0data\" goto home_ready
echo.>"%~dp0data\.write-test" 2>nul
if not exist "%~dp0data\.write-test" goto home_ready
del "%~dp0data\.write-test" >nul 2>nul
set "LARATALK_HOME=%~dp0data"
:home_ready

echo.
echo  바탕화면 바로가기에 라라랜드 가족 일러스트 아이콘을 입힙니다.
echo   · 이미 있는 '라라톡' 바로가기는 아이콘만 바뀝니다(이름·대상은 그대로).
echo   · 없으면 '라라톡 PC' 바로가기를 새로 만듭니다.
echo.
"%LARA_NODE%" "%~dp0shortcut.mjs" --create

echo.
echo  끝났습니다. 바탕화면을 한 번 눌렀다 떼거나 F5 를 누르면 새 아이콘이 보입니다.
echo  (그래도 그대로면: 탐색기를 닫았다 다시 열면 확실히 바뀝니다.)
echo.
pause
exit /b 0

:no_engine
echo.
echo  실행할 Node.js 를 찾지 못했습니다.
echo  · 무설치(포터블) 판: runtime\node.exe 가 들어 있는 폴더째로 압축을 풀었는지 확인해 주세요.
echo  · 직접 설치한 Node.js 로 쓰는 경우: https://nodejs.org 의 LTS(22 이상)를 설치해 주세요.
echo.
pause
exit /b 1
