CREATE TABLE sale_attachments (
  id INTEGER PRIMARY KEY,
  tenant_id INTEGER NOT NULL,
  invoice_id INTEGER NOT NULL,
  invoice_type TEXT GENERATED ALWAYS AS ('sale') STORED,
  r2_key TEXT NOT NULL UNIQUE,
  content_type TEXT NOT NULL CHECK (content_type IN ('image/webp','image/jpeg','image/png')),
  bytes INTEGER NOT NULL CHECK (bytes BETWEEN 1 AND 102400),
  width INTEGER NOT NULL CHECK (width BETWEEN 1 AND 1024),
  height INTEGER NOT NULL CHECK (height BETWEEN 1 AND 1024),
  client_ref TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  created_by INTEGER NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  removed_by INTEGER,
  removed_at INTEGER,
  remove_reason TEXT,
  CHECK ((removed_at IS NULL AND removed_by IS NULL AND remove_reason IS NULL) OR
    (removed_at IS NOT NULL AND removed_by IS NOT NULL AND length(trim(coalesce(remove_reason,''))) > 0)),
  UNIQUE (tenant_id, created_by, client_ref),
  FOREIGN KEY (tenant_id, invoice_type, invoice_id) REFERENCES invoices(tenant_id,type,id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users(tenant_id,id),
  FOREIGN KEY (tenant_id, removed_by) REFERENCES users(tenant_id,id)
) STRICT;

CREATE INDEX sale_attachments_active ON sale_attachments(tenant_id, invoice_id) WHERE removed_at IS NULL;

CREATE TRIGGER sale_attachment_limit BEFORE INSERT ON sale_attachments
WHEN NEW.removed_at IS NULL AND (
  SELECT count(*) FROM sale_attachments
  WHERE tenant_id=NEW.tenant_id AND invoice_id=NEW.invoice_id AND removed_at IS NULL
) >= 2
BEGIN
  SELECT raise(ABORT, 'sale attachment limit');
END;

CREATE TABLE sale_photo_upload_windows (
  tenant_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  minute INTEGER NOT NULL,
  attempts INTEGER NOT NULL CHECK (attempts BETWEEN 1 AND 20),
  PRIMARY KEY (tenant_id,user_id),
  FOREIGN KEY (tenant_id,user_id) REFERENCES users(tenant_id,id)
) STRICT;
