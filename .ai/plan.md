# Plan — Sellora (Vite + Hono + D1)

Written 2026-12-01. This is the design law for the project. `ledger.json` says what is next; this file says how it must be.
Sections are referenced from ledger steps as `plan §N`.

---

## §1 Product in one paragraph

A very simple, very fast, mobile-first POS + inventory for small shops (grocery, pharmacy, pipe-fittings / sanitary,
electronics). A shop (tenant) gets its own subdomain. It can manage a catalog (category, brand, unit, attribute),
products with variants, purchases from suppliers (or without a supplier), stock in/out and loss, B2C/B2B sales at a POS
with cash or digital payment and dues, expenses, and daily / monthly / yearly reports. A super admin creates tenants,
gives them a subdomain and manages their monthly/yearly subscription. One dashboard (same SPA) serves web and the
Android app (TWA).

**Not in scope (do not build unless the user adds it):** card / bKash details, multi-branch, returns module, loyalty,
tax engine, accounting ledger, e-commerce, HR, SMS. Backlog ideas live at the end of this file (§14).

---

## §2 Stack and why

| Layer | Choice | Why |
|---|---|---|
| Runtime | **One Cloudflare Worker** (Hono) serving API + static SPA (Workers Static Assets) | one deploy, edge-fast, no cold servers |
| DB | **Cloudflare D1** (SQLite), one database, `tenant_id` on every tenant table | cheap, simple, user's choice |
| Build/dev | **Vite** + `@cloudflare/vite-plugin` | one dev server runs SPA and Worker together on real `workerd` |
| UI | **Preact** + `@preact/signals` + `preact-iso` router, **Tailwind CSS v4** | React-like DX at ~5 KB; zero-runtime CSS |
| Motion | `motion` (same engine as framer-motion v12) — vanilla `animate()` only, plus CSS transitions / View Transitions | keeps the bundle tiny; see decision D-004 |
| Icons | `lucide-preact` (tree-shaken, named imports only) | small, consistent |
| Validation | `valibot` schemas in `src/shared`, used by client and server | ~1 KB per schema, shared rules |
| Tests | Vitest + `@cloudflare/vitest-plugin` (real workerd + local D1), Playwright for the journey | real engine, no mocks of D1 |
| Mobile | PWA → **TWA** with Bubblewrap | one codebase, Play Store presence |

**Performance budgets (hard, checked in P9):** first-load JS ≤ 60 KB gzip, CSS ≤ 15 KB gzip, LCP < 1.5 s on a cheap
Android over 4G, POS product search < 50 ms (in-memory), API p50 < 120 ms, every list paginated (≤ 50 rows) except the
POS catalog cache.

---

## §3 Folder structure (single Worker)

```
inventory/
├─ wrangler.jsonc            # worker, D1 binding "DB", assets (SPA mode), routes
├─ vite.config.ts            # preact + tailwind + @cloudflare/vite-plugin
├─ package.json
├─ migrations/               # D1 SQL migrations: 0001_init.sql, 0002_... (never edit an applied one)
├─ scripts/seed.sql          # local/dev seed only (super admin + demo shop)
├─ src/
│  ├─ worker/
│  │  ├─ index.ts            # Hono app: middleware chain + route mounting + assets fallback
│  │  ├─ env.ts              # Bindings/Variables types
│  │  ├─ middleware/
│  │  │  ├─ host.ts          # host → {kind: 'root'|'app'|'admin'|'tenant', subdomain}
│  │  │  ├─ auth.ts          # session cookie → user + tenant (one query)
│  │  │  ├─ tenant.ts        # tenant resolution + subscription/status gate
│  │  │  └─ guard.ts         # can(perm) role guard
│  │  ├─ routes/             # auth, admin (tenants/subscriptions), settings, users, catalog,
│  │  │                      # products, parties, purchases, sales, stock, expenses, reports
│  │  └─ lib/                # db helpers, password (PBKDF2), money/qty, dates (biz_date), audit, errors
│  ├─ shared/                # types, roles+permissions matrix, valibot schemas, money/qty format
│  └─ client/
│     ├─ main.tsx, app.tsx   # router, shell
│     ├─ lib/                # api(), store (signals), i18n, print, catalog cache
│     ├─ components/         # Button, Field, Sheet, List, NumberPad, BottomNav, Money, Empty, Toast…
│     ├─ pages/              # admin/*, dashboard, pos, products, catalog, parties, purchases,
│     │                      # stock, expenses, reports, settings, users, login
│     ├─ i18n/en.ts, bn.ts
│     └─ styles.css          # Tailwind v4 @theme tokens (light + dark)
├─ public/                   # manifest.webmanifest, icons, sw.js, .well-known/assetlinks.json
├─ tests/                    # worker/*.test.ts (Workers Vitest), e2e/*.spec.ts (Playwright)
└─ twa/                      # Bubblewrap project (P9)
```

