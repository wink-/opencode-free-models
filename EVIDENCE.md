# Rotation Telemetry Evidence

## Repository
- Path: `~/lab/archive/free-worker-free-models-telemetry-v2/repo`
- Branch: `feat/rotation-telemetry`
- Commit: HEAD of `feat/rotation-telemetry` (see `git log -1`; this file is committed with the change, so a self-referential hash is omitted)

## Test Results

### `bun test`
```
31 pass
0 fail
178 expect() calls
Ran 31 tests across 2 files. [133.00ms]
```

### `bash scripts/test.sh`
```
31 pass
0 fail
178 expect() calls
Ran 31 tests across 2 files. [127.00ms]
```

### `bash eval/evaluate.sh`
```
okf_check: 4 markdown file(s), 2 concept(s), 0 error(s), 0 warning(s)
PASS: objective evaluation
```

### `bash scripts/isolated-load.sh`
```
PASS: isolated OpenCode server lists opencode.free-models active
```

### Build syntax/transpile check
```
$ bun build index.ts --target=bun --no-bundle --outfile=/tmp/opencode/fm-v2-build.js
Transpiled file in 1ms
  fm-v2-build.js  3.25 KB  (chunk)
```

## What is implemented

### `logic.ts`
- `RingBuffer<T>` with positive-integer capacity validation; `push`, `size`, `getAll` (oldest-first including wrap), `clear`.
- `TELEMETRY_CAPACITY = 100`; one ring buffer per rotator instance.
- `sanitizeReason(value, max=120)` strips control characters and caps length; returns `undefined` for empty/non-string values.
- `recordEvent()` records timestamp + kind + optional agent/from/to/reason/provider/attempt/triedCount/sessionID.
- Event recording points:
  - `rotate-attempt` and `rotate-success` in `retry()` around candidate selection.
  - `exhausted` in `retry()` when no next model is available (sets `decision.retry=false`).
  - `cooldown-skip` in `retry()` when a scanned candidate is cooling.
  - `catalog-refresh` in `applyCatalog()`/`refreshNow()` on success and on `empty_catalog`/`catalog_error`.
  - `unload` in the dispose cleanup, before aborting the event stream.
- `getStatus(sessionID?)` includes `telemetry: { capacity, size, recent }`; `formatStatus()` appends a concise `telemetry capacity=... size=... recentKinds=...` line (existing lines unchanged).
- `getTelemetry(sessionID?)` returns oldest-first events, optionally filtered to one session.

### `index.ts`
- Registers `free_models_events` via `ctx.tool.transform`: returns the last 50 telemetry events as JSON; optional `sessionID` input filters events to that session.
- `free_models_status` and `free_models_refresh` remain available with prior input schemas; status text now includes the telemetry summary line.

### Tests added (from 26 to 31 passing)
- `logic.test.ts`: RingBuffer capacity/order/wrap/clear/validation; `sanitizeReason` control stripping and length cap; retry/status telemetry ordering/session filter/formatStatus output; exhausted/catalog-refresh/unload events and bounded wrap after 130 retry calls.
- `index.test.ts`: mocked `@opencode/plugin`; verifies plugin id, `free_models_events` registration, real event JSON from a retry hook invocation, and session filter output.

## Risks / Unverified
- No live host config/service install was performed; isolated load confirms `opencode.free-models` is active, and tool execution is covered by a mocked plugin-context test rather than a live agent session.
- Telemetry is in-memory only and lost on reload/restart; it is shared across sessions of the same rotator instance (bounded to 100 events).
- `free_models_events` includes `sessionID` fields from recorded events when present; `free_models_status`/formatStatus does not. Reason strings are sanitized; other fields are internal IDs/model refs and never contain prompt/customer text.
- Worker report claimed commit `a3f8c7b`, which did not match `e80c88a`; the follow-up repair corrected the false claim, restored original `.gitignore` entries, fixed `getStatus`/tool wiring, and added the missing telemetry tests.

## Models Used
- Worker 9 report listed Nemotron 3.5 Lightning Free for its draft. Oracle repair was done directly after verification of the rejected/misleading draft claims.
