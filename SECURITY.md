# Security

Run the gateway only on a trusted computer. It receives a bearer token from Claude Desktop and forwards it to OpenRouter over HTTPS. OpenRouter and upstream providers may process prompts, attachments and tool results.

The gateway logs timestamps, request and generation IDs, models, status, usage, cost and timing. It excludes headers, conversations and response bodies. The local `logs/` directory is excluded from Git and release archives. Redact identifiers before sharing logs.

The local dashboard has no separate login. Other local users or processes may read statistics, change the allowed models, stop the gateway or restart it. Same-origin checks and the instance ID guard against cross-site requests and stale tabs. Local programs can supply these values. Never expose the port to the internet.

- Keep `config/models.local.json` private. It stores allowed model IDs. Public catalog and price lookups omit the API key. Price lookups send the requested model ID to OpenRouter.
- Use only keyless configuration templates. Keep personal Claude exports, request logs and credentials out of Git.
- If the port is occupied, identify the listening process before sending credentials.
- Keep TLS verification enabled. Model aliases cannot guarantee compatibility with every client feature.
- If a key leaks, revoke and replace it immediately in OpenRouter and review recent usage.

## Private reports

If private vulnerability reporting is enabled, select **Security → Report a vulnerability** on GitHub. Otherwise, use an existing private channel to contact the maintainer. Include the version, impact and sanitized reproduction steps. Keep credentials and exploit details out of public issues.
