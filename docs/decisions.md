---
type: Decision
title: "Free-agent rotation via resolve and retry hooks"
description: "Why free models rotate in-turn through experimental.model.resolve plus retry hooks instead of only switching after terminal failure."
tags: [decision, hooks, free-models]
status: draft
---

# Decision: rotate free models in-turn with resolve + retry hooks

## Context

OpenCode stores one selected model per session and has no built-in fallback list. Free models are all on the OpenCode provider(s), and swapping the session model only helps the next turn unless a retry happens. Users want a "free" agent that keeps trying free models until one works.

## Decision

- Discover free models dynamically from the chat catalog (zero input price, enabled, tools-capable, `opencode`/`opencode-go`).
- Register a `free` agent with mode `all` (primary and subagent) without overwriting an existing definition.
- Use `experimental.model.resolve` (same-provider model override per request) to supply the session's current free model.
- Use the `retry` hook to make rotate-trigger failures retryable, advance to the next untried healthy free model in the same provider group, readmit tried models whose cooldown has expired, and stop when none remain.
- Reset tried state on success/interrupt/input; reset session state on model selection/archive; preserve the selected variant while the model id is unchanged.
- Add Free Scout: periodic/on-demand catalog refresh in the same plugin (one source of rotation state), per-model cooldown/health, healthy-first selection with fallback to all untried models, fail-closed handling of empty catalogs, and status/refresh tools.

- Keep the public contract stable: new status fields are appended, existing option meanings and reason codes for empty catalogs (`empty_catalog`) and thrown catalog errors (`catalog_error`) are unchanged; invalid catalog entries gain their own code (`malformed_catalog`).
- Make durable health opt-in (`persistHealth`) through the host's plugin storage API rather than plugin file writes, so the default "nothing is written" guarantee from earlier releases still holds.
- Read the agent picker model inside the agent transform instead of capturing it at setup: on OpenCode 2.6.7 transforms are re-run whenever agents are computed and their editor is not cumulative, so a captured value goes stale after a catalog change.

## Consequences

- Rotation happens within the same step/turn up to OpenCode's retry limit, with no prompt replay or tool duplication.
- Because `experimental.model.resolve` is experimental, a future OpenCode release may require adaptation; the plugin is pinned/tested against 2.6.7.
- Free quotas remain provider-controlled; exhausting all free models ends with a normal failure.
- Health is passive (observed rotate failures/success events) and in-memory; it does not make extra model calls or store per-session IDs in outputs.
- Add `extraAgents` so additional worker agent profiles (such as Oracle Free Worker) can share the same free-model rotation and health state without registering a second rotator.
