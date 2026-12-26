@echo off
rem Explorer may briefly show cmd.exe. The desktop shortcut can invoke WScript directly.
rem Hand off immediately so the gateway never depends on this console.
rem START treats the first quoted argument as its title. Keep it empty.
rem Use the launcher directory even when a shortcut starts in another folder.
start "" "%SystemRoot%\System32\wscript.exe" //nologo "%~dp0scripts\start-gateway.vbs"
