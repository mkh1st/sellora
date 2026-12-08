# Review Report Log

## 2026-12-01 — Phase P0, P0-S05 subscription gate

The independent review found that a suspended shop could renew its cookie by checking session status. The status read now skips renewal. The regression failed before the fix on both shop and app hosts and passed afterward. The re-review passed.

- Workerd passed 27/27 targeted subscription, auth and host tests. The full suite passed 62/62 in parallel and serial.
- Chromium passed 12/12 subscription, auth and journey tests across 375×812 and 1280×800.
- The production build preserved its configured domain. CR-007 renewal and live ingress remain open.

## 2026-12-01 — Phase P0, P0-S06 app shell

The independent review found that a failed session check could leave the app or admin screen blank. The shell now shows a retry action and clears stale session UI. Chromium verified recovery. Disabled business navigation stays available for read-only browsing where permitted, and Sell is hidden after expiration.

- Chromium passed 10/10 shell tests across 375×812 and 1280×800, with zero initial cumulative layout shift in the three sign-in variants. The combined subscription, shell, auth and journey run passed 22/22.
- TypeScript and 62 Workerd tests passed. The shell build remained within the 60 kB JS and 15 kB CSS gzip budgets.
- Android emulator verified sign-in, Sell navigation and sign-out through a temporary WebView harness. Login and shell screenshots are in .wrangler/p0-s06-evidence.

## 2026-12-01 — Phase P0, P0-S07 PWA

The independent review found that activating an update could strand older tabs on a release whose hashed chunks had been removed. The service worker retains one previous generation of public assets. Chromium verified that a second tab can still load its old chunk after the first accepts an update.

- The production PWA suite passed 4/4 across 375×812 and 1280×800. Chromium DevTools reported zero installability errors. The tests verified the offline shell and network-only API and R2 paths.
- Android emulator WebView loaded the shell offline and showed a connection message. Auth remained unavailable offline. Chromium desktop supplied the installability evidence.
- Total client assets measured 18,865 bytes JS and 3,870 bytes CSS gzip. CR-008 checkout retry and future identity-scoped draft behavior remain open.

## 2026-12-02 — Phase P1, P1-S01 tenant management

The independent implementation review passed after moving D1 precondition errors to the tenant router's error handler. An injected failure after the suspension audit insert returned 403 and rolled back both the audit and status update.

- Workerd passed 5 tenant tests and 32 targeted tests including auth, host and subscription suites. TypeScript passed, and the complete Workerd suite passed 67/67 in parallel and serial.
- Chromium passed both tenant journeys at 375×812 and 1280×800, and all 24 integrated tests. The journey verified create, edit, suspend, reactivate and sign-in through the shop and app hosts.
- The build measured 22.98 kB JS and 4.68 kB CSS gzip for the admin client.
- New shops use a unique normalized code as an at-most-once guard. A duplicate responds with 409 and leaves the original shop and credentials intact. CR-006 production auth hardening and the P0-S04 required review remain open.

## 2026-12-02 — Phase P1, P1-S02 subscription renewal

Independent review found that a pending tab could generate a fresh reference after another tab cleared a confirmed renewal. The pending tab now retains its original reference. Chromium showed a duplicate renewal before the fix and a replay with one payment afterward. Re-review passed.

- Workerd passed 5 renewal checks, 13 targeted checks with neighboring suites, and 72 P1 checks in parallel and serial. Verified month-end, leap year, the Dhaka date boundary, separate timezone classification, actor and payload-bound replay, concurrent renewals, and rollback on audit failure.
- Chromium passed 4 targeted renewal checks and 28 integrated checks at 375×812 and 1280×800. Reload and cross-tab retry each recovered one real local payment and restored shop access.
- The build stayed within budget at 26.34 kB JS and 5.03 kB CSS gzip. Production auth hardening and the P0-S04 review remain open.

## 2026-12-02 — Phase P2, P2-S01 shop and receipt settings

Independent review found that the draft logo parser accepted metadata without image data. PNG, JPEG and WebP now require bounded image-bearing structure, and the browser decodes and re-encodes uploads. Re-review passed.

- Workerd passed 3 settings tests, 11 targeted checks with subscription neighbors and 75 full checks. Invalid formats, oversized or metadata-only logos, protected fields and denied roles leave the shop row unchanged.
- Chromium passed 8/8 settings and journey checks across 375×812 and 1280×800. It verified resizing 640×320 PNG to 256×128 WebP, live receipt preview, compact logo omission, and persisted settings on reload.
- The More route no longer crashes while rendering account markup. Physical printing and production deployment were outside this verification.

