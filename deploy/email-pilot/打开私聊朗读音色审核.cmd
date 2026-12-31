@echo off
chcp 65001 >nul
title 栖语 - 私聊朗读音色审核
python -X utf8 "%~dp0review-room-voices.py" --private
pause
