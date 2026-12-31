@echo off
setlocal DisableDelayedExpansion
rem Start without Windows Script Host. Keep the path out of the JavaScript source.
rem Detach from this console and keep the flags in sync with the optional VBS shortcut.
node.exe -e "require('node:child_process').spawn(process.execPath, ['--use-system-ca', process.argv[1], '--open-dashboard'], {detached:true, windowsHide:true, stdio:'ignore'}).unref()" "%~dp0src\free-bridge.mjs"
if errorlevel 1 (
  echo Cannot launch Claude Gateway. Check Node.js 24 on PATH and run npm start for details.
  exit /b 1
)
