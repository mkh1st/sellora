---
name: shop-pos-inventory
description: How to build in this repo (Hono + D1 + Preact on one Cloudflare Worker) — tenant scoping, money/qty, batch writes, routes, client pages, tests. Read before writing any code here.
---

# SKILL — building the Shop POS & Inventory SaaS

Design law: `.ai/plan.md`. This file is the *how*. Copy these shapes; do not invent new ones.

## 1. Commands (valid after P0-S01)
```bash
npm run dev                  # vite + worker on workerd, local D1  → http://demo.localhost:5173
npm run db:migrate           # wrangler d1 migrations apply DB --local
npm run db:seed              # wrangler d1 execute DB --local --file scripts/seed.sql
npm run check                # tsc --noEmit && vitest run
npx vitest run tests/worker/sales.test.ts      # T1
npx playwright test tests/e2e/journey.spec.ts   # T4
npm run build                # vite build (prints gzip sizes — check the budget)
```
Never add `--remote`. Deploy (`wrangler deploy`) only after the user says yes.

## 2. Worker conventions
- Types: `src/worker/env.ts` → `type App = { Bindings: { DB: D1Database; ROOT_DOMAIN: string }; Variables: { user: SessionUser | null; tenantId: number | null; tenant: TenantRow | null } }`.
- Routes: one file per area, `export const sales = new Hono<App>()`, mounted in `index.ts` under `/api/<area>`.
- Errors: `throw new HTTPException(4xx, { message: 'CODE' })`; one `app.onError` turns it into `{ error: 'CODE', message }`. Never return SQL errors.
- Validation: `vValidator('json', schema)` from `@hono/valibot-validator`; schemas live in `src/shared/schemas.ts` and are reused by the client form.
- Permission: `sales.post('/', can('pos.sell'), vValidator(...), handler)`; `can()` reads `src/shared/roles.ts`.

### Route skeleton
```ts
import { Hono } from 'hono'
import { vValidator } from '@hono/valibot-validator'
import { can } from '../middleware/guard'
import { ExpenseIn } from '../../shared/schemas'
import { bizDate } from '../lib/dates'
import type { App } from '../env'

export const expenses = new Hono<App>()

expenses.get('/', can('expense.view'), async (c) => {
  const t = c.var.tenantId!
  const { from, to } = c.req.query()
  const { results } = await c.env.DB.prepare(
    `SELECT id, category, title, amount, payment_method, biz_date, note
       FROM expenses WHERE tenant_id = ?1 AND biz_date BETWEEN ?2 AND ?3
      ORDER BY id DESC LIMIT 50`).bind(t, from, to).all()
  return c.json(results)
})

expenses.post('/', can('expense.add'), vValidator('json', ExpenseIn), async (c) => {
  const t = c.var.tenantId!, u = c.var.user!, b = c.req.valid('json')
  const row = await c.env.DB.prepare(
    `INSERT INTO expenses (tenant_id, category, title, amount, payment_method, biz_date, note, created_by)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8) RETURNING id`)
    .bind(t, b.category, b.title, b.amount, b.payment_method, b.biz_date ?? bizDate(c.var.tenant!), b.note ?? null, u.id).first()
  return c.json(row, 201)
})
```

## 3. Tenant scoping (the rule that must never break)
- `tenant_id = ?1` is in **every** SELECT/UPDATE/DELETE on a tenant table, bound from `c.var.tenantId`.
- When an id comes from the client (variant_id, party_id, category_id…), prove it belongs to the tenant *in the same SQL*
  (`WHERE id = ? AND tenant_id = ?`) or by a pre-check that 404s. Foreign keys do not check the tenant.
- A test in `tests/worker/scoping.test.ts` greps `src/worker/routes/*.ts` SQL strings for tenant tables without `tenant_id` — keep it green.
- Each feature gets a cross-tenant test: tenant B's user/id must get 404 on tenant A's data.

## 4. Money, quantity, dates
```ts
// src/shared/num.ts
export const toMinor = (taka: number) => Math.round(taka * 100)
export const toQ3 = (q: number) => Math.round(q * 1000)
export const lineTotal = (q3: number, price: number) => Math.round((q3 * price) / 1000)
export const fmtMoney = (m: number, cur = '৳') => cur + (m / 100).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })
```
- API in and out uses integers (minor units, q3). Only the UI converts.
- `bizDate(tenant)` = `new Intl.DateTimeFormat('en-CA', { timeZone: tenant.timezone }).format(new Date())`.