## 2026-12-02 — Phase P2, P2-S02 shop users and roles

Independent review found that sending unchanged fields from a stale staff form could overwrite newer permissions. The form now submits only changed fields. Re-review passed.

- Workerd passed 12 targeted checks and 79 full checks in parallel and serial. The tests cover cross-tenant targets, exact origin, concurrent demotion, credential and status revocation, and audit rollback.
- Chromium passed 10/10 users, settings and journey checks at 375×812 and 1280×800. It exercised staff creation, role-gated navigation, password reset, self-service password change and deactivation.
- TypeScript and the build passed. Production authentication hardening and the earlier P0-S04 review remain open.

## 2026-12-04 — Phase P5, P5-S01 purchases & P5-S02 stock adjustments & P5-S03 low-stock reorder

Resolved all stock review findings and completed runtime verification across Workerd and Chromium:

- **P5-S01 (Purchase entry):** Runtime verification completed — `tests/worker/purchases.test.ts` passed 5/5 (valuation, conversion, discount remainder, deficit recovery, voids, replay/cancellation), `purchase.manage` guard mutation-checked (RED on 409 vs 403 -> restored), and `tests/e2e/purchases.spec.ts` passed 4/4 at 375×812 and 1280×800.
- **P5-S02 (Stock adjustments):** Fixed retry persistence (`localStorage` + `navigator.locks` + `GET/POST /api/stock/adjust/recovery` + `operation_cancellations` guard so `clientRef` survives reload and never rotates while pending) and moved `Sheet` dialogs outside `<form class="product-layout">` in `src/client/pages/products/form.tsx` (with `stopPropagation()` on `submit`). `tests/worker/stock.test.ts` passed 6/6, `stock.adjust` guard mutation-checked (RED on 409 vs 403 -> restored).
- **P5-S03 (Low-stock & reorder):** Enforced the 30-item reorder cap without silent truncation in `src/client/pages/stock/low.tsx` and `src/client/pages/purchases/entry.tsx`, added `page` pagination (`LIMIT 51 OFFSET`) to `GET /api/stock/low` + `Load more` UI, and omitted `purchasePrice` from salesman low-stock responses.
- **Full verification:** `npm run check` (`tsc --noEmit` + parallel Vitest) passed 24/24 files (125/125 tests); serial `npx vitest run --no-file-parallelism` passed 24/24 files (125/125 tests); Chromium `tests/e2e/stock.spec.ts` + `tests/e2e/purchases.spec.ts` passed 12/12 at 375×812 and 1280×800; `npm run build` passed (`17.07 kB` JS gz, `4.12 kB` CSS gz). Android emulator was not run. `P0-S04` required review remains open.

## 2026-12-04 — Phase P6 independent review

Reviewed commits 61cf896, df16be1, 5172e16 and 4b198bd against plan §§5–10, the Sellora skill and CR-006/008/009.

### P6-S01 — POS checkout (required, changes requested)

- **P1 — Recovery can hide a committed sale after midnight.** Both sale replay and recovery look up the committed invoice with the salesman own-today detail predicate (sales.ts:113, 155, 200). If a response is lost before the tenant day ends, the same salesman can receive 404 when checking the committed operation the next day. Resolve an actor-bound operation to its terminal result independently of the sales history window. Keep ordinary invoice reads own-today.
- **P2 — Catalog version can miss a stock change.** The token uses counts, aggregate stock and second-resolution timestamps (pos.ts:20). Opposing adjustments on different variants in the same second can leave that token unchanged. The mounted POS also has no bounded refresh interval (pos/index.tsx:109). Use a monotonic revision or bounded refresh. Clear any cost-bearing in-memory cache when verified role or session changes.
- Catalog permission and cost omission, exact server arithmetic, 33/34/33 COGS, discount apportionment, stale price, due validation, override audit, numbering and replay were checked. The tampered-total test verifies 422, unchanged stock pool and unchanged counter. The negative-stock setting is rechecked in the D1 batch. The suite exercises oversell denial, but it does not force a setting change between the read and the batch. The current override permission is granted to all POS roles, so a role that can sell but cannot override is not exercised.
- Chromium completed a three-item cash sale in five workflow taps at 375×812, with cart reload survival. The stored cart has sale prices and no structured customer or cost fields. It retains free-text notes. Receipt-result recovery stores only the operation reference and a fingerprint.

### P6-S02 — Custom sale and product quick-add (recommended, changes requested)

