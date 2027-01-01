# Security

Run the gateway only on a trusted computer. In legacy mode the gateway forwards the OpenRouter bearer key supplied by Desktop to OpenRouter over HTTPS. In [multi-provider mode] it authenticates Desktop with a separate local token and selects one provider key from its startup environment for each binding. A direct provider never receives the local token or another provider's authorization header.

The selected provider may receive system instructions, conversation history, tool definitions and results. OpenRouter may also pass data to upstream providers. Start a new conversation to isolate histories. Desktop can issue background requests and model-selection probes. API charges and provider retention policies still apply, including when the gateway sets OpenAI `store: false`. [[S2]]

The gateway saves only the free limit, usage, remaining count and timestamp in `logs/free-quota.json`. It uses a process-specific keyed digest in memory to separate quota checks by credential. Request logs can include a rate limit category and a local rejection flag. They omit upstream error messages and provider metadata.

Ordinary request logs include timestamps, request and generation IDs, models, resolved reasoning effort, status, usage, cost and timing. They exclude headers, conversations and response bodies. The local `logs/` directory is excluded from Git and release archives. Redact identifiers before sharing logs.

**Debug is off by default.** Starting it captures new authenticated message bodies across the gateway, including other chats and background requests. Recording stops after 15 minutes, at management session expiry or at gateway shutdown. Closing the page requests a stop but delivery is best effort. While recording, only the initiating management session can read the records. Any authorized management session can stop capture. After stopping, an authorized manager can reopen saved records from the dashboard.

Debug omits headers and masks configured credentials and common secret formats before saving or displaying a body. A body may still include personal information, file contents, tool results or unrecognized credentials. Review everything before copying or taking screenshots.

**Stop recording** leaves the encrypted records on disk. Use **Clear records** to remove both Debug files and any in-progress captures. This leaves request history untouched. The two files rotate at 2 MiB each. Quiet installations can retain records indefinitely. File deletion does not remove backups.

The gateway encrypts Debug summaries and compressed bodies separately with AES-256-GCM. Multi-provider mode derives a dedicated key from the local gateway token. Replacing that token can make earlier captures unreadable. Legacy mode stores a separate random key protected by Windows DPAPI for the current user in `logs/debug.key`. Protect your account, browser, token and installation directory. Encryption does not prevent access by a program that can unlock management controls as your user.

Other local users and processes can read statistics, model names, local paths and configuration status. Legacy mode requires a management session for local approvals, Debug, changing the default and editing a saved Desktop profile. Its other management actions remain unauthenticated. Multi-provider mode requires a management session for local approvals, model edits, authenticated checks, port updates and process management. On Windows, the dashboard can unlock by verifying the client end of the current IPv4 loopback connection. The gateway checks the process owner SID and Windows session and denies access if verification fails. Any local program running as that user in the same session can request access. This check does not distinguish trusted programs from untrusted programs under your account. The existing one-time code mechanism remains available for compatibility. The dashboard keeps its 30-minute session in memory. The model lock is a dashboard editing safeguard. A verified session can authorize protected API calls even when model editing is still locked in the interface. Never enter a provider key or gateway token in the dashboard. Same-origin checks and the instance ID alone cannot authenticate a local program. Never expose the port to the internet.

- Keep `config/models.local.json` and `config/routes.local.json` private. Public OpenRouter catalogs and price queries omit credentials. Direct catalog queries and OpenRouter account checks use the selected key.
- Environment variables are readable by processes running as the same user and may pass to child processes. Use a trusted installation directory and a trusted Node.js on `PATH`. Restrict provider keys to the gateway process when possible. Protect the helper script and its parent folders from modification. [[S3]] [[S4]]
- Use only keyless configuration templates. Keep personal Claude exports, request logs and credentials out of Git.
- If the port is occupied, identify the listening process before sending credentials.
- Keep TLS verification enabled. Model aliases cannot guarantee compatibility with every client feature.
- If a key leaks, revoke it with its provider and review recent usage. Rotate a compromised local token as well. Stop the old process, launch the gateway from an updated environment and refresh Desktop's credentials. A dashboard restart inherits the existing environment.

## Project approvals

Enable approvals only for trusted work. **Enable global approvals** adds three command hooks to the current Claude user's `settings.json`. Local Code and CLI sessions that load this file share the hooks. In a new folder, selecting an option grants the displayed policy to the **project folder**, including future sessions. **Follow global** also opts that folder into later global mode changes. A fixed mode keeps its own permissions. Skip the question if unsure.

The gateway checks the permission mode on each tool event. Manual (`default`), Accept edits and Auto can present the project question. Only Manual receives automatic allows. In Accept edits and Auto, local rules can still request review or deny a tool call. An allowed action goes back to Claude's permission checks without consuming a one-use allow. Plan, don't ask, bypass and unknown modes do not participate.

**Set to Manual** changes `permissions.defaultMode` in the shared Claude user settings after confirmation. This affects new local sessions that load that setting, including CLI sessions. It leaves running sessions and gateway project choices unchanged. Turning off global approvals leaves this default in place. **Clear default** removes the Manual value and cannot restore the value it replaced. Check the active permission selector when you start a session. [[S6]]

