ALTER TABLE operation_requests ADD COLUMN target_id INTEGER CHECK (target_id > 0);

CREATE TABLE operation_cancellations (
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  operation TEXT NOT NULL CHECK (length(operation) BETWEEN 1 AND 64),
  client_ref TEXT NOT NULL CHECK (length(client_ref) BETWEEN 1 AND 128),
  actor_id INTEGER NOT NULL,
  target_id INTEGER CHECK (target_id > 0),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (tenant_id, operation, client_ref, actor_id),
  FOREIGN KEY (tenant_id, actor_id) REFERENCES users(tenant_id, id)
) STRICT;

CREATE TRIGGER operation_requests_reject_closed
BEFORE INSERT ON operation_requests
WHEN EXISTS (
  SELECT 1 FROM operation_cancellations
  WHERE tenant_id = NEW.tenant_id AND operation = NEW.operation
    AND client_ref = NEW.client_ref AND actor_id = NEW.actor_id
)
BEGIN
  SELECT RAISE(ABORT, 'operation reference closed');
END;
