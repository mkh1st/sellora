# AGENTS.md

Any agent working here: read `.ai/context.md` and `.ai/ledger.json` first, then `.ai/SKILL.md` before writing code.
Design law is `.ai/plan.md`; the ledger decides what is next.

## Testing per step
T1 + T2 + T4 from `.ai/plan.md §11`. Checkpoint: T3 (parallel) + T5 (serial).

## Parallel-test exclusion list
Files that depend on global state and must run serially (`npx vitest run <file> --no-file-parallelism`):
- (none yet)

Any other failure under parallel runs is real — re-run that file serially to tell flaky from real.

## Review reports (`review_report.md`)
`review_report.md` is append-only. Never remove or overwrite old data—always append new review reports according to phase/step and date.