An authenticated `UserPromptSubmit` exchange records the folder and session in memory, omitting the prompt. The gateway offers a local `AskUserQuestion` on an eligible streaming request. Only a matching authenticated `PostToolUse` reply with the same session, folder, question and tool call can register a choice. Ordinary chat text and model tool results cannot grant permissions. The gateway removes its picker blocks before forwarding the conversation, but local transcripts and optional Debug logs can include the exchange. Protect your local hook settings, programs and other installed hooks.

With global approvals off, enabling a folder installs a separate hook in `.claude/settings.local.json`. Its fixed mode stays active when global approvals are off. Choosing **Follow global** makes it pause with the global setting. Keep it local and consider other users or automation sharing the folder.

Local rules run before execution. The gateway sends no separate approval request to a model. A command or its output can still reach the selected provider as part of the conversation. Claude's own permission rules can still block an action or ask for confirmation. [[S5]] The check covers selected tools and recognizable inputs. File contents, obfuscated commands, indirect effects and changes after a path check are outside its protection. A trusted test or build can run arbitrary project and dependency code. Review those sources again after updates, even if `package.json` did not change.

Protect the gateway, Node executable, project, `config/approvals.local.json` and `logs/` from other users and untrusted software. The local hook reads a dedicated short-lived secret from `logs/approval-channel.local.json`. It authenticates messages between the hook and this running gateway. Programs with the same file access can impersonate them. Never share this file. Approval history contains plaintext metadata, including some relative filenames and exact test commands. A normal conversation, tool result or Debug recording may independently include sensitive information.

On Windows, Desktop may be unable to access Node under `AppData`. When the gateway is outside that directory, enabling or repairing hooks in this case creates a shared copy of the running Node executable at `logs/approval-node.local.exe`. The gateway verifies its contents against the original. Keep this folder private and exclude the executable from log cleanup. Repair hooks after updating Node. The copy remains in place when approvals are off because other projects may still depend on it.

Use **Turn off global approvals** and disable independent project hooks before moving or deleting the gateway. An active tool hook that cannot verify a reply asks for confirmation. If the hook cannot start or Claude skips hooks, Claude's own permission handling applies.

Development can run local Git commits and their hooks. Autonomous can run project tasks and dependency installers without a separate prompt. Only grant these permissions to code and collaborators you trust. An ignored output directory can contain manually created files. Keep originals outside build folders. An unchanged tracked file means its bytes match the Git index at review time. Remote pushes and bulk source deletions remain subject to review.

One-time and session rules expire when the gateway restarts, the project is disabled or its approvals pause because the global setting is turned off. The 24-hour and project scopes apply across Code sessions for the same project. A saved rule cannot approve the prompt currently displayed in Code. Check individual grants in **Trust manager** before switching projects or sharing a machine. The approval service retains Code session IDs in process memory only.

## Local port synchronization

Duplicate detection checks the local HTTP response without sending credentials. Another process can imitate that response. If the old port is occupied by another app, pause requests until the address matches.

On Windows, startup and **Update address** check the applied **OpenRouter-Free** or **Claude-Gateway** entry for the current mode in a [recognized or manually selected library](docs/daily-use-and-upgrades.md#choose-the-configuration-folder). This integration depends on the observed file layout. Anthropic documents in-app configuration and explains how the saved key can be tied to the OS account. [[S1]]

The Windows picker supplies the folder directly to the local gateway. The dashboard shows the full path of the verified folder for both automatic and manual selection. Redact it before sharing screenshots if it includes a username. The local preference file `config/desktop.local.json` contains only the chosen directory and is excluded from Git and the distribution. Multiple valid matches block automatic updates. An invalid saved directory blocks sync until you choose another folder or reset detection.

The gateway accepts only a unique active gateway profile on IPv4 loopback at 6868 or 38681–38780. Both modes recognize static credentials. Multi-provider mode also recognizes helper scripts. It checks for Claude processes and rechecks the original files before replacing the profile via a temporary file in that directory. Keep Claude closed throughout. The key stays in its original representation and is never sent to the dashboard. A sync request cannot specify a path, destination or model list.

Legacy sync changes only the port digits. For **Claude-Gateway**, startup and saved model edits also sync the ordered `inferenceModels` list generated from saved routes. If Claude is running, a pending list update retries after exit. Existing lists must be empty or match the generated route IDs, labels and definitions, including the Free entry. Custom lists and extra fields such as effort caps are preserved.

## Private reports

If private vulnerability reporting is enabled, select **Security → Report a vulnerability** on GitHub. Otherwise, use an existing private channel to contact the maintainer. Include the version, impact and sanitized reproduction steps. Keep credentials and exploit details out of public issues.

[multi-provider mode]: docs/multi-provider.md "Gateway setup and recovery"
[S1]: https://claude.com/docs/third-party/claude-desktop/in-app-configuration "Claude Desktop in-app configuration"
[S2]: https://developers.openai.com/api/docs/guides/your-data "OpenAI data controls"
[S3]: https://learn.microsoft.com/en-us/windows/win32/procthread/environment-variables "Windows environment variables"
[S4]: https://claude.com/docs/third-party/claude-desktop/credential-helper "Claude Desktop credential helper"
[S5]: https://code.claude.com/docs/en/permissions#precedence-among-rules-hooks-and-mods "Claude Code permission precedence"
[S6]: https://code.claude.com/docs/en/desktop "Claude Desktop local session permission modes"
