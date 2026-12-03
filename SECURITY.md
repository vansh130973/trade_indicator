> v1.4 status: prior security controls are retained; the full JavaScript security suite and production infrastructure were not independently retested. Rotate credentials exposed in earlier archives. Do not deploy until external verification is complete.

# Security Policy & Architecture

## Mandatory Safeguards
1. **Manual Trading Only:** TradePulse X contains **zero** broker order-placement endpoints or automatic execution logic. All broker integrations are strictly read-only market data and analytics.
2. **Credential Encryption:** Broker API keys, MPINs, TOTP secrets, and session JWTs are encrypted server-side using AES-256-GCM (`CREDENTIAL_ENCRYPTION_KEY`) before database persistence and decrypted only in memory inside authenticated server processes.
3. **Secret Redaction:** Pino/structured loggers redact `password`, `passwordHash`, `mpin`, `totpSecret`, `apiKey`, `authorization`, `cookie`, `jwtToken`, `refreshToken`, and `feedToken`.
4. **Password Hashing:** User passwords use Node.js `crypto.scrypt` with random 16-byte salts and timing-safe comparison (`crypto.timingSafeEqual`).
5. **Session & Cookie Security:** Auth tokens are stored in `HttpOnly`, `SameSite=Lax` cookies (`Secure` in production HTTPS).
6. **Transport & HTTP Hardening:** Helmet security headers, restricted CORS (`WEB_URL`), Express rate limiting, and strict Zod schema validation on all inputs.
7. **SQL Injection & XSS Prevention:** Parameterized queries via Prisma ORM; no raw string interpolation in SQL; strict Content-Security-Policy and React auto-escaping.
8. **Webhook Security & Secret Scrubbing:** TradingView webhooks verify HMAC-SHA256 signatures (`X-TradePulse-Signature`) or timing-safe shared secrets (`verifyTimingSafeSecret`), enforce timestamp freshness via `alertGeneratedAt` (`-2m` to `+15m`), scrub any body `secret` (`[REDACTED]`) before persisting both succeeded and failed `webhook_events` rows, and allow safe retries when downstream processing previously failed (`processed: false`).
9. **Production Fail-Fast Config:** In `NODE_ENV=production`, `loadEnvConfig()` rejects missing, short, or example-default values for `JWT_SECRET`, `CREDENTIAL_ENCRYPTION_KEY`, `TRADINGVIEW_WEBHOOK_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `DATABASE_URL`, and forbids `STORAGE_MODE=memory`.
10. **CSRF & Revocable Sessions:** Sessions issue unique `jti` records in `user_sessions`, revoked on `/auth/logout`. Cookie-authenticated mutations require matching `tradepulse_csrf` cookie + `X-CSRF-Token` header + Origin verification.
11. **Paper Account Concurrency Locking:** Paper orders execute inside MySQL `ReadCommitted` transactions with `SELECT ... FOR UPDATE` pessimistic row locks (`paper_trading_accounts`) and in-memory per-user mutexes to prevent concurrent race conditions on cash and exposure limits.
12. **Commercial Compliance Guard:** `user_settings.commercial_disabled` defaults to `true`. Do not enable commercial/public signal distribution without SEBI/exchange/broker compliance review.

## Secret Rotation Procedure
1. **JWT_SECRET:** Generate a new 64-char hex secret (`openssl rand -hex 32`), update `.env`, and restart `api`. Existing sessions signed with the old key are immediately invalidated.
2. **TRADINGVIEW_WEBHOOK_SECRET:** Update `.env`, restart `api`, and update the secret in TradingView Pine Script indicator settings.
3. **CREDENTIAL_ENCRYPTION_KEY:** Before rotating, re-encrypt stored `broker_accounts.encrypted_credentials` and `broker_sessions.encrypted_tokens` rows (or require users to disconnect and reconnect broker accounts after rotating).
4. **ADMIN_PASSWORD:** Update `users.password_hash` via Prisma/seed script and revoke active rows in `user_sessions`.
