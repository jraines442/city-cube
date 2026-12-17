-- Short status links: /s/<code> redirects to the request's status page.
-- The code is random, like the public token, and is unique across requests.
ALTER TABLE tickets ADD COLUMN short_code TEXT;
UPDATE tickets SET short_code = substr(replace(gen_random_uuid()::text, '-', ''), 1, 12) WHERE short_code IS NULL;
ALTER TABLE tickets ALTER COLUMN short_code SET NOT NULL;
CREATE UNIQUE INDEX tickets_short_code_idx ON tickets (short_code);
