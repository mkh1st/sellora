-- Tenant ids are positive. Scope zero represents the platform in composite keys.
CREATE TABLE tenants (
  id INTEGER PRIMARY KEY CHECK (id > 0),
  shop_name TEXT NOT NULL CHECK (length(trim(shop_name)) > 0),
  subdomain TEXT NOT NULL UNIQUE CHECK (
    length(subdomain) BETWEEN 3 AND 32 AND subdomain NOT GLOB '*[^a-z0-9-]*'
    AND subdomain NOT GLOB '-*' AND subdomain NOT GLOB '*-'
    AND subdomain NOT IN ('www','app','admin','api','static','assets','mail','ftp','cdn','dev','staging','test')
  ),
  logo TEXT,
  address TEXT,
  mobile TEXT,
  receipt_size TEXT NOT NULL DEFAULT '80mm' CHECK (receipt_size IN ('58mm','80mm','A4')),
  invoice_template TEXT NOT NULL DEFAULT 'classic' CHECK (invoice_template IN ('classic','compact','detailed')),
  invoice_prefix TEXT NOT NULL DEFAULT 'INV',
  invoice_footer TEXT,
  currency TEXT NOT NULL DEFAULT 'BDT',
  timezone TEXT NOT NULL DEFAULT 'Asia/Dhaka',
  locale TEXT NOT NULL DEFAULT 'bn' CHECK (locale IN ('bn','en')),
  allow_negative_stock INTEGER NOT NULL DEFAULT 1 CHECK (allow_negative_stock IN (0,1)),
  plan_type TEXT NOT NULL DEFAULT 'monthly' CHECK (plan_type IN ('monthly','yearly')),
  subscription_end TEXT NOT NULL CHECK (date(subscription_end, '+0 days') IS subscription_end),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  next_sale_no INTEGER NOT NULL DEFAULT 1 CHECK (next_sale_no BETWEEN 1 AND 1000000000000),
  next_purchase_no INTEGER NOT NULL DEFAULT 1 CHECK (next_purchase_no BETWEEN 1 AND 1000000000000),
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;

CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  tenant_id INTEGER REFERENCES tenants(id),
  scope INTEGER GENERATED ALWAYS AS (coalesce(tenant_id, 0)),
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  login TEXT NOT NULL CHECK (login = lower(trim(login)) AND length(login) > 0),
  password_hash TEXT NOT NULL CHECK (length(password_hash) > 0),
  role TEXT NOT NULL CHECK (role IN ('super_admin','shop_admin','manager','salesman')),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  CHECK ((role = 'super_admin') = (tenant_id IS NULL)),
  UNIQUE (tenant_id, id),
  UNIQUE (scope, id)
) STRICT;
CREATE UNIQUE INDEX users_login ON users(scope, login);
CREATE INDEX users_active_role ON users(tenant_id, role, is_active);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY CHECK (length(id) = 64 AND id NOT GLOB '*[^0-9a-f]*'),
  user_id INTEGER NOT NULL,
  tenant_id INTEGER REFERENCES tenants(id),
  scope INTEGER GENERATED ALWAYS AS (coalesce(tenant_id, 0)),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  CHECK (expires_at > created_at),
  FOREIGN KEY (scope, user_id) REFERENCES users(scope, id)
) STRICT;
CREATE INDEX sessions_user ON sessions(user_id, scope);
CREATE INDEX sessions_tenant ON sessions(tenant_id, user_id);
CREATE INDEX sessions_expiry ON sessions(expires_at);

CREATE TABLE login_attempts (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL CHECK (count > 0),
  window_start INTEGER NOT NULL
) STRICT;

CREATE TABLE subscription_payments (
  id INTEGER PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  plan_type TEXT NOT NULL CHECK (plan_type IN ('monthly','yearly')),
  amount INTEGER NOT NULL DEFAULT 0 CHECK (amount BETWEEN 0 AND 1000000000000),
  period_start TEXT NOT NULL CHECK (date(period_start, '+0 days') IS period_start),
  period_end TEXT NOT NULL CHECK (date(period_end, '+0 days') IS period_end AND period_end >= period_start),
  note TEXT,
  created_by INTEGER NOT NULL,
  actor_scope INTEGER GENERATED ALWAYS AS (0),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  FOREIGN KEY (actor_scope, created_by) REFERENCES users(scope, id)
) STRICT;
CREATE INDEX subpay_tenant ON subscription_payments(tenant_id, id);

