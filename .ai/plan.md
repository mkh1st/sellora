# Plan — Shop POS & Inventory SaaS (Vite + Hono + D1)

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
1. `host` parses `Host` (prod root from `env.ROOT_DOMAIN`; dev: `*.localhost`, e.g. `demo.localhost:5173`).
2. `auth` reads cookie `sid`, hashes it (SHA-256), loads `sessions ⨝ users ⨝ tenants` in **one** query.
3. `tenant` decides `tenantId`:
   - tenant host → tenant by subdomain; if a session exists its `tenant_id` **must equal** it, else 401 (no cross-shop cookie reuse).
   - app host → session's `tenant_id`.
   - admin host → only `super_admin`; `tenantId = null`.
   - Status gate: `suspended` → 403 `TENANT_SUSPENDED`; expired subscription → rule Q4 (default: 7-day grace, then read-only: GET allowed, writes 402 `SUBSCRIPTION_EXPIRED`).
4. `tenantId` is put on `c.var` and **every** tenant query uses it (see SKILL.md "tenant scoping").

Local dev: browsers resolve `*.localhost` to 127.0.0.1, so `demo.localhost:5173`, `app.localhost:5173`,
`admin.localhost:5173` work with no hosts-file edits.

Production routing: Worker route `*.<root>/*` plus `<root>/*` with a proxied wildcard DNS record (Workers *custom
domains* do not accept wildcards; *routes* do).

---

## §5 Data rules (apply to every table and query)

- **Money** = INTEGER minor units (paisa). `৳ 125.50` → `12550`. Never REAL for money.
- **Quantity** = INTEGER thousandths (`q3`). `2.5 kg` → `2500`, `3 pcs` → `3000`. Grocery (kg), pipe (feet) need decimals.
  Helpers in `src/shared/num.ts`: `toMinor/fromMinor`, `toQ3/fromQ3`, `lineTotal(q3, price) = round(q3*price/1000)`.
- **IDs** = `INTEGER PRIMARY KEY` (smallest, fastest in D1). Never expose sequential ids across tenants without the tenant filter.
- **Time** = `created_at INTEGER` (unix seconds, UTC) + `biz_date TEXT 'YYYY-MM-DD'` in the **tenant's timezone**
  (default `Asia/Dhaka`) on every money/stock row. Reports group by `biz_date` — fast index, no timezone math in SQL.
- **Atomic writes** = one `DB.batch([...])` per business action (D1 batch is a single transaction; D1 has no
  interactive BEGIN/COMMIT). Read first, validate, then one batch. Use guarded `UPDATE … WHERE … ` + `changes` checks or
  sub-selects so the batch is safe under concurrency.
- **Never hard-delete** rows referenced by money/stock history: products, variants, parties, users → `is_active = 0`.
  Catalog items: delete only when unused, else 409.
- **Unique + NULL**: SQLite treats NULLs as distinct in unique indexes → use `IFNULL(col, 0)` expression indexes
  (users, catalog_items).
- **Idempotency**: sales and purchases carry `client_ref` (uuid made by the client per checkout); unique per tenant.
  A retried checkout returns the first invoice instead of creating a second one.
- **Audit**: price change at POS, void, stock adjustment, due payment edit/void, role change, subscription change →
  `audit_logs` row (who, when, entity, old → new, reason) in the same batch.

---

## §6 Database schema (migration `0001_init.sql` — draft, P0-S02 finalises)

