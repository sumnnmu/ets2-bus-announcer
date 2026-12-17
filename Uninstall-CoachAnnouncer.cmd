@echo off
chcp 936 >nul 2>nul
setlocal
title CoachAnnouncer 0.7.3 卸载

echo ============================================================
echo   CoachAnnouncer 0.7.3 卸载
echo   只处理下列固定路径，不使用通配符，不动其他文件。
echo ============================================================
echo.

tasklist /FI "IMAGENAME eq eurotrucks2.exe" /NH 2>nul | find /I "eurotrucks2.exe" >nul
if not errorlevel 1 goto game_running

set "GAME="
for %%V in (64 32) do call :reg_game %%V
if defined GAME goto check_game
call :steam_path
:check_game
if defined GAME if exist "%GAME%\bin\win_x64\eurotrucks2.exe" goto game_ok
set "GAME="

:game_ok
if defined GAME goto show_path
echo 没能自动找到 ETS2 目录。
echo 在 Steam 里右键 ETS2 - 管理 - 浏览本地文件，复制地址栏路径。
echo.
set /p "GAME=游戏目录: "
if not defined GAME goto abort
set "GAME=%GAME:"=%"
if not exist "%GAME%\bin\win_x64\eurotrucks2.exe" goto bad_path
goto show_path

:bad_path
echo.
echo [错误] 该目录下没有 bin\win_x64\eurotrucks2.exe，已中止。
goto end_fail

:show_path
set "PLUG=%GAME%\bin\win_x64\plugins"
echo.
echo 游戏目录: %GAME%
echo 插件目录: %PLUG%
if not exist "%PLUG%\" goto no_plugins

set "HAS_MAIN="
set "HAS_PANEL="
set "HAS_SPF="
set "HAS_ASSETS="
if exist "%PLUG%\CoachAnnouncer.dll" set "HAS_MAIN=1"
if exist "%PLUG%\spfPlugins\CoachAnnouncerPanel\" set "HAS_PANEL=1"
if exist "%PLUG%\spf-framework.dll" set "HAS_SPF=1"
if exist "%PLUG%\spfAssets\" set "HAS_ASSETS=1"

echo.
echo ------------------------------------------------------------
echo [1] 主插件
if defined HAS_MAIN echo     %PLUG%\CoachAnnouncer.dll
if defined HAS_PANEL echo     %PLUG%\spfPlugins\CoachAnnouncerPanel
if defined HAS_MAIN goto step_a_ask
if defined HAS_PANEL goto step_a_ask
echo     未发现，跳过。
goto step_b

:step_a_ask
call :ask "删除以上主插件文件" Y
if /i not "%YES:~0,1%"=="Y" goto step_b
if defined HAS_MAIN call :delf "%PLUG%\CoachAnnouncer.dll"
if defined HAS_PANEL call :delrd "%PLUG%\spfPlugins\CoachAnnouncerPanel"

:step_b
echo.
echo ------------------------------------------------------------
echo [2] SPF Framework
if defined HAS_SPF echo     %PLUG%\spf-framework.dll
if defined HAS_ASSETS echo     %PLUG%\spfAssets
if defined HAS_SPF goto step_b_ask
if defined HAS_ASSETS goto step_b_ask
echo     未发现，跳过。
goto step_c

:step_b_ask
echo     注意: 还有别的 SPF 插件在用的话，这两项不要删。
call :ask "删除 SPF Framework" N
if /i not "%YES:~0,1%"=="Y" goto step_c
if defined HAS_SPF call :delf "%PLUG%\spf-framework.dll"
if defined HAS_ASSETS call :delrd "%PLUG%\spfAssets"

:step_c
set "UD=%LOCALAPPDATA%\CoachAnnouncer"
echo.
echo ------------------------------------------------------------
echo [3] 用户数据
if not exist "%UD%\" goto no_userdata
echo     %UD%
echo     约 80 MB: audio 下 1654 个 wav、settings.ini、站点坐标表、日志
call :ask "先把 settings.ini 和 station-locations-v1.tsv 备份到桌面" Y
if /i "%YES:~0,1%"=="Y" call :backup
call :ask "删除整个 CoachAnnouncer 用户数据文件夹" N
if /i not "%YES:~0,1%"=="Y" goto finish
call :delrd "%UD%"
goto finish

