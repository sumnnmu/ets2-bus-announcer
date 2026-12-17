@echo off
chcp 65001 >nul 2>nul
setlocal
title 客运报站 · 百步语音协作补丁

where node >nul 2>nul
if errorlevel 1 (
  echo [错误] 没找到 node.exe。装一个 Node.js 或者用它自带的 node。
  pause
  exit /b 1
)

if /i "%~1"=="--restore" goto restore
if /i "%~1"=="--dry" goto dry

echo ============================================================
echo   给百步打「语音协作」补丁
echo   作用：让报站和导航语音互相让路，谁都不被腰斩。
echo   安全：先备份原文件，随时可以 --restore 还原。
echo ============================================================
echo.
node "%~dp0westplay-plugin\tools\patch-baibu.mjs" %*
goto done

:dry
echo [dry run] 只检查替换点，不写任何文件
node "%~dp0westplay-plugin\tools\patch-baibu.mjs" --dry
goto done

:restore
echo 还原百步原始文件……
node "%~dp0westplay-plugin\tools\patch-baibu.mjs" --restore
goto done

:done
echo.
echo 打完补丁要彻底退出 westplay.exe 再重新打开才生效。
pause
