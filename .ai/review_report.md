# Review Report Log

> **Rule:** Append-only. Never remove or overwrite old entries—always append new review reports by phase/step and date.

---

## 2026-12-01 — Phase P0: Checkpoint Review (`P0-S02` & `P0-S03`)

**Verdict:** PASS — ready to approve and proceed to `P0-S04`.  
No blocking defects found. Both steps satisfy their acceptance criteria, `review_focus` items, `CR-002`–`CR-005` schema/guard foundations, and applicable checks in `.ai/plan.md §10`.

### Independent Verification Run

| Check | Command | Result |
|---|---|---|
| Typecheck + T3 (parallel) | `npm run check` / `npx vitest run` | **Pass** — 7 files, 46/46 tests |
| T5 (serial) | `npx vitest run --no-file-parallelism` | **Pass** — 7 files, 46/46 tests |
| T4 (Playwright E2E, mobile 375×812 + desktop 1280×800) | `npx playwright test tests/e2e/journey.spec.ts` | **Pass** — 6/6 tests |
| Build & bundle budget | `npm run build` | **Pass** — client JS **5.03 kB gz** (≤ 60 kB), CSS **2.43 kB gz** (≤ 15 kB) |

### P0-S02 — D1 Schema (`0001_init.sql`) & Dev Seed
- **Tenant isolation & composite FKs (CR-003):** Every tenant-owned table has `tenant_id NOT NULL` with a `tenant_id`-leading index/unique constraint. Cross-tenant references are blocked at the DB layer via composite FKs and generated discriminators.
- **Transaction-time rollback guard (CR-002):** `rejected_business_actions` (`CONSTRAINT business_precondition CHECK (0)`) aborts an entire `DB.batch()` on stale preconditions; proven in `tests/worker/atomic.test.ts` on real `workerd` D1.
- **Numeric bounds & valuation invariants (CR-004):** `STRICT` `INTEGER` money/qty, exact q3 conversion and half-up rounding CHECKs, `stock = 0` vs `stock < 0` `stock_value` invariants, and base-unit preservation triggers.
- **Reversals, replacements & replay (CR-005):** `due_transactions`, `expenses`, and `operation_requests` enforce single full reversals, same-day replacement of attributable voids, and scoped replay keys.
- **Seed & local-only hygiene:** `scripts/seed.sql` uses 4 distinct 16-byte salts with 100k PBKDF2-SHA256 hashes; `package.json` and `wrangler.jsonc` lock D1 commands to `--local` / `remote: false`.
- **Forward notes (non-blocking):** `operation_requests.actor_scope` hardcodes `'subscription.renew'` as the only platform-scoped operation; `tenants.logo` prefix/40 KB cap must be enforced in Valibot at `P2-S01`.

### P0-S03 — Host Parsing & Tenant Detection Middleware
- **Host parsing parity:** `src/worker/middleware/host.ts` matches the reserved list and subdomain regex in `plan §4` and `0001_init.sql`; loopback is accepted only when `ROOT_DOMAIN === 'localhost'`; empty `ROOT_DOMAIN` fails closed.
- **No client-spoofed tenant:** `resolveHost` and `resolveTenant` ignore `X-Forwarded-Host`, `X-Tenant-Id`, and query parameters (`tests/worker/host.test.ts`).
- **Scoped responses & SPA behavior:** Unknown tenant API calls return `404 TENANT_NOT_FOUND` while SPA navigation loads; `/api/health` projects only `{ ok: true, tenant: subdomain }` on tenant hosts with security headers.
- **Forward notes (non-blocking):** Remember `plan §4` middleware order (`host` → `auth` → `tenant` → `guard`) when adding `P0-S04`; `tests/worker/host.test.ts` could add explicit boundary cases (2-char, 33-char, leading/trailing `-`, lowercased `subdomain` assertion); `tests/e2e/serve.mjs` leaves `.wrangler/e2e-*` temp dirs (gitignored).

## 2026-12-01 — Phase P0: P0-S04 verification

- Targeted Workerd command `npx vitest run tests/worker/auth.test.ts tests/worker/host.test.ts tests/worker/seed.test.ts` passed 25/25. TypeScript and the full Workerd suite passed via `npm run check` (51/51).
- Chromium command `npx playwright test tests/e2e/auth.spec.ts tests/e2e/journey.spec.ts` passed 8/8 at 375×812 and 1280×800 with fresh local D1. Covered host-only HttpOnly cookies, session survival across reload, and logout.
- Build passed with 5.03 kB JS and 2.43 kB CSS gzip. Local test startup required loopback access.
- P0-S04 was already implemented in a070c8c. Its required review and CR-006 remain open. Production-origin enforcement, cookie prefix, absolute expiry, pruning and independent rate-limit scopes still require review. Tenant guard mutation was not run.
