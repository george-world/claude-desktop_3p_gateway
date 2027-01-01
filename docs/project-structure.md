# Project Structure and Architecture

## Project overview

Claude Desktop sends Messages requests to a Node.js gateway on IPv4 loopback. The gateway serves a local dashboard and resolves model aliases for inference. With global approvals enabled, it can answer an eligible project setup turn locally. The initial model default is `openrouter/free`. A confirmed default change can route new chats and background checks to a paid model. See [Multi-provider setup] for OpenAI and DeepSeek.

Use Node.js 24 or later. The gateway and dashboard have no third-party runtime dependencies or frontend build step. The Windows launcher uses Windows Script Host and VBScript. Building the ZIP requires PowerShell 7. See [platform requirements] for the Windows-only integrations.

**Find a file** in the [directory tree] or the [maintenance guide]. **Trace behavior** through the [request lifecycle], [API endpoints] and [startup and shutdown]. **Plan an upgrade** with the [file ownership table].

## Directory structure

Paths start at the project root. An asterisk marks a generated file or directory. A fresh checkout may have none of these. The ZIP omits repository tooling.

```text
claude-desktop_3p_gateway/
├── .github/                              Repository automation
│   ├── ISSUE_TEMPLATE/
│   │   ├── bug_report.md                 Reproduction and diagnostics
│   │   └── feature_request.md            Proposed behavior
│   ├── workflows/
│   │   └── ci.yml                        Windows and Linux verification
│   ├── dependabot.yml                    Monthly Actions update checks
│   └── pull_request_template.md          Change and verification checklist
├── config/
│   ├── OpenRouter-Free.json              Keyless Claude Desktop import template
│   ├── routes.local.json *               Multi-provider menu and profiles
│   ├── models.local.json *               Added model IDs
│   ├── approvals.local.json *            Global default, project choices and trusted commands
│   ├── port.local.json *                 Remembered listener port
│   └── desktop.local.json *              Selected configuration library
├── dist/ *
│   └── OpenRouter-Bridge.zip *           Distributable archive
├── docs/
│   ├── project-structure.md              Architecture and maintenance map
│   ├── multi-provider.md                 Direct provider setup and recovery
│   ├── setup-claude-desktop.md           Initial configuration
│   ├── daily-use-and-upgrades.md         Operation, monitoring and upgrades
│   ├── switch-between-claude-and-openrouter.md  Provider switching
│   └── troubleshooting.md                Diagnosis and recovery
├── logs/ *
│   ├── requests.jsonl *                  Current request history
│   ├── previous.jsonl *                  Previous rotation
│   ├── debug.jsonl *                     Encrypted Debug records
│   ├── debug.previous.jsonl *            Previous Debug rotation
│   ├── debug.key *                       Legacy Debug key
│   ├── approval-channel.local.json *     Per-run hook port and secret
│   ├── approval-history.local.json *     Private decision summaries
│   ├── approval-node.local.exe *         Shared hook runtime on affected Windows installations
│   └── free-quota.json *                 Latest saved daily quota snapshot
├── scripts/
│   ├── check-providers.mjs               Optional live checks
│   ├── gateway-token.cmd                 Desktop credential helper
│   ├── manage.mjs                        Setup and pairing
│   ├── package.ps1                       Explicit ZIP file list and build
│   └── start-gateway.vbs                 Hidden Windows launch and exit reporting
├── src/
│   ├── free-bridge.mjs                   HTTP entry point and model routing
│   ├── approvals.mjs                     Approval management and history
│   ├── approval-policy.mjs               Project scope and tool decisions
│   ├── approval-commands.mjs             Literal commands and Git recovery checks
│   ├── approval-settings.mjs             Claude hooks, launcher and permission default
│   ├── approval-channel.mjs              Authenticated loopback messages
│   ├── approval-hook.mjs                 Local Claude Code hook entry point
│   ├── approval-picker.mjs               Session-bound project questions
│   ├── seal.mjs                          Authenticated encryption for Debug and hooks
│   ├── desktop.mjs                       Windows profile discovery and port sync
│   ├── monitor.mjs                       Quota checks, history and snapshots
│   ├── ports.mjs                         Listener selection and instance detection
│   ├── request-log.mjs                   Response observation and metadata lookup
│   ├── credentials.mjs                   Credentials and sessions
│   ├── debug.mjs                         Capture lifecycle
│   ├── debug-log.mjs                     Encrypted storage and rotation
│   ├── effort.mjs                        Reasoning options
│   ├── routes.mjs                        Aliases and model order
│   ├── providers/
│   │   ├── catalog.mjs                   Provider checks and caches
│   │   ├── messages.mjs                  Shared Messages conversion
│   │   ├── openai.mjs                    OpenAI adapter
│   │   ├── openrouter.mjs                OpenRouter adapter
│   │   └── deepseek.mjs                  DeepSeek adapter
│   └── dashboard/
│       ├── favicon.svg                   Shared tab and header icon
│       ├── index.html                    Controls and table structure
│       ├── style.css                     Layout and responsive rules
│       ├── app.js                        Polling, commands and rendering
│       ├── debug.js                      Debug viewer
│       ├── approvals.js                  Project permissions and approval history
│       ├── providers.js                  Access and provider totals
│       ├── i18n.js                       Language selection and UTC countdown
│       └── locales/
│           ├── en.json                   English fallback strings
│           └── zh-CN.json                Simplified Chinese strings
├── test/
│   ├── approvals.test.mjs                Project scope, hooks, access and recovery
│   ├── bridge.test.mjs                   Basic forwarding and route restrictions
│   ├── config.test.mjs                   Profiles, template and launcher
│   ├── dashboard.test.mjs                Assets, translations and clock
│   ├── gateway.test.mjs                  Port reuse and response metadata
│   ├── live-check.test.mjs               Provider checks
│   ├── management.test.mjs               Management access
│   ├── providers.test.mjs                Adapters and accounting
│   ├── routes.test.mjs                   Aliases and persistence
│   ├── setup.test.mjs                    Multi-provider setup
│   └── monitor.test.mjs                  Quota, history and management APIs
├── .editorconfig                         Editor settings
├── .gitattributes                        Line endings and binary handling
├── .gitignore                            Local and generated file exclusions
├── CHANGELOG.md                          Changes by release
├── CONTRIBUTING.md                       Development and review process
├── README.md                             Quick start and requirements
├── SECURITY.md                           Data handling and vulnerability reporting
├── package.json                          Node version and npm commands
├── package-lock.json                     Locked npm dependency graph
└── Start-Claude-Gateway(OpenRouter-Free).cmd  Windows double-click entry point
```