## 5. Atomic business writes (D1 batch)
```ts
const stmts = [
  db.prepare(`UPDATE tenants SET next_sale_no = next_sale_no + 1 WHERE id = ?1`).bind(t),
  db.prepare(`INSERT INTO invoices (tenant_id, type, invoice_no, party_id, subtotal, discount, total, paid, due,
               payment_method, client_ref, biz_date, created_by)
              VALUES (?1, 'sale', (SELECT next_sale_no - 1 FROM tenants WHERE id = ?1), ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`)
    .bind(t, partyId, subtotal, discount, total, paid, due, method, clientRef, day, u.id),
  ...lines.flatMap((l) => [
    db.prepare(`INSERT INTO invoice_items (tenant_id, invoice_id, variant_id, name, qty, unit_price, cost_price, total)
                VALUES (?1, (SELECT id FROM invoices WHERE tenant_id = ?1 AND client_ref = ?2), ?3, ?4, ?5, ?6, ?7, ?8)`)
      .bind(t, clientRef, l.variantId, l.name, l.qty, l.price, l.cost, l.total),
    db.prepare(`UPDATE product_variants SET stock = stock - ?1, updated_at = unixepoch() WHERE id = ?2 AND tenant_id = ?3`)
      .bind(l.qty, l.variantId, t),
    // + stock_movements row, party due, audit rows …
  ]),
]
await db.batch(stmts)   // one transaction: all or nothing
```
- Read + validate **before** the batch (variants exist in this tenant, prices, stock when negative stock is off).
- Idempotency: before building the batch, `SELECT id FROM invoices WHERE tenant_id=? AND client_ref=?` → return it if found;
  the unique index catches the race (catch `UNIQUE constraint failed: invoices.tenant_id, invoices.client_ref` → re-select and return).
- Server recomputes `subtotal/total/due` from lines; reject if the client's numbers differ.

## 6. Auth pieces
- PBKDF2: `crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100_000 }, key, 256)`; store `pbkdf2$sha256$100000$<b64salt>$<b64hash>`; compare with `crypto.subtle.timingSafeEqual`.
- Token: `crypto.getRandomValues(new Uint8Array(32))` → base64url in cookie `sid`; DB keeps `sha256(token)` hex. 30-day sliding expiry.
- `auth` middleware does one query: `sessions s JOIN users u ON u.id = s.user_id LEFT JOIN tenants t ON t.id = u.tenant_id WHERE s.id = ? AND s.expires_at > unixepoch() AND u.is_active = 1`.

## 7. Client conventions
- Pages are lazy routes (`lazy(() => import('./pages/pos'))`); the shell + login + POS chunk must stay within the budget.
- State: module-level signals in `src/client/lib/store.ts` (`user`, `tenant`, `cart`, `catalog`). No state library.
- API: one `api<T>(path, { method, body })` in `lib/api.ts` → JSON, throws `{ error, message }`; 401 → go to login; 402 → read-only banner.
- Forms: native inputs (`inputmode="decimal"`, `type="date"`, `enterkeyhint`), validated with the shared valibot schema, errors under the field.
- Text: every visible string through `t('key')` (`i18n/en.ts`, `i18n/bn.ts`). Numbers keep Latin digits unless the user decides otherwise.
- Components first: reuse `components/*` (Button, Field, Sheet, ListRow, Money, NumberPad, Empty, Toast, ConfirmSheet). New look → note it in `.ai/design.md`.
- Catalog cache: `GET /api/pos/catalog` returns all active variants (id, name, barcode, price, cost*, stock, unit) + `version`;
  stored in `localStorage`; refetch when the server `version` (max `updated_at`) changes. `ponytail:` in-memory filter is fine to ~10k variants.
- Barcode: `BarcodeDetector` when available (Chrome Android), else typed input; USB/Bluetooth scanners type into the focused search field + Enter.
- Print: `/print/:invoiceId` route with print CSS per `receipt_size`; call `window.print()` after render.

## 8. Tests
- Worker tests: `tests/worker/*.test.ts` with `SELF.fetch('http://demo.localhost/api/...')` from `cloudflare:test`; migrations applied
  in `tests/setup.ts` via `applyD1Migrations(env.DB, env.TEST_MIGRATIONS)`; a helper `loginAs(role, tenant)` returns a cookie.
- Every money/stock feature: happy path, refused path (DB unchanged — compare row counts/sums), cross-tenant 404, permission 403, replay (same `client_ref`).
- Regression tests must fail before the fix. Mutation-check security tests (break the guard → red → restore).
- E2E journey: `tests/e2e/journey.spec.ts`, asserts persisted totals via API after UI actions; viewport 375×812 and 1280×800.

## 9. Style
TypeScript strict. Small files, plain functions, SQL inline (no ORM, no query builder). Comments only for *why*.
Mark deliberate shortcuts with `// ponytail: <ceiling>, <upgrade path>`. One commit per step: `[P3-S02] Product create/edit with variants`.