Improvements over the first concept (kept the user's tables, names and meaning):
`stock_adjustments` became **`stock_movements`** (every stock change: opening, purchase, sale, damage, loss, manual,
void → full stock history and an adjustment is just a row); variants got **barcode** and per-variant **low_stock**;
invoices got **status/void**, **client_ref**, **biz_date**, a free-text line for **instant sale**; added **sessions**,
**subscription_payments**, **audit_logs**, **login_attempts**; `catalog_items` got `attribute_value` + `parent_id`;
money/qty as integers; invoice numbers from per-tenant counters.

```sql
-- SaaS & users -----------------------------------------------------------
CREATE TABLE tenants (
  id INTEGER PRIMARY KEY,
  shop_name TEXT NOT NULL,
  subdomain TEXT NOT NULL UNIQUE,                 -- lower-case, validated, not reserved
  logo TEXT,                                      -- small WebP data URL ≤ 40 KB (client resizes to 256 px); R2 later
  address TEXT, mobile TEXT,
  receipt_size TEXT NOT NULL DEFAULT '80mm' CHECK (receipt_size IN ('58mm','80mm','A4')),
  invoice_template TEXT NOT NULL DEFAULT 'classic' CHECK (invoice_template IN ('classic','compact','detailed')),
  invoice_prefix TEXT NOT NULL DEFAULT 'INV',
  invoice_footer TEXT,
  currency TEXT NOT NULL DEFAULT 'BDT',
  timezone TEXT NOT NULL DEFAULT 'Asia/Dhaka',
  locale TEXT NOT NULL DEFAULT 'bn' CHECK (locale IN ('bn','en')),
  allow_negative_stock INTEGER NOT NULL DEFAULT 1,  -- Q3
  plan_type TEXT NOT NULL DEFAULT 'monthly' CHECK (plan_type IN ('monthly','yearly')),
  subscription_end TEXT NOT NULL,                 -- 'YYYY-MM-DD' inclusive
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  next_sale_no INTEGER NOT NULL DEFAULT 1,
  next_purchase_no INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE subscription_payments (
  id INTEGER PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  plan_type TEXT NOT NULL CHECK (plan_type IN ('monthly','yearly')),
  amount INTEGER NOT NULL DEFAULT 0,              -- minor units, informational
  period_start TEXT NOT NULL, period_end TEXT NOT NULL,
  note TEXT, created_by INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX subpay_tenant ON subscription_payments(tenant_id, id);

CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  tenant_id INTEGER REFERENCES tenants(id),       -- NULL only for super_admin
  name TEXT NOT NULL,
  login TEXT NOT NULL,                            -- mobile or email, normalised lower-case
  password_hash TEXT NOT NULL,                    -- pbkdf2$sha256$100000$salt$hash
  role TEXT NOT NULL CHECK (role IN ('super_admin','shop_admin','manager','salesman')),
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  CHECK ((role = 'super_admin') = (tenant_id IS NULL))
);
CREATE UNIQUE INDEX users_login ON users(IFNULL(tenant_id, 0), login);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,                            -- SHA-256 hex of the random token; raw token only in the cookie
  user_id INTEGER NOT NULL REFERENCES users(id),
  tenant_id INTEGER REFERENCES tenants(id),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE login_attempts (                     -- brute-force limit: key = ip|login
  key TEXT PRIMARY KEY, count INTEGER NOT NULL, window_start INTEGER NOT NULL
);

-- Catalog & inventory ----------------------------------------------------
CREATE TABLE catalog_items (
  id INTEGER PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  type TEXT NOT NULL CHECK (type IN ('category','brand','unit','attribute','attribute_value')),
  parent_id INTEGER REFERENCES catalog_items(id), -- attribute_value → its attribute
  name TEXT NOT NULL
);
CREATE UNIQUE INDEX catalog_unique ON catalog_items(tenant_id, type, IFNULL(parent_id, 0), name COLLATE NOCASE);

CREATE TABLE products (
  id INTEGER PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  name TEXT NOT NULL,
  category_id INTEGER REFERENCES catalog_items(id),
  brand_id INTEGER REFERENCES catalog_items(id),
  sale_unit_id INTEGER REFERENCES catalog_items(id),
  purchase_unit_id INTEGER REFERENCES catalog_items(id),
  unit_rate INTEGER NOT NULL DEFAULT 1000,        -- q3: sale units per purchase unit (1 box = 10 pcs → 10000)
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX products_tenant_name ON products(tenant_id, is_active, name);

CREATE TABLE product_variants (                   -- stock & prices live here; 'Default' when no variants
  id INTEGER PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  name TEXT NOT NULL DEFAULT 'Default',           -- '500g', '1 Inch', 'Red'
  barcode TEXT,
  purchase_price INTEGER NOT NULL DEFAULT 0,      -- cost per SALE unit (minor units), see Q2
  sale_price INTEGER NOT NULL DEFAULT 0,
  stock INTEGER NOT NULL DEFAULT 0,               -- q3, in sale units
  low_stock INTEGER NOT NULL DEFAULT 0,           -- q3 alert level
  is_active INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX variants_product ON product_variants(tenant_id, product_id);
CREATE UNIQUE INDEX variants_barcode ON product_variants(tenant_id, barcode) WHERE barcode IS NOT NULL;

-- Parties ----------------------------------------------------------------
CREATE TABLE parties (
  id INTEGER PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  type TEXT NOT NULL CHECK (type IN ('customer','supplier')),
  customer_category TEXT CHECK (customer_category IN ('b2c','b2b')),  -- NULL for suppliers
  name TEXT NOT NULL, mobile TEXT, address TEXT,
  due INTEGER NOT NULL DEFAULT 0,                 -- customer: owes the shop; supplier: shop owes them (minor units)
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX parties_tenant ON parties(tenant_id, type, is_active, name);
CREATE INDEX parties_mobile ON parties(tenant_id, mobile);

-- Sales, purchases, stock, dues, expenses --------------------------------
CREATE TABLE invoices (
  id INTEGER PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  type TEXT NOT NULL CHECK (type IN ('sale','purchase')),
  invoice_no INTEGER NOT NULL,                    -- from tenants.next_sale_no / next_purchase_no
  party_id INTEGER REFERENCES parties(id),        -- NULL = walk-in customer / no supplier
  subtotal INTEGER NOT NULL, discount INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL, paid INTEGER NOT NULL DEFAULT 0, due INTEGER NOT NULL DEFAULT 0,
  payment_method TEXT CHECK (payment_method IN ('cash','digital')),  -- NULL when paid = 0
  status TEXT NOT NULL DEFAULT 'done' CHECK (status IN ('done','void')),
  note TEXT,
  client_ref TEXT NOT NULL,                       -- idempotency key from the client
  biz_date TEXT NOT NULL,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  voided_by INTEGER REFERENCES users(id), voided_at INTEGER, void_reason TEXT,
  CHECK (due = 0 OR party_id IS NOT NULL),        -- a due needs a known party
  CHECK (total = subtotal - discount AND total = paid + due)
);
CREATE UNIQUE INDEX invoices_no ON invoices(tenant_id, type, invoice_no);
CREATE UNIQUE INDEX invoices_ref ON invoices(tenant_id, client_ref);
CREATE INDEX invoices_day ON invoices(tenant_id, type, biz_date);
CREATE INDEX invoices_party ON invoices(tenant_id, party_id);

CREATE TABLE invoice_items (
  id INTEGER PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  invoice_id INTEGER NOT NULL REFERENCES invoices(id),
  variant_id INTEGER REFERENCES product_variants(id), -- NULL = instant sale line (no stock)
  name TEXT NOT NULL,                             -- snapshot "Product — Variant" or free text
  qty INTEGER NOT NULL,                           -- q3, sale units (purchase: converted to sale units)
  unit_price INTEGER NOT NULL,                    -- price actually charged / paid (POS override kept)
  cost_price INTEGER NOT NULL DEFAULT 0,          -- cost per unit at that moment → exact profit
  total INTEGER NOT NULL
);
CREATE INDEX items_invoice ON invoice_items(tenant_id, invoice_id);
CREATE INDEX items_variant ON invoice_items(tenant_id, variant_id);

CREATE TABLE stock_movements (
  id INTEGER PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  variant_id INTEGER NOT NULL REFERENCES product_variants(id),
  type TEXT NOT NULL CHECK (type IN ('opening','purchase','sale','damage','loss','manual_add','manual_remove','void')),
  qty INTEGER NOT NULL,                           -- q3, signed (+ in, − out)
  unit_cost INTEGER NOT NULL DEFAULT 0,           -- for loss valuation
  invoice_id INTEGER REFERENCES invoices(id),
  note TEXT,
  biz_date TEXT NOT NULL,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX moves_variant ON stock_movements(tenant_id, variant_id, id);
CREATE INDEX moves_day ON stock_movements(tenant_id, biz_date, type);

CREATE TABLE due_transactions (                   -- due collection (in) / supplier payment (out)
  id INTEGER PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  party_id INTEGER NOT NULL REFERENCES parties(id),
  direction TEXT NOT NULL CHECK (direction IN ('in','out')),
  amount INTEGER NOT NULL CHECK (amount > 0),
  payment_method TEXT NOT NULL CHECK (payment_method IN ('cash','digital')),
  note TEXT, biz_date TEXT NOT NULL,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX duetx_party ON due_transactions(tenant_id, party_id, id);
CREATE INDEX duetx_day ON due_transactions(tenant_id, biz_date);

CREATE TABLE expenses (
  id INTEGER PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  category TEXT NOT NULL DEFAULT 'General',       -- free text with suggestions (rent, salary, bills…)
  title TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount > 0),
  payment_method TEXT NOT NULL DEFAULT 'cash' CHECK (payment_method IN ('cash','digital')),
  biz_date TEXT NOT NULL, note TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX expenses_day ON expenses(tenant_id, biz_date);

CREATE TABLE audit_logs (
  id INTEGER PRIMARY KEY,
  tenant_id INTEGER REFERENCES tenants(id),       -- NULL for super-admin actions
  user_id INTEGER NOT NULL REFERENCES users(id),
  action TEXT NOT NULL,                           -- 'sale.price_override', 'sale.void', 'stock.adjust', …
  entity TEXT NOT NULL, entity_id INTEGER,
  data TEXT,                                      -- JSON {old, new, reason}
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX audit_tenant ON audit_logs(tenant_id, id);
```

**Key write recipes** (each = one `DB.batch`):
- *Sale*: `UPDATE tenants SET next_sale_no = next_sale_no + 1 WHERE id=?` → `INSERT invoices (..., invoice_no = (SELECT next_sale_no - 1 FROM tenants WHERE id=?))`
  → items (`invoice_id = last_insert_rowid()` captured via `(SELECT id FROM invoices WHERE tenant_id=? AND client_ref=?)`)
  → `UPDATE product_variants SET stock = stock - ? WHERE id=? AND tenant_id=?` (+ `AND stock >= ?` when negative stock is off; check `meta.changes`)
  → `stock_movements` rows → `UPDATE parties SET due = due + ?` when due > 0 → audit rows for price overrides.
- *Purchase*: same shape; stock `+ qty × unit_rate`; cost per sale unit = price ÷ unit_rate; variant `purchase_price` updated per Q2.
- *Void sale*: guarded `UPDATE invoices SET status='void' … WHERE id=? AND tenant_id=? AND status='done'` first; reverse stock
  (`void` movements), reverse party due, audit. If the guard changed 0 rows the batch must not apply the rest → do the
  guarded update as a separate first statement and abort on `changes = 0` (accept the tiny race window, or use a
  sub-select condition on every following statement: `WHERE EXISTS (SELECT 1 FROM invoices WHERE id=? AND voided_at = ?)`).
- *Due payment*: `due_transactions` row + `UPDATE parties SET due = due ∓ amount`.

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
| change price at POS | | ✔ | ✔ | ✔ (Q5) |
| void a sale | | ✔ | ✔ | |
| expenses | | ✔ | ✔ | add only |
| reports & dashboard money totals | | ✔ | ✔ | own today's sales |
| see cost price / profit | | ✔ | ✔ | |

Server checks every permission (fail closed). The client only hides UI. A tenant can never have zero active shop_admins.

---

## §8 UX and design direction (mobile first)

Read `C:\Users\Laptop Point\.claude\design-references.md` before UI work; design notes go to `.ai/design.md`.

- **Phone layout:** top bar (shop name, sync dot), content, **bottom nav with 5 items**: Home · Sell · Products ·
  Reports · More. The **Sell** button is the centre, raised; the active indicator is one sliding pill (no colour swap).
  Desktop: same pages, left sidebar, 2-column POS (catalog | cart).
- **POS = the product.** Open to a search field with focus, scan button, recent / favourite products as a grid of
  big tappable tiles; tap = +1, long-press = qty/price sheet; cart as a bottom sheet with live total; **Pay** opens one
  sheet: amount received (number pad, quick notes ৳100/500/1000 and "exact"), cash | digital toggle, change or due
  shown live, customer picker only when due > 0 or user wants it. Target: a 3-item cash sale in ≤ 6 taps.
- **Forgiveness:** undo toast after removing a cart line; void with reason instead of delete; nothing destructive without a confirm.
- **Speed:** catalog cached in memory + `localStorage` with a version stamp; optimistic UI for cart; skeletons not spinners.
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
5. Multi-statement writes are one `DB.batch`; concurrency guarded (`WHERE stock >= ?`, `status='done'`, counters).
6. Idempotency key (`client_ref`) unique per tenant, and a replay returns only that tenant's invoice.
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
Tests use local D1 only. Playwright starts a dedicated Vite server with persistence disabled.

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

## §13 Open questions (defaults are used until the user decides)

| # | Question | Default used |
|---|---|---|
| Q1 | Production root domain and app/brand name? | `ROOT_DOMAIN` env var; placeholder name "Shop POS" |
| Q2 | Cost method for profit: last purchase price or moving weighted average? | moving weighted average per variant |
| Q3 | Allow selling more than stock (negative stock)? | allowed, with a warning; shop setting can turn it off |
| Q4 | What happens when a subscription expires? | 7-day grace with banner, then read-only (no new sales/purchases) until renewed |
| Q5 | May a salesman change price at POS / give discount? | yes, logged in audit; warn when below cost |
| Q6 | Subscription prices (monthly/yearly) and is payment recorded only manually by the super admin? | manual record, amount informational |
| Q7 | Default UI language for new shops? | Bangla, switchable per user |

---

## §14 Backlog (not scheduled; append-only ideas)

Offline POS queue (IndexedDB + `client_ref` replay) · Bluetooth ESC/POS printing · WhatsApp/SMS invoice & due reminder ·
barcode label printing with copies per product · sales return · CSV product import · batch/expiry dates for pharmacy ·
R2 for logos/product photos · multi-branch · daily summary table if reports slow down.
