# Step execution protocol (how to do one ledger step well)

Works for any agent. Assumes you already read `.ai/context.md`. Project law: `.ai/plan.md`; code patterns: `.ai/SKILL.md`.

## 1. Prepare
1. `node .ai/trigger-ledger-update.cjs --status` — confirm the step id and that it is `next`.
2. `node .ai/trigger-ledger-update.cjs --show=<id>` — read goal, actions, files, pitfalls, acceptance, security, verify,
   review_focus. ("§24.17" in the script output = plan §10 security gate here.)
3. Open every `refs` section in `plan.md`, plus plan §10 and the matching SKILL.md sections. UI step → `.ai/design.md`
   and `C:\Users\Laptop Point\.claude\design-references.md`.
4. Look at the closest existing route/page/test and match it.
5. `git status` clean; `--start=<id>`.

## 2. Think first (money / stock / auth / tenant steps)
Invariant (e.g. stock = Σ movements, total = paid + due) · tenant scope of every id · concurrency (two taps, two users) ·
failure (batch all-or-nothing, refused = DB unchanged) · abuse (role, cross-tenant id, tampered totals, replay) · tests.
Unknown answer → re-read refs; still unknown → `--block` and ask.

## 3. Build
- Follow `actions` in order; copy the skeletons in SKILL.md.
- Tests first for money/stock rules (golden numbers computed by hand).
- New table/column → new migration `migrations/000N_*.sql` (never edit an applied one) + update plan §6.
- New endpoint → valibot schema, `can(perm)`, tenant-scoped SQL, failure-path + cross-tenant + permission tests.
- New dependency → only with a ledger note (why, gzip size).

## 4. Verify (foreground, read the result)
```bash
npx vitest run tests/worker/<step>.test.ts      # T1
npx vitest run tests/worker                     # T2 (impact set; whole worker suite is fine while small)
npx playwright test tests/e2e/journey.spec.ts   # T4 (extend it with the feature)
npm run check && npm run build                  # types, tests, bundle sizes
```
Then each `acceptance` item literally, the 10 checks of plan §10, 375 px + desktop for UI, Android emulator for mobile
steps (global Mobile App Testing Standard). Pre-existing failure that is not yours: do not hide it — note or block.

## 5. Close
1. `node .ai/trigger-ledger-update.cjs --complete=<id> --notes="…" [--flag="…"]` — what was done, deviations, tests
   (names + counts), gate result, what was NOT verified, follow-ups.
2. `git add -A && git commit -m "[<id>] <title>"`.
3. Report: files + reason, test counts, not-checked items, Improvement review, paste-ready prompt for the next chat.

## Multi-agent work
One step `in_progress` at a time (script enforces). Steps whose dependencies are done may run in parallel on separate
files only. Merge `ledger.json` conflicts by keeping both note entries, then `--validate`.
