# Progress Log — Shop POS & Inventory SaaS

This file is an append-only history. The live state is in `ledger.json`.
Detail blocks are added when an AI agent runs:

```
node .ai/trigger-ledger-update.cjs --append-progress --notes="..."
```

---

## 2026-11-30 18:29 UTC — Phase P0: Scaffold Vite + Preact + Hono worker + D1 + tests

**Status**: 🔄 in progress
**Next action**: Do step P0-S01 — start with: git init; .gitignore (node_modules, .wrangler, dist, .dev.vars); first commit of .ai/ and AGENTS.md

### Notes
- Planning/bootstrap session (no code yet).
- Wrote .ai/plan.md (architecture, hosts + tenant detection, D1 schema, roles matrix, UX direction, receipts, security gate, testing tiers, roadmap P0-P9, open questions Q1-Q7, backlog).
- Wrote context.md, SKILL.md (code patterns), design.md (design ledger), lessons.md, AGENTS.md; ledger.json v2.1 with 30 steps and decisions D-001..D-008.
- Key decisions: one Worker (Hono + SPA assets) + one D1; app.<root> as the single TWA origin; integer paisa + q3 qty + tenant biz_date; stock_movements as the stock ledger; hashed opaque sessions; voids not deletes; Preact + Tailwind v4 for the 60 KB budget.
- Adapted protocols (step-execution, agent-tiers, ledger-schema) from the origin Laravel project to this stack.

### Files changed
- `.ai/plan.md`
- `.ai/context.md`
- `.ai/SKILL.md`
- `.ai/design.md`
- `.ai/ledger.json`
- `.ai/lessons.md`
- `AGENTS.md`
- `.ai/protocols/step-execution.md`

---

## 2026-11-30 23:41 UTC — Phase P0: D1 schema migration 0001 + dev seed

**Status**: 🔄 in progress
**Next action**: Do step P0-S02 — start with: Write migrations/0001_init.sql from plan §6; PRAGMA foreign_keys is on in D1 by default — keep FK order valid

### Notes
P0-S01: Vite serves Preact SPA and Hono health/JSON 404 on workerd with local-only D1. Node 22.22.0. Pins: Hono 4.13.23, Preact 11.2.0, Vite 8.4.0, Cloudflare Vite 1.70.2, Wrangler 4.169.1, Vitest 4.1.12, Workers Vitest 1.10.1, TypeScript 5.9.3, Tailwind 4.3.5, Playwright 1.65.1; all remaining pins in package.json and lockfile. New dependencies are planned scaffold layers plus Node types for tool configs. T1 health 3 pass after expected RED (missing health and JSON 404); T2/T3/T5 5 each including local D1 read/write and per-file isolation; npm run check passes. T4: 4 Chromium cases (375x812 and 1280x800; localhost and demo.localhost), initial blank SPA RED; dedicated ephemeral E2E state on 5174. Default Vite 5173 and built preview health/SPA verified at both hosts, plus CSP, Referrer-Policy and nosniff on built HTML. Client gzip JS 5.03 kB, CSS 2.43 kB. Gate 1 exempt (no tenant routes); 2 public health only; 3–8 exempt (no business writes, money or credentials); 9–10 verified scoped responses, headers and output. Windows sandbox needed local loopback access for workerd. Lockfile validated with npm ci dry run; GitHub Actions workflow added, hosted CI not yet run. Migration and seed commands wired for P0-S02. CR-001 scaffold portion done; UI portability portion remains at P0-S06.

### Files changed
- `.ai/SKILL.md`
- `.ai/context.md`
- `.ai/design.md`
- `.ai/ledger.json`
- `.ai/plan.md`
- `.ai/protocols/agent-tiers.md`
- `.ai/protocols/ledger-schema.md`
- `.ai/protocols/ledger-update.md`
- `.ai/protocols/step-execution.md`
- `.ai/trigger-ledger-update.cjs`
- `.github/workflows/ci.yml`
- `.gitignore`
- `.nvmrc`
- `index.html`
- `package-lock.json`
- `package.json`
- `playwright.config.ts`
- `public/_headers`
- `src/client/main.tsx`
- `src/client/styles.css`
- `src/worker/env.ts`
- `src/worker/index.ts`
- `tests/e2e/journey.spec.ts`
- `tests/worker/d1-isolation.test.ts`
- `tests/worker/d1.test.ts`
- `tests/worker/health.test.ts`
- `tsconfig.json`
- `vite.config.ts`
- `vitest.config.ts`
- `wrangler.jsonc`

