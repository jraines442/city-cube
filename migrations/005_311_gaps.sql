-- 311 gaps: service-level targets per category, category management, and an audit trail.

-- Target response time for a category, in hours. NULL means no target.
ALTER TABLE categories ADD COLUMN sla_hours INTEGER CHECK (sla_hours IS NULL OR (sla_hours > 0 AND sla_hours <= 8760));
-- Inactive categories stay on old requests but cannot be chosen for new ones.
ALTER TABLE categories ADD COLUMN active BOOLEAN NOT NULL DEFAULT TRUE;

-- When a request is due, set from its category's target at submission.
ALTER TABLE tickets ADD COLUMN due_at TIMESTAMPTZ;
CREATE INDEX tickets_due_open_idx ON tickets (due_at) WHERE status NOT IN ('closed', 'rejected');

-- Who changed what, and when. Written in the same transaction as the change it records.
CREATE TABLE audit_log (
  id SERIAL PRIMARY KEY,
  actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id INTEGER,
  detail TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_created_idx ON audit_log (created_at);

-- A random token for the public status link. Request numbers are sequential, so they cannot be the public key.
ALTER TABLE tickets ADD COLUMN public_token TEXT;
UPDATE tickets SET public_token = replace(gen_random_uuid()::text, '-', '') WHERE public_token IS NULL;
ALTER TABLE tickets ALTER COLUMN public_token SET NOT NULL;
CREATE UNIQUE INDEX tickets_public_token_idx ON tickets (public_token);