CREATE TABLE catalog_items (
  id INTEGER PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  type TEXT NOT NULL CHECK (type IN ('category','brand','unit','attribute','attribute_value')),
  parent_id INTEGER,
  parent_type TEXT GENERATED ALWAYS AS ('attribute'),
  name TEXT NOT NULL CHECK (name = trim(name) AND length(name) > 0),
  CHECK ((type = 'attribute_value') = (parent_id IS NOT NULL)),
  UNIQUE (tenant_id, type, id),
  FOREIGN KEY (tenant_id, parent_type, parent_id) REFERENCES catalog_items(tenant_id, type, id)
) STRICT;
CREATE UNIQUE INDEX catalog_unique ON catalog_items(tenant_id, type, coalesce(parent_id, 0), name COLLATE NOCASE);

CREATE TABLE products (
  id INTEGER PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  category_id INTEGER,
  brand_id INTEGER,
  sale_unit_id INTEGER,
  purchase_unit_id INTEGER,
  category_type TEXT GENERATED ALWAYS AS ('category'),
  brand_type TEXT GENERATED ALWAYS AS ('brand'),
  unit_type TEXT GENERATED ALWAYS AS ('unit'),
  unit_rate INTEGER NOT NULL DEFAULT 1000 CHECK (unit_rate BETWEEN 1 AND 1000000000),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, category_type, category_id) REFERENCES catalog_items(tenant_id, type, id),
  FOREIGN KEY (tenant_id, brand_type, brand_id) REFERENCES catalog_items(tenant_id, type, id),
  FOREIGN KEY (tenant_id, unit_type, sale_unit_id) REFERENCES catalog_items(tenant_id, type, id),
  FOREIGN KEY (tenant_id, unit_type, purchase_unit_id) REFERENCES catalog_items(tenant_id, type, id)
) STRICT;
CREATE INDEX products_tenant_name ON products(tenant_id, is_active, name);

CREATE TABLE product_variants (
  id INTEGER PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  product_id INTEGER NOT NULL,
  name TEXT NOT NULL DEFAULT 'Default' COLLATE NOCASE CHECK (name = trim(name) AND length(name) > 0),
  barcode TEXT CHECK (barcode = trim(barcode) AND length(barcode) > 0),
  sale_price INTEGER NOT NULL DEFAULT 0 CHECK (sale_price BETWEEN 0 AND 1000000000),
  stock INTEGER NOT NULL DEFAULT 0 CHECK (stock BETWEEN -1000000000000 AND 1000000000000),
  stock_value INTEGER DEFAULT 0 CHECK (stock_value BETWEEN 0 AND 1000000000000),
  low_stock INTEGER NOT NULL DEFAULT 0 CHECK (low_stock BETWEEN 0 AND 1000000000000),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  CHECK (stock <> 0 OR stock_value IS 0),
  CHECK (stock >= 0 OR stock_value IS NULL),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, product_id, name),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products(tenant_id, id)
) STRICT;
CREATE UNIQUE INDEX variants_barcode ON product_variants(tenant_id, barcode) WHERE barcode IS NOT NULL;

CREATE TABLE parties (
  id INTEGER PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  type TEXT NOT NULL CHECK (type IN ('customer','supplier')),
  customer_category TEXT CHECK (customer_category IN ('b2c','b2b')),
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  mobile TEXT,
  address TEXT,
  due INTEGER NOT NULL DEFAULT 0 CHECK (due BETWEEN 0 AND 1000000000000),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  CHECK ((type = 'customer') = (customer_category IS NOT NULL)),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, type, id)
) STRICT;
CREATE INDEX parties_tenant ON parties(tenant_id, type, is_active, name);
CREATE INDEX parties_mobile ON parties(tenant_id, mobile);

