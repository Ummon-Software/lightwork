-- Lightwork OIDC Identity Provider (id.lightwork.run) initial schema.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT,
  email_verified INTEGER NOT NULL DEFAULT 0 CHECK (email_verified IN (0, 1)),
  name TEXT NOT NULL DEFAULT '',
  picture TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS identities (
  provider TEXT NOT NULL,
  subject TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT,
  email_verified INTEGER NOT NULL DEFAULT 0 CHECK (email_verified IN (0, 1)),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (provider, subject)
);

CREATE INDEX IF NOT EXISTS idx_identities_user_id ON identities (user_id);

CREATE TABLE IF NOT EXISTS oauth_clients (
  client_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  client_type TEXT NOT NULL DEFAULT 'public' CHECK (client_type IN ('public', 'confidential')),
  client_secret_hash TEXT,
  redirect_uris_json TEXT NOT NULL,
  allow_loopback INTEGER NOT NULL DEFAULT 0 CHECK (allow_loopback IN (0, 1)),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_requests (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  redirect_uri TEXT NOT NULL,
  scope TEXT NOT NULL,
  state TEXT NOT NULL,
  nonce TEXT,
  code_challenge TEXT NOT NULL,
  code_challenge_method TEXT NOT NULL,
  upstream_provider TEXT,
  upstream_state_hash TEXT UNIQUE,
  upstream_code_verifier TEXT,
  upstream_nonce TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_auth_requests_expires_at ON auth_requests (expires_at);

CREATE TABLE IF NOT EXISTS auth_codes (
  code_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  redirect_uri TEXT NOT NULL,
  scope TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  nonce TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_auth_codes_expires_at ON auth_codes (expires_at);

CREATE TABLE IF NOT EXISTS access_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  scope TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_access_tokens_expires_at ON access_tokens (expires_at);

CREATE TABLE IF NOT EXISTS signing_keys (
  kid TEXT PRIMARY KEY,
  alg TEXT NOT NULL,
  public_jwk_json TEXT NOT NULL,
  private_jwk_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'verify_only', 'retired')),
  created_at INTEGER NOT NULL,
  rotate_after INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_signing_keys_status ON signing_keys (status, expires_at);

-- Seed first-party Lightwork native public clients (PKCE S256; RFC 8252 exact loopback path)
-- and separate backend confidential relying-party clients (exact HTTPS callbacks only).
INSERT OR IGNORE INTO oauth_clients (
  client_id, name, client_type, client_secret_hash, redirect_uris_json, allow_loopback, enabled, created_at
) VALUES
  (
    'guston',
    'Guston Studio',
    'public',
    NULL,
    '["guston://auth/callback","http://127.0.0.1/callback","http://[::1]/callback"]',
    1,
    1,
    0
  ),
  (
    'morral',
    'Morral',
    'public',
    NULL,
    '["morral://auth/callback","http://127.0.0.1/callback","http://[::1]/callback"]',
    1,
    1,
    0
  ),
  (
    'dematrixed',
    'Dematrixed',
    'public',
    NULL,
    '["dematrixed://auth/callback","http://127.0.0.1/callback","http://[::1]/callback"]',
    1,
    1,
    0
  ),
  (
    'guston-api',
    'Guston Studio Backend',
    'confidential',
    NULL,
    '["https://api.guston.studio/v1/auth/lightwork/callback","https://guston.studio/auth/callback"]',
    0,
    1,
    0
  ),
  (
    'morral-api',
    'Morral Backend',
    'confidential',
    NULL,
    '["https://api.morral.app/v1/auth/lightwork/callback","https://morral.app/auth/callback"]',
    0,
    1,
    0
  ),
  (
    'dematrixed-api',
    'Dematrixed Backend',
    'confidential',
    NULL,
    '["https://api.dematrixed.com/v1/auth/lightwork/callback","https://dematrixed.com/auth/callback"]',
    0,
    1,
    0
  );
