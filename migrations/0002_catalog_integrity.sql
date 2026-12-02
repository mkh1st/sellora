-- Existing rows keep their names. New writes store a normalized, lower-case key.
ALTER TABLE catalog_items ADD COLUMN name_key TEXT;
CREATE UNIQUE INDEX catalog_name_key
  ON catalog_items(tenant_id, type, coalesce(parent_id, 0), coalesce(name_key, lower(name)));

-- A deleted item ID must never identify a later item or a different replay result.
CREATE TABLE catalog_item_sequence (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  last_id INTEGER NOT NULL CHECK (last_id >= 0)
) STRICT;
INSERT INTO catalog_item_sequence SELECT 1, coalesce(max(id), 0) FROM catalog_items;
CREATE TRIGGER catalog_item_track_id AFTER INSERT ON catalog_items
BEGIN
  UPDATE catalog_item_sequence SET last_id = new.id WHERE singleton = 1 AND last_id < new.id;
END;

-- A variant picks at most one value from each attribute, including archived variants.
CREATE UNIQUE INDEX catalog_value_parent ON catalog_items(tenant_id, parent_id, id);
CREATE TABLE variant_attribute_values (
  tenant_id INTEGER NOT NULL,
  variant_id INTEGER NOT NULL,
  attribute_id INTEGER NOT NULL,
  value_id INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, variant_id, attribute_id),
  FOREIGN KEY (tenant_id, variant_id) REFERENCES product_variants(tenant_id, id),
  FOREIGN KEY (tenant_id, attribute_id, value_id) REFERENCES catalog_items(tenant_id, parent_id, id)
) STRICT;
CREATE INDEX variants_attribute_value ON variant_attribute_values(tenant_id, attribute_id, value_id);
