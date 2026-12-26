@echo off
rem Explorer may briefly show cmd.exe. The desktop shortcut can invoke WScript directly.
rem Hand off immediately so the gateway never depends on this console.
start "" "%SystemRoot%\System32\wscript.exe" //nologo "%~dp0scripts\start-gateway.vbs"
