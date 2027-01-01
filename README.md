# Claude Desktop gateway for OpenRouter, OpenAI and DeepSeek

Run a local gateway on loopback (default `127.0.0.1:38681`). Choose a model in each Claude Desktop chat. New chats start on `openrouter/free` until you explicitly change the default. If that route fails, the gateway never retries it on a paid model.

**For direct OpenAI or DeepSeek access**, follow the [multi-provider guide]. It covers environment variables, setup, dashboard controls and the separate **Claude-Gateway** profile. You can keep the original OpenRouter profile for rollback. Direct routes are experimental.

## Requirements

For the full desktop workflow, use a supported Windows 11 release with Node.js 24 on `PATH`. The gateway requires Node.js 24 or later. Only the optional console-free shortcut needs Windows Script Host and VBScript. See [platform requirements](docs/daily-use-and-upgrades.md#platform-requirements) for Windows 10 compatibility, optional components and other operating systems.

Dashboard status, stop and restart use standard Node.js APIs. Automatic browser launch, Claude configuration detection, folder selection and address updates are Windows-only.

## Quick start for OpenRouter only

1. Install Node.js 24. The gateway has no third-party runtime dependencies.
2. On Windows, double-click `Start-Claude-Gateway(OpenRouter-Free).cmd`. The gateway runs in the background and opens the [dashboard] in your default browser. A second launch reopens the dashboard for the existing process. For a [shortcut without a console flash](docs/daily-use-and-upgrades.md#start-the-gateway), use the included Windows script.
3. Check the actual address in **Gateway**. If port 38681 is busy, the gateway tries 38682–38780 and remembers the working port. Dashboard and catalog links in this guide assume the default port. Follow the [Claude Desktop setup guide](docs/setup-claude-desktop.md). If you already use the gateway, check its address and test the connection after changing ports.
4. Open a new chat and check the selected model. Use **Gateway** on the dashboard to restart or stop the gateway. Closing the tab keeps it running.

Keep API keys outside the project. Prompts, file contents and tool results may reach external providers. Keep the port private. See the [security guide](SECURITY.md).

Windows checks local, roaming and packaged Claude data folders for the active **OpenRouter-Free** or **Claude-Gateway** profile according to the gateway mode. If it finds several matches or you use a custom location, use **Connection settings → Claude settings folder → Choose folder…** on the dashboard. See [folder selection](docs/daily-use-and-upgrades.md#choose-the-configuration-folder).

Quit Claude Desktop before starting the gateway or select **Update address** after quitting. Wait for a matching address before sending requests. See [port synchronization](docs/daily-use-and-upgrades.md#sync-the-claude-desktop-address).

## Models and monitoring

Use the language menu in the dashboard header to choose **Auto**, **English** or **Simplified Chinese**. Auto follows the browser’s primary language. Chinese variants use Simplified Chinese and other languages use English. Switching languages keeps the current tab and filters in place. See [dashboard language settings](docs/daily-use-and-upgrades.md#dashboard-language).

Use the [dashboard] to add, remove or reorder models, select a default and edit each Claude Desktop profile. The default stays first. A paid default can incur charges for background requests. Keep the gateway running, quit Claude Desktop from the Windows system tray and reopen it to update the [model picker](docs/setup-claude-desktop.md#switch-models-in-a-chat). Select another listed model in the chat without restarting. A provider change can send the existing history to the new provider. Start a new conversation to keep the two histories separate.

In multi-provider mode, select **Models → Unlock model settings** before editing the list. On Windows, the gateway verifies your account on demand for provider checks, service commands, local approvals and Debug. These actions leave model settings locked. **Providers & costs** checks credentials or catalog access on demand and shows usage by provider. Direct model choices come from the account catalog. Models such as GPT-6.2 Sol may consume reasoning tokens. Price refreshes apply to added OpenRouter models. A dash means the actual charge is unknown.

The dashboard shows the next free quota reset in local time when OpenRouter is available. In multi-provider mode without an OpenRouter key, it hides the quota card. When the daily allowance runs out, the gateway blocks repeat free requests for that key. Paid routes remain available for manual selection. See [quota and rate limits](docs/daily-use-and-upgrades.md#quota-and-rate-limits).

The visible dashboard checks for changes every two seconds. **Usage today (UTC)** counts retained requests since midnight UTC. History timestamps use local time. Filter by model, status or time, and by provider in multi-provider mode. **Effort** shows the reasoning level the gateway sent to the provider. [Request history](docs/daily-use-and-upgrades.md#request-log-retention) survives restarts and rotates by size, with a total limit of 512 KiB across two files. After the first request finishes, you can also [check the actual model](docs/daily-use-and-upgrades.md#identify-the-actual-model) in PowerShell.

Use [Debug](docs/daily-use-and-upgrades.md#inspect-request-and-response-bodies) beside **Request history** to inspect new requests and replies on both sides of the gateway. Recording is off by default. **Stop recording** keeps encrypted records locally across restarts. Choose **View saved records** to reopen them or **Clear records** to remove them. Two 2 MiB files rotate independently of request history. Treat these files as private.

```powershell
Get-Content .\logs\requests.jsonl -Tail 10 -Wait
```

[Switch between a Claude subscription and OpenRouter](docs/switch-between-claude-and-openrouter.md) · [Daily use and upgrades](docs/daily-use-and-upgrades.md) · [Troubleshooting](docs/troubleshooting.md)

## Local approvals for Code

The gateway can check tool calls in trusted local projects. This is optional. It uses local rules and makes no extra model request.

1. Open **Local approvals** in the dashboard. Click **View approval settings** if shown. Under **Global default**, review **Development** and choose **Enable global approvals**.
2. For automatic approvals, select **Manual** in a new local Claude Desktop **Code** session. To make this the shared default for new Desktop and CLI sessions, use **New Code sessions → Set to Manual** in the dashboard.
3. Send a message in an unconfigured project. Choose **Follow global** once to use the current default and later changes, or choose a fixed mode. Check the folder and its **Active** badge under **Project settings**.

Manual can still prompt for a sensitive or unrecognized command. Check **Approval history** to see who requested confirmation. See [Local approvals] for the three modes, individual rules and single-project setup, or [Troubleshoot approvals] if the question never appears.

## Development and verification

See [Project structure and architecture] for the directory tree, request flows, API endpoints and a guide to changing each feature.

| Path | Purpose |
| --- | --- |
| [src/free-bridge.mjs](src/free-bridge.mjs) | Starts the gateway and forwards requests |
| [config/OpenRouter-Free.json](config/OpenRouter-Free.json) | Keyless template with model discovery and a free default route |
| [test/bridge.test.mjs](test/bridge.test.mjs) | Local tests with a mock upstream |
| [scripts/package.ps1](scripts/package.ps1) | Builds the distribution from an explicit file list |
| `dist/` | Generated archives, ignored by Git |

- Run `npm test` to check discovery, authentication, model changes, routing restrictions, per-model pricing, local approval decisions, hook installation, JSON and streaming on temporary ports. No API key is required.
- Run `npm run package` with PowerShell 7 to test and build `dist/OpenRouter-Bridge.zip`. Preserve the directory structure when extracting it.
- Use `GET /v1/models` to check the local service. To verify upstream availability and charges, check the [OpenRouter logs] or the corresponding direct provider's billing records. Desktop can send several requests per chat turn.

GitHub Actions installs, tests, packages and checks the extracted archive on Windows and Linux without repository secrets. Keep real keys, personal configurations and generated ZIP files out of Git.

## Limitations

The gateway supports basic messages and a subset of client tools. Local approvals do not provide Claude’s native Auto mode. Full MCP support and file workflows remain unverified. The gateway does not start automatically.

[Contributing](CONTRIBUTING.md) · [Reporting vulnerabilities](SECURITY.md#private-reports) · [Changelog](CHANGELOG.md)

## License

The project has no open-source license. Confirm permission before redistributing it.

[dashboard]: http://127.0.0.1:38681/dashboard "Local request dashboard"
[OpenRouter logs]: https://openrouter.ai/logs "OpenRouter Logs"
[multi-provider guide]: docs/multi-provider.md "Configure direct providers and migrate the original gateway"
[Project structure and architecture]: docs/project-structure.md "Project Structure and Architecture"
[Local approvals]: docs/daily-use-and-upgrades.md#local-approvals "Configure project permissions in the dashboard"
[Troubleshoot approvals]: docs/troubleshooting.md#local-approvals-in-code "Diagnose missing choices and unexpected prompts"