### File ownership

| Files | In Git | In ZIP | Generated | When moving to a new release |
| --- | --- | --- | --- | --- |
| `src/`, `scripts/`, `test/`, `docs/` | Yes | Yes | No | Use the new versions together |
| Root Markdown files, npm manifests and CMD launcher | Yes | Yes | No | Replace from the new ZIP |
| `.github/` and root dotfiles | Yes | No | No | Keep in the source checkout |
| `config/OpenRouter-Free.json` | Yes | Yes | No | Use the new keyless template |
| `config/routes.local.json` | No | No | Yes | Copy privately to retain the multi-provider menu |
| `config/models.local.json` | No | No | Yes | Copy privately to retain the menu |
| `config/port.local.json` | No | No | Yes | Optional on the same host. Verify the resulting address |
| `config/desktop.local.json` | No | No | Yes | Reuse only if the selected folder is still correct |
| `config/approvals.local.json` | No | No | Yes | Disable local approvals before moving the installation. Review paths and permissions before re-enabling. |
| `logs/` | No | No | Yes | Keep any history you need private. Leave the channel file and Windows hook runtime behind. |
| `dist/` | No | No | Yes | Rebuild as needed |

Stop the old gateway before copying state. Keep the previous directory intact for rollback. Claude Desktop manages its own profiles and credentials outside this tree. See [upgrade instructions].

## Architecture overview

Desktop, the dashboard and local Code hooks use the same loopback listener. The browser requests prices and catalog data through the gateway, so it never needs the inference key.

```mermaid
flowchart TD
    CMD[Windows launcher] --> VBS[start-gateway.vbs]
    VBS --> B[free-bridge.mjs]
    N[npm start] --> B
    C[Claude Desktop] -->|Messages and discovery| B
    A[Dashboard app.js] -->|Local HTTP| B
    C -->|Code events| HOK[approval-hook.mjs]
    HOK -->|Authenticated local request| B
    B --> AP[approvals.mjs]
    AP --> POL[Local rules and history]
    AP --> PICK[Project question]
    AP --> SET[Claude settings and hook launcher]
    A --> I[i18n.js]
    I --> L[English and Chinese dictionaries]
    B --> P[ports.mjs]
    B --> D[desktop.mjs]
    D --> P
    P --> S[Remembered port]
    D --> F[Claude configuration library]
    B --> M[monitor.mjs]
    M --> H[History and quota files]
    B --> R[request-log.mjs]
    B --> RTE[Routes and provider adapters]
    RTE -->|Messages and public models| O[OpenRouter]
    RTE -->|Direct requests| OA[OpenAI]
    RTE -->|Direct requests| DS[DeepSeek]
    B --> DBG[Encrypted Debug archive]
    M -->|Key usage| O
    R -->|Generation metadata| O
```

## Backend modules

