# Use OpenAI, DeepSeek and OpenRouter from Claude Desktop

[Home] · [Windows setup] · [Troubleshooting] · [Security]

Choose a model next to the message box in Claude Desktop. Each request carries its own route. Two chats can use different providers at the same time. The dashboard manages the available models and shows usage. It has no global provider switch.

For the original OpenRouter-only workflow, keep the **OpenRouter-Free** profile and skip initialization. Installing this version alone leaves that workflow in place.

## 1. Configure the gateway

Use a private, writable installation directory on Windows with Node.js 24 on `PATH`. Quit Claude from the tray and stop the previous gateway. Keep the previous installation and profile for recovery.

Open **Edit environment variables for your account** in Windows. Create a user variable for each API you intend to use. Assign a different key to each provider. Reused values block inference to prevent forwarding one credential to several hosts. Open a new terminal after changes. Keep credentials out of commands, shell history, chats, JSON and screenshots.

| Variable | Used for |
| --- | --- |
| `OPENROUTER_API_KEY` | OpenRouter Free, explicitly added OpenRouter models and account checks |
| `OPENAI_API_KEY` | OpenAI model discovery and Responses |
| `DEEPSEEK_API_KEY` | DeepSeek model discovery and Messages |
| `CLAUDE_GATEWAY_TOKEN` | Separate local credential shared by the gateway and the Desktop credential helper |

In the gateway directory, run the following command once.

```powershell
npm run setup:multi
```

On Windows, setup creates a random local token in the current user's environment if none exists. It preserves an existing token. A manually supplied token must contain 32–128 letters, digits, underscores or hyphens. Use an independently generated random value. On other systems, supply the token before setup.

Setup imports `config/models.local.json` into `config/routes.local.json` in order. The original stays intact. Running setup again preserves the new list. **Open a fresh terminal** after setup. If the token or configuration is invalid, inference stays locked. See [Recovery].

Windows user variables can be read by other programs running as you. To limit exposure, supply provider keys only to the gateway process using your own secret manager. Desktop needs only the local token. The gateway reads credentials at startup. [[S1]]

## 2. Add the models

1. Start the gateway with the Windows launcher or `npm start`. Check the displayed address and PID. A second launch may reconnect to an older process.
2. On Windows, select **Models → Unlock model settings**. The gateway checks that the browser runs in the same Windows account and sign-in session. Editing stays enabled in this tab until the management session expires, for up to 30 minutes. Unlock again after a reload or gateway restart. Public price refresh, provider checks, gateway controls and Debug work independently of this model lock. The gateway verifies access when needed.
3. Under **Providers & costs**, use **Check access**. OpenRouter checks the key. OpenAI and DeepSeek check access to the model directory. Success does not guarantee inference permission or available funds. Dashboard polling makes no provider requests.
4. Under **Models → Add model**, choose **Model source** and add a model. For direct providers, the gateway filters the account catalog by model name and excludes known specialized endpoints. Listing does not guarantee compatibility or inference access. Adding a model sends no inference. Direct requests may incur charges.

| Source | Eligible models | Inference |
| --- | --- | --- |
| OpenRouter | `openrouter/free` (initial default) and selected concrete IDs | OpenRouter Messages. [[S2]] |
| OpenAI | Account-listed GPT and o-series text candidates, including `gpt-6.2-sol` | Responses for chat and Chat Completions for one-token checks, both with `store: false`. Luna starts with effort `none`. Sol starts with provider defaults and omits sampling controls. Reasoning tokens can count toward cost and output limits. [[S12]] [[S3]] [[S8]] [[S10]] [[S11]] |
| DeepSeek | Account-listed DeepSeek text candidates, including `deepseek-flash` | DeepSeek's Anthropic-compatible Messages endpoint, with thinking disabled initially. [[S4]] |

### Upgrading saved OpenAI models

OpenAI recommends the following replacements for direct API calls. [[S9]]

