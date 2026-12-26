---
type: Project
title: "opencode-free-models"
description: "OpenCode V2 plugin and free agent: rotates across free OpenCode models until one works"
tags: [project, opencode, plugin, free-models]
x-lab-owner: "Oracle"
x-lab-stage: lab
x-lab-target: "opencode-plugin"
x-lab-victory: "An OpenCode V2 server plugin that registers a free agent and, on provider failures, retries the same step across the available free models in order until one succeeds or all are tried, with unit tests and isolated-server load verification"
x-lab-created: "2026-12-26T04:13:17Z"
x-lab-updated: "2026-12-26T04:25:00Z"
---

# opencode-free-models

OpenCode V2 plugin and free agent that rotates across free OpenCode models until one works.

## Purpose

Let an agent run entirely on no-input-price OpenCode models while automatically trying the next free model when one is rate-limited, quota-limited, unavailable, or otherwise fails transiently.

## Scope

- Discover enabled tool-capable `opencode`/`opencode-go` models with zero input cost.
- Register a `free` agent (mode `all`, usable directly and as a subagent) without overwriting an existing definition.
- Route free-agent requests to the current free model and, on rotate triggers, advance to the next untried model via the retry hook and `experimental.model.resolve`; reset state on success/new input; stop when all candidates are tried.
- Unit tests and docs; no credentials, network calls or prompts sent by the plugin.

## Victory criteria

- The plugin passes its Bun unit suite and loads in OpenCode 2.6.7 with the `free` agent registered.
- A failing free model is followed by the next untried free model in the same provider group within the same step, stopping cleanly when exhausted; non-trigger errors, other agents and other providers are untouched.
- Configuration fails closed on malformed input and explicit model lists work when auto-discovery is not wanted.

## Non-goals

- Rotating across different providers, managing provider credentials, guaranteeing free quotas, or resuming turns after a terminal failure when all free models are exhausted.

## Evaluation plan

- Objective checks: `bash scripts/test.sh` (`bun test`, 11 tests), `bash eval/evaluate.sh` (tests + OKF validation when the lab CLI is present).
- Judgment rubric: `eval/criteria.md`.
- Promotion target and deploy owner: `opencode-plugin`; install locally on a host's OpenCode config.

## Stage history

- 2026-12-26: Chartered and built; free model discovery, free agent registration, resolve/retry rotation, tests and docs; stage `lab`.
