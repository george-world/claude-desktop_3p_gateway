@echo off
rem Node handles duplicate launches for both this shortcut and npm start.
rem Resolve the entry point relative to this launcher, even from a desktop shortcut.
rem Use trusted Windows certificates while keeping TLS verification enabled.
node --use-system-ca "%~dp0src\free-bridge.mjs" --open-dashboard
rem Keep startup errors visible when this file is opened by double-clicking.
if errorlevel 1 pause
