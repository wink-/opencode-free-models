---
type: System
title: "opencode-free-models architecture"
description: "Components, hook flow, model discovery and safety boundaries of the free-model rotation plugin."
tags: [architecture, opencode, plugin]
status: draft
---

# Overview

`opencode-free-models` is an OpenCode V2 **server plugin** (`Plugin.define({ id: "opencode.free-models" })`). At setup it discovers free models (`opencode`/`opencode-go`, enabled, tools-capable, zero input cost), registers a `free` agent (mode `all`: primary picker and subagent-capable), and installs two session hooks plus an event listener for state resets.

## Components

| Component | Responsibility | Location |
| --- | --- | --- |
| Plugin entry | Fetches chat model catalog, discovers free models, attaches hooks/agent | `index.ts` |
| Model discovery | Filters catalog by provider, enabled, tools capability and zero input cost | `logic.ts` |
| Options | Validates agent id, explicit model list, error triggers, retry delay | `logic.ts` |
| Rotation state | Per-session `{providerID, currentId, tried}`; chooses next untried same-provider free model | `logic.ts` |
| Hooks | `experimental.model.resolve` supplies current free model; `retry` advances on rotate errors and requests retry | `logic.ts` |
| Reset listener | Clears tried set on success/interrupt/input; resets state on model selection/archive | `logic.ts`, `index.ts` |
| Tests | 11 unit tests with mock hooks/contexts | `logic.test.ts` |

## Hook flow

1. `setup` loads the chat catalog, builds ordered provider groups (`opencode/...`, optionally `opencode-go/...`), registers the `free` agent (first model, mode `all`) if absent, and registers `experimental.model.resolve` and `retry`.
2. `experimental.model.resolve` for the configured free agent and provider returns the session's current free model id (same provider); other agents/providers pass through unchanged.
3. On a provider failure whose type is in the rotate set, `retry` marks the failed model tried, chooses the next untried free id in the same provider group, stores it as current and sets `decision = { retry: true, delay: retryDelayMs }`. When none remain it sets `decision = { retry: false }`.
4. OpenCode retries the step; `experimental.model.resolve` supplies the new model. Success keeps that model and clears tried on the next success/input event.

## Boundaries

- Rotation is same-provider only (`experimental.model.resolve` can only change models within the selected provider).
- OpenCode's hard retry attempt limit bounds same-turn rotation; the default free list has eight models.
- No prompts are sent, no credentials or network I/O are handled, and logs contain only agent/model ids and reason codes.