---

## 2026-12-01 00:21 UTC — Phase P0: Host parsing + tenant detection middleware

**Status**: 🔄 in progress
**Next action**: Do step P0-S03 — start with: src/worker/middleware/host.ts: parse Host against ROOT_DOMAIN (prod) and *.localhost (dev); lower-case; strip port; reserved list from plan §4

### Notes
P0-S02: local STRICT baseline with composite tenant/type foreign keys, platform scope, invoice/unit/value checks, rejecting D1 batch preconditions, scoped replay, due allocations/reversals and expense corrections. Plan §§5–6 and SKILL §5 now define exact decimals, extended value, conservative void eligibility and transaction-time checks. The isolated Wrangler migration and seed passed (47 and 6 commands, 4 fixture accounts, foreign_key_check empty, 3000 q3 and 100 paisa opening value). T1 targeted tests 21/21; T2/T3 parallel and T5 serial 26/26 each, TypeScript and build green (5.03 kB JS and 2.43 kB CSS gzip). Draft reproduced cross-tenant and unsafe money writes. Seven checks rejected a disposable mutation (invoice totals, due party, invoice replay, platform login and barcode uniqueness, quantity conversion and rollback guard); unchanged baseline passed. Workerd tested simultaneous sale, payment, void and last-admin changes, mid-batch failure and duplicate replay. T4 Chromium 4/4 on both hosts at 375x812 and 1280x800; seeded Vite/Chromium also read migration count, demo tenant, accounts and exact opening stock through the local explorer at both widths. Security gate 1 schema/fixture isolation verified, 2 public health only so business permissions await routes, 3 strict DB checks and rollback verified with API parsing pending, 4 exact schema arithmetic and snapshots verified with feature valuation tests pending, 5 race guard verified, 6 replay scope and rollback verified with HTTP actor/hash checks pending, 7 session scope verified with cookie lifecycle pending, 8 fixture PBKDF2 independently derived with real login/rate limits pending, 9–10 existing responses and headers unchanged and browser smoke passes. CR-002–005 accepted with remaining route, full valuation, receipt and retry verification listed in the ledger. No production data or deployment.

### Files changed
- `.ai/SKILL.md`
- `.ai/context.md`
- `.ai/ledger.json`
- `.ai/plan.md`
- `tsconfig.json`
- `vitest.config.ts`
- `migrations/0001_init.sql`
- `scripts/hash.mjs`
- `scripts/seed.sql`
- `tests/setup.ts`
- `tests/worker/atomic.test.ts`
- `tests/worker/schema.test.ts`
- `tests/worker/seed.test.ts`

---

## 2026-12-01 09:03 UTC — Phase P0: Auth: PBKDF2, sessions, login/logout/me, rate limit, role guard

**Status**: 🔄 in progress
**Next action**: Do step P0-S04 — start with: lib/password.ts (hash/verify PBKDF2 100k, timingSafeEqual) with tests

### Notes
P0-S03: classify configured host authority, ignore forwarded host and tenant hints, look up tenant by indexed subdomain, set host/tenant context, and return only the public slug on tenant health. Unknown tenants get JSON 404 while SPA navigation works. Loopback is accepted only in local config. Workerd host tests 19/19, including two tenants and six route tests observed failing before middleware. TypeScript and parallel/serial suites 46/46 each. Chromium T4 6/6 (375x812 and 1280x800) on fresh migrated and seeded D1. Increased Playwright boot timeout to include local schema setup after initial timeout. Build 5.03 kB JS and 2.43 kB CSS gzip. Gate 1 indexed host lookup and hints ignored; 2 public health only; 3–8 no writes, money, sessions or passwords in this step; 9–10 explicit public projection, generic errors and existing headers verified. Production ingress and authenticated tenant binding remain future checks. Browser run keeps disposable state under ignored .wrangler.

### Files changed
- `.ai/ledger.json`
- `.ai/plan.md`
- `playwright.config.ts`
- `src/worker/env.ts`
- `src/worker/index.ts`
- `tests/e2e/journey.spec.ts`
- `tests/worker/health.test.ts`
- `vite.config.ts`
- `src/worker/middleware/host.ts`
- `src/worker/middleware/tenant.ts`
- `tests/e2e/serve.mjs`
- `tests/worker/host.test.ts`

---

## 2026-12-01 13:06 UTC — Phase P0: Tenant status + subscription gate

