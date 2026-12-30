---
type: System
title: "opencode-free-models architecture"
description: "Components, hook flow, model discovery, Free Scout health/refresh and safety boundaries of the free-model rotation plugin."
tags: [architecture, opencode, plugin]
status: stable
---

# Overview

`opencode-free-models` is an OpenCode V2 **server plugin** (`Plugin.define({ id: "opencode.free-models" })`). At setup it discovers free models (`opencode`/`opencode-go`, enabled, tools-capable, zero input cost), registers a `free` agent (mode `all`: primary picker and subagent-capable), installs two session hooks plus an event listener for state resets, exposes Free Scout status/refresh/events tools plus bounded rotation telemetry, and optionally refreshes the catalog on a timer.

## Components

| Component | Responsibility | Location |
| --- | --- | --- |
| Plugin entry | Fetches chat model catalog, discovers free models, attaches hooks/agent, registers `free_models_status`, `free_models_refresh` and `free_models_events` tools, wires catalog refresh | `index.ts` |
| Model discovery | Filters catalog by provider, enabled, tools capability and zero input cost | `logic.ts` |
| Options | Validates agent id, explicit model list, error triggers, retry delay, cooldown and refresh intervals | `logic.ts` |
| Rotation state | Per-session `{providerID, currentId, tried}`; chooses next untried same-provider free model | `logic.ts` |
| Health/circuit breaker | Per-model `{failures, successes, consecutiveFailures, cooldownUntil, lastError, timestamps}`; new sessions skip cooling models and retries prefer healthy candidates | `logic.ts` |
| Catalog refresh | Timer or tool re-reads chat catalog; concurrent calls share one read; deduplicates by provider/id, updates provider groups, stale rotations and the agent picker model; failures (`empty_catalog`, `malformed_catalog`, `catalog_error`) keep the prior list; registers the free agent if models appear after an empty setup | `logic.ts`, `index.ts` |
| Agent picker | The agent transform reads the current picker model (first non-cooling model) each time OpenCode recomputes agents, so it follows catalog changes; a refresh that moves the picker requests an agent reload; user-defined agents are never edited | `logic.ts` |
| Durable health | Opt-in (`persistHealth`): counters and cooldown deadlines saved through `ctx.storage` under a namespaced key, restored and validated on load, clamped to one cooldown; failures only log a reason code | `logic.ts` |
| Tools | `free_models_status` (healthy/cooling with remaining cooldown, provider groups, routed agents, refresh age/error, rotation, telemetry counts), `free_models_refresh`, and `free_models_events` (last 50 telemetry events JSON, optional sessionID filter) | `index.ts`, `logic.ts` |
| Telemetry | Per-rotator RingBuffer (capacity 100, oldest-first wrap); records `rotate-attempt`, `rotate-success`, `exhausted`, `cooldown-skip`, `catalog-refresh`, `unload`; sanitizes reason strings | `logic.ts` |
| Hooks | `experimental.model.resolve` supplies current free model; `retry` advances on rotate errors and requests retry | `logic.ts` |
| Reset listener | Clears tried set on success/interrupt/input; resets state on model selection/archive | `logic.ts`, `index.ts` |
| Tests | 42 unit tests with mock hooks/contexts/catalog/timers/storage and tool wiring | `logic.test.ts`, `index.test.ts` |

## Hook flow

1. `setup` loads the chat catalog, builds ordered provider groups (`opencode/...`, optionally `opencode-go/...`), registers the primary `agent` (first model, mode `all`) if absent, and registers `experimental.model.resolve` and `retry` for `routeAgents` (`agent` plus `extraAgents`).
2. `experimental.model.resolve` for the configured free agent and provider returns the session's current free model id (same provider), carrying the selected variant only when the id is unchanged; other agents/providers pass through unchanged.
3. On a provider failure whose type is in the rotate set, `retry` marks the failed model tried, chooses the next untried healthy free id in the same provider group, then readmits a tried model whose cooldown has expired, stores it as current and sets `decision = { retry: true, delay: retryDelayMs }`. When none remain it sets `decision = { retry: false }`.
4. OpenCode retries the step; `experimental.model.resolve` supplies the new model. Success keeps that model, clears tried on the next success/input event, and marks the model successful.
5. Free Scout refreshes discovery periodically (`refreshIntervalMs`) or via `free_models_refresh`; added/removed models update groups without reload, stale rotations are repaired and the agent picker model follows the catalog. Empty or non-array results fail as `empty_catalog`, catalogs with invalid entries as `malformed_catalog`; both leave the previous list intact until a later refresh succeeds.

## Boundaries

- Rotation is same-provider only (`experimental.model.resolve` can only change models within the selected provider).
- OpenCode's hard retry attempt limit bounds same-turn rotation; the free list has varied from 8 to 9 models during catalog changes.
- Cooldowns are in-memory by default (lost on reload); with `persistHealth` they persist in OpenCode's plugin storage as counters and deadlines only. Catalog refresh never deletes/installs models and failures (including an empty or malformed catalog) preserve the previous non-empty list.
- Hook callbacks are guarded: an unexpected error inside `experimental.model.resolve` or `retry` is logged and the request's model or retry decision is left unchanged.
- No prompts are sent, no credentials or network I/O are handled, and logs contain only agent/model ids and reason codes.
- Telemetry is in-memory only (per rotator instance, lost on reload), bounded to 100 events; reasons are control-character stripped and capped at 120 chars. `free_models_events` includes session IDs from recorded events when present; `free_models_status`/formatStatus does not.
