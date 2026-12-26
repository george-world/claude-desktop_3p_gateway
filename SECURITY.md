# Security

Run the gateway only on a trusted computer. It receives a bearer token from Claude Desktop and forwards it to OpenRouter over HTTPS. OpenRouter and upstream providers may process prompts, attachments and tool results.

The gateway saves only the free limit, usage, remaining count and timestamp in `logs/free-quota.json`. It uses a process-specific keyed digest in memory to separate quota checks by credential. Request logs can include a rate limit category and a local rejection flag. They omit upstream error messages and provider metadata.

The gateway logs timestamps, request and generation IDs, models, status, usage, cost and timing. It excludes headers, conversations and response bodies. The local `logs/` directory is excluded from Git and release archives. Redact identifiers before sharing logs.

The local dashboard has no separate login. Other local users or processes may read statistics, change the allowed models, stop the gateway or restart it. Same-origin checks and the instance ID guard against cross-site requests and stale tabs. Local programs can supply these values. Never expose the port to the internet.

- Keep `config/models.local.json` private. It stores allowed model IDs. Public catalog and price lookups omit the API key. Price lookups send the requested model ID to OpenRouter.
- Use only keyless configuration templates. Keep personal Claude exports, request logs and credentials out of Git.
- If the port is occupied, identify the listening process before sending credentials.
- Keep TLS verification enabled. Model aliases cannot guarantee compatibility with every client feature.
- If a key leaks, revoke and replace it immediately in OpenRouter and review recent usage.

## Local port synchronization

Duplicate detection checks the local HTTP response without sending credentials. Another process can imitate that response. If the old port is occupied by another app, pause requests until the address matches.

On Windows, startup and **Update address** check the applied **OpenRouter-Free** entry in a [recognized or manually selected library](docs/daily-use-and-upgrades.md#choose-the-configuration-folder). This integration depends on the observed file layout. Anthropic documents in-app configuration and explains how the saved key can be tied to the OS account. [[S1]]

The Windows picker supplies the folder directly to the local gateway. The dashboard shows the full path of the verified folder for both automatic and manual selection. Redact it before sharing screenshots if it includes a username. The local preference file `config/desktop.local.json` contains only the chosen directory and is excluded from Git and the distribution. Multiple valid matches block automatic updates. An invalid saved directory blocks sync until you choose another folder or reset detection.

The gateway accepts only a unique active static gateway profile on IPv4 loopback at 6868 or 38681–38780. It checks for Claude processes and rechecks the original files before replacing the profile via a temporary file in that directory. Keep Claude closed throughout. Only the port digits change. The key stays in its original representation and is never sent to the dashboard. A sync request cannot specify a path or destination.

## Private reports

If private vulnerability reporting is enabled, select **Security → Report a vulnerability** on GitHub. Otherwise, use an existing private channel to contact the maintainer. Include the version, impact and sanitized reproduction steps. Keep credentials and exploit details out of public issues.

[S1]: https://claude.com/docs/third-party/claude-desktop/in-app-configuration "Claude Desktop in-app configuration"
