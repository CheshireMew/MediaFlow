@echo off
setlocal
title MediaFlow Launcher
echo ==========================================
echo       Starting MediaFlow System...
echo ==========================================

:: Start the single dev supervisor. It owns backend, Vite, and Electron.
pushd "%~dp0" || exit /b 1
echo Launching MediaFlow dev supervisor...
node scripts/dev.mjs
set "launcherExit=%errorlevel%"
popd

echo.
if not "%launcherExit%"=="0" (
    echo MediaFlow stopped with error %launcherExit%. See the message above.
    pause
) else (
    echo MediaFlow has closed.
)
exit /b %launcherExit%
