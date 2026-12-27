# Documentation Update Log

## 2026-12-26
* **Creation**: Initialized the opencode-free-models plugin, tests and documentation.
* **Update**: Added Free Scout: live catalog refresh, cooldowns/health circuit breaker, status/refresh tools and 8 new tests (19 total).
* **Update**: Review hardening: empty-catalog refresh fails closed (`empty_catalog`), variant preserved on same model, expired-cooled tried models readmitted, late refresh registers the free agent; 23 tests.
* **Update**: Recheck follow-up: unload blocks later refreshes from registering the agent or changing models; tried models are readmitted only after a real cooldown (cooldownMs=0 still ends cleanly); 25 tests; public-release docs polish.
* **Update**: Added `extraAgents` routing so extra worker agent profiles share free-model rotation; regression test added (26 tests).
