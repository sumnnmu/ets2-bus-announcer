@echo off
chcp 65001 >nul 2>nul
setlocal
title 客运报站 · 登记与自检

where node >nul 2>nul
if errorlevel 1 (
  echo [错误] 没找到 node.exe。
  pause
  exit /b 1
)

echo ============================================================
echo   检查插件目录，并把 coachannouncer 补回 plugins.json
echo   WestPlay 更新不会删插件文件，但会丢 plugins.json 里的那一行。
echo ============================================================
echo.

node "%~dp0westplay-plugin\tools\register.mjs" %*

if errorlevel 1 (
  echo.
  echo 登记失败。若插件目录还不存在，先把 westplay-plugin 复制到
  echo   WestPlay\ui\plugins\coachannouncer
  echo 再跑一次这个脚本。
)

echo.
pause
