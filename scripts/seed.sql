-- Local fixture only. All four fixture accounts use inventory-local-only.
-- Run once on a disposable local database after applying migrations.
INSERT INTO tenants (id, shop_name, subdomain, subscription_end)
VALUES (1, 'Demo Shop', 'demo', date('now', '+6 hours', '+30 days'));

INSERT INTO users (id, tenant_id, name, login, password_hash, role) VALUES
  (1, NULL, 'Platform Admin', 'admin@example.test', 'pbkdf2$sha256$100000$pjnBOUNmpq6ula61VCyvkw==$e9W4oWXP4tHrWagKmGIJ95xaFNvqRkIaN0/E5XXOEkg=', 'super_admin'),
  (2, 1, 'Demo Owner', 'owner@example.test', 'pbkdf2$sha256$100000$/aPmTcjYZPBQXFz1z+WjjQ==$W7Rs4co7GSgKTarT35dejFCuaUvfH3mbBYuxDrl4oSo=', 'shop_admin'),
  (3, 1, 'Demo Manager', 'manager@example.test', 'pbkdf2$sha256$100000$lDRk1SZK2q36qFxTx4p1Vg==$pXChdpzKIjBYxXsCqSpIXherbUkfuoLSKcW8weVWPp4=', 'manager'),
  (4, 1, 'Demo Sales', 'sales@example.test', 'pbkdf2$sha256$100000$LfLmJrR2wMLz3HdbtsDGPA==$gs4fM1N77/65T4STYaxnvmvst1pyHVFUsXklwvv0RrY=', 'salesman');

INSERT INTO catalog_items (id, tenant_id, type, name) VALUES
  (1, 1, 'category', 'Groceries'),
  (2, 1, 'unit', 'Piece'),
  (3, 1, 'unit', 'Box');

INSERT INTO products (id, tenant_id, name, category_id, sale_unit_id, purchase_unit_id, unit_rate)
VALUES (1, 1, 'Tea', 1, 2, 3, 3000);

INSERT INTO product_variants (id, tenant_id, product_id, barcode, sale_price, stock, stock_value, low_stock)
VALUES (1, 1, 1, '100000001', 50, 3000, 100, 1000);

INSERT INTO stock_movements (tenant_id, variant_id, type, qty, value_delta, biz_date, created_by)
VALUES (1, 1, 'opening', 3000, 100, date('now', '+6 hours'), 2);