Rule: no new top-level folders without a ledger note. Shared code goes to `src/shared`, never copied.

---

## §4 Hosts, subdomains and tenant detection

Hosts (production; `<root>` is the real domain — open question Q1):

| Host | Who | What |
|---|---|---|
| `admin.<root>` | super admin | tenant + subscription management (same SPA, `/admin` routes) |
| `app.<root>` | everyone, **the TWA origin** | login with *shop code + mobile/email + password*; tenant comes from the session |
| `<sub>.<root>` | one shop | login with mobile/email + password; tenant comes from the host |
| `<root>`, `www` | public | simple landing / redirect to `app` (later) |

Reserved subdomains (cannot be given to a tenant): `www app admin api static assets mail ftp cdn dev staging test`.
Subdomain rule: `^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$`, lower-cased.

**Why the app host exists (decision D-002):** a TWA verifies a fixed list of origins at build time; tenants are
created at run time, so the Android app cannot list every `<sub>.<root>`. The app therefore uses one origin
(`app.<root>`) and the tenant is taken from the session.

Middleware order (Hono): `host` → `auth` → `tenant` → `guard(perm)` → route.
1. `host` parses the API request authority against `env.ROOT_DOMAIN`. Local config accepts `*.localhost` and loopback. Production config accepts only its own namespace. Unknown tenant names receive a JSON 404 and can still load the SPA. The health route returns only the resolved public subdomain on a tenant host.
2. `auth` reads cookie `sid`, hashes it (SHA-256), loads `sessions ⨝ users ⨝ tenants` in **one** query.
3. `tenant` decides `tenantId`:
   - tenant host → tenant by subdomain; if a session exists its `tenant_id` **must equal** it, else 401 (no cross-shop cookie reuse).
   - app host → session's `tenant_id`.
   - admin host → only `super_admin`; `tenantId = null`.
   - On the shop and app hosts, suspension blocks business reads and writes with 403 `TENANT_SUSPENDED` and prevents new shop sessions. An existing shop session can read `GET /api/auth/me` (with `X-Subscription: suspended`) and sign out. The app host resolves the shop at sign-in from the shop code and subsequently from the session.
   - `subscription_end` is inclusive in the shop timezone. The following seven calendar days are grace (`X-Subscription: grace;<days remaining including today>`). At the next local midnight, GET and HEAD remain available with `X-Subscription: read-only`. Business writes return 402 `SUBSCRIPTION_EXPIRED`, while session login, logout and me remain available. The admin host is outside this gate. Write routes recheck relevant tenant state in the commit-time guard (§6).
4. `tenantId` is put on `c.var` and **every** tenant query uses it (see SKILL.md "tenant scoping").

Local dev: browsers resolve `*.localhost` to 127.0.0.1, so `demo.localhost:5173`, `app.localhost:5173`,
`admin.localhost:5173` work with no hosts-file edits.

Production routing: Worker route `*.<root>/*` plus `<root>/*` with a proxied wildcard DNS record (Workers *custom
domains* do not accept wildcards; *routes* do).

---

## §5 Data rules (apply to every table and query)

- **Money** is integer paisa. **Quantity** is integer thousandths (q3). Parse trimmed decimal digit strings with up to 2 places for money and 3 for quantity/conversion. Reject excess precision, exponents and out-of-range values. Validate integer API fields and their signs on the server.
- **Bounds.** Entered line quantity, unit rate and unit price are capped at 10⁹ integer units. Line totals, balances, normalized quantities and variant stock/value are bounded to 10¹² in magnitude. Use BigInt or SQL integer arithmetic with proven bounds for intermediates. Convert to JS Number after checking the result. Reject out-of-range writes and bound report aggregates separately.
- **IDs** are integer primary keys. **Time** is UTC Unix seconds for timestamps and ISO calendar dates for the tenant's business day (default Asia/Dhaka).
- **Atomic writes.** A preliminary read can prepare calculations and validation errors. Recheck every mutable precondition inside the same D1 batch that posts the write. Use the rejecting statement in §6 before dependent writes. Check current tenant access, actor activity and role, referenced rows, stock, valuation, outstanding balances and reversal status as applicable.
- **History.** Archive products, variants, parties and users with `is_active = 0`. Exclude inactive rows from new operations and keep their history readable. Catalog references can be deleted only when unused.
- **Audit.** Record attributable price overrides, voids, corrections, subscription changes, stock adjustments and role changes in the action batch. Keep money and stock records independently traceable.