CREATE TABLE invoices (
  id INTEGER PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  type TEXT NOT NULL CHECK (type IN ('sale','purchase')),
  invoice_no INTEGER NOT NULL CHECK (invoice_no BETWEEN 1 AND 1000000000000),
  party_id INTEGER,
  party_type TEXT GENERATED ALWAYS AS (CASE type WHEN 'sale' THEN 'customer' ELSE 'supplier' END),
  subtotal INTEGER NOT NULL CHECK (subtotal BETWEEN 0 AND 1000000000000),
  discount INTEGER NOT NULL DEFAULT 0 CHECK (discount >= 0),
  total INTEGER NOT NULL CHECK (total >= 0),
  paid INTEGER NOT NULL DEFAULT 0 CHECK (paid >= 0),
  due INTEGER NOT NULL DEFAULT 0 CHECK (due >= 0),
  payment_method TEXT CHECK (payment_method IN ('cash','digital')),
  status TEXT NOT NULL DEFAULT 'done' CHECK (status IN ('done','void')),
  note TEXT,
  client_ref TEXT NOT NULL CHECK (length(client_ref) BETWEEN 1 AND 128),
  biz_date TEXT NOT NULL CHECK (date(biz_date, '+0 days') IS biz_date),
  created_by INTEGER NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  voided_by INTEGER,
  voided_at INTEGER,
  void_reason TEXT,
  CONSTRAINT invoice_due_party CHECK (due = 0 OR party_id IS NOT NULL),
  CONSTRAINT invoice_totals CHECK (total = subtotal - discount AND total = paid + due),
  CHECK ((paid > 0) = (payment_method IS NOT NULL)),
  CHECK (
    (status = 'done' AND voided_by IS NULL AND voided_at IS NULL AND void_reason IS NULL)
    OR (status = 'void' AND voided_by IS NOT NULL AND voided_at IS NOT NULL
        AND void_reason IS NOT NULL AND length(trim(void_reason)) > 0)
  ),
  UNIQUE (tenant_id, type, id),
  UNIQUE (tenant_id, party_id, id),
  FOREIGN KEY (tenant_id, party_type, party_id) REFERENCES parties(tenant_id, type, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users(tenant_id, id),
  FOREIGN KEY (tenant_id, voided_by) REFERENCES users(tenant_id, id)
) STRICT;
CREATE UNIQUE INDEX invoices_no ON invoices(tenant_id, type, invoice_no);
CREATE UNIQUE INDEX invoices_ref ON invoices(tenant_id, client_ref);
CREATE INDEX invoices_day ON invoices(tenant_id, type, biz_date);

CREATE TABLE invoice_items (
  id INTEGER PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  invoice_id INTEGER NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('sale','purchase')),
  variant_id INTEGER,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  qty INTEGER NOT NULL CHECK (qty BETWEEN 1 AND 1000000000000),
  entered_qty INTEGER NOT NULL CHECK (entered_qty BETWEEN 1 AND 1000000000),
  unit_name TEXT NOT NULL CHECK (length(trim(unit_name)) > 0),
  base_unit_name TEXT NOT NULL CHECK (length(trim(base_unit_name)) > 0),
  unit_rate INTEGER NOT NULL CHECK (unit_rate BETWEEN 1 AND 1000000000),
  unit_price INTEGER NOT NULL CHECK (unit_price BETWEEN 1 AND 1000000000),
  total INTEGER NOT NULL CHECK (total BETWEEN 0 AND 1000000000000),
  discount INTEGER NOT NULL DEFAULT 0 CHECK (discount BETWEEN 0 AND total),
  cost_amount INTEGER CHECK (cost_amount BETWEEN 0 AND 1000000000000),
  CHECK (type <> 'sale' OR unit_rate = 1000),
  CHECK (type <> 'purchase' OR (variant_id IS NOT NULL AND cost_amount IS (total - discount))),
  CHECK (variant_id IS NOT NULL OR cost_amount IS NULL),
  CONSTRAINT invoice_line_conversion CHECK (entered_qty * unit_rate = qty * 1000),
  CONSTRAINT invoice_line_total CHECK (total = (entered_qty * unit_price + 500) / 1000),
  FOREIGN KEY (tenant_id, type, invoice_id) REFERENCES invoices(tenant_id, type, id),
  FOREIGN KEY (tenant_id, variant_id) REFERENCES product_variants(tenant_id, id)
) STRICT;
CREATE INDEX items_invoice ON invoice_items(tenant_id, invoice_id);
CREATE INDEX items_variant ON invoice_items(tenant_id, variant_id);

