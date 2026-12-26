# Daily use and upgrades

[Set up Claude Desktop](setup-claude-desktop.md) · [Troubleshooting](troubleshooting.md) · [Switch between Claude and OpenRouter](switch-between-claude-and-openrouter.md)

## Platform requirements

Use a supported Windows 11 release for the full workflow. Claude Desktop and Node.js 24 both list Windows 10 as the minimum Windows client version. Node.js excludes operating systems that have reached end of support. The gateway has no separate Windows build check. This project has not verified every Windows 10 edition or build. [[S2]] [[S3]]

Install Node.js 24 or later on `PATH` and use a writable project directory. CI targets Node.js 24 on Windows and Ubuntu. The Windows desktop workflow has been tested locally on Windows 11. The project has no macOS CI job.

| Feature | Requirements |
| --- | --- |
| Dashboard, model list, history, PID, uptime, stop and restart | Node.js and a modern browser. These controls work through the local gateway API. Restart requires permission to launch a detached Node.js process. |
| Double-click launch and automatic browser opening | Windows with a default browser. The bundled launcher calls Windows Script Host (`wscript.exe`) and requires VBScript. Microsoft is retiring VBScript, so check availability if the launcher fails. [[S4]] |
| Claude folder detection and address updates | Native Windows Node.js, a recognized local profile and access to its files. The gateway uses `tasklist.exe` to check that Claude has exited before writing. |
| **Choose folder** | An interactive Windows desktop with Windows PowerShell (`powershell.exe`), Windows Forms and permission to run `Add-Type` for the native folder dialog. PowerShell 7 is only needed for the release packaging script. |

On macOS, Linux or Windows without the launcher, run `npm start` from the project root. Open the dashboard URL printed in the terminal. On non-Windows hosts, enter the gateway address in your client manually. After a port change, check `config/port.local.json` for the new port and update both the dashboard URL and the client. Running Linux Node.js inside WSL uses the Linux code path.

## Start the gateway

1. If the dashboard is open, check the listening address. Links in this guide assume port 38681. Use the displayed port for the [local catalog] and dashboard.
2. Otherwise, double-click the **Start-Claude-Gateway(OpenRouter-Free)** desktop shortcut or the [launcher](../Start-Claude-Gateway(OpenRouter-Free).cmd) in the project root.
3. Wait for the dashboard to open in your default browser. Check **Gateway process → Running**. Open Claude Desktop separately.
4. If the port is occupied, [identify the listener](troubleshooting.md) before sending any messages.

The launcher runs Node.js in the background through Windows Script Host. Windows may briefly display a console when opening a `.cmd` file. To avoid that flash, create a desktop shortcut with target `%SystemRoot%\System32\wscript.exe //nologo "D:\path to gateway\scripts\start-gateway.vbs"`. Replace the example path with the full path to the [startup script](../scripts/start-gateway.vbs).

The launcher tries the last port in `config/port.local.json`, then 38681 through 38780. It binds directly and skips occupied or reserved ports. Launching again reopens the detected gateway. During an upgrade, an existing gateway on 6868 is reused until stopped. A restart keeps the current port if possible and opens a new dashboard if the port changes. If the range is exhausted, check the listeners before retrying.

For foreground diagnostics, run `npm start` from the project root. It leaves the browser alone. Ctrl+C stops the foreground instance. Restarting from the dashboard moves the new instance into the background.

## Use the dashboard

The dashboard opens on **Gateway process**. **Connection settings** stays collapsed when the address matches and expands when a problem needs attention. Open it to copy the address, download a template or select a configuration folder. Select **Claude Desktop models** to manage models. Statistics and request history remain visible on both tabs.

Open the [dashboard]. It checks local data every two seconds while visible and stops polling in the background. Pausing statistics freezes the summary and history while the model list continues to sync. Filters and pagination affect only the history table.

### Dashboard language

The selector in the upper right starts in **Auto**. It follows the preferred language reported by the browser, which can differ from the operating system language. All Chinese variants use Simplified Chinese. Other languages use English. Choose English or Simplified Chinese to override Auto, or return to Auto to follow the browser again.

The dashboard updates labels, messages and formatting immediately. It retains the active tab, filters and pause state. The browser saves your preference for this dashboard address when local storage is available. A new port or browser profile starts in Auto. The gateway keeps its UTC day boundary in both languages.

The Windows folder picker uses the selected language for its title and confirmation button. Windows controls the standard navigation labels. Model names and IDs remain as supplied by OpenRouter.

### Manage the gateway process

The Windows launcher opens the dashboard in your default browser. The **Gateway process** panel shows the PID, listening address, start time and uptime. These details update even when statistics are paused.

- **Restart gateway** starts a new background process after the current listener closes. Keep the tab open to reconnect and check the new PID. If it stays offline, run the launcher again.
- **Stop gateway** shuts down only this gateway instance. Start it again with the Windows launcher or `npm start`. Closing the dashboard tab leaves the gateway running.

