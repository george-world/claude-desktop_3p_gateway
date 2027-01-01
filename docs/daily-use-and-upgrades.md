# Daily use and upgrades

[Set up Claude Desktop](setup-claude-desktop.md) · [Troubleshooting](troubleshooting.md) · [Switch between Claude and OpenRouter](switch-between-claude-and-openrouter.md)

For direct OpenAI and DeepSeek models or environment-based OpenRouter credentials, follow [multi-provider setup]. Keep the original profile for recovery.

## Platform requirements

Use a supported Windows 11 release for the full workflow. Claude Desktop and Node.js 24 both list Windows 10 as the minimum Windows client version. Node.js excludes operating systems that have reached end of support. The gateway has no separate Windows build check. This project has not verified every Windows 10 edition or build. [[S2]] [[S3]]

Install Node.js 24 or later on `PATH` and use a writable project directory. CI targets Node.js 24 on Windows and Ubuntu. The Windows desktop workflow has been tested locally on Windows 11. The project has no macOS CI job.

| Feature | Requirements |
| --- | --- |
| Dashboard, model list, history, PID, uptime, stop and restart | Node.js and a modern browser. These controls work through the local gateway API. Restart requires permission to launch a detached Node.js process. |
| Double-click launch and automatic browser opening | Windows with a default browser and Node.js on `PATH`. Only the optional WScript shortcut requires VBScript, which Microsoft is retiring. [[S4]] |
| Claude folder detection and address updates | Native Windows Node.js, a recognized local profile and access to its files. The gateway uses `tasklist.exe` to check that Claude has exited before writing. |
| **Choose folder** | An interactive Windows desktop with Windows PowerShell (`powershell.exe`), Windows Forms and permission to run `Add-Type` for the native folder dialog. PowerShell 7 is only needed for the release packaging script. |

On macOS, Linux or Windows without the launcher, run `npm start` from the project root. Open the dashboard URL printed in the terminal. On non-Windows hosts, enter the gateway address in your client manually. After a port change, check `config/port.local.json` for the new port and update both the dashboard URL and the client. Running Linux Node.js inside WSL uses the Linux code path.

## Start the gateway

1. If the dashboard is open, check the listening address. Links in this guide assume port 38681. Use the displayed port for the [local catalog] and dashboard.
2. Otherwise, double-click the **Start-Claude-Gateway(OpenRouter-Free)** desktop shortcut or the [launcher](../Start-Claude-Gateway(OpenRouter-Free).cmd) in the project root.
3. Wait for the dashboard to open in your default browser. Check **Gateway → Running**. Open Claude Desktop separately.
4. If the port is occupied, [identify the listener](troubleshooting.md) before sending any messages.

The launcher starts a detached Node.js process directly. Windows may briefly display a console when opening a `.cmd` file. To avoid that flash on a system with Windows Script Host, create a desktop shortcut with target `%SystemRoot%\System32\wscript.exe //nologo "D:\path to gateway\scripts\start-gateway.vbs"`. Replace the example path with the full path to the [startup script](../scripts/start-gateway.vbs).

The launcher tries the last port in `config/port.local.json`, then 38681 through 38780. It binds directly and skips occupied or reserved ports. Launching again reopens the detected gateway. During an upgrade, an existing gateway on 6868 is reused until stopped. A restart keeps the current port if possible and opens a new dashboard if the port changes. If the range is exhausted, check the listeners before retrying.

For foreground diagnostics, run `npm start` from the project root. It leaves the browser alone. Ctrl+C stops the foreground instance. Restarting from the dashboard moves the new instance into the background.

## Use the dashboard

The dashboard opens on **Gateway** with process controls and connection status. Open **Models** to manage the list. Choose a model in the message box in Claude Desktop. **Connection settings** stays collapsed when the address matches and expands when a problem needs attention. Open it to copy the address, download a template or select a configuration folder. Statistics and request history remain visible on all tabs.

