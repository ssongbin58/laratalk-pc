@echo off
chcp 65001 >nul
setlocal
set "RARATALK_BROWSER=edge"
call "%~dp0라라톡PC.bat"
exit /b %errorlevel%