:no_userdata
echo     未发现 %UD%，跳过。

:finish
echo.
echo ============================================================
echo 完成。建议进游戏确认 SPF 插件列表里已没有 CoachAnnouncerPanel。
echo ============================================================
pause
exit /b 0

:game_running
echo.
echo [中止] ETS2 正在运行，请完全退出游戏后再运行本脚本。
goto end_fail

:abort
echo.
echo 已取消。
goto end_fail

:no_plugins
echo.
echo [提示] 插件目录不存在，说明没有装过，无需删除。
goto finish

:end_fail
echo.
pause
exit /b 1

rem ==================== 子程序 ====================

:reg_game
for /f "tokens=2,*" %%A in ('reg query "HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\Steam App 227300" /v InstallLocation /reg:%1 2^>nul ^| find /I "InstallLocation"') do set "GAME=%%B"
exit /b 0

:steam_path
set "SP="
for /f "tokens=2,*" %%A in ('reg query "HKCU\Software\Valve\Steam" /v SteamPath 2^>nul ^| find /I "SteamPath"') do set "SP=%%B"
if not defined SP for /f "tokens=2,*" %%A in ('reg query "HKLM\Software\Valve\Steam" /v InstallPath 2^>nul ^| find /I "InstallPath"') do set "SP=%%B"
if not defined SP exit /b 0
set "SP=%SP:"=%"
set "SP=%SP:/=\%"
if exist "%SP%\steamapps\common\Euro Truck Simulator 2\bin\win_x64\eurotrucks2.exe" set "GAME=%SP%\steamapps\common\Euro Truck Simulator 2"
exit /b 0

:ask
set "YES="
set "DEF=%~2"
set "HINT=[y/N]"
if /i "%DEF%"=="Y" set "HINT=[Y/n]"
set /p "YES=%~1 %HINT% "
if not defined YES set "YES=%DEF%"
exit /b 0

:delf
if not exist "%~1" goto delf_missing
attrib -r -h -s "%~1" >nul 2>nul
del /f /q "%~1" >nul 2>nul
if exist "%~1" goto delf_failed
echo     [已删除] %~1
exit /b 0
:delf_missing
echo     [跳过] 文件不存在 %~1
exit /b 0
:delf_failed
echo     [失败] 无法删除，可能被占用 %~1
exit /b 1

:delrd
if not exist "%~1\" goto delrd_missing
rd /s /q "%~1" >nul 2>nul
if exist "%~1\" goto delrd_failed
echo     [已删除] %~1
exit /b 0
:delrd_missing
echo     [跳过] 目录不存在 %~1
exit /b 0
:delrd_failed
echo     [失败] 无法删除，可能被占用 %~1
exit /b 1

:backup
set "BASE=%USERPROFILE%\Desktop\CoachAnnouncer-backup"
if not exist "%USERPROFILE%\Desktop\" set "BASE=%USERPROFILE%\CoachAnnouncer-backup"
set "DEST=%BASE%"
set /a N=1
:backup_pick
if not exist "%DEST%\" goto backup_make
set /a N+=1
set "DEST=%BASE%-%N%"
goto backup_pick

:backup_make
mkdir "%DEST%" >nul 2>nul
set "COPIED="
if exist "%UD%\settings.ini" call :copy_one "%UD%\settings.ini"
if exist "%UD%\station-locations-v1.tsv" call :copy_one "%UD%\station-locations-v1.tsv"
if not defined COPIED goto backup_empty
echo     已备份到 %DEST%
exit /b 0

:backup_empty
rd "%DEST%" >nul 2>nul
echo     没有可备份的文件
exit /b 0

:copy_one
copy /y "%~1" "%DEST%\" >nul 2>nul
if exist "%DEST%\%~nx1" set "COPIED=1"
exit /b 0