In multi-provider mode, choose **Models → Unlock model settings** to add, remove, reorder or edit entries and change the default. Access lasts until the management session expires, for up to 30 minutes. Reloading or restarting the gateway locks the list again. You can refresh public prices without unlocking.

Use **Providers & costs → Check access**, gateway controls, **Local approvals** and **Debug** directly. When needed, Windows verifies that the browser and gateway share the same account and sign-in session. These actions keep the model list locked until you explicitly unlock it.

Open the [dashboard]. It checks local data every two seconds while visible and stops polling in the background. Pausing statistics freezes local totals and history while the model list, quota and countdown continue to update. Filters and pagination affect only the history table.

### Dashboard language

The selector in the upper right starts in **Auto**. It follows the preferred language reported by the browser, which can differ from the operating system language. All Chinese variants use Simplified Chinese. Other languages use English. Choose English or Simplified Chinese to override Auto, or return to Auto to follow the browser again.

The dashboard updates labels, messages and formatting immediately. It retains the active tab, filters and pause state. The browser saves your preference for this dashboard address when local storage is available. A new port or browser profile starts in Auto. The gateway keeps its UTC day boundary in both languages.

The Windows folder picker uses the selected language for its title and confirmation button. Windows controls the standard navigation labels. Model IDs retain their original spelling.

### Manage the gateway process

The Windows launcher opens the dashboard in your default browser. The **Gateway** panel shows the PID, listening address, start time and uptime. These details update even when statistics are paused.

- **Restart gateway** starts a new background process after the current listener closes. Keep the tab open to reconnect and check the new PID. If it stays offline, run the launcher again.
- **Stop gateway** shuts down only this gateway instance. Start it again with the Windows launcher or `npm start`. Closing the dashboard tab leaves the gateway running.

Both actions require confirmation. Wait for active requests and model changes to finish before retrying a busy gateway. If the panel shows **Older gateway**, stop the old process once and start the updated launcher.

### Choose the configuration folder

On Windows, look under **Gateway → Connection settings → Claude settings folder**. Automatic detection checks the following locations for a `configLibrary` folder inside either `Claude-3p` or `Claude`.

- `%LOCALAPPDATA%` and `%APPDATA%`
- The `LocalCache\Local` and `LocalCache\Roaming` folders under `%LOCALAPPDATA%\Packages\Claude_<publisher>`

Only one active gateway profile for the current mode may match. Legacy mode looks for **OpenRouter-Free** and multi-provider mode looks for **Claude-Gateway**. If multiple folders match, automatic sync pauses. Select **Scan again** to check again after moving or setting up a profile.

1. Select **Choose folder…**. Browse to the folder containing `_meta.json` and the profile JSON files, or copy the full path first. In the folder picker, click the address bar (Ctrl+L), paste the path (Ctrl+V) and press Enter. Confirm with **Select folder**. A common example is `%LOCALAPPDATA%\Claude-3p\configLibrary`.
2. Check for **Selected manually**. Canceling or choosing an invalid folder preserves the previous selection. The gateway remembers the folder in `config/desktop.local.json` for this installation. Keep that file private.
3. Choosing a folder only validates it. Quit Claude and select **Sync to Desktop** for a managed model list or **Update address** for a port-only change. You can also restart the gateway with Claude closed.
4. If the folder moves, select it again. **Use auto-detection** removes the saved preference and scans again without writing to Claude. The next sync or new gateway startup uses the detected folder.

### Sync the Claude Desktop address

