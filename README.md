# Claude Desktop OpenRouter Gateway

Run a local gateway for Claude Desktop on loopback (default `127.0.0.1:38681`). New chats start on `openrouter/free`. If a free request fails, the gateway never retries it on a paid model. You can add other models to the [dashboard] and select them in individual chats.

## Requirements

For the full desktop workflow, use a supported Windows 11 release with Node.js 24 on `PATH`. The gateway requires Node.js 24 or later. Only the optional console-free shortcut needs Windows Script Host and VBScript. See [platform requirements](docs/daily-use-and-upgrades.md#platform-requirements) for Windows 10 compatibility, optional components and other operating systems.

Dashboard status, stop and restart use standard Node.js APIs. Automatic browser launch, Claude configuration detection, folder selection and address updates are Windows-only.

## Quick start

1. Install Node.js 24. The gateway has no third-party runtime dependencies.
2. On Windows, double-click `Start-Claude-Gateway(OpenRouter-Free).cmd`. The gateway runs in the background and opens the [dashboard] in your default browser. A second launch reopens the dashboard for the existing process. For a [shortcut without a console flash](docs/daily-use-and-upgrades.md#start-the-gateway), use the included Windows script.
3. Check the actual address in **Gateway process**. If port 38681 is busy, the gateway tries 38682–38780 and remembers the working port. Dashboard and catalog links in this guide assume the default port. Follow the [Claude Desktop setup guide](docs/setup-claude-desktop.md). If you already use the gateway, check its address and test the connection after changing ports.
4. Open a new chat and check the selected model. Use **Gateway process** on the dashboard to restart or stop the gateway. Closing the tab keeps it running.

Keep API keys outside the project. Prompts, file contents and tool results may reach external providers. Keep the port private. See the [security guide](SECURITY.md).

Windows checks local, roaming and packaged Claude data folders for the active **OpenRouter-Free** profile. If it finds several matches or you use a custom location, use **Connection settings → Claude settings folder → Choose folder…** on the dashboard. See [folder selection](docs/daily-use-and-upgrades.md#choose-the-configuration-folder).

Quit Claude Desktop before starting the gateway or select **Update address** after quitting. Wait for a matching address before sending requests. See [port synchronization](docs/daily-use-and-upgrades.md#sync-the-claude-desktop-address).

## Models and monitoring

Use the language menu in the dashboard header to choose **Auto**, **English** or **Simplified Chinese**. Auto follows the browser’s primary language. Chinese variants use Simplified Chinese and other languages use English. Switching languages keeps the current tab and filters in place. See [dashboard language settings](docs/daily-use-and-upgrades.md#dashboard-language).

Use the [dashboard] to add or remove models. Keep the gateway running, quit Claude Desktop from the Windows system tray and reopen it to update the [model picker](docs/setup-claude-desktop.md#switch-models-in-a-chat). Refreshing prices queries only the models you added. Each row has its own timestamp. Price changes require no restart.

The dashboard shows the next free quota reset in local time. When the daily allowance runs out, the gateway blocks repeat free requests for that key. Paid routes remain available for manual selection. See [quota and rate limits](docs/daily-use-and-upgrades.md#quota-and-rate-limits).

The dashboard checks for changes every two seconds. Filter requests by model, status or time. [Request history](docs/daily-use-and-upgrades.md#request-log-retention) survives restarts and rotates by size, with a total limit of 512 KiB across two files. After the first request finishes, you can also [check the actual model](docs/daily-use-and-upgrades.md#identify-the-actual-model) in PowerShell.

```powershell
Get-Content .\logs\requests.jsonl -Tail 10 -Wait
```

[Switch between a Claude subscription and OpenRouter](docs/switch-between-claude-and-openrouter.md) · [Daily use and upgrades](docs/daily-use-and-upgrades.md) · [Troubleshooting](docs/troubleshooting.md)

## Development and verification

| Path | Purpose |
| --- | --- |
| [src/free-bridge.mjs](src/free-bridge.mjs) | Starts the gateway and forwards requests |
| [config/OpenRouter-Free.json](config/OpenRouter-Free.json) | Keyless template with model discovery and a free default route |
| [test/bridge.test.mjs](test/bridge.test.mjs) | Local tests with a mock upstream |
| [scripts/package.ps1](scripts/package.ps1) | Builds the distribution from an explicit file list |
| `dist/` | Generated archives, ignored by Git |

- Run `npm test` to check discovery, authentication, model changes, routing restrictions, per-model pricing, JSON and streaming on temporary ports. No API key is required.
- Run `npm run package` with PowerShell 7 to test and build `dist/OpenRouter-Bridge.zip`. Preserve the directory structure when extracting it.
- Use `GET /v1/models` to check the local service. To verify upstream availability and cost, send a harmless test message and check the [OpenRouter logs].

GitHub Actions installs, tests, packages and checks the extracted archive on Windows and Linux without repository secrets. Keep real keys, personal configurations and generated ZIP files out of Git.

## Limitations

The gateway supports basic messages and a subset of client tools. Full MCP support, file workflows and automatic mode remain unverified. The gateway does not start automatically.

[Contributing](CONTRIBUTING.md) · [Reporting vulnerabilities](SECURITY.md#private-reports) · [Changelog](CHANGELOG.md)

## License

The project has no open-source license. Confirm permission before redistributing it.

[dashboard]: http://127.0.0.1:38681/dashboard "Local request dashboard"
[OpenRouter logs]: https://openrouter.ai/logs "OpenRouter Logs"