Both actions require confirmation. Wait for active requests and model changes to finish before retrying a busy gateway. If the panel shows **Older gateway**, stop the old process once and start the updated launcher.

### Choose the configuration folder

On Windows, look under **Gateway process → Connection settings → Claude settings folder**. Automatic detection checks the following locations for a `configLibrary` folder inside either `Claude-3p` or `Claude`.

- `%LOCALAPPDATA%` and `%APPDATA%`
- The `LocalCache\Local` and `LocalCache\Roaming` folders under `%LOCALAPPDATA%\Packages\Claude_<publisher>`

Only one valid, active **OpenRouter-Free** profile may match. If multiple folders match, automatic sync pauses. Select **Scan again** to check again after moving or setting up a profile.

1. Select **Choose folder…**. Browse to the folder containing `_meta.json` and the profile JSON files, or copy the full path first. In the folder picker, click the address bar (Ctrl+L), paste the path (Ctrl+V) and press Enter. Confirm with **Select folder**. A common example is `%LOCALAPPDATA%\Claude-3p\configLibrary`.
2. Check for **Selected manually**. Canceling or choosing an invalid folder preserves the previous selection. The gateway remembers the folder in `config/desktop.local.json` for this installation. Keep that file private.
3. Choosing a folder only validates it. To apply the port, quit Claude and select **Update address**, or start the gateway again with Claude closed.
4. If the folder moves, select it again. **Use auto-detection** removes the saved preference and scans again without writing to Claude. The next sync or new gateway startup uses the detected folder.

### Sync the Claude Desktop address

1. Finish active work and quit Claude Desktop from the Windows system tray. To migrate from 6868, choose **Stop gateway** in the old dashboard and double-click the updated launcher.
2. Each new gateway checks the applied **OpenRouter-Free** profile on Windows. If the address needs updating, quit Claude and select **Update address**. The button is hidden when the address matches. Reopening the same dashboard reuses the existing process. A separate Claude CLI process can also block a write.
3. After the address matches, the warning disappears and **Connection settings** collapses. Expand it to check the address before reopening Claude. If the previous port belongs to another application, sending requests to it could disclose the key or conversation.
4. For unsupported layouts or an inactive profile, use **Copy address** and change only **Gateway base URL** in Claude’s Setup window. Save and restart. Use **Download setup template** for a new profile only. The download uses the actual listening port and contains no personal settings.

### Manage models and prices

- **Add a model.** Opening the picker or retrying loads the public OpenRouter catalog on demand. The gateway caches it for five minutes. The list shows input and output prices per million tokens. Added models inherit the catalog timestamp. If the catalog is unavailable, enter a full model ID manually.
- **Refresh prices.** The gateway bypasses the catalog cache and looks up each added model, up to four at a time. It skips the free default and disables refresh when that is the only entry. Catalog and price requests use no API key and trigger no inference.
- **Check timestamps.** Each row shows the local time of the last successful quote. The browser stores prices and timestamps. A failed lookup leaves the previous values intact and other rows can still update. Refresh after changing browsers or clearing site data. Price changes require no restart.
- **Update the model picker.** After adding or removing models, keep the gateway running. Right-click Claude in the Windows system tray, select **Quit** and reopen Claude Desktop. Check the menu, then acknowledge the restart reminder. The acknowledgment only dismisses the reminder.

### Read request statistics

- **Free requests left today** shows the latest account snapshot and its timestamp. The countdown continues while history is paused. A failed refresh can leave an older reading on screen.
- **Local totals** include only retained requests, grouped by start date in UTC. Input tokens include separately reported cache reads and writes. Streaming output uses cumulative counts. Missing historical metrics appear as a dash.
- **Duration** runs from request arrival through response forwarding. It excludes later model and quota lookups. Time to first chunk measures the wait for the first streaming content delta. Output speed divides output tokens by total seconds, including wait time.
- **History** shows local time and up to 12 requests per page. One chat can trigger multiple requests. The oldest records disappear as logs rotate.

### Quota and rate limits

OpenRouter resets the daily free allowance at midnight UTC. The dashboard shows this time in your device’s time zone. The warning clears at reset and the count stays blank until the next successful lookup. Other apps can use the same allowance. The dashboard shows one recent snapshot across keys. [[S1]]

The gateway checks OpenRouter’s `/api/v1/key` after forwarding inference requests. Concurrent completions can share a check. Paid requests can reuse a reading for the same key for up to 30 seconds within the same UTC day. Dashboard polling uses local data only. When the current key has zero free requests left, the gateway returns HTTP 429 with `Retry-After` for `openrouter/free` and model IDs ending in `:free`. A local rejection sends no inference request. Paid routes bypass this check and can still have their own limits. The gateway never retries automatically or switches to a paid model.

