ALTER TABLE products ADD COLUMN purchase_price INTEGER CHECK (purchase_price BETWEEN 0 AND 1000000000);
ALTER TABLE products ADD COLUMN revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0);

ALTER TABLE product_variants ADD COLUMN name_key TEXT;
ALTER TABLE product_variants ADD COLUMN combination_key TEXT;
CREATE UNIQUE INDEX variant_normalized_name
  ON product_variants(tenant_id, product_id, coalesce(name_key, lower(name)));
CREATE UNIQUE INDEX variant_attribute_combination
  ON product_variants(tenant_id, product_id, combination_key) WHERE combination_key IS NOT NULL;