---

## §6 Database schema (migration `0001_init.sql`)

[`migrations/0001_init.sql`](../migrations/0001_init.sql) defines the baseline. It uses STRICT tables and tenant-first composite foreign keys. Generated discriminators enforce typed catalog and party references and keep invoice and reversal types consistent.

- Tenant-owned records reference same-tenant actors. Sessions match their user's scope, including platform scope 0 (a NULL tenant). Subscription payments and renewal replay records require a platform actor. Log platform actions with a NULL tenant and identify any affected tenant in the audit entity. Verify tenant predicates, permissions and explicit response fields with two-tenant tests when each route is added.
- Platform shop provisioning commits the shop, first owner, starter units and audit entry together. Starter units are pcs, kg, g, litre, box, dozen, feet and metre. A repeated shop code returns a conflict without changing the original shop or its credentials. The platform directory's expiry window uses the Dhaka calendar. Shop codes stay fixed, and later expiry changes go through the renewal flow.
- A renewal begins at the later of the current inclusive end date or the shop's local date. Advance by one or twelve calendar months. A month-end base stays at month-end; otherwise use the same day, clamped to the target month. A suspended shop can be renewed through the admin host and remains suspended. Record the manually entered informational amount as integer paisa. Commit the payment, new end date, audit and replay record together, using the end date visible inside the transaction. An identical retry by the same actor returns the original payment.
- A product has one variant per trimmed, case-insensitive name. `Default` is reserved for the default variant. Archived identities and barcodes stay reserved and can be reactivated. Variants stay with their original product. A stock movement or invoice line locks the product's base-unit reference. Use a new product identity for a base-unit change after that point. Lines snapshot unit labels across subsequent renames. P3 must reject duplicate generated attribute combinations.
- [`migrations/0002_catalog_integrity.sql`](../migrations/0002_catalog_integrity.sql) adds normalized catalog name keys scoped by shop, type and parent. Catalog IDs increase across deletions so a create replay keeps its original identity. A variant can link to one value per attribute in its own shop. Catalog references from products, variants and child values prevent deletion.
- [`migrations/0003_product_purchase_price.sql`](../migrations/0003_product_purchase_price.sql) adds a nullable purchase-unit quote and a product edit revision. It also indexes normalized variant names and attribute combinations. The quote is separate from the opening inventory value. An opening entry with quantity and no known value stores NULL, and the form displays the quoted per-sale-unit cost rounded to the nearest paisa. Product replay returns the recorded product's current authorized fields. Future quick price writes must advance the same product revision.
- Each stock movement records signed base q3 and a signed value delta in paisa, with NULL for an unknown value. Aggregate repeated variant quantities before checking and moving stock. Each invoice line retains entered quantity, unit label, conversion, base quantity and label, entered price, gross total, discount and exact extended cost. A NULL cost means unknown, including custom sale lines. Zero means known zero.

### Transaction-time guard and durable replay

```sql
INSERT INTO rejected_business_actions(reason)
SELECT 'stale business state'
WHERE (EXISTS (SELECT 1 FROM ... WHERE ...)) IS NOT TRUE;
```

A false or NULL predicate fails the named `business_precondition` constraint and D1 rolls back the batch. Check the values used in the calculation or calculate from current rows inside the batch. A zero-row UPDATE succeeds, so a check after the batch cannot protect dependent writes. Keep void status, reversals, counters and audit together. Use the invoice or operation key as its identity.

For non-repeatable actions, insert an `operation_requests` record in the same batch as the result. Scope the key to the tenant, operation and stable client ref. Store the verified actor, hash of the canonical validated request (including the target and material fields) and result identity. On replay, check the actor, hash and current read permission before returning the original result. Return 409 for actor or payload mismatch. A concurrent duplicate key must roll back the losing batch and use the same replay checks. Invoices also keep unique client refs per tenant and unique numbers per tenant and invoice type. Clients retain the key across timeout/reload and check the outcome under the verified identity before changing an uncertain operation.