CREATE TABLE stock_movements (
  id INTEGER PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  variant_id INTEGER NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('opening','purchase','sale','damage','loss','manual_add','manual_remove','void')),
  qty INTEGER NOT NULL CHECK (qty BETWEEN -1000000000000 AND 1000000000000 AND qty <> 0),
  value_delta INTEGER CHECK (value_delta BETWEEN -1000000000000 AND 1000000000000),
  invoice_id INTEGER,
  invoice_type TEXT,
  note TEXT,
  biz_date TEXT NOT NULL CHECK (date(biz_date, '+0 days') IS biz_date),
  created_by INTEGER NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  CHECK (value_delta IS NULL OR value_delta = 0 OR (value_delta > 0) = (qty > 0)),
  CHECK (
    (type IN ('sale','purchase') AND invoice_type IS type AND invoice_id IS NOT NULL)
    OR (type = 'void' AND invoice_type IS NOT NULL AND invoice_id IS NOT NULL)
    OR (type NOT IN ('sale','purchase','void') AND invoice_type IS NULL AND invoice_id IS NULL)
  ),
  CHECK (
    (type IN ('opening','purchase','manual_add') AND qty > 0)
    OR (type IN ('sale','damage','loss','manual_remove') AND qty < 0)
    OR (type = 'void' AND (qty > 0) = (invoice_type = 'sale'))
  ),
  FOREIGN KEY (tenant_id, variant_id) REFERENCES product_variants(tenant_id, id),
  FOREIGN KEY (tenant_id, invoice_type, invoice_id) REFERENCES invoices(tenant_id, type, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users(tenant_id, id)
) STRICT;
CREATE INDEX moves_variant ON stock_movements(tenant_id, variant_id, id);
CREATE INDEX moves_day ON stock_movements(tenant_id, biz_date, type);
CREATE UNIQUE INDEX moves_invoice_variant ON stock_movements(tenant_id, invoice_id, variant_id, type)
  WHERE invoice_id IS NOT NULL;

CREATE TRIGGER products_preserve_base_unit
BEFORE UPDATE OF sale_unit_id ON products
WHEN NEW.sale_unit_id IS NOT OLD.sale_unit_id AND EXISTS (
  SELECT 1 FROM product_variants v WHERE v.tenant_id = OLD.tenant_id AND v.product_id = OLD.id
  AND (EXISTS (SELECT 1 FROM stock_movements m WHERE m.tenant_id = v.tenant_id AND m.variant_id = v.id)
    OR EXISTS (SELECT 1 FROM invoice_items i WHERE i.tenant_id = v.tenant_id AND i.variant_id = v.id))
)
BEGIN
  SELECT RAISE(ABORT, 'Cannot change a product base unit with history');
END;

CREATE TRIGGER variants_preserve_product
BEFORE UPDATE OF product_id ON product_variants WHEN NEW.product_id <> OLD.product_id
BEGIN
  SELECT RAISE(ABORT, 'Cannot move a variant to another product');
END;

CREATE TABLE due_transactions (
  id INTEGER PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  party_id INTEGER NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('in','out')),
  party_type TEXT GENERATED ALWAYS AS (CASE direction WHEN 'in' THEN 'customer' ELSE 'supplier' END),
  kind TEXT NOT NULL CHECK (kind IN ('opening','payment','reversal')),
  amount INTEGER NOT NULL CHECK (amount BETWEEN 1 AND 1000000000000),
  payment_method TEXT CHECK (payment_method IN ('cash','digital')),
  reverses_id INTEGER,
  reversed_kind TEXT GENERATED ALWAYS AS ('payment'),
  note TEXT,
  biz_date TEXT NOT NULL CHECK (date(biz_date, '+0 days') IS biz_date),
  created_by INTEGER NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  CHECK ((kind = 'opening') = (payment_method IS NULL)),
  CHECK ((kind = 'reversal') = (reverses_id IS NOT NULL)),
  CHECK (kind <> 'reversal' OR (note IS NOT NULL AND length(trim(note)) > 0)),
  UNIQUE (tenant_id, party_id, id, kind),
  UNIQUE (tenant_id, party_id, id, kind, amount, payment_method),
  FOREIGN KEY (tenant_id, party_type, party_id) REFERENCES parties(tenant_id, type, id),
  FOREIGN KEY (tenant_id, party_id, reverses_id, reversed_kind, amount, payment_method)
    REFERENCES due_transactions(tenant_id, party_id, id, kind, amount, payment_method),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users(tenant_id, id)
) STRICT;
CREATE UNIQUE INDEX duetx_reversal ON due_transactions(tenant_id, reverses_id) WHERE reverses_id IS NOT NULL;
CREATE INDEX duetx_day ON due_transactions(tenant_id, biz_date);

