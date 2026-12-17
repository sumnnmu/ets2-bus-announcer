@echo off
setlocal
title CoachAnnouncer Installer

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] node.exe not found. Please install Node.js from https://nodejs.org/ and try again.
  pause
  exit /b 1
)

echo.
node "%~dp0westplay-plugin\tools\install.mjs" %*

if errorlevel 1 (
  echo.
  echo Installation did not finish. Read the message above.
  echo Requires WestPlay CN Vision: https://github.com/LucianLuu/WestPlay-CN-Vision/releases/latest
  echo If WestPlay is not found automatically, run: install.cmd --dir "D:\path\to\WestPlay"
)

echo.
pause
