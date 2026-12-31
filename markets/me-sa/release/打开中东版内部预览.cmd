@echo off
setlocal
node "%~dp0preview.mjs" --operator
if errorlevel 1 pause
endlocal