The next free request after five minutes rechecks a zero balance. A saved same-day zero also triggers a fresh lookup for an unfamiliar key or after restart. If the lookup fails or the counters are invalid, the gateway lets OpenRouter decide. The saved snapshot alone cannot block a request.

## Identify the actual model

The [model picker](setup-claude-desktop.md#switch-models-in-a-chat) displays gateway labels. After inference, check the dashboard or `logs/requests.jsonl`. Each line represents one request. Connection tests also generate records. Catalog lookups are excluded.

Run this command from the project root in PowerShell. Ctrl+C stops only the log viewer.

```powershell
Get-Content .\logs\requests.jsonl -Tail 10 -Wait |
  ForEach-Object {
    $r = $_ | ConvertFrom-Json
    '{0:yyyy-MM-dd HH:mm:ss}  {1}  {2}  {3}' -f ([datetime]$r.time).ToLocalTime(), $r.status, $r.outcome, $r.model
  }
```

| Field | Interpretation |
| --- | --- |
| `time` | UTC request start time, converted to local time above. Concurrent requests may finish out of order. |
| `route` | Model ID sent upstream. Cost comes from the upstream `cost` field or generation metadata. A dash means the cost is unknown. |
| `model` | Actual model reported in the response. If only a route is returned, the gateway tries a generation ID lookup. This may delay logging without resending the conversation. Stopping or restarting cancels pending lookups and saves the request with the information available. |
| `unknown` / `not-sent` | The actual model could not be verified, or the gateway rejected the request locally, respectively. |
| `generationId` / `requestId` | Match the generation ID and timestamp against the [OpenRouter logs]. The request ID identifies a local record only. |
| `status` / `outcome` | Check both HTTP status and processing result. Streaming can fail after the response starts. |

## Request log retention

Request records have **no fixed expiration date**. The gateway reloads both log files on startup. A quiet gateway can keep records indefinitely. Heavy traffic shortens the available history. Dashboard filters only change what you see.

| File | Retention |
| --- | --- |
| `logs/requests.jsonl` | Current requests, up to 256 KiB. |
| `logs/previous.jsonl` | One previous batch, up to 256 KiB. Before the next write would overflow the current file, the gateway replaces this batch with the current file and starts a new one. |
| `logs/free-quota.json` | Separate snapshot of the latest limit, usage, remaining count and timestamp. Each successful refresh replaces it. The gateway ignores stale snapshots from earlier UTC days. |

The **512 KiB** cap covers the two request files together. It excludes the quota snapshot and any copies you make or capture from standard output. Restart the PowerShell viewer after rotation. Stop the gateway before archiving or deleting logs.

Records can include timestamps, request and generation IDs, route and model names, status, rate limit category, local rejection flag, token counts, costs and timing. They exclude API keys, prompts, replies and raw upstream error messages. See [security guidance](../SECURITY.md) before sharing logs.

## Stop, upgrade or roll back

- Wait for chats to finish and choose **Stop gateway** in the dashboard. For an older instance without controls, verify its path and PID in Task Manager and end only that process.
- Keep a working copy and extract the upgrade into a separate directory. Stop the old instance, start the new one and test the connection. Update the shortcut target and working directory if the path changed.
- To roll back, stop the new version, start the old one and restore its listening address in Claude Desktop.
- The gateway does not start at boot. Restart it after code changes. Manage credentials and other settings inside Claude Desktop.

## Data flow and charges

Claude Desktop sends requests to the local HTTP loopback port. The gateway forwards messages over HTTPS to OpenRouter for the selected model. It serves `GET /v1/models` and `POST /v1/messages`. Claude Desktop manages credentials. The gateway keeps keys out of source files and omits request bodies from logs.

The free alias always routes to `openrouter/free`. Only manually added aliases can select other models. The gateway omits fallback lists. When upgrading to a new directory, transfer your private `config/models.local.json` or add the models again. Free quotas and availability can change. Check the [OpenRouter logs] for charges. Other applications using the same key operate independently.

Full MCP workflows, server-side tools, automatic review and token-counting endpoints remain unverified. See the [security guide](../SECURITY.md).

[local catalog]: http://127.0.0.1:38681/v1/models "Local model catalog"
[OpenRouter logs]: https://openrouter.ai/logs "OpenRouter Logs"
[dashboard]: http://127.0.0.1:38681/dashboard "Local request dashboard"
[S1]: https://openrouter.ai/docs/api_reference/limits "OpenRouter free request limits and usage"
[S2]: https://support.claude.com/en/articles/10065433-install-claude-desktop "Install Claude Desktop"
[S3]: https://github.com/nodejs/node/blob/v24.x/BUILDING.md#platform-list "Node.js 24 supported platforms"
[S4]: https://learn.microsoft.com/en-us/windows/whats-new/deprecated-features-resources "Microsoft Windows deprecated features and VBScript retirement"
