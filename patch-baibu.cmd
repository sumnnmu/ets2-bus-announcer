@echo off
setlocal
title CoachAnnouncer Voice Patch

rem Release ships CoachAnnouncer-Setup-v<version>.exe (or a local CoachAnnouncer-Setup.exe):
rem use it when present (no Node.js needed).
set "SETUP_EXE="
if exist "%~dp0CoachAnnouncer-Setup.exe" set "SETUP_EXE=%~dp0CoachAnnouncer-Setup.exe"
if not defined SETUP_EXE if exist "%~dp0CoachAnnouncer-Setup-v*.exe" (
  for %%F in ("%~dp0CoachAnnouncer-Setup-v*.exe") do set "SETUP_EXE=%%~fF"
)
if defined SETUP_EXE (
  "%SETUP_EXE%" patch %*
  goto :eof
)

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] node.exe not found. Please install Node.js or use the bundled node.
  pause
  exit /b 1
)

if /i "%~1"=="--restore" goto restore
if /i "%~1"=="--dry" goto dry

echo ============================================================
echo   Patch Baibu voice bus for CoachAnnouncer
echo   Lets coach announcements and navigation voice yield to each other.
echo   Safe: original file is backed up; --restore reverts at any time.
echo ============================================================
echo.
node "%~dp0westplay-plugin\tools\patch-baibu.mjs" %*
goto done

:dry
echo [dry run] check patch anchors only, no file is written
node "%~dp0westplay-plugin\tools\patch-baibu.mjs" --dry
goto done

:restore
echo Restoring original Baibu files...
node "%~dp0westplay-plugin\tools\patch-baibu.mjs" --restore
goto done

:done
echo.
echo Fully exit westplay.exe (including tray) and restart it to take effect.
pause
