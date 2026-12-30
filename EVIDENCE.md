# Health / Refresh Reliability and UX Evidence

## Repository
- Public: `wink-/opencode-free-models`, branch `feat/health-refresh-ux` (commit: see `git log -1`; this file is committed with the change, so a self-referential hash is omitted)

## OpenCode 2.6.7 API verification (before implementing)
Checked against the installed `@opencode/plugin` 2.6.7 declarations (`AgentEditor`, `Context.storage`, `SessionHooks`, `EventDomain`) and a throwaway probe plugin loaded in a disposable 2.6.7 server (fresh temp config/data, nothing of the host's own OpenCode touched):
- `ctx.agent.transform` callbacks are **reactive**: they run when agents are computed (not at registration), run again on `ctx.agent.reload()`, and `editor.get()` does not see agents created in an earlier pass. A model captured at setup therefore goes stale; reading it inside the callback follows catalog changes.
- `AgentEditor` provides `get/list/update/remove/default`; `AgentDomain.reload()` exists.
- `ctx.storage.get/set/scan` work under a namespaced key and a value written in one server process was read back by the next process started on the same data directory (durable across restart).
- `experimental.model.resolve` and `retry` hook shapes, and all six subscribed event types, exist in 2.6.7.

## Test Results

### `bun test` / `bash scripts/test.sh`
```
 42 pass
 0 fail
 256 expect() calls
Ran 42 tests across 2 files. [185.00ms]
```
Baseline before the change: 31 pass, 0 fail, 178 expect() calls.

Regression check: with the picker model captured at setup again (old behaviour), `free agent picker follows catalog changes when the host re-runs the transform` fails; with the fix it passes.

### `bash eval/evaluate.sh`
```
okf_check: 4 markdown file(s), 2 concept(s), 0 error(s), 0 warning(s)
PASS: objective evaluation
```
Result log: `eval/results/20261230T034714Z.log`.

### `bash scripts/lab.sh`
```
 42 pass
 0 fail
PASS: isolated OpenCode server lists opencode.free-models active
```
Result log: `eval/results/20261230T034714Z-isolated-load.log`.

## What changed

### `logic.ts`
- **Picker follows the catalog:** the agent transform reads the current picker model (first non-cooling model, else the first model) when it runs; a refresh that moves the picker calls `ctx.agent.reload()` when available. User-defined agents are still never edited; registration stays idempotent.
- **Catalog handling:** catalogs with invalid entries fail closed as `malformed_catalog` (new code; `empty_catalog` for empty/non-array results and `catalog_error` for thrown errors are unchanged); concurrent `refreshNow()` calls share one catalog read; duplicate and variant-only refs collapse to one rotation id; a later successful refresh clears `lastRefreshError`.
- **Hook guards:** `experimental.model.resolve` and `retry` catch unexpected errors and leave the request's model or retry decision unchanged; a non-string variant no longer throws.
- **Status:** `healthy`, per-model `cooldownRemainingMs`, `providers` groups, `routeAgents`, `agentRegistered`, `lastRefreshAgeMs`, and telemetry `summary` counts. `formatStatus` appends these; existing lines and `telemetry capacity/size/recentKinds` text are unchanged.
- **Durable health (opt-in `persistHealth`, default off):** saves counters and cooldown deadlines through `ctx.storage` under `opencode.free-models:health:v1`, restores and validates them on load, clamps a far-future deadline to one cooldown, and on any storage failure logs a reason code and continues in memory.

### `index.ts`
- `free_models_status` description updated; startup log reports healthy/cooling counts, routed agents, catalog source and whether durable health is on.

### Tests added (31 to 42)
- `logic.test.ts`: picker follows catalog and skips cooling models; user agent untouched on every pass; malformed/empty/null catalogs and late recovery; duplicate/variant refs; concurrent refresh; hook error guards; status fields and formatting; catalog removing cooling/tried models with per-turn rotation bound; durable health save/restore/clamp/validation; storage failure isolation.
- `index.test.ts`: `free_models_status` through the plugin with storage enabled; no session IDs in status or stored values.

## Risks / Unverified
- No live host config or service was changed; the isolated load confirms the plugin is active on 2.6.7, and tool execution plus storage are covered by mocked-context tests and the separate probe, not by a live agent session.
- The picker change relies on transforms being re-run by the host; this was verified on 2.6.7 and may differ on other versions (the plugin is pinned/tested against 2.6.7).
- `persistHealth` writes only when enabled; the location and retention of the host's plugin storage are owned by OpenCode, not this plugin.
- Telemetry stays in-memory (lost on reload); persisting it was out of scope.