CREATE TABLE due_allocations (
  id INTEGER PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  party_id INTEGER NOT NULL,
  payment_id INTEGER NOT NULL,
  payment_kind TEXT GENERATED ALWAYS AS ('payment'),
  invoice_id INTEGER,
  opening_id INTEGER,
  opening_kind TEXT GENERATED ALWAYS AS ('opening'),
  amount INTEGER NOT NULL CHECK (amount BETWEEN 1 AND 1000000000000),
  CHECK ((invoice_id IS NOT NULL) <> (opening_id IS NOT NULL)),
  FOREIGN KEY (tenant_id, party_id, payment_id, payment_kind) REFERENCES due_transactions(tenant_id, party_id, id, kind),
  FOREIGN KEY (tenant_id, party_id, invoice_id) REFERENCES invoices(tenant_id, party_id, id),
  FOREIGN KEY (tenant_id, party_id, opening_id, opening_kind) REFERENCES due_transactions(tenant_id, party_id, id, kind)
) STRICT;
CREATE UNIQUE INDEX due_invoice_alloc ON due_allocations(tenant_id, invoice_id, payment_id) WHERE invoice_id IS NOT NULL;
CREATE UNIQUE INDEX due_opening_alloc ON due_allocations(tenant_id, opening_id, payment_id) WHERE opening_id IS NOT NULL;
CREATE INDEX due_allocations_payment ON due_allocations(tenant_id, payment_id);

CREATE TABLE expenses (
  id INTEGER PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  category TEXT NOT NULL DEFAULT 'General' CHECK (length(trim(category)) > 0),
  title TEXT NOT NULL CHECK (length(trim(title)) > 0),
  amount INTEGER NOT NULL CHECK (amount BETWEEN 1 AND 1000000000000),
  payment_method TEXT NOT NULL DEFAULT 'cash' CHECK (payment_method IN ('cash','digital')),
  status TEXT NOT NULL DEFAULT 'done' CHECK (status IN ('done','void')),
  replaces_id INTEGER CHECK (replaces_id <> id),
  replaced_status TEXT GENERATED ALWAYS AS ('void'),
  biz_date TEXT NOT NULL CHECK (date(biz_date, '+0 days') IS biz_date),
  note TEXT,
  created_by INTEGER NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  voided_by INTEGER,
  voided_at INTEGER,
  void_reason TEXT,
  CHECK (
    (status = 'done' AND voided_by IS NULL AND voided_at IS NULL AND void_reason IS NULL)
    OR (status = 'void' AND voided_by IS NOT NULL AND voided_at IS NOT NULL
        AND void_reason IS NOT NULL AND length(trim(void_reason)) > 0)
  ),
  UNIQUE (tenant_id, biz_date, status, id),
  FOREIGN KEY (tenant_id, biz_date, replaced_status, replaces_id) REFERENCES expenses(tenant_id, biz_date, status, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users(tenant_id, id),
  FOREIGN KEY (tenant_id, voided_by) REFERENCES users(tenant_id, id)
) STRICT;
CREATE UNIQUE INDEX expenses_replacement ON expenses(tenant_id, replaces_id) WHERE replaces_id IS NOT NULL;

CREATE TABLE operation_requests (
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  operation TEXT NOT NULL CHECK (length(operation) BETWEEN 1 AND 64),
  client_ref TEXT NOT NULL CHECK (length(client_ref) BETWEEN 1 AND 128),
  actor_id INTEGER NOT NULL,
  actor_scope INTEGER GENERATED ALWAYS AS (CASE operation WHEN 'subscription.renew' THEN 0 ELSE tenant_id END),
  request_hash TEXT NOT NULL CHECK (length(request_hash) = 64 AND request_hash NOT GLOB '*[^0-9a-f]*'),
  result_id INTEGER NOT NULL CHECK (result_id > 0),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (tenant_id, operation, client_ref),
  FOREIGN KEY (actor_scope, actor_id) REFERENCES users(scope, id)
) STRICT;

CREATE TABLE audit_logs (
  id INTEGER PRIMARY KEY,
  tenant_id INTEGER REFERENCES tenants(id),
  user_id INTEGER NOT NULL,
  actor_scope INTEGER GENERATED ALWAYS AS (coalesce(tenant_id, 0)),
  action TEXT NOT NULL CHECK (length(action) > 0),
  entity TEXT NOT NULL CHECK (length(entity) > 0),
  entity_id INTEGER,
  data TEXT CHECK (data IS NULL OR json_valid(data)),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  FOREIGN KEY (actor_scope, user_id) REFERENCES users(scope, id)
) STRICT;
CREATE INDEX audit_tenant ON audit_logs(tenant_id, id);

-- A false batch precondition attempts an insert here and aborts the entire transaction.
CREATE TABLE rejected_business_actions (
  reason TEXT NOT NULL,
  CONSTRAINT business_precondition CHECK (0)
) STRICT;