1. Finish active work and quit Claude Desktop from the Windows system tray. To migrate from 6868, choose **Stop gateway** in the old dashboard and double-click the updated launcher.
2. Each new gateway checks the applied profile for its mode on Windows. If necessary, quit Claude and select **Update address** or **Sync to Desktop**. Reopening the same dashboard reuses the existing process. A separate Claude CLI process can also block a write.
3. After the address matches, the warning disappears and **Connection settings** collapses. Expand it to check the address before reopening Claude. If the previous port belongs to another application, sending requests to it could disclose the key or conversation.
4. For unsupported layouts or an inactive profile, use **Copy address** and change only **Gateway base URL** in Claude’s Setup window. Save and restart. Use **Download setup template** for a new profile only. The download includes the actual listening port and, for multi-provider installations, the absolute helper path. It contains no credentials.

### Manage models and prices

- **Add a model.** Select a source in multi-provider mode. The gateway caches catalogs per provider for five minutes. OpenRouter offers manual IDs and prices per million tokens. Direct catalogs require a key and only allow supported IDs listed by the provider.
- **Edit a saved model.** Select **Edit** on the row. To change the provider or model, choose **Change model**, pick a new entry and review its settings before saving. The position stays the same. If it is the default, check the warning about background charges. Old conversations need a new selection before they can send more messages. This prevents silently sharing their history with a different provider. The built-in Free route keeps its original destination.
- **Edit a Claude Desktop profile.** Click the profile on a model row or select one when adding a model. **Use suggestion** fills the profile where guidance is available. Review it and save to apply. Each route has its own full ID, so several models can share a profile. Desktop may offer different controls or assume a different context length. The actual provider and model stay the same. Previously advertised IDs work while the route stays in the list. [[S5]]
- **Change the default.** OpenRouter Free starts first. Select **Set default** on a configured model and confirm. New conversations and background checks can incur charges on a paid default. To switch back, select **Set default** on OpenRouter Free. Choose a new default before removing the old one. Free always stays in the list.
- **Reorder models.** Use the up and down arrows to the left of each model. The default stays pinned at the top.
- **Refresh prices.** The gateway looks up added OpenRouter models, up to four at a time. It skips OpenRouter Free and direct models. Public price requests use no key. Catalog and price requests trigger no inference.
- **Check timestamps.** Each row shows the local time of the last successful quote. The browser stores prices and timestamps. A failed lookup leaves the previous values intact and other rows can still update. Refresh after changing browsers or clearing site data. Price changes require no restart.
- **Update the model picker.** After changing the model list, order, default or profiles, keep the gateway running and choose **File → Quit** in Claude. With a managed **Claude-Gateway** profile, wait for **Models synced** in the dashboard before reopening Desktop. Check the menu, then dismiss the restart reminder. The original **OpenRouter-Free** profile continues to use discovery.
- **Adjust reasoning in Desktop.** Choose **Models → Edit → Follow Claude Desktop** on a compatible profile. In Desktop, click the model name beside the prompt and choose **Effort**. See [multi-provider setup] for supported levels, costs and custom lists.

### Set reasoning effort

Open **Models → Edit → Reasoning effort**. Select a fixed level for that route or **Follow Claude Desktop** to read the Effort choice sent with each request. Save the change. The next request uses it without restarting the gateway or Desktop. Choosing a different Desktop profile also changes the model ID, so relaunch Desktop for that part of the edit.