| Saved model | OpenAI shutdown date | Add in the dashboard |
| --- | --- | --- |
| `gpt-4.1` or `gpt-4.1-mini` | January 14, 2027 | `gpt-6-luna` |
| `gpt-4.1-nano` | October 23, 2026 | `gpt-5.6-luna` |

Add the replacement under **Model source → OpenAI**, fully quit and reopen Desktop, then select it in a new chat. This keeps previous conversations on their original models. A saved route may fail after shutdown. The gateway never redirects it to a paid successor. Once you remove an old GPT-4.1 entry, the current catalog cannot add it back. OpenRouter entries have their own catalog and billing.

### Optional provider test

Run `npm run check:providers` to check the presence of keys offline. The result `ready` means a key is present. Only run `npm run check:providers -- --live` if you accept API charges. Each invocation sends one short text request to **each configured provider** with a 16-token output cap. The test uses `openrouter/free`, `gpt-6-luna` and `deepseek-flash` even if you have not added them to the Desktop menu. It skips missing keys, makes no retries, and prints only the provider, target and result. It uses an isolated loopback gateway without billing lookups or persistent history. Repeating the command can incur additional charges.

## 3. Connect Claude Desktop

1. Download **Gateway → Connection settings → Download setup template**. The generated `Claude-Gateway.json` contains the current loopback address and an absolute helper path. Keep the installation in place. The bundled `OpenRouter-Free.json` is for the old workflow.
2. Follow [Windows setup] to open **Configure Third-Party Inference**. Import the new file as **Claude-Gateway**. Keep the old profile. Check **Gateway**, **Helper script**, **bearer**, and the full local path to `scripts\gateway-token.cmd`. Use a trusted directory and verify the script before allowing it to run. The helper reads only `CLAUDE_GATEWAY_TOKEN` and prints it to Desktop. Never run the helper to inspect its output. [[S5]]
3. Keep the imported **Model list** and **Always start with the default model**. The first entry is the default. Each alias has a display label and a `behavesAs` profile for Desktop's controls. This explicit list takes precedence over discovery. **Test connection** can send a real inference request. Apply the changes and restart Claude Desktop. [[S6]] [[S7]]
4. Check for your chosen default in a new chat. The initial default is **OpenRouter Free (non-Claude)**. Look for the models you added, such as **OpenAI · gpt-6-luna**, **OpenAI · gpt-5.6-luna** and **DeepSeek · deepseek-flash**. The provider prefix identifies the billing channel. If Desktop omits labels or shows indistinguishable names, stop before sending paid requests.

If the helper cannot run, Desktop also accepts a static local gateway token. This stores another copy in Desktop. Use only the local token for that profile. Keep provider credentials in the gateway environment.

## Daily use

**Usage today (UTC)** combines retained requests across providers. Use **Providers & costs** for individual totals or filter **Request history** by provider. With only direct providers configured, the dashboard hides the OpenRouter quota card.

