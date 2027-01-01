# Changelog

## Unreleased

- Added [local approvals] for trusted Code projects. Choose **Cautious**, **Development** (default) or **Autonomous**. Enable one folder independently or let new folders choose **Follow global** or a fixed mode on their first message.
- Added a per-project approval history, local daily counts and a **Trust manager** for saved file and task decisions. Permissions can last for one match, one session, 24 hours or until revoked.
- Added **New Code sessions → Set to Manual** and **Clear default** for the shared Desktop and CLI permission setting. Only Manual accepts automatic gateway approvals. Accept edits and Auto can still show the project question and honor local requests to ask or block.
- Fixed the project question when Desktop appends reasoning settings. Added [Windows hook repair] when packaged Desktop cannot start Node through a launcher link or under `AppData`.

## 0.2.1

- Replaced the GPT-4.1 family in the direct OpenAI picker with GPT-6 Luna and GPT-5.6 Luna where available on the account. Existing conversations keep their saved model IDs. See [upgrading saved OpenAI models].
- Set reasoning effort to `none` for Luna text and client tools. The optional live OpenAI check now targets GPT-6 Luna.
- Fixed model switches when Luna exhausts Desktop's one-token check. The gateway returns an empty truncated message without retrying. The dashboard shows both HTTP statuses and leaves unreported usage unknown.

## 0.2.0 (preview)

- Fixed Windows startup from paths containing spaces when Windows Script Host cannot start. The CMD launcher runs Node.js directly.
- Added optional OpenAI and DeepSeek routes alongside OpenRouter. Select models per conversation in Claude Desktop. The free route stays first and failed requests never switch providers.
- Added [multi-provider setup], a Windows credential helper, one-time dashboard pairing and stable model IDs. Existing OpenRouter-only profiles and chat aliases remain usable.
- Added direct model discovery, credential checks, a provider filter and summaries of reported and unknown costs to the English and Simplified Chinese dashboard.
- Added streaming text and client-tool translation, isolated credentials, provider-specific error handling and a separate diagnostic command with an explicit live option.

## 0.1.0 (unreleased)

- Added a daily free quota warning, local reset time, countdown and HTTP 429 categories in both dashboard languages. Exhausted keys skip repeat free inference requests. Paid routes bypass the check.

- Split the dashboard into HTML, CSS, JavaScript and two translation files. The dashboard follows the browser language by default and remembers manual English or Simplified Chinese selections.
- Windows can detect multiple Claude configuration locations. Choose a folder in the dashboard if several profiles match or the library lives elsewhere.
- The gateway remembers the last working port and falls back within 38681–38780. The dashboard displays the actual URL, provides a keyless download and can sync the active local Windows profile while Claude is closed.
- The Windows launcher starts the gateway in the background and opens the dashboard in the default browser. The dashboard shows the gateway PID and uptime and can stop or restart an idle gateway.
- Added model discovery for Claude Desktop. New chats default to the free route. Users can switch to manually added models beside the message box. Failed free requests never fall back to paid models.
- Added dashboard controls for managing models and a reminder to restart the client. The full catalog loads on demand when adding models. Price refreshes query each added model separately and show its last update time.
- Added the upstream route and reported cost to request history. A dash indicates missing cost data.
- Documented how to switch between a Claude subscription and OpenRouter and verify where requests went.
- Restored standard GitHub filenames and translated the guides, changelog and issue templates into English.
- Added local monitoring, free quota snapshots, token counts and timing. Request history rotates between two 256 KiB files.
- Added duplicate instance detection and explicit port conflict errors.
- Logged models and request outcomes to the console and local JSONL files for regular and streaming responses, with generation metadata lookups.
- Added a local model catalog, a message proxy and streaming support with OpenRouter's free route as the default.
- Included a keyless Claude Desktop configuration template and a Windows launcher.
- Added offline tests, release packaging and cross-platform CI.
- Changed the default port to 6868, renamed the launcher and added setup, operations and troubleshooting guides.

[local approvals]: docs/daily-use-and-upgrades.md#local-approvals "Configure local approvals for Code projects"
[Windows hook repair]: docs/troubleshooting.md#local-approvals-in-code "Repair Code hooks on Windows"
[multi-provider setup]: docs/multi-provider.md "Multi-provider setup and migration"
[upgrading saved OpenAI models]: docs/multi-provider.md#upgrading-saved-openai-models "Choose a replacement for a saved OpenAI model"
