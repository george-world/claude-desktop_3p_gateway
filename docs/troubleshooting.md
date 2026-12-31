# Troubleshooting

[Set up Claude Desktop](setup-claude-desktop.md) · [Daily use and upgrades](daily-use-and-upgrades.md)

## Check the local gateway first

Run these read-only checks in PowerShell from the project root after the first successful launch. The dashboard link assumes the default port. Use the saved port if it differs. Keep API keys out of the command line.

```powershell
node --version
$port = (Get-Content -Raw ./config/port.local.json | ConvertFrom-Json).port
Get-NetTCPConnection -State Listen -LocalPort $port |
  Select-Object LocalAddress, OwningProcess
(Invoke-RestMethod "http://127.0.0.1:$port/v1/models").data.display_name
```

Expect Node.js 24, a listener on `127.0.0.1` and a catalog that includes `OpenRouter Free (non-Claude)`. Then test the upstream connection in Claude Desktop under **Gateway → Setup → Connection → Test connection**.

| Symptom | What to do |
| --- | --- |
| Node command missing | Install Node.js 24 and reopen the launcher. |
| No dashboard opens | Check the listener above. If running, open the [dashboard] manually. If the WScript shortcut fails, use the CMD launcher. For startup diagnostics, run `npm start` in the project root and keep that terminal open. |
| All ports busy | Check ports 38681–38780 and the Windows TCP excluded ranges. |
| Port mismatch | Stop sending requests. Quit Claude from the tray, then select **Update address**. For unsupported profiles follow [manual setup](setup-claude-desktop.md#move-an-existing-configuration-to-the-current-port). Preserve the existing key. |
| Still on 6868 | Quit Claude, stop the old gateway and run the new launcher. |
| Several valid folders or a missing profile | Use [folder selection](daily-use-and-upgrades.md#choose-the-configuration-folder). Choose the folder containing `_meta.json`. Apply **OpenRouter-Free** in Claude before selecting it. |
| Folder picker fails or times out | Check Windows PowerShell and Windows Forms availability. The picker closes after two minutes. To use the address without automatic sync, copy it into Claude’s Setup window. |
| EADDRINUSE | Check the PID and command line in Task Manager. Verify whether the listener is this project's `src/free-bridge.mjs`. |
| Connection refused | Start the gateway. Check the address in Claude Desktop and remove any trailing `/v1`. |
| expected a gateway model route referencing an Anthropic model | Enable **Model discovery** and clear **Model list** so Claude Desktop reads compatible aliases from the gateway. |
| 400 or unknown route | Check the model list. Try a new chat without attachments or tools. Some tool formats are unsupported. |
| 401 or 403 | Check the bearer scheme, key status and local address. The gateway rejects requests with a browser Origin header. |
| 429 · Daily free limit | Wait for the displayed reset or select a paid model manually if you accept the cost. **Blocked locally** means the gateway skipped inference. |
| 429 · Per-minute limit | Slow down and follow the upstream retry interval. |
| 429 · Provider limit | Wait for provider capacity or manually select another model after checking its price. |
| 429 · Cause unknown | Older logs and ambiguous responses may lack a reason. Check OpenRouter activity for that request. Restarting the gateway cannot reset account limits. |
| 502 or timeout | Check connectivity and certificate trust. The launcher uses `--use-system-ca`. Keep TLS verification enabled. |
| Stale model picker | Keep the gateway running, enable discovery and clear the fixed list. Quit Claude from the system tray and reopen it. The gateway rejects removed models even if the menu still lists them. |
| Price refresh disabled | Refresh is unnecessary with only the free route. Wait for catalog loading or list updates to finish. |
| A price lookup fails | Check the full model ID and connection, then retry later. The row retains the previous price and timestamp. Missing prices do not imply free access. |
| Catalog works but chat fails | The catalog is local. Check the inference test and OpenRouter request status, then compare a chat without tools. |

When reporting an issue, include only versions, timestamps, error codes and sanitized steps to reproduce it. Avoid sharing configuration files containing keys or screenshots of conversations.

[dashboard]: http://127.0.0.1:38681/dashboard "Local request dashboard"