- **Use local Code approvals.** Open [Local approvals] in the dashboard. **Manual** lets the gateway approve eligible tool calls for the selected project. Checks run locally without an extra approval model. The selected provider can still receive your task and tool results. Switching providers keeps the project’s approval mode.
- **Switch in Desktop.** Select a listed model in a chat. Changing the selection needs no gateway restart. Start a fresh conversation to keep earlier messages and tool results with their original provider. Desktop can send a one-token check when switching, and a rejected check can leave the old model selected. Check the label before sending. One turn can also generate separate background requests on the selected or default route.
- **Read a Luna or Sol selection check.** The dashboard label **Selection check** means OpenAI reported that the check exhausted its output budget. For this exact error, the gateway returns an empty message with `stop_reason: max_tokens`. It keeps the cap, makes no retry and leaves unreported usage and cost unknown. This allows Desktop to switch models. The **Selection checks** filter isolates these checks. They count toward total requests and stay out of successful replies and average latency. Other errors still reach Desktop as errors.
- **Change the list.** After changing the list, default, order or Desktop profiles in the dashboard, leave the gateway running, fully quit Claude from the tray and reopen it. Removal blocks the next request to that route. Re-adding the same provider, model and profile restores the same ID. Removing an entry clears its previous profile history.
- **Select a default.** The **Set default** action moves a configured model to the first position. Background checks may use that model. Use the arrows to the left of a model to change its position below the default. The gateway never switches providers on failure. [[S7]]
- **Edit the Claude Desktop profile.** Select the name on the model row. Each full ID combines a distinct route prefix and a versioned Claude model suffix. Profiles can be shared. The suffix can affect Desktop controls and context length. It cannot add provider capabilities. Previous IDs keep working for that route until you remove it. [[S7]]
- **Using only direct providers.** Without an OpenRouter key, model discovery still works. If Free is still first, the default inference check returns HTTP 503 with `No API key configured for openrouter`. Desktop may keep showing **Gateway returned an error**. If the error details match, select an available OpenAI or DeepSeek model next to the message box in each new chat. Alternatively, select a configured default in the dashboard and relaunch Desktop if you accept possible background charges.
- **Usage.** Filter by provider and compare the requested and reported models. Provider totals cover retained requests for the current UTC day. A dash means the cost is unknown. Reported totals exclude unknown amounts. Consult the provider's billing records for actual charges. Free quota and price refreshes apply only to OpenRouter.
- **Compatibility.** Treat direct routes as experimental. Desktop documents gateway support for Claude models. A route suffix identifies the local protocol convention and makes no promise of Claude features. Basic text, streaming and ordinary client function tools are the intended scope. Desktop 20.10192 sends a default thinking budget one token below the output cap even in ordinary streamed chats. Both adapters omit that budget and withhold deferred tools. OpenAI models may still reason internally. Custom thinking budgets, images, documents, server tools and deferred tool references are rejected locally. DeepSeek accepts prior assistant thinking blocks when its thinking mode is enabled. Full agent and MCP workflows remain unverified on direct routes. [[S6]]

**Native Auto mode.** Anthropic announced that starting February 16, 2027, Auto mode requires server-side safety checks. Its gateway guidance requires a Claude model and unchanged requests and responses. The direct OpenAI and DeepSeek adapters translate requests to other models, so these routes do not meet that requirement. Use **Manual** and [Local approvals] for project rules. [[S22]]

### Reasoning and context

**Models → Edit** lets you change a Desktop profile and reasoning effort independently. The suggestions below are compatibility choices based on workload and context length. The provider still runs the named upstream model. Tokenizers differ, and the gateway limits each message request to 16 MiB. A profile cannot guarantee that the provider will accept a long conversation. [[S7]] [[S13]]

| Gateway model | Suggested profile | Initial reasoning | What the gateway can send |
| --- | --- | --- | --- |
| OpenRouter Free | Sonnet 4.5, 200K | Provider default | A requested level or Off. The router selects among available free models and actual support varies. [[S14]] [[S15]] |
| GPT-5.6 Luna | Haiku 5.5, 1M | Off | Low through Max, or Off. The upstream window is 1.05M tokens. [[S11]] |
| DeepSeek Flash | Haiku 5.5, 1M | Off | Low, High or Max, or Off. Desktop Medium and Extra map to High. The upstream window is 1M tokens. Forced client tools are unavailable while thinking is enabled. [[S4]] [[S16]] [[S17]] |
| GPT-6.2 Sol | Sonnet 5.6, 1M | Provider default | Low, Medium, High, Extra or Max. Reasoning cannot be turned off. The 1.05M window allows at most 922K input tokens. [[S12]] [[S18]] |

### Change effort in Claude Desktop