| Module | Entry points | Responsibility |
| --- | --- | --- |
| [free-bridge.mjs] | `bridge`, `loadPicker` | Create an unbound server, validate local requests, manage aliases and dispatch dashboard operations. Only direct execution starts the listener. |
| [routes.mjs] | `loadRoutes`, `saveRoutes`, `desktopItems` | Resolve aliases and persist menu order, profiles and reasoning settings. |
| [credentials.mjs] | `credentials` | Select authentication mode and manage control sessions. |
| [approvals.mjs] | `createApprovals` | Manage per-project rules, optimistic revisions, authenticated decisions and history. |
| [approval-policy.mjs] | `inspectAction`, `taskFingerprint` | Check the working directory, paths, individual rules and manifest changes. |
| [approval-commands.mjs] | `words`, `localCommand` | Check literal command forms. Use read-only Git queries to verify ignored build output and unchanged tracked files. |
| [approval-settings.mjs] | `projectHook`, `userHooks`, `hookStatus`, `updateCodeDefault` | Manage the hook launcher, merge owned hook entries and update the shared permission default on request. |
| [approval-picker.mjs] | `approvalPicker`, `pickerStream`, `withoutPicker` | Bind a choice to a Code session and remove the local exchange from upstream requests. |
| [approval-hook.mjs] and [approval-channel.mjs] | `consult`, `startChannel` | Connect a local tool event to the running gateway. [seal.mjs] also supplies the authenticated encryption used for Debug. |
| [debug.mjs] and [debug-log.mjs] | `createDebug`, `debugLog` | Control capture, mask bodies and rotate encrypted records. |
| [ports.mjs] | `startGateway`, `listenOnce` | Distinguish an existing gateway from an unrelated listener and remember a successful bind. |
| [desktop.mjs] | `desktopManager`, `syncDesktop` | Identify a unique active Windows profile and change only the port digits when safe. |
| [monitor.mjs] | `createMonitor` | Track active requests, coordinate quota reads per credential, serialize writes and build dashboard snapshots. |
| [request-log.mjs] | `observeResponse`, `lookupGeneration`, `classify429` | Observe JSON or server-sent events (SSE), extract usage and timing, classify limits and fill in missing metadata. |

The bridge accepts an injected upstream function. Tests exercise real loopback HTTP with simulated provider responses. The response observer forwards original bytes even when it cannot interpret a frame.

### Local permission checks

The [approval panel] requests a verified management session on demand. See [Local approvals] for setup. Three settings have separate lifetimes.

| Setting | Location | Effect |
| --- | --- | --- |
| Claude permission default | `permissions.defaultMode` in the Claude user's `settings.json` | `codeDefault` can set Manual (`default`) or clear it. Existing sessions report their own mode on each event. |
| Global policy | `config/approvals.local.json` and three user hooks | `UserPromptSubmit`, `PostToolUse` and `PreToolUse` support the project question and checks. The user directory comes from `CLAUDE_CONFIG_DIR` or `~/.claude`. |
| Project choice | Project entry in `config/approvals.local.json` | A project with `via: "global"` uses the shared hooks. An independent project owns a `PreToolUse` entry in its `.claude/settings.local.json`. A global choice leaves the project files alone. |

**First message.** For Manual, Accept edits or Auto, the user hook sends the session ID, folder, working directory and permission mode. It omits the prompt. A new eligible folder can receive a streamed `AskUserQuestion` on a matching `x-claude-code-session-id`. The request must offer that tool and permit automatic tool selection. The bridge skips subagent requests. The picker ignores trailing Desktop system messages, including effort settings. A tool result cannot start a question.

Only an authenticated `PostToolUse` for the same session, folder, question and tool call can save an offered choice. Ordinary replies cannot grant permissions. The bridge strips the local question and answer blocks from later upstream requests. The initial question skips inference, quota checks and request history. Debug can capture the Messages exchange. Hook traffic stays outside Debug.

**Tool check.** An independent folder uses its own hook even while global approvals are enabled. A disabled folder stays disabled. A fixed independent mode keeps working when global approvals are off. All shared projects and all projects set to `follow` pause. `effectiveMode` is `null` when paused, disabled or unavailable.

The gateway checks eligible tools against local rules without calling a model. The hook sends `allow`, `ask` or `deny` when a rule decides the action. Only Manual can receive `allow`. Accept edits and Auto preserve `ask` and `deny` and return otherwise allowed actions to Claude. Unmatched commands also defer to Claude unless a risk check applies. The internal `inherit` result becomes the empty JSON object `{}`.

**Launcher and transport.** Hooks invoke Node directly with an argument list. When the resolved Windows executable is under `AppData` and the gateway log directory is outside it, enabling or repairing hooks creates or verifies one shared copy. An exact match for a previous launcher can be repaired without replacing unrelated hooks. Status checks never install a runtime.

Global activation or the first enabled independent hook starts an authenticated channel on the existing listener. Each channel gets a fresh key and binds replies to request nonces. A running tool hook asks for confirmation on communication or authentication failure. If the hook cannot launch, Claude applies its own permissions. The channel stays available for paused independent hooks until no enabled source needs it.

**Persistence.** Settings version 3 stores the global configuration and project choices. Versions 1 and 2 load with global approvals off and preserve independent settings. Older entries without modes use `cautious`. A public change counter lets the dashboard refresh. The authenticated snapshot carries project details, rules, history and an edit revision. New history rows preserve drafts.

The `remember` action supports `once`, `session`, `day` and `project`. The first two live only in memory. A day rule stores a 24-hour expiration. Category and target blocks take precedence. Other matching decisions use the shortest applicable duration. The approval service keeps raw Code session IDs out of its files and dashboard responses.

## Dashboard

[HTML] defines the controls and table columns. [CSS] handles responsive layouts. [app.js] owns the model menu, service commands, filters and polling. [i18n.js] loads [English] and [Simplified Chinese]. Auto mode maps Chinese locales to Simplified Chinese and otherwise uses English. Both dictionaries must preserve the same named placeholders.