With **Follow Claude Desktop**, select the model beside the send button and look for **Effort**. Profiles such as Sonnet 5.6 or Haiku 5.5 can expose this control. A 4.5 profile may have no selector. If the request supplies no level, the gateway uses the original setting for that provider and model. See the [provider settings](multi-provider.md#reasoning-and-context) for the choices. Higher effort can increase latency and usage. [[S5]] [[S6]]

### Local approvals

Use this feature in trusted **local Code** projects. The gateway checks supported tool calls with local rules. Choosing a model or changing its reasoning effort leaves these settings alone.

#### Set up a project

1. Open **Local approvals** in the dashboard. Click **View approval settings** if shown. On Windows, use the same account and sign-in session as the gateway.
2. Under **Global default**, review the modes below. **Development** is preselected. Click **Enable global approvals** and confirm. This installs hooks in the current user's Claude settings. Existing projects keep their choices. [[S7]]
3. For automatic local approvals, use **Manual** in Code. To make it the shared default for new local Desktop and CLI sessions, click **New Code sessions → Set to Manual** and confirm. Check the permission selector before your first message. [[S9]]
4. Open a trusted project folder in a **new** local Code session. Send a normal message. In an unconfigured folder, choose **Follow global** or a fixed mode in the conversation. Skipping leaves the folder unconfigured, so another session can ask again. The question uses `AskUserQuestion` and adds no model call. The task itself still uses your selected model. [[S10]]
5. Return to **Project settings**, select the folder by its full path and check **Active · Development** or the mode you chose. To change it later, use the **Approval mode** dropdown in the dashboard. The change applies to the next eligible tool call. Answer an already open prompt in Code.

**Try a read-only check.** In a project containing a public `README.md`, ask Code to use its Read tool to summarize the file. With Manual, Development and the default rules, look for **Read** and **Allow automatically** in **Approval history**. The file content may reach your selected provider. If the row is missing or Code still prompts, see [Troubleshoot approvals].

#### Choose which settings apply

| Setting | What it changes |
| --- | --- |
| **New Code sessions** | **Set to Manual** writes `permissions.defaultMode` as `default` in Claude user settings. Running sessions keep their current mode. **Clear default** removes this setting without restoring a previous value. |
| **Global default** | **Save global mode** changes the policy for folders set to **Follow global**. Choose a mode for each new folder before the gateway starts approving actions there. |
| **Project settings → Approval mode** | **Follow global** tracks future changes. A fixed **Cautious**, **Development** or **Autonomous** choice keeps that mode when the default changes. Saved rules stay in place. |

With global approvals on, use **Set up a project → Save project mode** to skip the in-chat question for a folder. Its choice lives in the gateway and the folder stays untouched. With global approvals off, use **Add project**, select a trusted folder, then choose a mode and click **Enable approvals**. This installs a project hook in `.claude/settings.local.json`. Open a new Code session. Older projects without a saved mode start in **Cautious**.

**Accept edits** and **Auto** can also show the project question. In those modes the gateway can request confirmation or block an action. A local allow goes back to Claude for permission checks. Only **Manual** receives automatic gateway approvals. Claude can still enforce stricter rules. [[S8]]

#### Compare the modes

These are the default outcomes for supported actions in Manual. **Advanced rules** can change category decisions. A matching block takes priority.

| Action | Cautious | Development | Autonomous |
| --- | --- | --- | --- |
| Read or edit ordinary project source files and Markdown | Allow | Allow | Allow |
| Ordinary project data, configuration and script files | Ask | Allow | Allow |
| Supported searches, directory creation and moves without overwriting | Claude decides | Allow | Allow |
| Local Git inspection, staging named ordinary files and a simple commit with a message | Claude decides | Allow | Allow |
| Recognized project tasks | Confirm exact command | Confirm task | Allow |
| Searches and public HTTPS pages through web tools | Ask | Allow | Allow |
| Install a named dependency with a supported package manager | Ask | Ask | Allow |
| Clean ignored build output | Ask | Allow | Allow |
| Remove up to three recoverable Git files | Ask | Ask | Allow |
| Push, bulk deletion, sensitive files and outside paths | Ask | Ask | Ask |
| Unrecognized shell command without a risk indicator | Claude decides | Claude decides | Claude decides |
| Clear signs of outgoing credentials | Block | Block | Block |

**Limits.** A script that reads Windows event logs can still require confirmation, even in Autonomous. The gateway recognizes specific command forms and checks for risk indicators. It cannot establish the safety of an arbitrary script from a description such as “read only.” Cleanup covers only Git-ignored `dist`, `build`, `coverage` or `out` directories with no tracked entries and additional file checks. Small file deletions require a byte-for-byte match to the Git index.

#### Review decisions and save rules

**Approval history** shows the gateway’s decision before execution. It retains the latest 200 checks across all projects and shows the selected project's rows. **Today** counts local-day allows, requests for confirmation and blocks even after rows roll out. **Let Claude decide** entries are excluded from these counts. **Clear project history** clears this project's rows and totals while preserving its rules.

**Save as rule** appears for eligible file and task entries. For example, review the scripts behind `npm test`, find its entry in **Approval history**, select **Save as rule**, choose a decision and duration, then confirm. Check or revoke the rule under **Trust manager**. General shell scripts have no save button.

| Duration | Scope |
| --- | --- |
| Next matching action only | Used once for the same project, tool and target. Bound to the originating Code session when available. |
| This Code session | Limited to the conversation that produced the record. Available only when the session is known. |
| 24 hours | All sessions of this project until the displayed time, including across restarts. |
| Until revoked in this project | Stays with this project until removed. |

A file rule covers one tool and relative path. A task rule covers one project and shell. In Development and Autonomous, `npm test` and `npm run test` share a rule and accept literal file arguments such as `npm test -- test/example.test.mjs`. The gateway also recognizes `npm run build`, `npm run lint`, `npm run format` and `node --test`. Changing a relevant script, its pre/post scripts or dependency declarations invalidates saved trust. Changing the package version alone keeps it. Cautious pins the full manifest and limits commands to the original exact test and build forms. Review changes to scripts and installed code independently.

#### Pause or remove approvals

- **Disable** stops checks for the selected folder. Its choice is saved and Code skips the setup question. Disable first, then choose **Remove project** to discard its rules and history. With global approvals on, a new session can then ask again.
- **Turn off global approvals** removes the shared hooks and pauses all folders using them, including those with fixed modes. An independently installed project hook keeps working with a fixed mode. All **Follow global** projects pause. The shared Manual default remains until you clear it separately.
- Disabling or pausing a project clears its one-use and session rules. Restarting the gateway clears all temporary rules. Open a new Code session after installing or removing hooks. For older independent hooks without Grep and Glob, disable and enable that project once.

### Read request statistics

- **Free requests left today** shows the latest OpenRouter snapshot and its timestamp. In multi-provider mode the card is labeled **OpenRouter free requests left** and appears only when an OpenRouter key is configured. The countdown continues while history is paused. A failed refresh can leave an older reading on screen.
- **Usage today (UTC)** totals include only retained requests, grouped by start date in UTC. Input tokens include separately reported cache reads and writes. Streaming output uses cumulative counts. Missing historical metrics appear as a dash.
- **Duration** runs from request arrival through response forwarding. It excludes later model and quota lookups. Time to first chunk measures the wait for the first streaming content delta. Output speed divides output tokens by total seconds, including wait time.
- **Request history** shows local time and up to 12 requests per page. **Today (UTC)** uses the same day boundary as the summary. One chat can trigger multiple requests. The oldest records disappear as logs rotate.

### Inspect request and response bodies

1. Choose **Debug** (调试 in Simplified Chinese) beside **Request history**. Select **Start Debug** and confirm. Capture includes new authenticated message requests across this gateway, including other chats and background checks. It cannot recover bodies from requests made while recording was off.
2. Reproduce the issue. The newest requests appear first, 12 per page. Search by model, provider, effort or request ID. Enter a three-digit HTTP code such as `400` to match the status returned to Desktop. Choose **Rejected locally** to see requests that never reached the provider. **Partial** describes the saved body, so a successful request can also appear here.
3. Select a row or **View** to load its request and response. Switch between **Desktop and gateway** and **Gateway and provider** to compare both sides. Choose the readable view, formatted JSON or raw text, including streamed events. Responses appear after completion. **Close** hides the details. Redaction applies to all views. Treat captured text, files and tool output as private.
4. Select **Stop recording** to finish. Your current selection stays visible. After reloading or restarting the gateway, choose **Debug → View saved records**. While recording, only the tab that started it can view records. Other authorized tabs can stop capture.
5. **Clear records** removes all saved Debug records and discards unfinished captures. If recording is on, it continues with new requests. The ordinary request log is unaffected.

Recording ends after 15 minutes at most, when management access expires or on gateway shutdown. Leaving the page also requests a stop. Pausing statistics leaves Debug running. The time limit applies to recording only. The encrypted files rotate by size and can survive many sessions. If you replace the local gateway token, previously saved Debug records can become unreadable. See the [security guide](../SECURITY.md) before sharing anything.

### Quota and rate limits

OpenRouter resets the daily free allowance at midnight UTC. The dashboard shows this time in your device’s time zone. The warning clears at reset and the count stays blank until the next successful lookup. Other apps can use the same allowance. The dashboard shows one recent snapshot across keys. [[S1]]

The gateway checks OpenRouter’s `/api/v1/key` after forwarding OpenRouter inference requests. Concurrent completions can share a check. Paid OpenRouter requests can reuse a reading for the same key for up to 30 seconds within the same UTC day. Dashboard polling uses local data only. When the current key has zero free requests left, the gateway returns HTTP 429 with `Retry-After` for `openrouter/free` and model IDs ending in `:free`. A local rejection sends no inference request. Direct requests never trigger OpenRouter checks. The gateway never retries inference automatically or switches to a paid model.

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
| `provider` | Billing channel. Older records with a route are shown under OpenRouter. |
| `effort` | The effective reasoning level sent upstream after applying the route setting and any Desktop override. **Provider default** means no explicit level was sent. **Off** requests disabled reasoning. A dash indicates an older record or a request that stayed local. The level does not measure reasoning tokens. |
| `model` | Actual model reported in the response. OpenRouter generation ID lookups can supply missing model or cost metadata. They can delay logging without resending the conversation. Stopping or restarting cancels pending lookups. |
| `unknown` / `not-sent` | The actual model could not be verified, or the gateway rejected the request locally, respectively. |
| `generationId` / `requestId` | Match the generation ID and timestamp against the [OpenRouter logs]. The request ID identifies a local record only. |
| `status` / `outcome` | Check both HTTP status and processing result. Streaming can fail after the response starts. |

## Request log retention

Request records have **no fixed expiration date**. The gateway reloads both log files on startup. A quiet gateway can keep records indefinitely. Heavy traffic shortens the available history. Dashboard filters only change what you see.

| File | Retention |
| --- | --- |
| `logs/requests.jsonl` | Current requests, up to 256 KiB. |
| `logs/previous.jsonl` | One previous batch, up to 256 KiB. Before the next write would overflow the current file, the gateway replaces this batch with the current file and starts a new one. |
| `logs/debug.jsonl` | Encrypted Debug summaries and bodies, up to 2 MiB. Created only when a capture is saved. |
| `logs/debug.previous.jsonl` | Previous Debug batch, up to 2 MiB. A rotation replaces this file with the current one. |
| `logs/approval-history.local.json` | Most recent 200 tool decisions across projects. Clear the selected project's entries under **Local approvals → Approval history**. |
| `logs/free-quota.json` | Separate snapshot of the latest limit, usage, remaining count and timestamp. Each successful refresh replaces it. The gateway ignores stale snapshots from earlier UTC days. |

The **512 KiB** cap covers the two request files together. It excludes the quota snapshot, Debug and any copies you make or capture from standard output. Debug uses its own **4 MiB** cap measured after compression and encryption. A capture that exceeds 2 MiB is marked partial and shows previews of long bodies. Restart the PowerShell viewer after rotation. Use the dashboard to clear Debug records. Stop the gateway before manually archiving or deleting logs.

Records can include timestamps, request and generation IDs, route and model names, status, rate limit category, local rejection flag, token counts, costs and timing. They exclude API keys, prompts, replies and raw upstream error messages. See [security guidance](../SECURITY.md) before sharing logs.

## Stop, upgrade or roll back

- Before moving the gateway or changing the Node installation, turn off global approvals and disable independent project hooks. Hooks store absolute paths. Keep `config/approvals.local.json` private. Review saved paths and rules before re-enabling in the new location.
- For an in-place upgrade, check **Local approvals** for **Needs attention**. Follow [Windows hook repair] when prompted. On Windows, keep the gateway outside `AppData`. Preserve `logs/approval-node.local.exe` during routine log cleanup. Let the gateway create its own copy when needed in a new installation. Never transfer the running gateway's `logs/approval-channel.local.json`.
- Wait for chats to finish and choose **Stop gateway** in the dashboard. For an older instance without controls, verify its path and PID in Task Manager and end only that process.
- Keep a working copy and extract the upgrade into a separate directory. Stop the old instance, start the new one and test the connection. Update the shortcut target and working directory if the path changed.
- To roll back, stop the new version, start the old one and restore its listening address in Claude Desktop.
- The gateway does not start at boot. Restart it after code changes. After editing environment variables, stop it and launch from a fresh session. Dashboard restart inherits the original process environment.

## Data flow and charges

Claude Desktop sends requests to the local HTTP loopback port. The gateway serves `GET /v1/models` and routes supported `POST /v1/messages` requests to the selected provider over HTTPS. The local project question and rule checks run without provider calls. Normal requests can include commands, files and tool results. Legacy mode uses the key supplied by Desktop. Multi-provider mode uses the gateway's environment. Ordinary request logs omit message bodies. Optional Debug recordings may contain them.

The free alias always routes to `openrouter/free`. Only manually added aliases can select other models. The gateway omits fallback lists. Transfer your private `config/models.local.json` for legacy mode or follow [multi-provider setup] for new installations, migration and rollback. Free quotas and availability can change. Check the [OpenRouter logs] and each direct provider's usage records for charges.

Full MCP workflows, server-side tools, native Auto mode and token-counting endpoints remain unverified. See the [security guide](../SECURITY.md).

[Troubleshoot approvals]: troubleshooting.md#local-approvals-in-code "Find out why a tool needs permission"
[Windows hook repair]: troubleshooting.md#repair-hooks-on-windows "Repair missing or outdated Windows hook launchers"
[multi-provider setup]: multi-provider.md "Set up, migrate and recover a multi-provider gateway"
[local catalog]: http://127.0.0.1:38681/v1/models "Local model catalog"
[OpenRouter logs]: https://openrouter.ai/logs "OpenRouter Logs"
[dashboard]: http://127.0.0.1:38681/dashboard "Local request dashboard"
[S1]: https://openrouter.ai/docs/api_reference/limits "OpenRouter free request limits and usage"
[S2]: https://support.claude.com/en/articles/10065433-install-claude-desktop "Install Claude Desktop"
[S3]: https://github.com/nodejs/node/blob/v24.x/BUILDING.md#platform-list "Node.js 24 supported platforms"
[S4]: https://learn.microsoft.com/en-us/windows/whats-new/deprecated-features-resources "Microsoft Windows deprecated features and VBScript retirement"
[S5]: https://claude.com/docs/third-party/claude-desktop/models "Claude Desktop models and effort levels"
[S6]: https://support.claude.com/en/articles/8664678-change-the-model-effort-and-thinking-settings "Change Claude effort and thinking settings"
[S7]: https://code.claude.com/docs/en/hooks#pretooluse-decision-control "Claude Code PreToolUse decisions"
[S8]: https://code.claude.com/docs/en/permissions#precedence-among-rules-hooks-and-mods "Claude Code permission precedence"
[S9]: https://code.claude.com/docs/en/desktop "Claude Desktop local Code settings and permission modes"
[S10]: https://code.claude.com/docs/en/agent-sdk/user-input "Interactive questions in Claude Code"
