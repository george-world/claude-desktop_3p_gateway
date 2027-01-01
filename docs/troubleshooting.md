# Troubleshooting

[Set up Claude Desktop](setup-claude-desktop.md) · [Daily use and upgrades](daily-use-and-upgrades.md) · [Code permissions](#local-approvals-in-code)

## Check the local gateway first

Run these read-only checks in PowerShell from the project root after the first successful launch. The dashboard link assumes the default port. Use the saved port if it differs. Keep API keys out of the command line.

```powershell
node --version
$port = (Get-Content -Raw ./config/port.local.json | ConvertFrom-Json).port
Get-NetTCPConnection -State Listen -LocalPort $port |
  Select-Object LocalAddress, OwningProcess
(Invoke-RestMethod "http://127.0.0.1:$port/v1/models").data.display_name
```

Expect Node.js 24, a listener on `127.0.0.1` and a catalog that includes `OpenRouter Free (non-Claude)`. **Test connection** in Claude Desktop can send a real inference request. Use dashboard **Check access** to test multi-provider credentials or directory access without inference. See [multi-provider recovery].

| Symptom | What to do |
| --- | --- |
| Node command missing | Install Node.js 24 and reopen the launcher. |
| Model settings are locked | On Windows, click **Models → Unlock model settings** in the browser session that started the gateway. If verification fails, check that both run under the same Windows account and sign-in session. Reload after an upgrade. |
| Gateway setup incomplete | Check `CLAUDE_GATEWAY_TOKEN` and `config/routes.local.json`. Stop the old instance and use `npm run setup:multi` to initialize. A damaged file must be restored from backup. |
| Helper fails | Check the absolute path to `scripts\gateway-token.cmd`, Node.js on `PATH` and the new Windows user environment. Use Desktop's **Test script**. Never paste the helper output into the dashboard. |
| Direct model missing | Check **Providers & costs**, add a supported model and fully quit and reopen Desktop. Clear any fixed model list. A provider may omit a model for your account. |
| Model discovery works but Desktop shows **Gateway returned an error** | Check the details. HTTP 503 with `No API key configured for openrouter` refers to an OpenRouter route. On Desktop 20.10192.1 you can select an added OpenAI or DeepSeek model even with the banner visible. Configure the OpenRouter key and relaunch the gateway or choose a configured default in **Models** and relaunch Desktop. A paid default can incur background charges. |
| Model selection failed | A failed one-token probe can leave the previous billing channel selected. Check the label before sending. Use a new chat to avoid forwarding previous context. |
| A saved GPT-4.1 route fails | Check the [OpenAI replacement table]. Add the replacement, restart Desktop and select it explicitly. Old conversations retain their original route. |
| Selection check | An OpenAI model selection check used its entire output budget. The gateway reports a truncated message without retrying. Check the selected label. A later chat request can incur charges. |
| No dashboard opens | Check the listener above. If running, open the [dashboard] manually. If the WScript shortcut fails, use the CMD launcher. For startup diagnostics, run `npm start` in the project root and keep that terminal open. |
| All ports busy | Check ports 38681–38780 and the Windows TCP excluded ranges. |
| Port mismatch | Stop sending requests. Quit Claude from the tray, then select **Update address**. For unsupported profiles follow [manual setup](setup-claude-desktop.md#move-an-existing-configuration-to-the-current-port). Preserve the existing key. |
| Still on 6868 | Quit Claude, stop the old gateway and run the new launcher. |
| Several valid folders or a missing profile | Use [folder selection](daily-use-and-upgrades.md#choose-the-configuration-folder). Choose the folder containing `_meta.json`. Apply **OpenRouter-Free** in legacy mode or **Claude-Gateway** in multi-provider mode. |
| Folder picker fails or times out | Check Windows PowerShell and Windows Forms availability. The picker closes after two minutes. To use the address without automatic sync, copy it into Claude’s Setup window. |
| EADDRINUSE | Check the PID and command line in Task Manager. Verify whether the listener is this project's `src/free-bridge.mjs`. |
| Connection refused | Start the gateway. Check the address in Claude Desktop and remove any trailing `/v1`. |
| expected a gateway model route referencing an Anthropic model | For **Claude-Gateway**, check the generated list and aliases in [Desktop settings]. For the legacy **OpenRouter-Free** profile, enable **Model discovery** and clear **Model list**. |
| 400 or unknown route | Check the model list. Try a new chat without attachments or tools. Some tool formats are unsupported. |
| 400 with “OpenAI Responses does not support stop sequences” | The gateway rejected a request with custom stop sequences before sending it to OpenAI. If this happens during Claude Auto review, select **Manual** in Code and check [Local approvals]. Other 400 responses can have different causes. |
| 401 or 403 | Check the bearer scheme, key status and local address. The gateway rejects requests with a browser Origin header. |
| 429 · Daily free limit | Wait for the displayed reset or select a paid model manually if you accept the cost. **Blocked locally** means the gateway skipped inference. |
| 429 · Per-minute limit | Slow down and follow the upstream retry interval. |
| 429 · Provider limit | Wait for provider capacity or manually select another model after checking its price. |
| 429 · Cause unknown | Older logs and ambiguous responses may lack a reason. Check the selected provider's usage page. Restarting the gateway cannot reset account limits. |
| 502 or timeout | Check connectivity and certificate trust. The launcher uses `--use-system-ca`. Keep TLS verification enabled. |
| Stale model picker | Keep the gateway running. For **Claude-Gateway**, quit Claude and wait for **Models synced** before reopening. Check for a custom list warning. Legacy **OpenRouter-Free** uses discovery with an empty list. Removed models cannot receive requests. |
| Missing Effort in Code | Select a compatible model such as Sol, click its name again and choose **Effort**. Free with Sonnet 4.5 has no effort levels in Code. In **Models → Edit**, choose **Follow Claude Desktop** to pass that selection through. See [Desktop settings]. |
| Price refresh disabled | Only added OpenRouter models support price refresh. Wait for catalog loading or list updates to finish. Price refresh works with model settings locked. |
| A price lookup fails | Check the full model ID and connection, then retry later. The row retains the previous price and timestamp. Missing prices do not imply free access. |
| Catalog works but chat fails | Discovery alone cannot verify inference access. Compare the requested model, billing channel and status in request history. Try a blank text chat without attachments. |

## Local approvals in Code

**No project question.** Open **Local approvals** in the dashboard and click **View approval settings** if shown. Confirm the global default is on. Under **Project settings**, check the full folder path. A saved or disabled folder skips the question. Use **Approval mode** to change a saved choice or **Enable approvals** to resume a disabled project.

For an unconfigured folder, open a new local Code session in **Manual**, **Accept edits** or **Auto** and send a normal message through this gateway. The question needs the user hooks, a matching session ID, streaming and `AskUserQuestion`. You can choose directly with **Set up a project**. See [Local approvals] for setup and mode differences.

### Why Manual still prompts

A project question chooses rules for the folder. A tool prompt asks about one action. Locate the folder’s **Active** badge, then match the time and tool under **Approval history**. You can check these rows without turning on Debug.

| What you see | What happened and what to check |
| --- | --- |
| **Ask me** with **Category rule** | The gateway requested confirmation. Review the category under **Advanced rules**. A sensitive keyword can trigger this even if it appears in a filter that hides passwords. |
| **Ask me** with **Outside automatic approval scope** | A broad category setting cannot automatically approve this command or path. Inspect the action in Code. |
| **Let Claude decide** with **No matching rule** | The gateway could not classify the action. Claude applies its own permissions. An unfamiliar PowerShell script can take this path. |
| **Let Claude decide** after a local allow | Check the current session’s permission selector. Accept edits and Auto keep Claude’s checks. Use Manual for gateway approvals. |
| **Allow automatically** but Code still prompts | Check that the prompt is for the same action. Claude can enforce a matching ask or deny rule even after a local allow. [[S1]] |
| No matching row | Check the selected project, its active mode, the session folder and any hook notice. Only eligible tool checks appear. History keeps the latest 200 entries across projects. |
| No **Save as rule** button | Only eligible file and task entries support saved decisions. An existing permission prompt must be answered in Code. |

For example, two requests to read Windows event logs can produce different scripts. A filter containing the word `password` can trigger **Ask me**. A different script without that keyword can fall through to **Let Claude decide**. Both can prompt in Manual. Switching to Autonomous does not grant blanket access to PowerShell.

### Repair hooks on Windows

If Code reports “A hook gave no usable answer” or `ENOENT` for `node.exe`, packaged Desktop may be unable to launch Node under `AppData`, even through an installation link. Other hooks can also produce the notice.

1. Keep the gateway in a trusted directory outside `AppData`. When moving an existing installation, follow [upgrade instructions] first.
2. In **Local approvals**, click **Repair global approvals** if offered. Under **Project settings**, use **Reinstall hook** for each independent project marked for repair. Leave your project modes in place.
3. Open a **new** local Code session. Check for a project question in an unconfigured folder or a fresh **Approval history** entry in a configured one.

When needed, the gateway verifies and shares one local Node copy at `logs/approval-node.local.exe`. Keep it during log cleanup. If repair is unavailable, check that Claude’s settings are readable, valid and permit hooks. Respect managed restrictions.

## Reporting a problem

When reporting an issue, include only versions, timestamps, error codes and sanitized steps to reproduce it. Avoid sharing configuration files containing keys or screenshots of conversations.

[Local approvals]: daily-use-and-upgrades.md#local-approvals "Choose a local approval mode"
[upgrade instructions]: daily-use-and-upgrades.md#stop-upgrade-or-roll-back "Move or upgrade the gateway safely"
[multi-provider recovery]: multi-provider.md#recovery "Refresh credentials and restore a working profile"
[Desktop settings]: multi-provider.md#change-effort-in-claude-desktop "Manage the model list and choose reasoning effort"
[OpenAI replacement table]: multi-provider.md#upgrading-saved-openai-models "Choose a replacement for a saved OpenAI model"
[dashboard]: http://127.0.0.1:38681/dashboard "Local request dashboard"
[S1]: https://code.claude.com/docs/en/permissions#precedence-among-rules-hooks-and-mods "Claude Code permission precedence"
