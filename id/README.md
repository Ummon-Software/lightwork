# `id.lightwork.run` — Lightwork OIDC Identity Provider

Plain OAuth 2.1 / OIDC Authorization Code + PKCE (`S256`) provider backed by Cloudflare Workers and D1.

## Suite OIDC Profile (`ES256`-only)

- **Signing algorithm**: Strictly `ES256` (`P-256` ECDSA, raw 64-byte IEEE P1363 signature, `kid` header). Relying parties in the Lightwork suite verify ID tokens exclusively with `ES256` keys published at `GET /.well-known/jwks.json`.
- **Single-audience ID tokens**: `aud` is always a single `client_id` string — never an array or multi-app audience.
- **Canonical `sub`**: 36-character lowercase UUIDv4 per Lightwork user, resolved strictly by `(provider, subject)`. Cross-provider email auto-merging is disabled; linking a second upstream provider requires an explicit authenticated link flow.
- **Encrypted signing keys at rest**: `KEY_ENCRYPTION_KEY` (32 random bytes, 43-char base64url) is mandatory for AES-256-GCM wrapping of `signing_keys.private_jwk_json`. Missing `KEY_ENCRYPTION_KEY` or unwrapped plaintext key rows fail closed (`500`). `GET /.well-known/jwks.json` is strictly read-only and never generates keys as a side effect.
- **No dev auth in production**: The production entrypoint (`src/index.ts`) contains no dev-auth route or bypass flag. Automated local/Vitest E2E harnesses wrap the Worker via `test/dev-worker.ts` using separate test D1 state and test encryption keys.

## Registered Clients (`migrations/0001_init.sql`)

| `client_id`      | Type           | Loopback                                   | Registered Redirect URIs                                                                        |
| ---------------- | -------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `guston`         | `public`       | RFC 8252 exact path (`127.0.0.1`, `[::1]`) | `guston://auth/callback`, `http://127.0.0.1/callback`, `http://[::1]/callback`                  |
| `morral`         | `public`       | RFC 8252 exact path (`127.0.0.1`, `[::1]`) | `morral://auth/callback`, `http://127.0.0.1/callback`, `http://[::1]/callback`                  |
| `dematrixed`     | `public`       | RFC 8252 exact path (`127.0.0.1`, `[::1]`) | `dematrixed://auth/callback`, `http://127.0.0.1/callback`, `http://[::1]/callback`              |
| `guston-api`     | `confidential` | disabled                                   | `https://api.guston.studio/v1/auth/lightwork/callback`, `https://guston.studio/auth/callback`   |
| `morral-api`     | `confidential` | disabled                                   | `https://api.morral.app/v1/auth/lightwork/callback`, `https://morral.app/auth/callback`         |
| `dematrixed-api` | `confidential` | disabled                                   | `https://api.dematrixed.com/v1/auth/lightwork/callback`, `https://dematrixed.com/auth/callback` |

Confidential backend clients (`*-api`) fail closed until their SHA-256 `client_secret_hash` is provisioned in `oauth_clients` and accept both `client_secret_basic` and `client_secret_post`.
