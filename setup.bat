@echo off
setlocal

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\setup\setup_windows.ps1" %*
exit /b %errorlevel%