- **P1 — Quick-add can repeat a committed product creation.** Its reference only lives in the sheet and rotates on edits after any failure (pos/index.tsx:664). A lost response followed by a correction or reload can create a second product. Use the existing product creation recovery and keep the same reference until the outcome is known.
- Custom lines use NULL variant and cost, skip stock writes and hash both name and unitName. Workerd exercised custom and mixed sales. Chromium exercised custom checkout and manager/owner quick-add behavior, including catalog refresh and the Default variant handoff. The server also gates product creation with catalog.manage.

### P6-S03 — Receipts (recommended, changes requested)

- **P1 — Reprints change when source records change.** Sale detail reads live shop settings and customer fields and derives previousDue from the current balance (sales.ts:120–150). A later payment, profile edit or invoice-prefix change alters a historical receipt. Persist issued receipt data and due before/after in the sale transaction. Keep the void status current.
- **P2 — Thermal paper dimensions are ignored.** Chromium CSSOM returns an empty size for both named thermal rules (print.css:5–13), and a4 for the A4 rule. The existing browser tests check template attributes, print media visibility and the print button, so they do not catch the discarded declarations. Use valid page-size declarations, with printer media settings where needed, and assert the dimensions.
- Compact omits the logo, detailed displays due before/after and the void stamp renders. The UI uses JSX interpolation and validates the logo. Sale detail is tenant-scoped and limited to own-today for salesmen, with cost fields stripped. Physical printers, Android and stable receipt snapshots were not verified.

### P6-S04 — Sales history and void (required, passed)

- Own-today sales list, salesman denial and cross-tenant refusal checked. Void rechecks unpaid/unallocated status, unchanged pool and latest movement inside the batch. Unknown valuation blocks reversal. Custom lines need no stock reversal. The same batch posts opposing movements, updates customer due, stores the operation result and records a sale.void audit. Workerd void 4/4 and Chromium sales 2/2 passed. The receipt snapshot defect is tracked under P6-S03.

### Gate and verification

- Gate 1–2 and 9–10 reviewed through scoped queries, explicit role and field checks, generic errors, existing headers, validated logos and escaped JSX. Gate 3–6 reviewed through bounded schemas, server totals, transaction-time guards and replay. Full DB byte comparison was not performed. Void-role, sales write-origin, catalog cost projection and sales list own-day mutations each triggered their expected assertion in a disposable copy. The copied files were restored and the working source was untouched.
- Gate 7–8 inherit auth. P0-S04 remains required and CR-006 remains open, including missing-Origin auth writes. P0-S01 and P3-S03 were listed in the queue and were outside the P6 review.
- npm run check passed TypeScript and 133/133 Workerd tests across 26 files. Serial Vitest passed 133/133 across 26 files. Playwright pos, print and sales passed 10/10 at 375×812 and 1280×800. Build passed with 17.11 kB entry JS, 9.28 kB POS JS and 4.17 kB CSS gzip. Tests used disposable local databases with loopback access after sandbox-only attempts failed at runtime startup.
- Ledger outcome: P6-S04 passed. P0-S04 and P6-S01 remain required and pending, so 2 of 3 required slots are occupied. P6-S02 and P6-S03 remain recommended and pending. P8-S01 was not started.
- Verification clarification for P6-S02: Chromium exercised quick-add as the owner and confirmed it is hidden for a salesman. Manager eligibility was checked in the role matrix and server guard.


## 2026-12-08 — Phase P6 review fixes verified

Fixed all open Phase P6 findings across `P6-S01`, `P6-S02`, and `P6-S03`:

- **P6-S01 (POS checkout & catalog sync):**
  - Updated `findSale(c, id, recovery)` in `src/worker/routes/sales.ts` so actor-bound replay and recovery (`replayResponse`, `POST /api/sales/recovery`) resolve committed sales across tenant day rollovers without applying the salesman own-today filter, while ordinary `GET /api/sales` and `GET /api/sales/:id` remain own-today for salesmen.
  - Added migration `migrations/0005_catalog_revision_and_receipts.sql` with trigger-maintained `catalog_revisions` (`products`, `product_variants`, `catalog_items`, `tenants.allow_negative_stock`) and included `cost.view` eligibility in `GET /api/pos/catalog` `version` (`src/worker/routes/pos.ts`), catching same-second opposing stock changes.
  - Moved POS catalog cache to `posCatalog` in `src/client/lib/store.ts` keyed by `tenantId:id:role` and cleared synchronously on session/role changes or logout, plus added a bounded `30s` visible-tab refresh interval in `src/client/pages/pos/index.tsx`.
