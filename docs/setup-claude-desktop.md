# Set up Claude Desktop on Windows

[Home](../README.md) · [Daily use and upgrades](daily-use-and-upgrades.md) · [Troubleshooting](troubleshooting.md)

Before installation, check the [Windows and Node.js requirements](daily-use-and-upgrades.md#platform-requirements). This page describes the original **OpenRouter-Free** static key workflow. For **Claude-Gateway**, OpenAI, DeepSeek or provider keys in environment variables, use the [multi-provider guide]. The two profiles use different credentials.

Complete setup once. If you already use an older gateway, start with the port change below. Otherwise, skip to [first-time setup](#first-time-setup).

## Move an existing configuration to the current port

1. Quit Claude Desktop, stop the old gateway and start the new one. Check [port synchronization](daily-use-and-upgrades.md#sync-the-claude-desktop-address). If the address matches, reopen Claude and proceed to verification. For manual setup, use the address shown in **Gateway**. Links here assume port 38681.
2. Open **Gateway → Setup** in the lower left of Claude Desktop. Select **OpenRouter-Free** in the upper right and open **Connection**.
3. Change **Gateway base URL** to the displayed address (default `http://127.0.0.1:38681`). Keep your saved key. If you have a fixed model list, enable discovery as described [below](#switch-models-in-a-chat).
4. Select **Test connection**. A green **Inference** result means a real inference request completed. If the credentials have expired, reenter your OpenRouter key locally.
5. Wait for active tasks to finish. Select **Apply Changes → Save & Restart**. [Verify the setup](#verify-the-setup) before stopping the old instance.

## First-time setup

Install Node.js 24 and extract the project with its directory structure intact. Double-click `Start-Claude-Gateway(OpenRouter-Free).cmd`. The [dashboard] opens automatically when the background gateway is ready.

Create a dedicated key in [OpenRouter API Keys]. Store it securely outside the project and keep it out of chats. System instructions, conversations, attachments and tool results can reach OpenRouter and upstream providers. Use a blank chat without attachments for the first test.

1. From the main window or sign-in screen, select **☰ → Help → Troubleshooting → Enable Developer Mode**. Skip this step if **Developer** is visible.
2. Restart Claude Desktop and select **Developer → Configure Third-Party Inference…**. [[S1]]
3. Open the configuration dropdown in the upper right. Choose **Import configuration…** and select the file from **Connection settings → Download setup template** in the dashboard. The [bundled template](../config/OpenRouter-Free.json) assumes port 38681. Keep the existing **Default** configuration. Confirm the new name is **OpenRouter-Free**.
4. Check the **Connection** settings below. Enter your key only in **Gateway API key** and keep it masked.
5. Select **Test connection**. Once it succeeds, select **Apply Changes → Save & Restart**. [[S2]]

| Setting | Value |
| --- | --- |
| Inference provider | Gateway |
| Credential kind | Static API key |
| Gateway base URL | Address in **Gateway** (default `http://127.0.0.1:38681`) without a trailing `/v1` |
| Gateway auth scheme | bearer |
| Model discovery | On |
| Model list | Leave empty |
| Always start with the default model | On |

The gateway returns local aliases for compatibility. For `openrouter/free`, OpenRouter selects a model for each request. Claude-specific features may be unavailable. [[S3]]

## Switch models in a chat

1. The template enables discovery. For an existing setup, open **Gateway → Setup → Connection → Models**. Turn on **Model discovery**, clear **Model list** and enable **Always start with the default model**. Check **Test model discovery**, then select **Apply Changes → Save & Restart**. Keep your saved key. [[S4]] [[S2]]
2. Use the add model control on the [dashboard]. Search or browse, check the price and add a model. Initially only the free route is available. Adding a model sends no inference request. Removing it immediately blocks new requests to its alias.
3. After changing the list, order, default or Desktop profiles, leave the gateway running. Finish active tasks, right-click Claude in the Windows system tray, choose **Quit** and reopen Claude Desktop. Your configuration and key stay in place. Price updates require no restart.
4. New chats start on **OpenRouter Free (non-Claude)** unless you have selected another default in the dashboard. Select **OpenRouter · provider/model** beside the message box to switch the current chat. A single chat can trigger multiple billable requests. Selecting **New** on an already blank page may retain a manual selection. Check the name and reselect the free route if needed.

The gateway lists your selected default first. Use **Set default** to change it. A paid default can incur charges at startup. The template omits `inferenceModels` and sets `alwaysStartWithDefaultModel` to `true`. The gateway routes by alias and cannot distinguish a manual selection from an automatic client request using the same alias. Startup checks on Free may consume free quota. [[S4]] [[S2]]

## Verify the setup

1. Look for **Gateway** in the lower left and **OpenRouter Free (non-Claude)** in a new chat.
2. Send “What is 37 plus 48? Reply with just the number. Use no tools.” Expect `85`.
3. Match the time in the [OpenRouter logs] and check **Model** and **Cost**. The local catalog confirms only that the gateway is running. Connection tests and chats can both consume quota.
4. To restore a working configuration, select it in the **Setup** dropdown and apply it. Keep older configurations for recovery. To change sign-in modes, see [Switch between Claude and OpenRouter](switch-between-claude-and-openrouter.md).

## Optional permissions for Code

After verifying the connection, open [Local approvals] in the dashboard if you want the gateway to check tool calls. Choose **Manual** in a new local Code session for automatic approvals of eligible actions. On the first message in an unconfigured folder, global approvals can offer a choice to follow the default or use a fixed mode. You can use regular chats without setting this up.

[Local approvals]: daily-use-and-upgrades.md#local-approvals "Set project rules for local Code sessions"
[multi-provider guide]: multi-provider.md "Set up multiple providers"
[local catalog]: http://127.0.0.1:38681/v1/models "Local model catalog"
[OpenRouter API Keys]: https://openrouter.ai/settings/keys "OpenRouter API Keys"
[OpenRouter logs]: https://openrouter.ai/logs "OpenRouter Logs"
[dashboard]: http://127.0.0.1:38681/dashboard "Local request dashboard"
[S1]: https://claude.com/docs/third-party/claude-desktop/in-app-configuration "Claude Desktop In-app configuration"
[S2]: https://claude.com/docs/third-party/claude-desktop/gateway "Claude Desktop gateway setup"
[S3]: https://openrouter.ai/docs/cookbook/get-started/free-models-router-playground "OpenRouter Free Models Router"
[S4]: https://claude.com/docs/third-party/claude-desktop/models "Claude Desktop models and effort levels"