1. In **Models → Edit**, choose a compatible Desktop profile and **Follow Claude Desktop**. Save. A fixed level or **Off** overrides any level shown in Desktop for that route.
2. On Windows, gateway startup and saved menu edits sync the active **Claude-Gateway** profile. If the dashboard asks you to quit Claude, use **File → Quit**, keep the gateway running and wait for **Models synced** before reopening Claude. Changing only the gateway's effort setting applies immediately.
3. In **Code**, select a compatible model such as **OpenAI · gpt-6.2-sol** beside the prompt. Click its name again and choose **Effort**. On our test installation Sol offered Low, Medium, High, Extra and Max. The separate **Ultracode** checkbox controls a workflow. Free with Sonnet 4.5 had no Effort menu in Code and offered an **Extended** switch on the Claude tab. Desktop support depends on the client version. [[S7]]

While a conversation is open, Code can append a system instruction or an effort change. The OpenAI adapter preserves the position of text instructions and uses the last effort marker when following Desktop. A turn-scoped instruction expires on the next user message. Inline tool changes are unsupported. [[S19]] [[S20]] [[S21]]

The gateway generates `inferenceModels` in menu order with each route's exact `name`, `labelOverride` and `behavesAs`. These are compatibility settings for non-Claude providers. They do not change the upstream model. To keep an existing hand-written list, leave it in place. To switch to automatic sync, back it up, clear **Model list** in Claude's settings, quit Claude and select **Gateway → Connection settings → Scan again → Sync to Desktop**. A manually selected folder must still point to the active profile. [[S6]] [[S7]]

**Follow Claude Desktop** reads the request's `output_config.effort`. A missing level uses the initial setting. A disabled thinking switch selects Off where available. One-token selection checks keep the initial behavior. OpenAI Responses uses `reasoning.effort`, while DeepSeek and OpenRouter use Messages fields. To verify a request, start Debug and inspect **Gateway and provider** in JSON view. Stop capture when finished.

**Cost note.** Desktop can send separate helper requests to a Haiku alias, including when another model is selected. A free default keeps new chats on Free, but it cannot prevent independent requests from Desktop to paid aliases. **Off** disables reasoning where supported. Normal input and output can still be billed.

## Desktop verification

A Windows test ran the bundled Code engine inside the Claude Desktop application package with simulated model replies. The first Manual session offered four choices. After **Follow global** was selected, a second session in the same folder reused that choice. A project file read received a local allow. An unrecognized PowerShell command still triggered a permission prompt.

On Windows with Claude Desktop 20.10192.1 and an isolated loopback gateway, adding `behavesAs` to the existing prefixed aliases exposed Effort on Sonnet 5.6 and Haiku 5.5. Two turns in the same Sonnet 5.6 session sent `xhigh` and then `low` with adaptive thinking. This test used simulated replies and no provider keys.

In a Windows Desktop test with simulated upstreams, switching between the two Luna models in the same chat worked in both directions. Each simulated one-token limit produced a truncated message. The next chat request reached the selected model. A separate live GPT-6 Luna test streamed a function call and returned text after receiving the tool result. GPT-5.6 Luna was checked live only at the one-token limit. Its full replies were simulated.

With Claude Desktop 20.10192.1 on Windows, a local mock gateway returned four distinct Chat labels. The default was Free. The same GPT model appeared separately for OpenAI and OpenRouter. Two simultaneous chats reached different direct adapters. Reopening a chat preserved its route, changing the selected model changed the next request, and a new chat returned to Free. Desktop's helper and connection tests both completed using an isolated test token. A rejected selection check left the original route selected.

With the OpenRouter key absent, Desktop showed the gateway error even after both direct models answered in the same chat. A new chat still selected Free. These checks used simulated upstream replies. They verify the Desktop workflow and local adapters. Live permissions, quotas and model availability depend on your accounts. Check the selected label again after a Desktop update.

## Recovery

