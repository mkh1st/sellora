# Agent tiers — building with a cheaper agent and reviewing with a stronger one

The owner may assign separate agents to build and review a step. Follow `AGENTS.md` and the design in `.ai/plan.md`.

## For the building agent (any tier)

**Before the step**
1. `node .ai/trigger-ledger-update.cjs --status`, then `--show=<id>`: the step with its *pitfalls* (mistakes already made here), *verify* list and what the reviewer will check.
2. Read `.ai/lessons.md` (once per session) and the step's `refs`.
3. `--start=<id>`. If it refuses because required reviews are pending, STOP and tell the user to run the reviewer; do not work around it.

**During the step**
- Copy, do not invent: names from `.ai/plan.md`, skeletons from `.ai/SKILL.md`, patterns from the closest existing route/page/test in `src/` and `tests/`.
- Never weaken a test, rule, gate or permission to get green. Never skip a failing test. No `@ts-ignore` / `any` to silence a type error in money, auth or tenant code.
- Security-relevant tests must be *mutation-checked*: break the code on purpose, see the test fail, restore. Put "mutation-checked: …" in the notes.
- Follow the parallel-test exclusions in `AGENTS.md`.
- If the step text and `.ai/plan.md` disagree, follow the plan, explain the discrepancy in the notes and flag the step.

**Finishing**
```bash
node .ai/trigger-ledger-update.cjs --complete=<id> --notes="Changes, deviations, tests and results, plan §10 gate results and remaining verification" [--flag="what you were unsure about"]
```
- For `sensitive` and `critical` steps the script refuses notes shorter than 120 characters or without the words *tests* and *gate*.
- `review: recommended|required` steps become `review_state: pending` automatically.
- Review checkpoints are listed in plan §12. Use `--reviews` to see pending steps.
- **When in doubt, flag.** `--flag="…"` on `--complete` (or `--flag-review=<id> --reason="…"` later) puts ANY step, even a routine one, in the reviewer's queue. A flagged step costs minutes; a wrong step nobody knows about costs days.
- Flag checks blocked by the environment, deviations from the step, ambiguous project rules, test workarounds and uncertain security checks.

**Stop and block (`--block=<id> --reason=…`) when** the step needs a business or security decision, depends on something that does not exist, or contradicts a BR rule.

## For the reviewer (strong model)

```bash
node .ai/trigger-ledger-update.cjs --reviews          # what is waiting, with the things to check
git log --oneline -n 20                                # one commit per step: [<id>] <title>
node .ai/trigger-ledger-update.cjs --show=<id>         # pitfalls + review_focus of the step
```
Per pending step:
1. Read the diff of the step's commit(s) against `review_focus` and `pitfalls` — and `lessons.md`.
2. Run the step's checks from `AGENTS.md`, plan §§10–11 and the ledger. At checkpoints, run the parallel suite (T3) and serial suite (T5).
3. **Mutation-check the security/permission/money tests yourself** (break the guard, expect red, restore). A test that cannot fail is the commonest defect of cheaper agents.
4. Read the notes for the *unverified* items and verify them if the environment allows.
5. Fix what is wrong in a new commit `[<id>] review: <what>` (do not rewrite history), then close:
```bash
node .ai/trigger-ledger-update.cjs --review-pass=<id>  --notes="what was checked; nothing to change"
node .ai/trigger-ledger-update.cjs --review-fixed=<id> --notes="what was wrong and what was changed"
```
If a finding is a rule problem rather than a code problem, add a `change_requests` entry instead of changing the rule.

## Limits and economics
- `--start` is refused while `meta.review_policy.max_pending_required` (default 4) *required* reviews are pending. This bounds how much unreviewed critical work can pile up; the owner may raise the number.
- Roughly: `critical` (≈ 40 % of the remaining steps) are always reviewed; `sensitive` reviews are recommended — review them when budget allows, at least by sampling; `routine` steps are covered by CI and the architecture/permission tests unless flagged.
- CI (when added) is the second safety net: `npm run check` (tsc + vitest on workerd), `npm run build` with bundle budget, Playwright journey.
