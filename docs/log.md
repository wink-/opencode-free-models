# Documentation Update Log

## 2026-12-30
* **Update**: Health/refresh UX: `free` agent picker model follows catalog changes, malformed-catalog fail-closed (`malformed_catalog`), concurrent refresh coalescing, hook error guards, richer `free_models_status` (healthy vs cooling, remaining cooldown, provider groups, refresh age, telemetry counts), opt-in `persistHealth` via plugin storage; 42 tests.

## 2026-12-27
* **Update**: Added rotation telemetry (bounded 100-event ring buffer, event recording, sanitized reasons), `free_models_events` tool, `free_models_status` telemetry summary, and 5 new unit tests including tool wiring (31 tests); repaired wiring/evidence from worker report.

## 2026-12-26
* **Creation**: Initialized the opencode-free-models plugin, tests and documentation.
* **Update**: Added Free Scout: live catalog refresh, cooldowns/health circuit breaker, status/refresh tools and 8 new tests (19 total).
* **Update**: Review hardening: empty-catalog refresh fails closed (`empty_catalog`), variant preserved on same model, expired-cooled tried models readmitted, late refresh registers the free agent; 23 tests.
* **Update**: Recheck follow-up: unload blocks later refreshes from registering the agent or changing models; tried models are readmitted only after a real cooldown (cooldownMs=0 still ends cleanly); 25 tests; public-release docs polish.
* **Update**: Added `extraAgents` routing so extra worker agent profiles share free-model rotation; regression test added (26 tests).
