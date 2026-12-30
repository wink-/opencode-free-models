# opencode-free-models

OpenCode V2 server plugin that registers a **`free`** agent and rotates across free OpenCode models within a turn until one works.

Free models are discovered from OpenCode's model catalog: `opencode` or `opencode-go` models with zero input cost, `enabled: true`, and `capabilities.tools: true`. The plugin uses OpenCode's `experimental.model.resolve` and `retry` session hooks to try each free model in order on retryable failures, without sending prompts or writing credentials.

Tested against OpenCode 2.6.7 V2 plugin contracts. Includes **Free Scout**: periodic/on-demand catalog refresh, passive health cooldowns with circuit-breaker selection, and `free_models_status` / `free_models_refresh` tools.

## What it does

- Registers a **`free`** agent (primary picker and subagent-capable) whose model is the first healthy free model (an existing `free` agent definition is left untouched). The picker model follows catalog changes: the plugin re-reads it whenever OpenCode recomputes agents, and asks for a recompute when a refresh moves it.
- On each request for a `free`-agent session, routes the model to the session's current free model (same provider group).
- When a request fails with a rotate trigger, the `retry` hook advances to the next untried healthy free model in the same provider group, sets a short retry delay, and OpenCode retries the same step; `experimental.model.resolve` supplies the new model. If no untried healthy model remains it falls back to an untried model that is still cooling, then to a previously tried model whose cooldown has expired; otherwise retrying stops and the turn fails normally.
- Resets the tried set on success, interruption, or new input. The working model stays the session's current model until a later failure; new sessions start from the selected free model when it is healthy, otherwise the first healthy free model in the provider group. Model changes in the UI reset rotation state.
- A selected model variant (for example `#high`) is preserved when the routed model is the same id; variants are not carried across to a different model id.
- **Free Scout health:** a failed model enters a cooldown (`cooldownMs`, default 5 minutes); new sessions and rotations prefer healthy models, falling back to cached models only when all remaining untried models are cooling. A success event clears consecutive failures and cooldown.
- **Catalog refresh:** unless `models` is explicit, the plugin re-reads `ctx.model.list({types:["chat"]})` every `refreshIntervalMs` (default 5 minutes; 0 disables) and on `free_models_refresh`; added/removed models update rotation groups and logs contain only counts/reason codes. An empty or non-array catalog result fails closed as `reason=empty_catalog`, a catalog with malformed entries as `reason=malformed_catalog`; both keep the previous model list and show the reason as `lastRefreshError` in status until a later successful refresh. Concurrent refreshes (timer and tool) share one catalog read. Duplicate or variant-only catalog refs collapse to one rotation id. If no free models were found at setup, a later successful refresh registers the `free` agent.
- **Multiple agents:** `extraAgents` routes additional agent ids (for example `free-worker`) through the same free-model rotation and health state as the primary `agent`; unlisted agents are untouched.
- **Tools:** `free_models_status` (healthy vs cooling models with remaining cooldown, provider groups, routed agents, refresh age/error, current session rotation and telemetry counts, without echoing session IDs), `free_models_refresh` (refresh now and report added/removed model refs), and `free_models_events` (recent telemetry events as JSON; optional `sessionID` filter).
- **Telemetry:** a bounded in-memory ring buffer (capacity 100, oldest-first, wraps) records sanitized events at real rotation points: `rotate-attempt`, `rotate-success`, `exhausted`, `cooldown-skip`, `catalog-refresh`, and `unload`. `free_models_status` shows `telemetry capacity/size/recentKinds/counts`; `free_models_events` returns the last 50 events as JSON. Reasons are stripped of control characters and capped; event text is never logged or stored, and no credentials are accessed. Telemetry is per plugin instance and lost on reload.
- **Durable health (opt-in):** with `persistHealth: true`, per-model failure/success counters and cooldown deadlines are saved through OpenCode's plugin storage API (`ctx.storage`, verified on 2.6.7 to survive a server restart) and restored on load, so a model that was cooling before a reload stays cooling. Stored values contain only counters, a deadline and the last error type code — never session IDs, prompts or credentials. Unknown versions and malformed entries are ignored, a deadline far in the future is clamped to one cooldown, and a storage failure only logs a reason code and leaves rotation unchanged. By default nothing is written.

