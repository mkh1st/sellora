CREATE TABLE catalog_revisions (
  tenant_id INTEGER PRIMARY KEY REFERENCES tenants(id),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1)
) STRICT;

CREATE TRIGGER catalog_rev_products_ins AFTER INSERT ON products BEGIN
  INSERT INTO catalog_revisions(tenant_id, revision) VALUES (NEW.tenant_id, 2)
  ON CONFLICT(tenant_id) DO UPDATE SET revision = revision + 1;
END;
CREATE TRIGGER catalog_rev_products_upd AFTER UPDATE ON products BEGIN
  INSERT INTO catalog_revisions(tenant_id, revision) VALUES (NEW.tenant_id, 2)
  ON CONFLICT(tenant_id) DO UPDATE SET revision = revision + 1;
END;
CREATE TRIGGER catalog_rev_products_del AFTER DELETE ON products BEGIN
  INSERT INTO catalog_revisions(tenant_id, revision) VALUES (OLD.tenant_id, 2)
  ON CONFLICT(tenant_id) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER catalog_rev_variants_ins AFTER INSERT ON product_variants BEGIN
  INSERT INTO catalog_revisions(tenant_id, revision) VALUES (NEW.tenant_id, 2)
  ON CONFLICT(tenant_id) DO UPDATE SET revision = revision + 1;
END;
CREATE TRIGGER catalog_rev_variants_upd AFTER UPDATE ON product_variants BEGIN
  INSERT INTO catalog_revisions(tenant_id, revision) VALUES (NEW.tenant_id, 2)
  ON CONFLICT(tenant_id) DO UPDATE SET revision = revision + 1;
END;
CREATE TRIGGER catalog_rev_variants_del AFTER DELETE ON product_variants BEGIN
  INSERT INTO catalog_revisions(tenant_id, revision) VALUES (OLD.tenant_id, 2)
  ON CONFLICT(tenant_id) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER catalog_rev_catalog_ins AFTER INSERT ON catalog_items BEGIN
  INSERT INTO catalog_revisions(tenant_id, revision) VALUES (NEW.tenant_id, 2)
  ON CONFLICT(tenant_id) DO UPDATE SET revision = revision + 1;
END;
CREATE TRIGGER catalog_rev_catalog_upd AFTER UPDATE ON catalog_items BEGIN
  INSERT INTO catalog_revisions(tenant_id, revision) VALUES (NEW.tenant_id, 2)
  ON CONFLICT(tenant_id) DO UPDATE SET revision = revision + 1;
END;
CREATE TRIGGER catalog_rev_catalog_del AFTER DELETE ON catalog_items BEGIN
  INSERT INTO catalog_revisions(tenant_id, revision) VALUES (OLD.tenant_id, 2)
  ON CONFLICT(tenant_id) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER catalog_rev_tenant_neg AFTER UPDATE OF allow_negative_stock ON tenants
WHEN NEW.allow_negative_stock <> OLD.allow_negative_stock BEGIN
  INSERT INTO catalog_revisions(tenant_id, revision) VALUES (NEW.id, 2)
  ON CONFLICT(tenant_id) DO UPDATE SET revision = revision + 1;
END;

CREATE TABLE sale_receipts (
  invoice_id INTEGER PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  type TEXT GENERATED ALWAYS AS ('sale'),
  shop_name TEXT NOT NULL,
  logo TEXT,
  address TEXT,
  mobile TEXT,
  receipt_size TEXT NOT NULL CHECK (receipt_size IN ('58mm','80mm','A4')),
  invoice_template TEXT NOT NULL CHECK (invoice_template IN ('classic','compact','detailed')),
  invoice_prefix TEXT NOT NULL,
  invoice_footer TEXT,
  customer_name TEXT,
  customer_mobile TEXT,
  customer_address TEXT,
  previous_due INTEGER CHECK (previous_due >= 0),
  current_due INTEGER CHECK (current_due >= 0),
  FOREIGN KEY (tenant_id, type, invoice_id) REFERENCES invoices(tenant_id, type, id)
) STRICT;
CREATE INDEX sale_receipts_tenant ON sale_receipts(tenant_id, invoice_id);