When a workflow allows cancelling an uncertain request, record the cancellation under the same tenant, operation, actor and request reference. Cancellation returns a committed result if it won first. A late write under a cancelled reference aborts its full transaction.

### Quantity, valuation and voids

- Require exact q3 conversion (`base_qty × 1000 = entered_qty × unit_rate`). Reject fractional q3 results. Round each gross line half-up from `entered_qty × unit_price ÷ 1000`, then sum. Apportion invoice discounts by gross line weight using floor shares. Assign remaining paisa in descending remainder order, with ties resolved in request line order. Inventory receives the net purchase cost. Last supplier price comes from the original purchase lines.
- Q2 defaults to moving weighted average. Store pool q3 and total paisa on the variant. For a known positive pool, removal value is half-up `pool_value × removed_q3 ÷ pool_qty`. Take all remaining value on the final removal. Split exact aggregate cost across repeated sale lines by q3 using the remainder rule above. Opening and added stock accept an explicit total value when known. Unknown additions make the positive pool unknown until it runs out. Loss and damage use removal valuation.
- Q3 allows negative stock with a shop override. Recheck it in the batch. An oversold line has unknown extended cost. Its movement can still record the value removed from a known positive pool. A zero pool has zero value and a negative pool has NULL value. When a purchase fills a deficit, split net cost between the filled quantity and positive remainder by q3 without rewriting historical COGS. Reports must show when COGS is incomplete.
- For v1, inventory voids require the original invoice movement to be the latest on each affected variant and the prior balance to be reconstructible from a known movement delta and current known valuation. Refuse otherwise. Preserve original line costs and post opposing movements. Financial eligibility also applies below.
- P5–P8 golden tests must cover three pieces at 100 paisa total (successive removals allocate 33, 34 and 33), fractional-q3 rejection, discount remainders, unknown versus zero, oversell and deficit recovery, and voids before and after stock is consumed.

### Party dues and expense corrections

- Customer invoices and opening entries increase receivable. Supplier invoices and opening entries increase payable. Active payments reduce the corresponding due. A payment allocates to same-party invoices or opening entries. Validate allocation sums, target balances and the aggregate balance inside the batch. Reconcile the cached balance from original invoices, openings, payments, reversals and invoice voids.
- A payment reversal is a same-party record with the original amount and method, an explicit reason and one reversal per payment. Keep allocated rows for history and count them as outstanding again when the reversal posts. Restore the party's cached due in the same batch. An invoice with an initial payment or any settlement allocation is ineligible for void, including after a payment reversal. Refunds and advances require owner policy. An unpaid, unallocated invoice can be voided if its stock and due guards pass. Reprints preserve original snapshots and show when an invoice was voided.
- Due payments allocate to the oldest open entries first, with opening entries before invoices on the same date. Archived contacts can settle existing debt and retain their statement history. Customer reversals require customer management permission; supplier actions use supplier payment permission.
- For a same-day expense correction, void the original and insert a replacement referencing it in one batch. Earlier expenses can be voided with a reason. Before release, reports and statements must account for the business dates of voids and reversals.

---

## §7 Roles and permissions (fixed in code: `src/shared/roles.ts`)

| Permission | super_admin | shop_admin | manager | salesman |
|---|:-:|:-:|:-:|:-:|
| tenants & subscriptions | ✔ | | | |
| shop settings, users & roles | | ✔ | | |
| catalog & products (create/edit) | | ✔ | ✔ | view |
| purchases, suppliers, supplier payments | | ✔ | ✔ | |
| stock adjustments (damage/loss/manual) | | ✔ | ✔ | |
| POS sale, customers (create), due collection | | ✔ | ✔ | ✔ |
| edit/archive customers and record customer opening due | | ✔ | ✔ | |
| change price at POS | | ✔ | ✔ | ✔ (Q5) |
| void a sale | | ✔ | ✔ | |
| expenses | | ✔ | ✔ | add only |
| reports & dashboard money totals | | ✔ | ✔ | own today's sales |
| see cost price / profit | | ✔ | ✔ | |

Server checks every permission (fail closed). The client only hides UI. A tenant can never have zero active shop_admins.