- **Changed a key.** Stop the old gateway and launch from a fresh session. Dashboard restart inherits the previous environment. If the local token changed, also fully quit and reopen Desktop with the updated environment and unlock again. The old token must fail. Restarting Windows or signing out and back in refreshes processes still using stale variables.
- **Cannot unlock.** Open the current dashboard from the same Windows account and session as the gateway. Check that Windows PowerShell can read local connection and process ownership information. A failed check keeps model settings locked and prevents the requested protected operation. If the gateway reports an invalid configuration, stop the foreground process with Ctrl+C or verify the PID and script path in Task Manager before ending the background process. Restore a valid route file or environment before restarting.
- **Move or upgrade.** If local approvals are enabled, follow the [hook migration steps] before stopping the old gateway. Transfer the private `config/routes.local.json` to the new installation. Update the absolute helper path in Desktop and check the new port. With Desktop closed, check the address and the managed model list before restarting Desktop.
- **Roll back.** Stop the multi-provider process. Start the prior installation and reapply **OpenRouter-Free** with its original credential and address. To use this version in legacy mode, first back up and move `config/routes.local.json` outside the installation and remove `CLAUDE_GATEWAY_TOKEN` from the gateway's launch environment. Preserve the old `config/models.local.json`. A token without an initialized list, or an initialized list without its token, keeps inference locked.

[Home]: ../README.md "Claude Desktop gateway"
[Windows setup]: setup-claude-desktop.md#first-time-setup "Open the Claude Desktop setup window"
[Troubleshooting]: troubleshooting.md "Troubleshoot the gateway"
[Security]: ../SECURITY.md "Protect credentials and local settings"
[Local approvals]: daily-use-and-upgrades.md#local-approvals "Set project rules for local Code sessions"
[hook migration steps]: daily-use-and-upgrades.md#stop-upgrade-or-roll-back "Move the gateway and reinstall local hooks"
[Recovery]: #recovery "Refresh credentials or restore the old configuration"
[S1]: https://learn.microsoft.com/en-us/windows/win32/procthread/environment-variables "Windows environment variables"
[S2]: https://openrouter.ai/docs/api/api-reference/anthropic-messages/create-messages "OpenRouter Messages"
[S3]: https://developers.openai.com/api/docs/guides/migrate-to-responses "OpenAI Responses migration guide"
[S4]: https://api-docs.deepseek.com/guides/anthropic_api/ "DeepSeek Anthropic API compatibility"
[S5]: https://claude.com/docs/third-party/claude-desktop/credential-helper "Claude Desktop credential helper"
[S6]: https://claude.com/docs/third-party/claude-desktop/gateway "Claude Desktop gateway requirements"
[S7]: https://claude.com/docs/third-party/claude-desktop/models "Claude Desktop model discovery and selection"
[S8]: https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create "OpenAI Chat Completions"
[S9]: https://developers.openai.com/api/docs/deprecations "OpenAI API deprecations and recommended replacements"
[S10]: https://developers.openai.com/api/docs/models/gpt-6-luna "GPT-6 Luna"
[S11]: https://developers.openai.com/api/docs/models/gpt-5.6-luna "GPT-5.6 Luna"
[S12]: https://developers.openai.com/api/docs/models/gpt-6.2-sol "GPT-6.2 Sol"
[S13]: https://code.claude.com/docs/en/model-config#extended-context "Models with native 1M context"
[S14]: https://openrouter.ai/docs/guides/routing/routers/free-router "OpenRouter free models router"
[S15]: https://openrouter.ai/docs/guides/best-practices/reasoning-tokens "OpenRouter reasoning tokens"
[S16]: https://api-docs.deepseek.com/guides/thinking_mode/ "DeepSeek thinking mode and effort mapping"
[S17]: https://api-docs.deepseek.com/quick_start/pricing/ "DeepSeek models and limits"
[S18]: https://developers.openai.com/api/docs/guides/deployment-checklist "OpenAI deployment checklist"
[S19]: https://platform.claude.com/docs/en/build-with-claude/mid-conversation-system-messages "Mid-conversation system messages and tool changes"
[S20]: https://platform.claude.com/docs/en/build-with-claude/effort-per-message "Per-message effort"
[S21]: https://developers.openai.com/api/reference/resources/responses/methods/create "OpenAI Responses API input messages"
[S22]: https://claude.com/changelog/auto-mode-changes-february-16 "Auto mode changes on February 16, 2027"
