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
2. In a second fresh terminal in the same installation, run `npm run pair`. Enter the single-use code in **Pair dashboard**. Keep the code private. It lasts one to two minutes. The tab can manage this instance for 30 minutes. A reload or gateway restart requires a new code.
3. Under **API providers**, use **Check access**. OpenRouter checks the key. OpenAI and DeepSeek check access to the model directory. Success does not guarantee inference permission or available funds. Dashboard polling makes no provider requests.
4. Under **Claude Desktop models → Add model**, choose **Model source** and add a model. For direct providers, the list contains supported IDs returned by the account. Adding a model sends no inference. Direct requests may incur charges.

| Source | Eligible models | Inference |
| --- | --- | --- |
| OpenRouter | `openrouter/free` first, followed by selected concrete IDs | OpenRouter Messages. [[S2]] |
| OpenAI | `gpt-6-luna`, `gpt-5.6-luna` | OpenAI Responses with the supplied history, `store: false` and `reasoning.effort: none`. One-token text checks use Chat Completions with the same cap, `store: false` and `reasoning_effort: none`. [[S3]] [[S8]] [[S10]] [[S11]] |
| DeepSeek | `deepseek-flash`, `deepseek-v4-pro`, `deepseek-v4-flash` when listed | DeepSeek's Anthropic-compatible Messages endpoint, with thinking disabled. [[S4]] |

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

1. Download **Gateway process → Connection settings → Download setup template**. The generated `Claude-Gateway.json` contains the current loopback address and an absolute helper path. Keep the installation in place. The bundled `OpenRouter-Free.json` is for the old workflow.
2. Follow [Windows setup] to open **Configure Third-Party Inference**. Import the new file as **Claude-Gateway**. Keep the old profile. Check **Gateway**, **Helper script**, **bearer**, and the full local path to `scripts\gateway-token.cmd`. Use a trusted directory and verify the script before allowing it to run. The helper reads only `CLAUDE_GATEWAY_TOKEN` and prints it to Desktop. Never run the helper to inspect its output. [[S5]]
3. Leave **Model discovery** on, **Model list** empty and **Always start with the default model** on. **Test model discovery** lists local route IDs. **Test connection** can send a real inference request to the first entry. Apply the changes and restart Claude Desktop. [[S6]] [[S7]]
4. Check for **OpenRouter Free (non-Claude)** in a new chat. Look for the models you added, such as **OpenAI · gpt-6-luna**, **OpenAI · gpt-5.6-luna** and **DeepSeek · deepseek-flash**. The provider prefix identifies the billing channel. If Desktop omits labels or shows indistinguishable names, stop before sending paid requests.

If the helper cannot run, Desktop also accepts a static local gateway token. This stores another copy in Desktop. Use only the local token for that profile. Keep provider credentials in the gateway environment.

## Daily use

- **Switch in Desktop.** Select a listed model in a chat. Changing the selection needs no gateway restart. Start a fresh conversation to keep earlier messages and tool results with their original provider. Desktop can send a one-token check when switching, and a rejected check can leave the old model selected. Check the label before sending. One turn can also generate separate background requests on the selected or default route.
- **Read a Luna selection check.** The dashboard label **1-token limit · 400 → 200** means OpenAI reported that the check exhausted its output budget. For this exact error, the gateway returns an empty message with `stop_reason: max_tokens`. It keeps the cap, makes no retry and leaves unreported usage and cost unknown. This allows Desktop to switch models. The **1-token limit** filter isolates these checks. They count toward total requests and stay out of successful replies and average latency. Other errors still reach Desktop as errors.
- **Change the list.** After adding or removing entries in the dashboard, leave the gateway running, fully quit Claude from the tray and reopen it. Removal blocks the next request to that route. If the provider and model remain in the catalog, re-adding them restores the same ID. Older OpenRouter chats keep their original bindings.
- **Using only direct providers.** Without an OpenRouter key, model discovery still works. The default inference check returns HTTP 503 with `No API key configured for openrouter`. Desktop may keep showing **Gateway returned an error**. If the error details match, select an available OpenAI or DeepSeek model next to the message box in each new chat. The gateway keeps Free first and never retries on a paid route.
- **Usage.** Filter by provider and compare the requested and reported models. Provider totals cover retained requests for the current UTC day. A dash means the cost is unknown. Reported totals exclude unknown amounts. Consult the provider's billing records for actual charges. Free quota and price refreshes apply only to OpenRouter.
- **Compatibility.** Treat direct routes as experimental. Desktop documents gateway support for Claude models. A route suffix identifies the local protocol convention and makes no promise of Claude features. Basic text, streaming and ordinary client function tools are the intended scope. Desktop 20.10192 sends a default thinking budget one token below the output cap even in ordinary streamed chats. Both direct adapters use standard generation for that default and withhold deferred tools. Explicit custom thinking budgets, thinking history, images, documents, server tools and deferred tool references are rejected locally. Code, Cowork, automatic review and full MCP workflows remain unverified. [[S6]]

## Desktop verification

In a Windows Desktop test with simulated upstreams, switching between the two Luna models in the same chat worked in both directions. Each simulated one-token limit produced a truncated message. The next chat request reached the selected model. A separate live GPT-6 Luna test streamed a function call and returned text after receiving the tool result. GPT-5.6 Luna was checked live only at the one-token limit. Its full replies were simulated.

With Claude Desktop 20.10192.1 on Windows, a local mock gateway returned four distinct Chat labels. The default was Free. The same GPT model appeared separately for OpenAI and OpenRouter. Two simultaneous chats reached different direct adapters. Reopening a chat preserved its route, changing the selected model changed the next request, and a new chat returned to Free. Desktop's helper and connection tests both completed using an isolated test token. A rejected selection check left the original route selected.

With the OpenRouter key absent, Desktop showed the gateway error even after both direct models answered in the same chat. A new chat still selected Free. These checks used simulated upstream replies. They verify the Desktop workflow and local adapters. Live permissions, quotas and model availability depend on your accounts. Check the selected label again after a Desktop update.

## Recovery

- **Changed a key.** Stop the old gateway and launch from a fresh session. Dashboard restart inherits the previous environment. If the local token changed, also fully quit and reopen Desktop with the updated environment and pair again. The old token must fail. Restarting Windows or signing out and back in refreshes processes still using stale variables.
- **Cannot pair.** Check the installation folder and saved port. After five failed attempts, wait a minute and generate a new code. If the gateway reports an invalid configuration, stop the foreground process with Ctrl+C or verify the PID and script path in Task Manager before ending the background process. Restore a valid route file or environment before restarting.
- **Move or upgrade.** Stop the gateway first. Transfer the private `config/routes.local.json` to the new installation. Update the absolute helper path in Desktop and check the new port. Automatic port sync changes only the address of the matching applied profile while Desktop is closed.
- **Roll back.** Stop the multi-provider process. Start the prior installation and reapply **OpenRouter-Free** with its original credential and address. To use this version in legacy mode, first back up and move `config/routes.local.json` outside the installation and remove `CLAUDE_GATEWAY_TOKEN` from the gateway's launch environment. Preserve the old `config/models.local.json`. A token without an initialized list, or an initialized list without its token, keeps inference locked.

[Home]: ../README.md "Claude Desktop gateway"
[Windows setup]: setup-claude-desktop.md#first-time-setup "Open the Claude Desktop setup window"
[Troubleshooting]: troubleshooting.md "Troubleshoot the gateway"
[Security]: ../SECURITY.md "Protect credentials and local settings"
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
