# Project Context — Shop POS & Inventory SaaS

**Read at every session start, together with `.ai/ledger.json` (source of truth for what is next).**

## What it is
Multi-tenant, mobile-first POS + inventory for small shops (grocery, pharmacy, pipe-fittings/sanitary, electronics).
Each shop = tenant with its own subdomain. Super admin adds tenants, subdomains and monthly/yearly subscriptions.
One SPA dashboard for web and the Android app (TWA). Very simple, very fast, very light. Full design law: `.ai/plan.md`.

## Stack
One Cloudflare Worker: **Hono** API + **Vite**-built **Preact** SPA (Workers Static Assets, SPA mode) · **D1** (one DB,
`tenant_id` on every tenant table) · Tailwind v4 · `@preact/signals` · `preact-iso` · `valibot` (shared schemas) ·
`motion` vanilla `animate()` · Vitest + `@cloudflare/vitest-pool-workers` · Playwright · Bubblewrap TWA.

## Files that matter
| File | Purpose |
|---|---|
| `.ai/ledger.json` | steps, current task, decisions, change requests — **wins over everything else** |
| `.ai/plan.md` | architecture, hosts, schema, roles, security gate (§10), testing (§11), roadmap, open questions (§13) |
| `.ai/SKILL.md` | how to write code here: patterns, skeletons, conventions, commands |
| `.ai/design.md` | design ledger (tokens, components, motion decisions) — update with every UI step |
| `.ai/progress.md` | append-only history; written **only** on the user's save command via the script |
| `.ai/protocols/*` | ledger update, step execution, agent tiers, schema |
| `AGENTS.md` | short entry point for any agent + parallel-test exclusion list |

## §0 Agent loop (every step)
1. `node .ai/trigger-ledger-update.cjs --status` → `--show=<id>`; read the step's `refs` in `plan.md` and `SKILL.md`.
2. `--start=<id>`. Think first for money/stock/auth/tenant steps: invariant, tenant scope, concurrency, failure, abuse, tests.
3. Build the smallest correct thing (ponytail ladder). Tests first for money/stock rules.
4. Verify: T1 + T2 + T4 (plan §11); security gate plan §10 (10 checks); 375 px + desktop for UI; emulator for mobile steps.
5. `--complete=<id> --notes="what; deviations; tests (names + counts); gate 1–10; NOT verified"`; commit `[<id>] <title>`.
6. Report: changed files with reason, exact test counts, what was not checked, an **Improvement review**
   (good / could be better ranked by impact+effort / improved now / added to ledger), and a short paste-ready prompt for the next chat.

Note: the script's `--show` mentions "§24.17", "pint, phpstan" — those are from its origin project. Here they mean
**plan §10 security gate** and **`npm run check`** (tsc + vitest).

## Hard rules
- Every tenant query uses `c.var.tenantId` — never a tenant id from the client. Super-admin routes only on the admin host.
- Money = integer paisa; qty = integer thousandths (q3); dates = unix `created_at` + tenant-local `biz_date`.
- One `DB.batch()` per business action; guarded updates for stock/void/counters; `client_ref` idempotency on invoices.
- Never hard-delete history rows (soft `is_active=0`); voids with reason + audit log.
- Server recomputes all totals; permissions checked server-side (plan §7), fail closed.
- Bundle budget: first-load JS ≤ 60 KB gz, CSS ≤ 15 KB gz. No new dependency without a ledger note saying why.
- Do not invent business rules (price, stock, tax, discount, due, subscription): use plan §13 defaults, ask the user.
- Never run migrations/tests against remote D1. `wrangler d1 ... --remote` and `wrangler deploy` only with the user's yes.
- Mobile UI is the primary target; check 375 px first, then desktop.

## Production architecture review (2026-12-01)

Read the applicable `change_requests` in the ledger before the affected step. Resolve unsafe draft guidance in the step's implementation and update its referenced design at that point. The review supports the single-Worker, single-D1 and Android TWA pilot architecture.

- **P0-S01:** CR-001 covers the current Workers/Vitest setup, local test isolation and inherited tooling references.
- **P0-S02 / money and stock:** CR-002–005 cover in-transaction rejection, tenant-aware FKs, exact quantities and valuation, and durable replay and reversals. Never ship the draft's post-batch guard or split void. Check concurrency and failed-write invariants in workerd.
- **Auth and subscriptions:** CR-006–007 cover host-bound login, privileged account protection, write-origin checks and subscription-safe session endpoints.
- **Mobile/POS:** CR-008–009 cover identity-scoped drafts, online checkout recovery, stable receipt reprints, signed TWA and real device/printer tests.
- **Reports and go-live:** CR-010–012 cover measured D1 capacity, release order and recovery, and the outstanding shop/reporting requirements. Resolve pilot scope before claiming pharmacy expiry tracking, direct Bluetooth printing or offline posting.

Q2/Q3, refund/advance handling, subscription terms and pharmacy/printing scope remain owner decisions. These findings are recorded against existing steps and the review itself does not complete a roadmap step.

## Status
Planning done 2026-12-01 (no code yet). Next: P0-S01 scaffold. See ledger `current_task`.