- **P6-S02 (Custom sale & product quick-add):**
  - Replaced ephemeral sheet `clientRef` rotation with persistent `localStorage` intent (`sellora:quick-product:<tenant>:<user>`), `navigator.locks.request`, and recovery against existing `GET/POST /api/products/creation` endpoints in `src/client/pages/pos/index.tsx`. Recovery persists across reloads and edits without creating duplicate products.
- **P6-S03 (Receipts & thermal page dimensions):**
  - Added `sale_receipts` table in `migrations/0005_catalog_revision_and_receipts.sql` and atomic snapshot insertion inside `POST /api/sales` (`src/worker/routes/sales.ts`), persisting issued shop profile, settings, prefix, customer details, and `previous_due` / `current_due` before the balance update while keeping live `status` and `void_reason` from `invoices`.
  - Updated `src/client/pages/print/print.css` and `src/client/pages/print/index.tsx` to use valid two-length `@page` sizes (`58mm 297mm`, `80mm 297mm`, `A4`) bound cleanly via `html[data-receipt-size]` (`useLayoutEffect`, CSP-safe) and `.print-receipt[data-size]`.
- **Verification after final edits:**
  - `npm run check` (`tsc --noEmit` + parallel Vitest): **26/26 files, 135/135 tests passed** (including same-second opposing stock adjustments, overnight salesman recovery, receipt snapshot immutability + live void status, and updated `tests/worker/void.test.ts`).
  - `npx vitest run --no-file-parallelism`: **26/26 files, 135/135 tests passed**.
  - Chromium Playwright (`tests/e2e/pos.spec.ts`, `tests/e2e/print.spec.ts`, `tests/e2e/sales.spec.ts` at `375x812` mobile and `1280x800` desktop): **10/10 passed**, asserting quick-add lost-response recovery across reload/edits with zero duplicates, CSSOM `@page` sizes (`58mm 297mm`, `80mm 297mm`, `a4`), PDF `MediaBox` widths for `58mm`/`80mm`/`A4`, and historical reprint immutability.
  - `npm run build`: **passed** (`index-BYsMspuf.js` `17.17 kB` gz, `pos-Do4bPEUn.js` `10.11 kB` gz, `print-DJldipIm.js` `2.69 kB` gz, `index-B8jPBLzt.css` `4.17 kB` gz). Android emulator was not run.


## 2026-12-08 — Phase P8 independent review (P8-S01 & P8-S02)

Reviewed commits `5872a33` (`[P8-S01] Dashboard (today at a glance)`) and `e14fd1e` (`[P8-S02] Reports: daily, monthly, yearly + due, stock value, top products, CSV`) against `plan.md` §§5–10 and change requests `CR-004`, `CR-008`, `CR-010`, and `CR-012`.

### P8-S01 — Dashboard (recommended, fixed)

- **Duplicate unpaid-sale label fixed (`src/client/pages/dashboard.tsx`):** Fully unpaid credit sales (`paymentMethod === null`, `due > 0`) previously rendered `Due · Due ৳…` in `.dash-sale-meta`. Updated the metadata formatting so `paymentMethod === null` renders `Due ৳…` once without duplication.
- **SQLite overflow safety (`src/worker/routes/reports.ts`):** Extended `dashboard.onError` to map SQLite `integer overflow` errors alongside `AggregateOverflowError` to HTTP `422 AGGREGATE_OVERFLOW`.
- **Timezone coverage (`tests/worker/dashboard.test.ts`):** Added a multi-timezone test (`Pacific/Kiritimati` vs `Pacific/Niue` on tenant 2) verifying `GET /api/dashboard` computes `bizDate` in each tenant's configured timezone.

### P8-S02 — Reports (required, fixed)

