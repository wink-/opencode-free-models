# Evaluation Criteria

## Objective gate
`eval/evaluate.sh` must exit 0: the unit suites pass and the OKF docs validate.

## Judgment rubric
Score each applicable criterion from 0 (poor) to 2 (strong).

| Criterion | Weight | Score (0-2) | Notes |
| --- | --- | --- | --- |
| Clarity of purpose and scope | 1 | 2 | Clear plugin boundary, documented non-goals and limits. |
| Correctness and safety of routing | 2 | 2 | Rotation, health/cooldown, fail-closed options, catalog refresh (empty/malformed, late recovery, duplicates, concurrency), picker refresh, hook error guards and opt-in durable health covered by tests and review. |
| Usability / configuration clarity | 1 | 2 | Validated options, tools and concise status/error messages. |
| Maintainability, tests and docs | 1 | 2 | OKF docs, decision records and change log kept current. |
| Rollback / disable readiness | 2 | 2 | Remove config entry restores previous behavior; no database or provider state written. |

## Verdict
- [x] Pass — ready to promote
- [ ] Needs work — return to `lab`

Reviewer: Oracle (independent code review + release audit)
Date: 2026-12-30
Evidence links: `eval/results/`, `docs/log.md`
