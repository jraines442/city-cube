-- Sign-in through the city identity provider (OpenID Connect).
ALTER TABLE users ADD COLUMN oidc_sub TEXT UNIQUE;

-- One row per sign-in in progress. Rows are shared by every app instance (no cookies needed),
-- and deleted when used, so a state value works exactly once.
CREATE TABLE oidc_states (
  state TEXT PRIMARY KEY,
  nonce TEXT NOT NULL,
  code_verifier TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
