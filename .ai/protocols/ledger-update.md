# Ledger update protocol

Schema: `.ai/protocols/ledger-schema.md`. Script: `node .ai/trigger-ledger-update.cjs` (run from the repo root).

## During a session

### Starting a step
```bash
node .ai/trigger-ledger-update.cjs --start=P0-S01
```
Refuses if dependencies are not done or another step is already in progress.

### Finishing a step — always, immediately (cheap, pure JSON)
```bash
node .ai/trigger-ledger-update.cjs --complete=P0-S01 --notes="What was done; deviations; follow-ups; security gate: 1✔ 2✔ 3✔ …"
```
The script marks the item done, stamps `completed_at`, appends the note, selects the next eligible step (first not-done, not-blocked item whose dependencies are done), sets `next`, `current_phase` and `current_task`, validates, and writes atomically. Then commit: `git commit -m "[P0-S01] <title>"`.

### Reviews (tiered agents)
```bash
node .ai/trigger-ledger-update.cjs --show=P1-S03                 # step + pitfalls + verify
node .ai/trigger-ledger-update.cjs --complete=P1-S03 --notes="…" --flag="not sure whether …"
node .ai/trigger-ledger-update.cjs --flag-review=P1-S03 --reason="…"
node .ai/trigger-ledger-update.cjs --reviews                     # reviewer
node .ai/trigger-ledger-update.cjs --review-pass=P1-S03 --notes="…"
node .ai/trigger-ledger-update.cjs --review-fixed=P1-S03 --notes="…"
```
`--complete` on a sensitive/critical step needs notes ≥ 120 characters that mention tests and the gate. `--start` is refused while the maximum number of required reviews is pending (`meta.review_policy`).

### Blocked
```bash
node .ai/trigger-ledger-update.cjs --block=P0-S03 --reason="Platform test X fails before any change; needs a decision"
```
Then add a `change_requests` entry in `ledger.json` (edit by hand, run `--validate`), tell the user, and stop. `--unblock=<id>` returns it to `todo`.

### Manual edits
If you must edit `ledger.json` by hand (adding a step, a change request, a note), run afterwards:
```bash
node .ai/trigger-ledger-update.cjs --task-done   # validates + saves
```

### Out-of-band changes
Small fixes outside the current step (a typo, a dependency bump, a config tweak) → add a one-line note to the **current** step (`notes`). Do not create phases, do not move `current_phase`. Big changes that span many files or phases → new todo items per `ledger-schema.md` ("Adding a step"), with the user's agreement.

## `.ai/progress.md` — ONLY on user command
Triggers: "save progress", "save ledger", "save memory", "update progress", "log progress", or similar.
```bash
node .ai/trigger-ledger-update.cjs --append-progress \
  --notes="What was built, decisions made, gotchas" \
  --files="src/worker/index.ts,tests/worker/health.test.ts"
```
Appends a timestamped block and syncs `ledger.json`. Never edit `progress.md` by hand unless the user explicitly orders it.

## Context window pressure
- At **95 %**: stop the current task. Print:
  ```text
  ⚠️ Context 95% — paused. To save and exit, the user should run:
  node .ai/trigger-ledger-update.cjs --append-progress --notes="<one-line>"
  📝 Suggested notes: [one sentence — agent fills in dynamically]
  ```
  Then wait.
- At **99 %**: stop. Do not run anything. Print:
  ```text
  ⚠️ Context 99% — save manually:
  node .ai/trigger-ledger-update.cjs --append-progress
  ```