- **Session-scoped report state (`src/client/pages/reports/index.tsx`, CR-008):** Wrapped `ReportsView` with `key={`${actor.tenantId}:${actor.id}:${actor.role}`}` keyed off `user.value` so any tenant/user/role transition discards cached report state.
- **Tenant `bizDate` defaults instead of hardcoded `Asia/Dhaka` (`src/client/pages/reports/index.tsx`):** Removed hardcoded `dhakaToday()`, initialized Summary and Top Products queries without hardcoded dates so the server resolves the tenant's `bizDate`, validated Top Products with `topProductsQuerySchema`, and disabled preset buttons until `anchorDay` loads.
- **Invalid-range CSV export guard (`src/client/pages/reports/index.tsx`):** Computed `canExportCsv` from the active tab's Valibot schema and rendered a disabled `<Button>` instead of a `<a download>` link whenever the active date range is invalid or uninitialized.
- **Pagination race and error handling (`src/client/pages/reports/index.tsx`):** Guarded `loadMoreDues` and `loadMoreStock` with `AbortController` refs (aborted on filter/tab change), in-flight `dueLoadingMore` / `stockLoadingMore` flags, and error state propagation.
- **Nullable `sale_unit_id` join & bounded CSV disclosure (`src/worker/routes/reports.ts`):** Switched `computeStockValue` (`sale_unit_id`) to `LEFT JOIN catalog_items` with `coalesce(su.name, '')`, used `coalesce(su.name, ii.base_unit_name)` in `computeTopProducts`, mapped SQLite `integer overflow` to HTTP `422 AGGREGATE_OVERFLOW` in `reports.onError`, and added `X-CSV-Truncated: true` + `X-CSV-Row-Limit: 500` headers when bounded `due` or `stock-value` CSV exports have additional pages.
- **Expanded worker & E2E coverage (`tests/worker/reports.test.ts`, `tests/e2e/reports.spec.ts`):** Expanded Tenant 2 shadow rows across `catalog_items`, `products`, `product_variants`, `invoice_items`, `expenses`, `stock_movements`, and `due_transactions` on the golden dates; added tests for `biz_date` vs UTC `created_at` bucketing, tenant-timezone query defaults (`Pacific/Kiritimati` vs `Pacific/Niue`), `422 AGGREGATE_OVERFLOW`, `X-CSV-Truncated` absence on small exports, and Playwright E2E verification that an invalid range disables `Export CSV` and shows an alert.

### Independent mutation checks (all observed RED, then restored)

1. **P8-S01 void exclusion:** Removed `AND status='done'` from `dashboard` sales query → `tests/worker/dashboard.test.ts` failed `2/5` (`salesCount: 4` vs `3`, `salesTotal: 6500` vs `1500`); restored.
2. **P8-S01 salesman profit hiding:** Injected `grossProfit: 0` into `OwnDashboardData.today` → `tests/worker/dashboard.test.ts` failed `1/5` on exact `OwnDashboardData` projection check; restored.
3. **P8-S02 discount double-counting:** Changed `grossProfitBig` to `b.salesTotal - b.salesDiscount - b.knownCogs` → `tests/worker/reports.test.ts` failed `1/5` (`grossProfit: 840` vs `870`, `netProfit: -410` vs `-380`); restored.
4. **P8-S02 void exclusion:** Removed `AND status='done'` from `computeSummary` sales query → `tests/worker/reports.test.ts` failed `1/5` (`salesCount: 5` vs `4`, `salesTotal: 9970` vs `970`); restored.
5. **P8-S02 permission guard:** Removed `can('reports.view')` from `reports.use('*')` → `tests/worker/reports.test.ts` failed `1/5` (`500` vs `401` on unauthenticated route); restored.
6. **P8-S02 tenant isolation:** Removed `tenant_id=? AND` from `computeSummary` `expenses` query → `tests/worker/reports.test.ts` failed `1/5` (`expensesTotal: 100749` vs `750`, `expensesCount: 4` vs `3`); restored.

### Verification after final edits

- **T3 (`npm run check` — `tsc --noEmit` + parallel Workerd Vitest):** **28/28 files, 145/145 tests passed**.
- **T5 (`npx vitest run --no-file-parallelism` — serial Workerd Vitest):** **28/28 files, 145/145 tests passed**.
- **T4 Chromium Playwright (`tests/e2e/dashboard.spec.ts`, `tests/e2e/reports.spec.ts` at `375x812` mobile and `1280x800` desktop):** **8/8 passed**.
- **`npm run build`:** Passed (`index-DOWafJLy.js` `17.17 kB` gz ≤ 60 kB budget, `dashboard-CHP90X3q.js` `2.47 kB` gz, `reports-DKpOJQIo.js` `6.41 kB` gz, `index-Bv80szTt.css` `4.43 kB` gz ≤ 15 kB budget).
- **Security gate (plan §10, checks 1–10):** Verified tenant-scoped SQL, fail-closed `reports.view` / `reports.ownToday` / `cost.view` enforcement, Valibot input bounds (`summaryQuerySchema`, `dueQuerySchema`, `stockValueQuerySchema`, `topProductsQuerySchema`), BigInt overflow bounds (`422 AGGREGATE_OVERFLOW`), formula-safe CSV cells, `no-store` / `nosniff`, and JSX escaping.
- **Not verified:** Android emulator run (deferred to P9-S01); `P0-S04*` required auth review and `CR-006` remain open; `P0-S01` and `P3-S03` recommended reviews remain pending.