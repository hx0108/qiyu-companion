@echo off
chcp 65001 >nul
title 栖语 - 房间音色审核
python -X utf8 "%~dp0review-room-voices.py"
pause
