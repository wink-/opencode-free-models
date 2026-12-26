# opencode-free-models

OpenCode V2 server plugin that registers a **`free`** agent and rotates across free OpenCode models within a turn until one works.

Free models are discovered from OpenCode's model catalog: `opencode` or `opencode-go` models with zero input cost, `enabled: true`, and `capabilities.tools: true`. The plugin uses OpenCode's `experimental.model.resolve` and `retry` session hooks to try each free model in order on retryable failures, without sending prompts or writing credentials.

Tested against OpenCode 2.6.7 V2 plugin contracts.

## What it does

- Registers a **`free`** agent (primary picker and subagent-capable) whose model is the first available free model (an existing `free` agent definition is left untouched).
- On each request for a `free`-agent session, routes the model to the session's current free model (same provider group).
- When a request fails with a rotate trigger, the `retry` hook advances to the next untried free model in the same provider group, sets a short retry delay, and OpenCode retries the same step; `experimental.model.resolve` supplies the new model. Each free model is tried at most once per turn; after all are tried, retrying stops and the turn fails normally.
- Resets the tried set on success, interruption, or new input; keeps the last working model as the starting choice. Model changes in the UI reset rotation state.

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

## Install and verify

1. Copy `index.ts` and `logic.ts` into a plugin directory, e.g. `~/.config/opencode/plugins/free-models/`.
2. Add the plugin entry to global `opencode.json(c)` and reload. Confirm `GET /api/agent?location[directory]=<dir>` lists `free` with a free model, and `GET /api/plugin?location[directory]=<dir>` lists `opencode.free-models` active.
3. Start a session with agent `free` and watch the server log for `[free-models] rotating agent=free <from> -> <to> reason=...` or `[free-models] exhausted ...`.

Notes: `experimental.model.resolve` is an experimental OpenCode hook (2.6.7) and may change; model rotation is limited to models in the same provider group and by OpenCode's retry attempt limit. Free model availability/limits are set by the provider, not this plugin. Reload the plugin after catalog changes.

## Development

```bash
bun test          # 11 unit tests (mock hooks/context; no credentials, network or server)
bash eval/evaluate.sh
```

Source: `index.ts` (Plugin.define entry), `logic.ts` (free model discovery, options, agent registration, resolve/retry hooks, event resets), `logic.test.ts`.