**Status**: 🔄 in progress
**Next action**: Do step P0-S05 — start with: tenant middleware: status suspended → 403 TENANT_SUSPENDED (except /api/auth/me so the UI can explain)

### Notes
Implemented host-scoped login, me and logout, PBKDF2-SHA256, hashed rotating sessions with sliding expiry, normalized per-IP/login limit and role guard. Tests: 29/29 targeted workerd, 51/51 npm check, 8/8 Chromium (375x812 and 1280x800), build 5.03 kB JS and 2.43 kB CSS gzip. Security gate 1 host/session scope and cross-tenant denial tested; 2 public credential endpoints, authenticated me and fail-closed permission matrix; 3 Valibot before writes, denied credentials update only the rate-limit record; 4 no money or quantity operations; 5 session rotation/reset atomic with current account and tenant rechecked; 6 no business replay operations; 7 token digest, cookie isolation, expiry and logout verified; 8 salted PBKDF2, constant-time verification and normalized throttling; 9 projected DTOs and generic errors; 10 existing headers verified by neighbouring suite, no stored URL inputs. Direct denial verified on the intact Worker. Deliberate tenant-guard removal, production ingress and independent P0-S04 review remain unverified. Subscription grace stays at P0-S05.

### Files changed
- `src/worker/index.ts`
- `src/worker/env.ts`
- `src/worker/lib/password.ts`
- `src/worker/lib/session.ts`
- `src/worker/middleware/auth.ts`
- `src/worker/middleware/tenant.ts`
- `src/worker/middleware/guard.ts`
- `src/worker/routes/auth.ts`
- `src/shared/roles.ts`
- `tests/worker/auth.test.ts`
- `tests/e2e/auth.spec.ts`

---

## 2026-12-01 15:29 UTC — Phase P0: Tenant status + subscription gate

**Status**: 🔄 in progress
**Next action**: Do step P0-S05 — start with: tenant middleware: status suspended → 403 TENANT_SUSPENDED (except /api/auth/me so the UI can explain)

### Notes
P0-S04 was already committed at a070c8c. Read the P0-S02/P0-S03 checkpoint and appended fresh P0-S04 verification: targeted workerd 25/25, npm check 51/51, Chromium 8/8 at 375x812 and 1280x800, build 5.03 kB JS and 2.43 kB CSS gzip. Required review remains pending under CR-006. Tenant guard mutation and production ingress were not verified. Next ledger step P0-S05.

### Files changed
- `review_report.md`
- `.ai/ledger.json`

---

## 2026-12-01 17:49 UTC — Phase P0: App shell: design tokens, layout, router, login, i18n, dark mode

**Status**: 🔄 in progress
**Next action**: Do step P0-S06 — start with: Design first: tokens in styles.css @theme (light+dark), type scale, spacing; write them into .ai/design.md

### Notes
P0-S05 verified: Dhaka date boundaries, seven-day grace and read-only session access on shop/app hosts. Suspension allows status and logout without sliding expiry. Workerd 27 targeted and 62 full, Chromium 12 across mobile and desktop. Independent review passed after the suspended-renewal fix. Production configuration preserved. CR-007 renewal remains open.

### Files changed
- `src/worker/middleware/tenant.ts`
- `src/worker/middleware/auth.ts`
- `src/worker/lib/dates.ts`
- `tests/worker/subscription.test.ts`
- `tests/e2e/subscription.spec.ts`
- `tests/e2e/serve.mjs`
- `vite.config.ts`
- `vitest.config.ts`
- `.ai/plan.md`

---

## 2026-12-01 17:56 UTC — Phase P0: PWA: manifest, icons, service worker (app shell)

**Status**: 🔄 in progress
**Next action**: Do step P0-S07 — start with: public/manifest.webmanifest (name from Q1, start_url /, display standalone, theme colour from tokens, maskable icons)

### Notes
P0-S06 responsive Sellora shell verified: Chromium shell 10/10 and integration 22/22; zero initial layout shift for the three sign-in variants. TypeScript and Workerd 62/62; build within budget. Android emulator WebView login, Sell navigation and sign-out passed. Evidence: .wrangler/p0-s06-evidence/android-login.png and android-shell.png. Review fixed session retry and current-page labeling.

### Files changed
- `.ai/design.md`
- `.ai/plan.md`
- `src/client/main.tsx`
- `src/client/styles.css`
- `tests/e2e/shell.spec.ts`
- `review_report.md`

---

## 2026-12-01 17:58 UTC — Phase P1: Tenants: create with subdomain + first shop admin, edit, suspend