```mermaid
flowchart TD
    P[Visible tab polls local data] --> T{Snapshot changed?}
    T -->|Yes| U[Update quota and menu state]
    T -->|HTTP 304| K[Reuse local snapshot]
    U --> V[Update service state]
    K --> V
    V --> H{Statistics paused?}
    H -->|Yes| F[Keep displayed history]
    H -->|No| R[Refresh history when data or time filters change]
    A[User confirms a service action] --> S[POST action with instance ID]
    S --> V
```

The one-second clock updates locally. A paused view keeps its history while quota and service status continue to update. With an unchanged snapshot, a UTC day change or an expired rolling-hour entry can still require a redraw. Active requests disable conditional caching.

[providers.js] manages tab-local access and provider totals. The [approval panel] displays the saved mode, active policy and local-day decision counts for a selected folder. [debug.js] fetches summaries and loads bodies on demand. Usage counts retained requests by UTC start date. History shows local timestamps. Pausing freezes totals and history while the OpenRouter countdown continues. Multi-provider installations without an OpenRouter key hide the quota card.

Language preference, cached prices and the model-change reminder live in browser storage for the dashboard origin. A different port can have different preferences. Price refresh keeps prior quotes on failure and saves a completed batch together.

## Configuration files

| File | Writer and format | How to change it |
| --- | --- | --- |
| [OpenRouter-Free.json] | Maintained template for a static bearer gateway at the default address | Import into Claude Desktop. For a fallback port, download the dashboard template for the running listener. |
| `config/routes.local.json` | Versioned bindings, order, default, profiles and effort settings | Initialize with `npm run setup:multi`, then edit in the dashboard. |
| `config/models.local.json` | Gateway writes an array of concrete model IDs after a menu edit | Add or remove models on the dashboard. Restart Claude Desktop to reload discovery. |
| `config/port.local.json` | Listener writes an object with `port` | Let startup select the port. A remembered port is a preference. Another process can claim it. |
| `config/desktop.local.json` | Windows folder picker saves an object with `library` | Choose a folder or reset to automatic detection in Connection settings. |
| `config/approvals.local.json` | Version 3 policy with global enablement, mode, question language, project rules and persistent decisions | Use **Local approvals**. The gateway determines the Claude user settings path from its environment. |

The gateway reads `routes.local.json` first. Only an absent file allows fallback to `models.local.json`. A damaged multi-provider file locks inference. Setup imports the legacy menu once and preserves the original for rollback. Menu edits use a revision to reject stale tabs and replace the file before publishing new IDs. A fixed `inferenceModels` list in Claude Desktop overrides discovery.

On Windows, automatic detection checks local, roaming and packaged app locations. Multiple valid libraries require a choice. An invalid saved choice prevents silent fallback. Selecting a directory does not edit the profile. Startup sync or **Update address** checks the active profile for the current mode, process state and file contents before replacing the port. See [folder selection].

## Runtime data

- `requests.jsonl` stores one JSON object per completed or rejected inference request, excluding the local approval question. Records may include time, route, resolved model, IDs, status, timing, token counts, cost and limit category. `unknown` means the upstream model could not be resolved. `not-sent` identifies a local rejection.
- `previous.jsonl` holds the prior rotation. The monitor counts bytes, skips malformed rows on load and separates a truncated tail from the next append. The two history files share a 512 KiB budget. Daily statistics cover retained records only.
- `debug.jsonl` and `debug.previous.jsonl` hold encrypted summaries and bodies with a separate 4 MiB budget. Legacy mode uses a Windows DPAPI-protected `debug.key`. Multi-provider mode derives the key from the local gateway token.
- `free-quota.json` holds `limit`, `used`, `remaining` and `at`. The timestamp is the lookup start in Unix milliseconds. This separate file is outside the history budget. A saved zero triggers verification before blocking a new credential.
- `approval-history.local.json` holds plaintext summaries and local-day totals. A row includes the project ID, timestamp, tool, category, decision and reason. Eligible entries can also contain relative filenames, tasks and manifest fingerprints. The gateway omits general shell text, prompts and file contents from this history.
- `approval-channel.local.json` stores the active port and the per-channel secret. It is removed on normal channel shutdown. Keep it private.
- `approval-node.local.exe` is the optional Windows runtime shared by the hooks. The gateway compares its SHA-256 digest with that of the resolved Node executable and caches verification until the file metadata changes. Keep it out of log rotation and release archives.
- Active requests, the catalog cache and per-credential quota state live in memory. A restart resets them. Dashboard polling reads local snapshots and never starts a quota lookup.

See [request history] for log fields, retention and the PowerShell viewer.

## Request lifecycle

### Model discovery

```mermaid
flowchart LR
    C[Claude Desktop] -->|GET /v1/models| G[Local gateway]
    G --> F[Default alias first]
    F --> A[Append remaining aliases in menu order]
    A --> C
    D[Dashboard edit] -->|Save new revision| G
```

Discovery consumes no inference quota. The compatibility ID `openrouter-free/claude-sonnet-4-5` maps to `openrouter/free`. The profile suffix describes Desktop compatibility. The provider and model binding determine the destination. See [Multi-provider setup] for direct routes and managed lists.

### Free inference