---

## §8 UX and design direction (mobile first)

Read `.ai/design.md` before UI work and record new design decisions there.

- **Phone layout:** top bar (shop name, sync dot), content, **bottom nav with 5 items**: Home · Sell · Products ·
  Reports · More. The **Sell** button is the centre, raised; the active indicator is one sliding pill (no colour swap).
  Desktop: same pages, left sidebar, 2-column POS (catalog | cart).
- **POS = the product.** Open to a search field with focus, scan button, recent / favourite products as a grid of
  big tappable tiles; tap = +1, long-press = qty/price sheet; cart as a bottom sheet with live total; **Pay** opens one
  sheet: amount received (number pad, quick notes ৳100/500/1000 and "exact"), cash | digital toggle, change or due
  shown live, customer picker only when due > 0 or user wants it. Target: a 3-item cash sale in ≤ 6 taps.
- **Forgiveness:** undo toast after removing a cart line; void with reason instead of delete; nothing destructive without a confirm.
- **Speed:** catalog kept in memory per verified session and refreshed by a monotonic revision or bounded freshness window. The service worker caches the public shell only. Cart edits are optimistic in memory and checkout requires a connection.
- **Look:** calm neutral ground, one confident brand accent, big tabular numerals for money, soft cards, 44 px touch
  targets, dark mode, Bangla + English (Hind Siliguri for bn, Inter for latin, `font-display: swap`, subset).
  Glass only on floating chrome (bottom nav, pay sheet header), with solid fallback on cheap Android.
- **Motion:** sheet slide-ups, sliding nav pill, number count-up on dashboard, add-to-cart "fly" dot to the cart badge,
  pay success check. All ≤ 250 ms, `prefers-reduced-motion` → instant.
- Real data only: no fake numbers in empty states — use friendly empty states with the first action.

---

## §9 Receipts and invoices

- Print through the browser (`window.print()`) with a print-only route and CSS `@page { size: 58mm auto | 80mm auto | A4 }`.
  On Android this works with any installed print service (e.g. thermal printer apps that act as a print service).
- Templates: `classic` (logo, shop, items table, totals), `compact` (no logo, tight, for 58 mm), `detailed` (A4 with
  party address, due before/after). Footer text from settings.
- Shows: shop name/logo/address/mobile, invoice no `PREFIX-000123`, date/time, items, subtotal, discount, total, paid,
  method, change or due, previous due → current due for parties.
- Direct Bluetooth ESC/POS printing is backlog (§14).

---

## §10 Security gate (every step; ledger "security gate" = these 10 checks)

1. Every tenant query filters by `c.var.tenantId` (never a tenant id from the request body/query).
2. Every route has a server-side permission check (fail closed; unknown role = deny).
3. Input validated (valibot) **before** any write; refused requests leave the DB byte-identical.
4. Money/qty are integers; totals recomputed on the server (client totals never trusted); prices > 0 checks; discount ≤ subtotal.
5. Multi-statement writes use one `DB.batch` and reject stale preconditions inside the transaction (§6).
6. Non-repeatable writes use tenant- and operation-scoped replay records. A replay checks actor, payload and current permission (§6).
7. Sessions: random 32-byte token, only its SHA-256 stored, cookie `HttpOnly; Secure; SameSite=Lax; Path=/`, host-only; logout deletes the row; password change deletes all sessions of that user.
8. Passwords PBKDF2-SHA256, 100 000 iterations (Workers limit), 16-byte salt, constant-time compare; login rate-limited.
9. No secrets or password hashes in responses or logs; errors return `{error: CODE, message}` without SQL text.
10. Stored URLs / data URLs restricted (logo must be `data:image/(png|jpeg|webp);base64,` ≤ 40 KB); output escaped (Preact does this — never `dangerouslySetInnerHTML` with user data); security headers (CSP, `X-Content-Type-Options`, `Referrer-Policy`, frame-ancestors none).

---

## §11 Testing (matches the global Testing & Verification Standard)

| Tier | Command (after P0-S01) | When |
|---|---|---|
| T1 | `npx vitest run tests/worker/<file>.test.ts` | after every edit |
| T2 | `npx vitest run tests/worker -t "<area>"` + neighbour suites | per step |
| T3 | `npx vitest run` (parallel, isolated D1 per file) | checkpoint |
| T4 | `npx playwright test tests/e2e/journey.spec.ts` on `vite dev` + local D1 (fresh DB) | per step, extended per feature |
| T5 | `npx vitest run --no-file-parallelism` | before review / release |
| Mobile | Android emulator via adb (global Mobile App Testing Standard) | P0-S06, P6, P9 |

