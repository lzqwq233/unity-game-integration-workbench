@echo off
setlocal
cd /d "%~dp0"
set "GW_DATA_DIR=%~dp0.workbench"
if not exist "%~dp0dist\GameWorkbench-2026-11-11T01-34-12-542Z\GameWorkbench.exe" (
  echo GameWorkbench.exe is missing. Please keep the complete dist folder.
  pause
  exit /b 1
)
start "" "%~dp0dist\GameWorkbench-2026-11-11T01-34-12-542Z\GameWorkbench.exe"
if errorlevel 1 (
  echo Failed to launch GameWorkbench.
  pause
  exit /b 1
)