```mermaid
flowchart TD
    A[Validate bearer format, alias, messages and tools] --> B[Check quota for this credential]
    B --> C{Confirmed zero today?}
    C -->|Yes| D[Local 429 with Retry-After]
    C -->|No or unknown| E[Send one Messages request]
    E --> F[Forward JSON or SSE]
    F --> G[Refresh quota]
    F --> H[Resolve missing metadata if possible]
    H --> I[Finalize history]
    G -->|Clarify ambiguous free 429| I
    D --> I
```

The gate covers `openrouter/free` and IDs ending in `:free`. A request waits for any pending check for its key. Concurrent completions can share a follow-up read. A same-day zero is checked again on the next free request after five minutes. A failed check leaves the decision to OpenRouter. The daily window ends at midnight UTC. A provider or minute limit alone does not establish daily exhaustion.

### OpenRouter paid inference and accounting

```mermaid
flowchart TD
    A[Paid OpenRouter alias] --> B[Resolve saved ID]
    B --> C[Send one Messages request]
    C --> D[Forward response and freeze duration]
    D --> E{Successful with generation ID and missing metadata?}
    E -->|Yes| F[Look up model or total cost]
    E -->|No| H[Write history]
    F --> H
    D --> Q[Reuse or refresh quota for display]
```

Paid requests bypass the free gate. The gateway never retries an inference, including on HTTP 429. It forwards an upstream `Retry-After` when present. Client disconnects cancel forwarding. A stream failure after headers closes the response without adding a JSON error.

For either OpenRouter route, a successful response with a generation ID can trigger a lookup if the actual model is missing. For concrete routes, missing cost also qualifies. The lookup may retry an unindexed generation. It never sends the conversation again. Cost comes from reported usage or generation metadata. Current catalog prices cannot reconstruct a historical charge.

### Direct inference

OpenAI uses Responses or Chat Completions according to the request and model. DeepSeek uses its Messages endpoint. The adapters translate supported fields and return usage to the same local history. The gateway checks direct model IDs against the corresponding account catalog before adding them. OpenRouter quota and generation lookups apply only to OpenRouter traffic.

## API endpoints

### Local HTTP

Use the actual `http://127.0.0.1:<port>` shown in the dashboard. The following paths are relative to that address. [free-bridge.mjs] defines the routes.

| Method | Path | Purpose and contract |
| --- | --- | --- |
| GET | `/v1/models` | Return local discovery records, default first |
| POST | `/v1/messages` | Validate credentials, route and tools. Offer a local project question when eligible, otherwise prepare the selected provider request. |
| GET | `/dashboard` | Serve the management page. Scripts, CSS and dictionaries use the static asset allowlist |
| GET | `/dashboard/data` | Read service, menu, quota, Debug state, request history and the `approvalVersion` counter. A matching `If-None-Match` can return 304. |
| GET | `/dashboard/models` | Retrieve the cached public catalog for the add dialog |
| GET | `/dashboard/price?model={id}` | Fetch one saved ID directly, bypassing the catalog cache |
| POST | `/dashboard/model` | Send revision, model, provider and action. Confirm `add`, `replace`, `default` and `definition`. Other actions are `remove`, `up` and `down`. |
| POST | `/dashboard/unlock` | Verify the local Windows account and session for the current instance |
| POST | `/dashboard/approvals` | A management session is required in both gateway modes. Read with `list` or open the Windows picker with `choose`. Mutations require `confirmed: true` and the current `revision`. See [approval actions]. |
| POST | `/hooks/pre-tool-use` | Accept authenticated `application/octet-stream` messages from all three local hook events. Reject browser-originated requests. |
| POST | `/dashboard/pair` | Exchange a one-time code for a management session |
| POST | `/dashboard/catalog` | Check provider access or refresh a catalog |
| POST | `/dashboard/debug` | Use `start`, `stop`, `release`, `list`, `read` or `clear`. Start requires `confirmed: true` and `persist: true`. Clear requires confirmation. |
| POST | `/dashboard/service` | Send `instance`, `confirmed: true` and `action` (`stop`, `restart`, `sync`, `choose` or `auto`) |
| GET | `/dashboard/config` | Download a keyless template for this listener |
| GET | `/dashboard/identity` | Identify the gateway and port for duplicate launch detection |

Multi-provider tabs start with model editing locked. The dashboard requests a management session on demand for protected service, provider, approval and Debug operations. Only the model unlock button enables editing in the tab. A poll carrying an invalid session receives `X-Pair-Required: 1` even on a 304 response. Management writes require same-origin JSON. The tab sends its session in `X-Gateway-Session` for protected operations. Local approvals, Debug and changes to defaults, profiles or bindings require a session in both modes. A stale revision, changed instance or conflicting operation can return 409. Reload current state before resubmitting. Only the service endpoint accepts process commands.

### Approval actions

