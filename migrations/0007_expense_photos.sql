CREATE UNIQUE INDEX expenses_tenant_id ON expenses(tenant_id, id);

CREATE TABLE expense_photos (
  tenant_id INTEGER NOT NULL,
  expense_id INTEGER NOT NULL,
  r2_key TEXT NOT NULL UNIQUE,
  content_type TEXT NOT NULL CHECK (content_type IN ('image/webp','image/jpeg','image/png')),
  request_hash TEXT NOT NULL,
  PRIMARY KEY (tenant_id, expense_id),
  FOREIGN KEY (tenant_id, expense_id) REFERENCES expenses(tenant_id,id)
) STRICT;
