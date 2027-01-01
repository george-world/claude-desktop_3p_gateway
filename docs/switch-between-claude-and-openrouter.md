# Switch between a Claude subscription and OpenRouter

[Home](../README.md) · [First-time setup](setup-claude-desktop.md#first-time-setup) · [Troubleshooting](troubleshooting.md)

These instructions assume Claude Desktop on Windows and a saved `OpenRouter-Free` configuration. Finish active tasks and save drafts before switching. Claude Desktop may restart. Starting or stopping the gateway alone leaves the selected mode unchanged.

| Mode | How to switch | What to check |
| --- | --- | --- |
| Claude subscription | Select **Gateway → Log out** and sign in with your subscription account | The account menu shows your plan and new chats offer Claude models |
| OpenRouter free route | Start the gateway and select your saved configuration in **Developer → Configure Third-Party Inference…** | The lower left shows **Gateway** and new chats show **OpenRouter Free (non-Claude)** |

## Return to your Claude subscription

1. Select **Gateway → Log out** in the lower left. **Setup** edits third-party configurations. Leave your configuration and key in place.
2. Choose **Claude.ai** or the standard account sign-in option. Sign in with the account that holds your subscription. Allow the browser to reopen Claude Desktop if prompted. [[S1]]
3. Verify the account, workspace and plan. Select **New** and check the model picker. If **Gateway** still appears, see [Troubleshooting](#troubleshooting).
4. For an extra check, leave the gateway running and note the latest request time on the [dashboard]. Send a short message in a new chat. When the reply finishes, refresh the dashboard. If the gateway was otherwise idle, there should be no matching entry. Use the account and model as your primary checks.
5. If you use [Local approvals], review them before stopping the gateway. Local Code hooks and the shared Manual default can remain in Claude user settings across sign-in changes. Keep the gateway running for checks or turn off global approvals and disable independent project hooks. Use **Clear default** separately if you also want to remove the shared Manual setting.
6. When you are done with the gateway, wait for pending requests to finish and select **Stop gateway** on the dashboard. Switching does not reset your subscription quota early.

## Switch to OpenRouter

1. Double-click the **Start-Claude-Gateway(OpenRouter-Free)** desktop shortcut or the [launcher](../Start-Claude-Gateway(OpenRouter-Free).cmd). When the dashboard opens, check that the [local catalog] includes `OpenRouter Free (non-Claude)`.
2. Open **☰ → Developer → Configure Third-Party Inference…**. If the menu is unavailable, choose **Log out** in the account menu and stay on the sign-in screen. If **Developer** is missing, choose **☰ → Help → Troubleshooting → Enable Developer Mode** and restart when prompted. [[S2]]
3. Select **OpenRouter-Free** in the upper-right dropdown. In **Connection**, confirm **Gateway** and the address shown on the dashboard (default `http://127.0.0.1:38681`) without a trailing `/v1`. Keep the saved key. Only [import the template](setup-claude-desktop.md#first-time-setup) if the configuration is missing.
4. Select **Apply Changes**, then **Save & Restart** or **Relaunch now**, depending on your version. For diagnostics, **Test connection** sends a real request that may use free quota. [[S2]]
5. After restarting, verify **Gateway** and **OpenRouter Free (non-Claude)**. In a blank chat, send “Reply only with the number 85. Use no tools.” Match the time on the [dashboard] and check status, actual model and tokens. Connection tests and chat requests appear separately.

## Troubleshooting

- **Continuing a task across modes** — Third-party chats are stored locally. Before switching, summarize the goal, progress and next steps. Remove sensitive details before pasting into a new chat. Avoid relying on automatic synchronization. Third-party requests can send prompts, files and tool results to OpenRouter and its providers. [[S1]]
- **Claude returns to Gateway after logout** — Look for standard Claude sign-in. If organization policies restrict the device or settings are read-only, keep the local configuration and ask your administrator about deployment settings. [[S1]]
- **Connection failure or missing key** — Check the dashboard and port, then review **Gateway → Setup**. Enter keys only in a trusted configuration window. Avoid exporting or committing configurations containing keys. [[S2]]
- **Unclear quota usage** — The dashboard covers only requests through this gateway. Compare timestamps, models and costs in the [OpenRouter logs]. Check subscription usage in your Claude account.

[Local approvals]: daily-use-and-upgrades.md#local-approvals "Manage shared and independent Code hooks"
[dashboard]: http://127.0.0.1:38681/dashboard "Local request dashboard"
[local catalog]: http://127.0.0.1:38681/v1/models "Local model catalog"
[OpenRouter logs]: https://openrouter.ai/logs "OpenRouter Logs"
[S1]: https://claude.com/docs/third-party/claude-desktop/overview "Claude Desktop on 3P overview"
[S2]: https://claude.com/docs/third-party/claude-desktop/in-app-configuration "Claude Desktop in-app configuration"