| Action | Request and effect |
| --- | --- |
| `codeDefault` | Send `previous` from the snapshot’s `codeDefault` and `mode` of `default` or `unset`. A stale prior value returns 409. This action leaves gateway policies unchanged. |
| `global` | Send `enabled`. Enabling or repairing also requires a fixed `mode` and `language` of `en` or `zh-CN`. Disabling removes the user hooks and preserves saved project modes. |
| `add` | Send `root` to register an inactive independent folder. Include `via: "global"` and `mode` to preselect an active shared project when the global hooks are ready. |
| `rules` | Send the project ID, full category rules and optionally `mode`. A project can use `follow`, `cautious`, `development` or `autonomous`. |
| `enable`, `disable`, `remove` | Change the selected project. Disable before removal. Only independent folders require project hook edits. |
| `remember`, `forget`, `clear` | Save an eligible history decision, remove a rule, or clear the selected project's history and local-day totals. Clearing history preserves rules. |

### OpenRouter HTTPS

All paths below use the fixed host `https://openrouter.ai`. The gateway rejects redirects and supplies only the credentials required for each call.

| Method | Path | Bearer key | When called |
| --- | --- | --- | --- |
| POST | `/api/v1/messages` | Yes | Once for an accepted inference |
| GET | `/api/v1/key` | Yes | Read `data.free_model_daily_requests` after inference or recheck an exhausted allowance |
| GET | `/api/v1/generation?id={id}` | Yes | Look up missing metadata for a completed generation |
| GET | `/api/v1/models` | No | Populate the public catalog on a cache miss |
| GET | `/api/v1/model/{id}` | No | Refresh one saved model's prices |

### Direct provider HTTPS

| Provider | Catalog | Inference |
| --- | --- | --- |
| OpenAI | `GET https://api.openai.com/v1/models` | `POST /v1/responses` or `POST /v1/chat/completions` on the same host |
| DeepSeek | `GET https://api.deepseek.com/models` | `POST /anthropic/v1/messages` on the same host |

## Startup and shutdown

```mermaid
flowchart TD
    A[CMD and VBS or npm start] --> B[Load menu, monitor and port preference]
    B --> C{No valid saved port and legacy gateway found?}
    C -->|Yes| R[Reuse existing listener]
    C -->|No| D[Try saved port then managed range]
    D --> E{Bind result}
    E -->|Existing gateway verified| R
    E -->|Busy or reserved| F{Another candidate?}
    F -->|Yes| D
    F -->|No| X[Report startup failure]
    E -->|Bound| G[Remember port and start Windows sync if supported]
    R --> H[Open or report the dashboard address]
    G --> H
```

The [Windows launcher] hands off to [start-gateway.vbs], which runs Node hidden and requests a browser tab. `npm start` keeps diagnostics in the foreground. Both use `--use-system-ca`. The legacy probe checks the discovery record on port 6868. Current listeners identify themselves at `/dashboard/identity`. Probes carry no credentials.

Closing a tab leaves the gateway running. For dashboard stop or restart, wait for active inference, menu writes and profile operations. The server cancels optional lookups, drains pending writes and acknowledges an accepted command with 202. Restart launches a detached replacement after releasing the listener. The dashboard recognizes the new instance ID. On Windows a changed port opens a new tab.

## Testing

From the project root, run `npm ci --ignore-scripts` after cloning and `npm test` for the full suite. To isolate a failure, run a file directly, for example `node --test test/monitor.test.mjs`. Tests use temporary folders, ephemeral loopback ports and mock responses. No real key is needed.

| Test file | What a failure can indicate |
| --- | --- |
| [bridge.test.mjs] | Invalid client input reached the upstream, or JSON/SSE forwarding changed |
| [approvals.test.mjs] | Scope, permission precedence, authentication, session questions, shared defaults, Windows launcher repair, history or restart behavior changed |
| [config.test.mjs] | Profile selection, byte preservation, template safety or Windows launcher arguments changed |
| [dashboard.test.mjs] | UTC rollover, locale fallback, placeholders, asset content or origin rules changed |
| [gateway.test.mjs] | Duplicate launch handling, UTF-8 stream parsing, model resolution or privacy checks failed |
| [monitor.test.mjs] | Out-of-order quota reads, log recovery, shutdown, menu persistence, pricing or service controls regressed |

The Windows launcher case runs only on Windows. For UI edits, also check a browser with an isolated test gateway. Exercise language changes, pause and resume, rolling-hour expiry, menu updates and price refresh. Asset tests alone do not execute the browser interaction code.

## Packaging and CI

`npm run package` runs the tests and calls [package.ps1]. The script reads an explicit list, checks the import template for a key, stages a ZIP under `dist/` and replaces `OpenRouter-Bridge.zip` after closing it. If packaging fails, the script cleans up the staging file and leaves the previous build in place.

To verify the delivered files independently, run these commands in PowerShell 7 from the project root. Use an empty destination outside the checkout so test discovery cannot pick up two copies.

```powershell
npm run package
if ($LASTEXITCODE) { throw 'Build failed' }
$check = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
Expand-Archive -LiteralPath dist/OpenRouter-Bridge.zip -DestinationPath $check -ErrorAction Stop
Push-Location -LiteralPath $check
try {
    npm test
    if ($LASTEXITCODE) { throw 'Archive tests failed' }
} finally {
    Pop-Location
}
```

Inspect `$check` for the new files before removing that temporary copy. The repository workflow `.github/workflows/ci.yml` runs on push, pull request and manual dispatch. It installs from the lockfile, builds and tests the extracted archive on Windows and Ubuntu with Node.js 24 and read-only repository permissions.