**Status**: 🔄 in progress
**Next action**: Do step P1-S01 — start with: routes/admin/tenants.ts: GET list (search, status, expiring), POST create (tenant + shop_admin in one batch), PATCH edit, POST suspend/activate

### Notes
P0-S07 PWA verified: Chromium native installability with zero reported issues, offline shell with network-only API and R2, and explicit update with second-tab continuity. Targeted Chromium 4/4, integrated Chromium 22/22 and full Workerd 62/62. Android WebView emulator offline reload passed; Android Chrome install remains unverified. Final gzip JS 18.87 kB, CSS 3.87 kB. Next P1-S01 tenant management.

### Files changed
- `public/manifest.webmanifest`
- `public/icons`
- `public/sw.js`
- `public/_headers`
- `vite.config.ts`
- `index.html`
- `src/client/components/pwa-update.tsx`
- `src/client/main.tsx`
- `playwright.pwa.config.ts`
- `tests/pwa`
- `review_report.md`

---

## 2026-12-01 18:06 UTC — Phase P1: Subscriptions: extend monthly/yearly, history, admin dashboard

**Status**: 🔄 in progress
**Next action**: Do step P1-S02 — start with: POST /api/admin/tenants/:id/subscription: guard current period and actor, then commit renewal, payment, audit and subscription.renew replay record together (pla

### Notes
P1-S01 tenant management committed after independent review. Targeted Workerd 32/32 and full 67/67, Chromium 24/24 including both tenant journeys, build 22.98 kB JS and 4.68 kB CSS gzip. Local provisioning, both shop entry hosts, suspension and reactivation verified. Production auth hardening remains open. Next P1-S02 renewal.

### Files changed
- `src/worker/routes/admin/tenants.ts`
- `src/shared/shop-code.ts`
- `src/client/pages/admin`
- `tests/worker/admin-tenants.test.ts`
- `tests/e2e/admin-tenants.spec.ts`
- `review_report.md`

---

## 2026-12-01 22:57 UTC — Phase P2: Shop profile & receipt settings

**Status**: 🔄 in progress
**Next action**: Do step P2-S01 — start with: GET/PATCH /api/settings (shop_admin); subdomain and subscription fields not editable here

### Notes
P1-S02 renewal, history and dashboard complete. Atomic current-period extension and audit/replay were verified in 13 targeted and 72 P1 Workerd checks, plus 28 Chromium checks including reload and cross-tab retry recovery. Bundle within budget. CR-007 accepted; production auth review still open. Next P2-S01 has an uncommitted Worker draft.

### Files changed
- `src/worker/routes/admin/subscriptions.ts`
- `src/client/pages/admin/subscriptions.tsx`
- `src/client/pages/admin/dashboard.tsx`
- `tests/worker/admin-subscriptions.test.ts`
- `tests/e2e/admin-subscriptions.spec.ts`
- `.ai/plan.md`
- `review_report.md`

---

## 2026-12-02 00:41 UTC — Phase P2: Users & roles within a shop

**Status**: 🔄 in progress
**Next action**: Do step P2-S02 — start with: routes/users.ts CRUD (no hard delete); role super_admin never assignable here

### Notes
P2-S01 settings and live receipt preview verified. Workerd 11 targeted and 75 full; Chromium 8 at both widths; TypeScript and build passed. Independent review fixed metadata-only logo acceptance. Next P2-S02 shop users and roles.

### Files changed
- `src/worker/routes/settings.ts`
- `src/shared/settings.ts`
- `src/shared/logo.ts`
- `src/client/pages/settings`
- `tests/worker/settings.test.ts`
- `tests/e2e/settings.spec.ts`
- `review_report.md`

---

## 2026-12-02 09:25 UTC — Phase P3: Catalog items CRUD (category, brand, unit, attribute + values)

**Status**: 🔄 in progress
**Next action**: Do step P3-S01 — start with: routes/catalog.ts: GET ?type=, POST, PATCH, DELETE (409 IN_USE when referenced)

### Notes
P2-S02 staff administration and self-service credentials verified. Targeted Workerd 12/12, full parallel and serial 79/79, Chromium 10/10 at both widths, build within budget. Independent review fixed stale-form permissions. Next P3-S01; P4-S01 also now eligible.

### Files changed
- `src/worker/routes/users.ts`
- `src/client/pages/users`
- `tests/worker/users.test.ts`
- `tests/e2e/users.spec.ts`
- `review_report.md`

---

## 2026-12-02 17:21 UTC — Phase P3: Product create/edit with variants, units, barcode, opening stock

**Status**: 🔄 in progress
**Next action**: Do step P3-S02 — start with: routes/products.ts: POST (product + variants + opening stock_movements in one batch), PATCH, deactivate; GET detail

### Notes
Completed P3-S01 catalog CRUD and P4-S01 customer and supplier management in parallel. Catalog setup includes starter units and protected variant references. Party creation atomically records opening balances and ledger entries. Both features recover interrupted creates and reject queued writes past the tenant-local day. Verified TypeScript, Workerd 93/93 serial with the installed runner, Chromium 18/18 across mobile and desktop, and the production build within budget. Catalog commit 01e122d precedes the parties commit containing this save. Next P3-S02 integrates the catalog quick-add into the product form.

### Files changed
- `.ai/design.md`
- `.ai/ledger.json`
- `.ai/plan.md`
- `migrations/0002_catalog_integrity.sql`
- `src/client/i18n/bn.ts`
- `src/client/i18n/en.ts`
- `src/client/pages/catalog/catalog.css`
- `src/client/pages/catalog/copy.ts`
- `src/client/pages/catalog/index.tsx`
- `src/client/pages/catalog/quick-add.tsx`
- `src/client/pages/parties/index.tsx`
- `src/client/pages/parties/labels.ts`
- `src/client/pages/parties/parties.css`
- `src/client/pages/parties/party-panel.tsx`
- `src/client/pages/workspace.tsx`
- `src/shared/catalog.ts`
- `src/shared/parties.ts`
- `src/shared/roles.ts`
- `src/worker/index.ts`
- `src/worker/lib/dates.ts`
- `src/worker/routes/admin/tenants.ts`
- `src/worker/routes/catalog.ts`
- `src/worker/routes/parties.ts`
- `tests/e2e/catalog.spec.ts`
- `tests/e2e/parties.spec.ts`
- `tests/worker/business-day.test.ts`
- `tests/worker/catalog.test.ts`
- `tests/worker/parties.test.ts`

---

## 2026-12-03 04:10 UTC — Phase P3: Product list: search, filters, barcode scan, quick price edit

**Status**: 🔄 in progress
**Next action**: Do step P3-S03 — start with: GET /api/products?q=&category=&low=1&page=

### Notes
Completed three parallel steps: P3-S02 product editing, variants and opening stock (d192de1); P4-S02 due payments, reversals and statements (433f990); and P7-S01 expenses and corrections. Shared request cancellation prevents a late write after a confirmed closure. TypeScript and build passed, Workerd 111/111 serial, Chromium 36/36 across both viewports, plus 2/2 focused variant rename checks. Next P3-S03. P5-S01 also has its listed prerequisites complete.

### Files changed
- `.ai/design.md`
- `.ai/ledger.json`
- `.ai/plan.md`
- `migrations/0003_product_purchase_price.sql`
- `migrations/0004_operation_cancellations.sql`
- `src/client/i18n/bn.ts`
- `src/client/i18n/en.ts`
- `src/client/pages/expenses/copy.ts`
- `src/client/pages/expenses/expenses.css`
- `src/client/pages/expenses/index.tsx`
- `src/client/pages/expenses/pending.ts`
- `src/client/pages/parties/index.tsx`
- `src/client/pages/parties/labels.ts`
- `src/client/pages/parties/party-panel.tsx`
- `src/client/pages/parties/statement.css`
- `src/client/pages/parties/statement.tsx`
- `src/client/pages/products/form.tsx`
- `src/client/pages/products/index.tsx`
- `src/client/pages/products/labels.ts`
- `src/client/pages/products/products.css`
- `src/client/pages/workspace.tsx`
- `src/shared/dues.ts`
- `src/shared/expenses.ts`
- `src/shared/products.ts`
- `src/worker/index.ts`
- `src/worker/lib/operation-cancellations.ts`
- `src/worker/routes/dues.ts`
- `src/worker/routes/expenses.ts`
- `src/worker/routes/parties.ts`
- `src/worker/routes/products.ts`
- `tests/e2e/dues.spec.ts`
- `tests/e2e/expenses.spec.ts`
- `tests/e2e/products.spec.ts`
- `tests/worker/dues.test.ts`
- `tests/worker/expenses.test.ts`
- `tests/worker/operation-cancellations.test.ts`
- `tests/worker/products.test.ts`

---

## 2026-12-03 10:39 UTC — Phase P5: Stock adjustments (damage, loss, manual) and stock history

**Status**: 🔄 in progress
**Next action**: Do step P5-S02 — start with: POST /api/stock/adjust (manager+) → movement + variant stock + audit in one batch

### Notes
P3-S03 completed in 7946d9b. Workerd product search over 2,000 products peaked at 29 ms by name and 90 ms by barcode in the isolated run; parallel name peak was 182 ms. Chromium passed 18 product and journey tests across mobile and desktop. P5-S01 added purchase entry and guarded voids with weighted stock valuation, supplier balances and retry recovery. Full Workerd suite passed 119 tests; four purchase Chromium tests passed at both project widths combined. Screenshots are in test-results. Android emulator and physical camera were unavailable. P4 was already complete. Next: P5-S02 stock adjustments and history.

### Files changed
- `.ai/design.md`
- `.ai/ledger.json`
- `src/client/components/scanner.css`
- `src/client/components/Scanner.tsx`
- `src/client/i18n/bn.ts`
- `src/client/i18n/en.ts`
- `src/client/pages/products/draft.ts`
- `src/client/pages/products/form.tsx`
- `src/client/pages/products/index.tsx`
- `src/client/pages/products/labels.ts`
- `src/client/pages/products/list.tsx`
- `src/client/pages/products/products.css`
- `src/client/pages/products/quick-price.tsx`
- `src/client/pages/purchases/copy.ts`
- `src/client/pages/purchases/entry.tsx`
- `src/client/pages/purchases/index.tsx`
- `src/client/pages/purchases/purchases.css`
- `src/client/pages/workspace.tsx`
- `src/shared/products.ts`
- `src/shared/purchases.ts`
- `src/worker/index.ts`
- `src/worker/lib/stock.ts`
- `src/worker/routes/products.ts`
- `src/worker/routes/purchases.ts`
- `tests/e2e/products.spec.ts`
- `tests/e2e/purchases.spec.ts`
- `tests/worker/product-list.test.ts`
- `tests/worker/purchases.test.ts`

---

## 2026-12-03 19:19 UTC — Phase P5: Low-stock list and reorder helper

**Status**: 🔄 in progress
**Next action**: Do step P5-S03 — start with: GET /api/stock/low

### Notes
P5-S02 completed in 882164d (POST /api/stock/adjust with weighted-average removal valuation, allow_negative_stock guard, replay, audit_logs; GET /api/stock/:variantId/history; StockAdjustSheet and StockHistorySheet on product list and detail pages). P5-S03 implemented and verified: GET /api/stock/low ordered by deficit (hiding purchasePrice from salesman), LowStock page (/stock/low) with multi-select Create purchase prefill into /purchases, and Home dashboard low-stock badge count. Full Workerd suite 24 files (124/124) passed, Chromium E2E stock + purchases (10/10 at 375x812 and 1280x800) passed, tsc and vite build (17.07 kB JS / 4.12 kB CSS gz) passed. Note: P5-S03 ledger start/complete was blocked by the 3-pending-review cap (P0-S04, P5-S01, P5-S02); run --reviews before marking P5-S03 done in ledger.json.

### Files changed
- `src/client/pages/products/form.tsx` — modified
- `src/client/pages/products/list.tsx` — modified
- `src/client/pages/stock/adjust-sheet.tsx` — created
- `src/client/pages/stock/copy.ts` — created
- `src/client/pages/stock/stock.css` — created
- `src/shared/stock.ts` — created
- `src/worker/index.ts` — modified
- `src/worker/lib/stock.ts` — created
- `src/worker/routes/stock.ts` — created
- `tests/e2e/stock.spec.ts` — created
- `tests/worker/stock.test.ts` — created
- `src/client/i18n/bn.ts` — modified
- `src/client/i18n/en.ts` — modified
- `src/client/pages/purchases/copy.ts` — created
- `src/client/pages/purchases/entry.tsx` — created
- `src/client/pages/purchases/index.tsx` — created
- `src/client/pages/purchases/purchases.css` — created
- `src/client/pages/workspace.tsx` — modified
- `src/shared/purchases.ts` — created
- `src/worker/routes/purchases.ts` — created
- `tests/e2e/purchases.spec.ts` — created
- `tests/worker/purchases.test.ts` — created
- `ai/design.md` — modified (unstaged)
- `src/client/lib/store.ts` — modified (unstaged)
- `wrangler.jsonc` — modified (unstaged)
- `src/client/pages/stock/low.tsx` — untracked

---

## 2026-12-03 19:52 UTC — Phase P6: POS sale: cart, price change, discount, cash/digital, due, idempotent checkout

**Status**: 🔄 in progress
**Next action**: Do step P6-S01 — start with: GET /api/pos/catalog (+version) for the client cache

### Notes
Resolved P5-S02 and P5-S03 stock review findings, completed runtime verification for P5-S01/P5-S02/P5-S03 (Workerd parallel and serial 24 files 125/125, mutation checks on purchase.manage and stock.adjust, Chromium stock+purchases 12/12 at 375x812 and 1280x800, vite build 17.07 kB JS / 4.12 kB CSS gz), passed P5-S01 and fixed P5-S02 reviews, and completed P5-S03 in ledger.json. Phase P5 complete; next P6-S01.

### Files changed
- `src/client/i18n/bn.ts` — modified
- `src/client/i18n/en.ts` — modified
- `src/client/lib/store.ts` — modified
- `src/client/pages/purchases/entry.tsx` — modified
- `src/client/pages/purchases/index.tsx` — modified
- `src/client/pages/stock/low.tsx` — created
- `src/client/pages/workspace.tsx` — modified
- `src/worker/routes/stock.ts` — modified
- `tests/e2e/stock.spec.ts` — modified
- `tests/worker/stock.test.ts` — modified
- `ai/ledger.json` — modified (unstaged)
- `review_report.md` — modified (unstaged)
- `src/client/pages/products/form.tsx` — modified (unstaged)
- `src/client/pages/stock/adjust-sheet.tsx` — modified (unstaged)
- `src/client/pages/stock/copy.ts` — modified (unstaged)
- `src/shared/stock.ts` — modified (unstaged)
- `wrangler.jsonc` — modified (unstaged)

---

## 2026-12-04 01:50 UTC — Phase P8: Dashboard (today at a glance)

**Status**: 🔄 in progress
**Next action**: Do step P8-S01 — start with: GET /api/dashboard — a few indexed aggregate queries batched

### Notes
Completed full Phase P6 (P6-S01..P6-S04): POS catalog cache and 5-tap mobile checkout (61cf896), custom item and POS quick-add product via parallel subagent (df16be1), receipt print 58mm/80mm/A4 templates via parallel subagent (5172e16), and sales list, detail, and guarded void via parallel subagent. Verified full Workerd parallel and serial suites (26 files, 133/133 tests), pos.void mutation check, Chromium E2E across pos+print+sales (10/10 at 375x812 and 1280x800), and vite build (17.11 kB index JS / 4.17 kB CSS gz). Next: Phase P8 (P8-S01) after required reviews (P0-S04*, P6-S01*, P6-S04*).

### Files changed
- `src/client/pages/print/copy.ts` — created
- `src/client/pages/print/index.tsx` — created
- `src/client/pages/print/print.css` — created
- `src/client/pages/workspace.tsx` — modified
- `src/client/styles.css` — modified
- `tests/e2e/print.spec.ts` — created
- `src/client/lib/cart.ts` — created
- `src/client/pages/pos/copy.ts` — created
- `src/client/pages/pos/index.tsx` — created
- `src/client/pages/pos/pos.css` — created
- `src/shared/sales.ts` — created
- `src/worker/routes/sales.ts` — created
- `tests/e2e/pos.spec.ts` — created
- `tests/worker/sales.test.ts` — created
- `src/worker/index.ts` — modified
- `src/worker/lib/stock.ts` — modified
- `src/worker/routes/pos.ts` — created
- `review_report.md` — modified
- `src/client/pages/purchases/entry.tsx` — modified
- `src/client/pages/stock/copy.ts` — modified
- `src/client/pages/stock/low.tsx` — modified
- `src/shared/stock.ts` — modified
- `src/worker/routes/stock.ts` — modified
- `tests/e2e/stock.spec.ts` — modified
- `tests/worker/stock.test.ts` — modified
- `src/client/pages/products/form.tsx` — modified
- `src/client/pages/stock/adjust-sheet.tsx` — modified
- `ai/ledger.json` — modified (unstaged)
- `src/client/i18n/bn.ts` — modified (unstaged)
- `src/client/i18n/en.ts` — modified (unstaged)
- `wrangler.jsonc` — modified (unstaged)
- `src/client/pages/sales/` — untracked
- `tests/e2e/sales.spec.ts` — untracked
- `tests/worker/void.test.ts` — untracked

---

## 2026-12-08 21:29 UTC — Phase P6: Daily khata: instant sale form, change calculator, all-sales list (today/week/month)

**Status**: 🔄 in progress
**Next action**: Do step P6-S05 — start with: Think first: an instant sale IS a normal sale invoice (type 'sale') with one custom line (variant_id NULL, qty 1000, entered_qty 1000, unit_price = amount, cost

### Notes
Planned the daily khata from the user's sketch (CR-013, D-009). Added P6-S05 (instant sale form reusing POST /api/sales, client-only change calculator, one all-sales list for Today/This week/This month with SQL period totals, salesman forced to own-today), P6-S06 (up to 3 sale photos in private R2, guarded limit-of-3 insert, magic-byte + size checks, served only via a permission-checked /api/sales/:id/attachments route, never /files/:key), P7-S02 (expenses quick add + list in the khata, net = sales - expenses, cash basis). P9-S02 now depends on P6-S06 and P7-S02; the P9-S04 journey covers the khata. Owner questions added as plan Q8 (week start, default Saturday), Q9 (change calculator vs product return, default calculator), Q10 (photo limits, default 3 x 1 MB, no quota). Next: P6-S05.

### Files changed
- `.ai/ledger.json`
- `.ai/plan.md`

---

## 2026-12-08 22:02 UTC — Phase P6: Sale photo attachments (optional, max 2 per sale) in private R2

**Status**: 🔄 in progress
**Next action**: Do step P6-S06 — start with: Think first: files + money record = critical. Invariant: ≤ 2 active attachments per invoice, enforced in the DB transaction, not only in the UI. Objects never p

### Notes
Owner answered CR-013: Q8 week starts Saturday; Q9 live Return = Received - Amount (not saved), then Save/Enter; Q10 sale photos optional, max 2 per sale (hand receipt), <=1024 px WebP target <=50 KB, server cap 100 KB. P6-S06, CR-013 and plan Q8-Q10 updated. P6-S05 (e677b5c, other session) matches Q9 except short Received does not block save; folded into P6-S06.

### Files changed
- `.ai/ledger.json`
- `.ai/plan.md`

---

## 2026-12-09 00:02 UTC — Phase P6: Sale photo attachments (optional, max 2 per sale) in private R2

**Status**: 🔄 in progress
**Next action**: Do step P6-S06 — start with: Think first: files + money record = critical. Invariant: ≤ 2 active attachments per invoice, enforced in the DB transaction, not only in the UI. Objects never p

### Notes
P6-S05 was completed in e677b5c. P6-S06 implementation was committed locally in b1b1db0 and remains in progress. A sale supports up to two private R2 photos with a transactional limit, authenticated reads, compression, retry and audited removal. Khata now assigns cash underpayments to an active customer as due, including the full total when received is explicitly zero. Blank Received means paid in full. TypeScript, 153 Workers tests, 14 Khata/POS Chromium checks plus two partial/zero-payment reruns, and the production build passed. The Android emulator opened its native camera and captured an image, but Chrome returned without the file. Resume with signed TWA camera-to-upload verification.

### Files changed
- `.ai/design.md`
- `migrations/0006_sale_attachments.sql`
- `src/client/components/sale-photos.css`
- `src/client/components/sale-photos.tsx`
- `src/client/lib/api.ts`
- `src/client/lib/image.ts`
- `src/client/pages/khata/copy.ts`
- `src/client/pages/khata/index.tsx`
- `src/client/pages/khata/khata.css`
- `src/client/pages/pos/index.tsx`
- `src/client/pages/sales/index.tsx`
- `src/shared/sale-photos.ts`
- `src/worker/routes/sales.ts`
- `tests/e2e/khata.spec.ts`
- `tests/worker/attachments.test.ts`

---

## 2026-12-09 00:56 UTC — Phase P6: Sale photo attachments (optional, max 2 per sale) in private R2

**Status**: 🔄 in progress
**Next action**: Step P6-S06 is BLOCKED — read its notes and the change_requests, ask the user.

### Notes
Reviewed P6-S06 and fixed two client bugs; P6-S06 stays blocked on the Android camera check (CR-014). Built P7-S02 expenses in the khata. workerd 154/154, Playwright 114/114 serial.

### Files changed
- `src/client/pages/khata/expenses.tsx`
- `src/client/pages/khata/index.tsx`
- `src/worker/routes/expenses.ts`
- `src/worker/lib/period.ts`
- `src/client/lib/image.ts`

---
