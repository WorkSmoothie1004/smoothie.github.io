@echo off
rem Smoothie Studio - Windows installer. Double-click this file.
rem It runs install.ps1 next to it: ComfyUI + models + the app. Options: install.bat -Dir D:\MyFolder -Models video
setlocal
if not exist "%~dp0install.ps1" (
  echo Please unzip the whole ZIP file first: right-click the ZIP and choose Extract All,
  echo then run tools\windows\install.bat inside the unzipped folder.
  pause
  exit /b 1
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" %*
echo.
pause