## Security boundaries

- Keep the listener on `127.0.0.1`. Host, origin, fetch metadata and instance checks limit browser misuse. They do not authenticate local programs. Local users can inspect statistics. Management access depends on the gateway mode and operation.
- In legacy mode Claude Desktop supplies the OpenRouter key. In multi-provider mode Desktop supplies the local gateway token and the gateway reads provider keys from its environment. Per-key quota checks use a process-specific keyed digest. Public OpenRouter catalog and price calls omit authorization.
- Messages, supplied file content and tool results may reach external providers. The bridge accepts client-defined tools with input schemas and filters request fields. Client routing overrides and fallback lists are excluded.
- Ordinary request logs omit prompts, replies, raw provider errors and authentication headers. They can contain identifiers. The local dashboard can show the selected configuration directory. Redact diagnostic material before sharing it.
- Use the native folder picker for custom paths. The browser cannot supply an arbitrary profile path. Keep personal exports, local preferences, logs and generated archives out of Git. Read the [security policy] before reporting an issue.

## Maintenance guide

### Where to make a change

| Change | Start here | Check alongside it |
| --- | --- | --- |
| Default route or compatibility aliases | [free-bridge.mjs] | Discovery order, existing chats, [bridge.test.mjs], [monitor.test.mjs] and setup instructions |
| Default port or fallback range | [ports.mjs] | [OpenRouter-Free.json], Windows launcher diagnostics, [gateway.test.mjs], [config.test.mjs] and documented URLs |
| Free quota rules | [monitor.mjs] | Route selection in [free-bridge.mjs], [monitor.test.mjs] and [quota behavior] |
| History size or rotation | [monitor.mjs] | Byte accounting, recovery cases in [monitor.test.mjs] and [request history] |
| Model pricing | [free-bridge.mjs] | [app.js] quote timestamps, cached failures and [monitor.test.mjs] |
| SSE parsing or cost attribution | [request-log.mjs] | Split frames in [gateway.test.mjs] and cumulative usage in [monitor.test.mjs] |
| Dashboard layout | [HTML] and [CSS] | Row construction in [app.js], keyboard focus and narrow screens |
| Dashboard interactions | [app.js] | Local API contracts, both dictionaries and browser checks |
| Local tool approvals | [approvals.mjs] and [approval-policy.mjs] | [approval panel], [approval-picker.mjs], [approval-settings.mjs], [approval-hook.mjs], [approval-channel.mjs] and [approvals.test.mjs] |
| New language | [i18n.js] and [HTML] | Dictionary, [desktop.mjs] picker labels, service language handling, [dashboard.test.mjs] and the asset steps below |
| Windows profile sync | [desktop.mjs] | [config.test.mjs], service status labels and [folder selection] |
| Windows startup | [Windows launcher] and [start-gateway.vbs] | Entry flags in [free-bridge.mjs] and the spaced-path test in [config.test.mjs] |
| New dashboard asset | [free-bridge.mjs] static allowlist | MIME type, [dashboard.test.mjs] and [package.ps1] |
| ZIP contents or directory layout | [package.ps1] | Relative links, [directory tree], CI and extracted tests |

### Operational limits

These values describe the current implementation. Update this table when changing a limit. The quota ceiling itself comes from the account snapshot.

| Setting | Current value | Defined in |
| --- | --- | --- |
| Default, fallback and legacy ports | 38681, 38682–38780, 6868 | [ports.mjs] |
| Local identity probe timeout | 600 ms | [ports.mjs] |
| Messages body / dashboard write body | 16 MiB / 1 KiB, or 8 KiB for approval management | [free-bridge.mjs] |
| Hook input / protected envelope / timeouts | 16,777,216 UTF-16 code units / 256 KiB / 3.5 s HTTP, 8 s hook | [approval-hook.mjs], [approval-channel.mjs], [approval-settings.mjs] |
| Project question | Up to 256 sessions, 2 minutes to offer the question, 30 minutes to answer it | [approval-picker.mjs] |
| Approval storage | 1 MiB settings file, 100 active individual rules per project, 200 summaries across projects plus local daily totals | [approvals.mjs] |
| Upstream inference timeout | 300 seconds | [free-bridge.mjs] |
| Catalog lifetime / catalog or price lookup timeout | 5 minutes / 10 seconds | [free-bridge.mjs] |
| Quota lookup timeout | 5 seconds | [monitor.mjs] |
| Paid request snapshot reuse | Less than 30 seconds within one UTC day | [monitor.mjs] |
| Recheck a confirmed zero | Next free request after 5 minutes | [monitor.mjs] |
| History budget | 256 KiB per file, 512 KiB combined | [monitor.mjs] |
| Generation metadata lookup | 10 seconds total, up to 4 seconds per attempt | [request-log.mjs] |
| Dashboard data poll / countdown tick | 2 seconds / 1 second | [app.js] |
| Concurrent price workers | Up to 4 | [app.js] |
| Debug capture and storage | Up to 15 minutes, 2 MiB per file, 4 MiB combined | [debug.mjs] and [debug-log.mjs] |
| History page size | 12 rows | [app.js] |

