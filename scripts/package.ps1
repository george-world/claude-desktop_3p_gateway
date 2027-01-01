# Stop on error to avoid publishing an incomplete archive.
$ErrorActionPreference = 'Stop'
# Resolve the root independently of the working directory.
$root = Split-Path -Parent $PSScriptRoot
# Include only the listed files to exclude personal settings, logs and old archives.
# Keep relative paths intact for the launcher, tests and documentation links.
# When adding an asset, update the HTTP allowlist and this archive list together.
$files = @(
  'README.md', 'SECURITY.md', 'CONTRIBUTING.md', 'CHANGELOG.md', 'Start-Claude-Gateway(OpenRouter-Free).cmd', 'package.json', 'package-lock.json',
  'src/free-bridge.mjs', 'src/request-log.mjs', 'test/bridge.test.mjs', 'test/config.test.mjs',
  'src/routes.mjs', 'test/routes.test.mjs', 'scripts/gateway-token.cmd',
  'src/credentials.mjs', 'scripts/manage.mjs', 'test/setup.test.mjs', 'test/providers.test.mjs',
  'src/providers/openrouter.mjs', 'src/providers/messages.mjs', 'src/providers/deepseek.mjs', 'src/providers/catalog.mjs',
  'src/providers/openai.mjs', 'src/effort.mjs',
  'src/approvals.mjs', 'src/approval-policy.mjs', 'src/approval-commands.mjs', 'test/approvals.test.mjs',
  'src/approval-settings.mjs', 'src/approval-channel.mjs', 'src/approval-hook.mjs', 'src/approval-picker.mjs', 'src/seal.mjs',
  'src/dashboard/providers.js', 'src/dashboard/debug.js', 'src/dashboard/approvals.js', 'src/debug.mjs', 'src/debug-log.mjs',
  'test/management.test.mjs',
  'docs/multi-provider.md',
  'scripts/check-providers.mjs', 'test/live-check.test.mjs',
  'test/gateway.test.mjs', 'test/monitor.test.mjs', 'src/monitor.mjs', 'config/OpenRouter-Free.json',
  'src/dashboard/index.html', 'src/dashboard/favicon.svg', 'src/dashboard/style.css', 'src/dashboard/app.js', 'src/dashboard/i18n.js',
  'src/dashboard/locales/en.json', 'src/dashboard/locales/zh-CN.json', 'test/dashboard.test.mjs',
  'docs/setup-claude-desktop.md', 'docs/daily-use-and-upgrades.md', 'docs/troubleshooting.md', 'docs/switch-between-claude-and-openrouter.md', 'scripts/package.ps1',
  'docs/project-structure.md', 'scripts/start-gateway.vbs', 'src/ports.mjs', 'src/desktop.mjs'
)
# Check the template for a key even when packaging outside the test suite.
$config = Get-Content -LiteralPath (Join-Path $root 'config/OpenRouter-Free.json') -Raw | ConvertFrom-Json
if ($config.inferenceGatewayApiKey) { throw 'Remove the gateway key before packaging.' }
$dist = Join-Path $root 'dist'
[void][IO.Directory]::CreateDirectory($dist)
$zipPath = Join-Path $dist 'OpenRouter-Bridge.zip'
# Stage the archive in the destination directory before replacing the previous build.
$temp = Join-Path $dist ([IO.Path]::GetRandomFileName())
# Create mode reserves the staging path. Cleanup begins only after this open
# succeeds, so an existing file at a colliding name is left untouched.
$zip = [IO.Compression.ZipFile]::Open($temp, 'Create')
try {
  try {
    foreach ($name in $files) {
      [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, (Join-Path $root $name), $name)
    }
  } finally {
    # Finish the central directory and release the Windows file handle before moving.
    $zip.Dispose()
  }
  # Keep the last working build available if any source file was missing.
  [IO.File]::Move($temp, $zipPath, $true)
} finally {
  # File.Delete also succeeds when the move already consumed the staging file.
  [IO.File]::Delete($temp)
}
Write-Output $zipPath