## Rotate triggers (default)

`provider.quota`, `provider.go-active`, `provider.go-access`, `provider.go-limit`, `provider.free-limit`, `provider.budget-limit`, `provider.model-budget-limit`, `provider.chatgpt-limit`, `provider.chatgpt-workspace-limit`, `provider.auth`, `provider.no-route`, `provider.unsupported-operation`, `provider.rate-limit`, `provider.internal`, `provider.transport`, `provider.timeout`, `provider.unknown`, `provider.invalid-output`.

Request/policy errors (`provider.invalid-request`, `provider.content-filter`) and local tool/permission errors are not rotate triggers. Override with the `errors` option.

## Configuration

```jsonc
{
  "plugins": [
    {
      "package": "./plugins/free-models",
      "options": {
        "agent": "free",
        "extraAgents": ["free-worker"],
        "retryDelayMs": 100
      }
    }
  ]
}
```

| Option | Meaning |
| --- | --- |
| `agent` | Agent id to register and rotate (default `free`). |
| `models` | Optional explicit list of `provider/model[#variant]` refs, grouped by provider; default auto-discovers free OpenCode models. |
| `errors` | Override the rotate trigger error types. |
| `retryDelayMs` | Retry delay in milliseconds (default 100; 0 allowed). |
| `registerAgent` | Set `false` to skip creating the agent (hooks still apply to the configured agent id). |
| `cooldownMs` | How long a failed model is cooled down before new sessions prefer it again (default 300000; 0 disables cooldown). |
| `refreshIntervalMs` | Auto-refresh interval for the free catalog when `models` is not explicit (default 300000; 0 disables automatic refresh; `free_models_refresh` still works). |
| `persistHealth` | Set `true` to keep model health/cooldowns across plugin reloads and server restarts in OpenCode's plugin storage (default `false`; nothing is written otherwise). |

Existing configuration entries keep working: every new option is optional and the tool names, inputs and existing status lines are unchanged (new fields are appended).

## Install and verify

1. Copy `index.ts` and `logic.ts` into `~/.config/opencode/local-plugins/free-models/` (outside auto-discovery, so the config entry does not load the same id twice).
2. Add the plugin entry to global `opencode.json(c)` and reload. Confirm `GET /api/agent?location[directory]=<dir>` lists `free` with a free model, and `GET /api/plugin?location[directory]=<dir>` lists `opencode.free-models` active.
3. Start a session with agent `free` and watch the server log for `[free-models] rotating agent=free <from> -> <to> reason=...` or `[free-models] exhausted ...`.

Notes: `experimental.model.resolve` is an experimental OpenCode hook (2.6.7) and may change; model rotation is limited to models in the same provider group and by OpenCode's retry attempt limit (per turn a session rotates through each model in its group once, plus models readmitted after a real cooldown). Free model availability/limits are set by the provider, not this plugin. Catalog refresh updates rotation and the `free` agent's picker model without a plugin reload. A hook error inside the plugin never fails a request: the model or retry decision is left as OpenCode set it. `free_models_status` and logs omit session IDs; `free_models_events` includes event `sessionID` fields when available (omit or filter by sessionID as needed). No secrets are stored in logs, telemetry or plugin storage.

## Development

```bash
bun test          # 42 unit tests (mock hooks/contexts/catalog/tools/storage; no credentials, network or server)
bash eval/evaluate.sh
bash scripts/lab.sh   # tests + isolated OpenCode 2.6.7 load check when opencode is installed
```

Source: `index.ts` (Plugin.define entry, tools), `logic.ts` (discovery, options, agent registration, resolve/retry hooks, health/cooldowns, catalog refresh, status, telemetry ring buffer), `logic.test.ts`, `index.test.ts`.