## Related documentation

- [Quick start] and [Claude Desktop setup] cover installation and the first connection.
- [Daily use and upgrades] covers the dashboard, monitoring and rollback.
- [Switch providers] explains how to move between a Claude subscription and OpenRouter.
- [Troubleshooting] covers connection and configuration problems.
- [Contributing], the [security policy] and the [changelog] cover development, disclosure and release history.

[approval actions]: #approval-actions "Dashboard approval actions and request fields"
[platform requirements]: daily-use-and-upgrades.md#platform-requirements "Platform requirements"
[directory tree]: #directory-structure "Directory structure"
[maintenance guide]: #maintenance-guide "Maintenance guide"
[request lifecycle]: #request-lifecycle "Request lifecycle"
[API endpoints]: #api-endpoints "API endpoints"
[startup and shutdown]: #startup-and-shutdown "Startup and shutdown"
[file ownership table]: #file-ownership "File ownership and upgrades"
[upgrade instructions]: daily-use-and-upgrades.md#stop-upgrade-or-roll-back "Stop, upgrade or roll back"
[free-bridge.mjs]: ../src/free-bridge.mjs "Gateway HTTP server"
[ports.mjs]: ../src/ports.mjs "Port selection"
[desktop.mjs]: ../src/desktop.mjs "Windows profile management"
[monitor.mjs]: ../src/monitor.mjs "Quota and history"
[request-log.mjs]: ../src/request-log.mjs "Response metadata"
[HTML]: ../src/dashboard/index.html "Dashboard structure"
[CSS]: ../src/dashboard/style.css "Dashboard styles"
[app.js]: ../src/dashboard/app.js "Dashboard controller"
[i18n.js]: ../src/dashboard/i18n.js "Language and quota clock"
[English]: ../src/dashboard/locales/en.json "English dictionary"
[Simplified Chinese]: ../src/dashboard/locales/zh-CN.json "Simplified Chinese dictionary"
[OpenRouter-Free.json]: ../config/OpenRouter-Free.json "Keyless configuration template"
[folder selection]: daily-use-and-upgrades.md#choose-the-configuration-folder "Choose the configuration folder"
[request history]: daily-use-and-upgrades.md#request-log-retention "Request log retention"
[Windows launcher]: ../Start-Claude-Gateway(OpenRouter-Free).cmd "Windows launcher"
[start-gateway.vbs]: ../scripts/start-gateway.vbs "Background launcher"
[bridge.test.mjs]: ../test/bridge.test.mjs "Bridge tests"
[config.test.mjs]: ../test/config.test.mjs "Configuration tests"
[dashboard.test.mjs]: ../test/dashboard.test.mjs "Dashboard tests"
[gateway.test.mjs]: ../test/gateway.test.mjs "Gateway tests"
[monitor.test.mjs]: ../test/monitor.test.mjs "Monitor tests"
[package.ps1]: ../scripts/package.ps1 "Archive builder"
[quota behavior]: daily-use-and-upgrades.md#quota-and-rate-limits "Quota and rate limits"
[Quick start]: ../README.md "Gateway README"
[Claude Desktop setup]: setup-claude-desktop.md "Claude Desktop setup"
[Daily use and upgrades]: daily-use-and-upgrades.md "Daily use and upgrades"
[Switch providers]: switch-between-claude-and-openrouter.md "Switch between Claude and OpenRouter"
[Troubleshooting]: troubleshooting.md "Troubleshooting"
[Contributing]: ../CONTRIBUTING.md "Contributing"
[security policy]: ../SECURITY.md "Security and reporting"
[changelog]: ../CHANGELOG.md "Change history"

[Multi-provider setup]: multi-provider.md "Use OpenAI, DeepSeek and OpenRouter"
[routes.mjs]: ../src/routes.mjs "Model routing and persistence"
[credentials.mjs]: ../src/credentials.mjs "Credentials and management access"
[debug.mjs]: ../src/debug.mjs "Debug capture"
[debug-log.mjs]: ../src/debug-log.mjs "Encrypted Debug storage"
[providers.js]: ../src/dashboard/providers.js "Provider controls"
[debug.js]: ../src/dashboard/debug.js "Debug viewer"
[approvals.mjs]: ../src/approvals.mjs "Approval service"
[approval-policy.mjs]: ../src/approval-policy.mjs "Approval rules"
[approval-commands.mjs]: ../src/approval-commands.mjs "Local command checks"
[approval-settings.mjs]: ../src/approval-settings.mjs "Claude Code settings"
[approval-picker.mjs]: ../src/approval-picker.mjs "Local approval question"
[approval-hook.mjs]: ../src/approval-hook.mjs "Claude Code hook entry point"
[approval-channel.mjs]: ../src/approval-channel.mjs "Authenticated hook transport"
[seal.mjs]: ../src/seal.mjs "Shared authenticated encryption"
[approval panel]: ../src/dashboard/approvals.js "Local approval controls"
[approvals.test.mjs]: ../test/approvals.test.mjs "Approval integration tests"
[Local approvals]: daily-use-and-upgrades.md#local-approvals "Use local approvals"
