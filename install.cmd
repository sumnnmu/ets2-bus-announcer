@echo off
chcp 65001 >nul 2>nul
setlocal
title 客运报站 · 一键安装

where node >nul 2>nul
if errorlevel 1 (
  echo [错误] 没找到 node.exe。请先安装 Node.js（https://nodejs.org/）后重试。
  pause
  exit /b 1
)

echo.
node "%~dp0westplay-plugin\tools\install.mjs" %*

if errorlevel 1 (
  echo.
  echo 安装未完成，请按上面的提示处理。
  echo 需要 WestPlay CN Vision：https://github.com/LucianLuu/WestPlay-CN-Vision/releases/latest
  echo 自动找不到 WestPlay 时，用：install.cmd --dir "D:\你的\WestPlay"
)

echo.
pause