The journey test (T4) grows with each phase: super admin creates shop → shop admin logs in → catalog → product →
purchase → sale with due → due collection → expense → void → reports totals equal hand-calculated values.
Tests use local D1 only. Each Playwright run starts Vite with a fresh migrated and seeded database under the ignored `.wrangler/` directory.

---

## §12 Roadmap (phases; steps live in `ledger.json`)

| Phase | Name | Outcome |
|---|---|---|
| P0 | Foundation | scaffold, schema, host/tenant middleware, auth, subscription gate, app shell, PWA |
| P1 | Super admin | tenants with subdomain + first shop admin, subscriptions, admin dashboard |
| P2 | Shop setup | shop profile & receipt settings, users & roles |
| P3 | Catalog & products | catalog CRUD, product + variants + units, product list & barcode |
| P4 | Parties & dues | customers (b2c/b2b), suppliers, due collection / supplier payment, statements |
| P5 | Purchase & stock | purchase entry, adjustments/loss, stock history, low stock |
| P6 | POS & sales | POS sale, instant sale + quick add, receipt print, sales list + void |
| P7 | Expenses | expenses with categories |
| P8 | Dashboard & reports | dashboard, daily/monthly/yearly sales-purchase-expense-profit, due, stock value, CSV |
| P9 | Mobile & launch | TWA, performance/a11y/Bangla pass, production deploy, final journey + T5 |

Checkpoints for independent review (about every 2 steps): after P0-S03, P0-S05, P1, P2, P3-S02, P4, P5-S02, P6-S01, P6-S04, P8-S02, P9-S03.

---

### sale_attachments (CR-013, D-009, step P6-S06)
One row per photo: tenant_id, invoice_id (sale), r2_key (unique, private R2 tenants/<tid>/sales/<invoice>/<uuid>), content_type (webp/jpeg/png, magic-byte sniffed), bytes, width, height, created_by/at, soft removed_by/at/remove_reason. At most 2 active per invoice (optional), each ≤ 100 KB (target ≤ 50 KB) enforced by a guarded INSERT in the same D1 batch. Served only via GET /api/sales/:id/attachments/:aid after the sale-visibility check; never through /files/:key.

## §13 Open questions (defaults are used until the user decides)

| # | Question | Default used |
|---|---|---|
| Q1 | Production root domain and app/brand name? | `ROOT_DOMAIN` env var; brand name "Sellora" |
| Q2 | Cost method for profit: last purchase price or moving weighted average? | moving weighted average per variant |
| Q3 | Allow selling more than stock (negative stock)? | allowed, with a warning; shop setting can turn it off |
| Q4 | What happens when a subscription expires? | 7-day grace with banner, then read-only (no new sales/purchases) until renewed |
| Q5 | May a salesman change price at POS / give discount? | yes, logged in audit; warn when below cost |
| Q6 | Subscription prices (monthly/yearly) and is payment recorded only manually by the super admin? | manual record, amount informational |
| Q7 | Default UI language for new shops? | Bangla, switchable per user |
| Q8 | Which day does "This week" start on in the daily khata? (CR-013) | **Decided 2026-12-09:** Saturday (tenant timezone) |
| Q9 | Khata "Change/Return: Receive ⇒ Ret. amount"? (CR-013) | **Decided 2026-12-09:** cash overpayment shows change, and an explicit cash payment below the sale amount (including zero) records the balance as due for the selected customer. Blank Received means paid in full. Save or Enter submits. |
| Q10 | Sale photo limits? (CR-013) | **Decided 2026-12-09:** optional, max 2 per sale (hand receipt), ≤ 1024 px WebP target ≤ 50 KB, server cap 100 KB, no tenant quota in pilot (bytes tracked) |

---

## §14 Backlog (not scheduled; append-only ideas)

Offline POS queue (IndexedDB + `client_ref` replay) · Bluetooth ESC/POS printing · WhatsApp/SMS invoice & due reminder ·
barcode label printing with copies per product · sales return · CSV product import · batch/expiry dates for pharmacy ·
R2 for logos/product photos · multi-branch · daily summary table if reports slow down.
