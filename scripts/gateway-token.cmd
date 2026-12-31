@echo off
rem Claude Desktop credential helper. Never expand a secret into a command line.
node.exe -e "const t=process.env.CLAUDE_GATEWAY_TOKEN; if(!/^[A-Za-z0-9_-]{32,128}$/.test(t||'')) process.exit(1); process.stdout.write(t)"
exit /b %errorlevel%
