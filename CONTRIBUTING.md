# Contributing

Use Node.js 24 and PowerShell 7. Run `npm ci --ignore-scripts` after cloning. The project has no third-party dependencies. Tests use temporary loopback ports and a mock upstream.

Use the [maintenance guide] to find the modules, tests and release files affected by a change. Update the [architecture guide] when you change the directory layout, request flows, API contracts or operating limits.

## Dashboard files

The gateway serves [HTML](src/dashboard/index.html), [CSS](src/dashboard/style.css) and [application logic](src/dashboard/app.js) directly. [Language selection](src/dashboard/i18n.js) loads [English](src/dashboard/locales/en.json) and [Simplified Chinese](src/dashboard/locales/zh-CN.json) from the same origin. No frontend build is required.

Keep translation keys and named placeholders identical across languages. Use text content for translations and store data instead of rendered sentences. English is the fallback for missing translations. Keep comments and documentation in English. Register new assets in the server allowlist and the release script.

## Before submitting a pull request

1. Add a reproducible test for each behavior change. Run `npm test` without real credentials.
2. Keep the gateway bound to loopback. Check restrictions on upstream models, fallback routes and tool selection.
3. Run `npm run package`, extract the archive into an empty directory and run `npm test` there. Update the launcher and packaging list when changing the directory structure.
4. Review the diff for credentials and private data. Keep each pull request focused on one goal and include verification results.

Follow the [security policy](SECURITY.md) to report vulnerabilities.

[maintenance guide]: docs/project-structure.md#maintenance-guide "Where to make a change"
[architecture guide]: docs/project-structure.md "Project Structure and Architecture"
