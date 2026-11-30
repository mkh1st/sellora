# Agent tiers — building with a cheaper agent and reviewing with a stronger one

The owner may let any agent (Gemini Flash, GPT, Claude Haiku …) build steps and have a stronger model (Claude Sonnet/Opus) review the steps that matter. This file is the contract for both sides. It does not change any rule: `.ai/spec/` is still law, and `AGENTS.md` applies to everyone.

## For the building agent (any tier)

**Before the step**
1. `node .ai/trigger-ledger-update.cjs --status`, then `--show=<id>`: the step with its *pitfalls* (mistakes already made here), *verify* list and what the reviewer will check.
2. Read `.ai/lessons.md` (once per session) and the step's `refs`.
3. `--start=<id>`. If it refuses because required reviews are pending, STOP and tell the user to run the reviewer; do not work around it.

**During the step**
- Copy, do not invent: names from `.ai/plan.md`, skeletons from `.ai/SKILL.md`, patterns from the closest existing route/page/test in `src/` and `tests/`.
- Never weaken a test, rule, gate or permission to get green. Never skip a failing test. No `@ts-ignore` / `any` to silence a type error in money, auth or tenant code.
- Security-relevant tests must be *mutation-checked*: break the code on purpose, see the test fail, restore. Put "mutation-checked: …" in the notes.
- Do not run two test suites at the same time (they share SQLite tenant files).
- If the step text and `.ai/spec/` disagree, the spec wins; say so in the notes and flag the step.

**Finishing**
```bash
node .ai/trigger-ledger-update.cjs --complete=<id> --notes="what you did; deviations; tests run (names + results); security gate §24.17 result (10 items); what you could NOT verify" [--flag="what you were unsure about"]
```
- For `sensitive` and `critical` steps the script refuses notes shorter than 120 characters or without the words *tests* and *gate*.
- `review: recommended|required` steps become `review_state: pending` automatically.
- Those steps are Claude check-points (list: `.ai/claude-checkpoints.md`). After `--complete` prints the CLAUDE CHECK-POINT banner, **stop** and end your last message with exactly `STEP FINISHED — check now with Claude once, then go for the next step.` Never start the next step yourself; the owner then has Claude run the review.
- **When in doubt, flag.** `--flag="…"` on `--complete` (or `--flag-review=<id> --reason="…"` later) puts ANY step, even a routine one, in the reviewer's queue. A flagged step costs minutes; a wrong step nobody knows about costs days.
- Always flag when: a check could not run (no Docker, emulator, Windows machine, MySQL), you changed something outside the step's files, a spec rule seemed wrong or ambiguous, a test needed a workaround, or you are not sure a security rule holds.

**Stop and block (`--block=<id> --reason=…`) when** the step needs a business or security decision, depends on something that does not exist, or contradicts a BR rule.

## For the reviewer (strong model)

```bash
node .ai/trigger-ledger-update.cjs --reviews          # what is waiting, with the things to check
git log --oneline -n 20                                # one commit per step: [<id>] <title>
node .ai/trigger-ledger-update.cjs --show=<id>         # pitfalls + review_focus of the step
```
Per pending step:
1. Read the diff of the step's commit(s) against `review_focus` and `pitfalls` — and `lessons.md`.
2. Run the fast gate of `AGENTS.md` → "Testing per step" for the step (its own tests, Architecture, Security when it has routes, `lint`, `client` when it changed `clients/`, the step's `verify` list); check the step's CI run on `master` before you push your fixes. The full suite and the MySQL group run in CI after your push, not locally.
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
