import http from 'node:http';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AngelOneSmartApiAdapter } from '@tradepulse/broker-adapters';

afterEach(() => {
  vi.restoreAllMocks();
});
import { loadEnvConfig, verifyTimingSafeSecret } from '@tradepulse/shared';
import { createApiApp } from '../../apps/api/src/app.js';

describe('Security Hardening Tests (Phase 6 & Regression 12, 20)', () => {
  let server: http.Server;
  let baseUrl = '';
  let sessionCookie = '';
  let csrfCookie = '';
  let csrfToken = '';

  beforeAll(async () => {
    const ctx = createApiApp({ mode: 'DEMO', storageMode: 'memory', enableQueues: false });
    await ctx.init();
    server = http.createServer(ctx.app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('rejects default secrets and weak credentials in production startup (Defect 12)', () => {
    expect(() =>
      loadEnvConfig({
        NODE_ENV: 'production',
        JWT_SECRET: 'dev-only-jwt-secret-change-in-production-32chars',
        CREDENTIAL_ENCRYPTION_KEY: 'dev-only-enc-key-change-in-production-32ch',
        TRADINGVIEW_WEBHOOK_SECRET: 'dev-webhook-secret',
        ADMIN_EMAIL: 'admin@tradepulse.local',
        ADMIN_PASSWORD: 'ChangeMeStrong!2026',
        DATABASE_URL: 'mysql://tradepulse:tradepulse@localhost:3306/tradepulse_x',
      } as NodeJS.ProcessEnv),
    ).toThrow(/PRODUCTION_SECURITY_CONFIG_ERROR/);

    expect(() =>
      loadEnvConfig({
        NODE_ENV: 'production',
        JWT_SECRET: 'a-very-strong-unique-production-jwt-secret-64-chars-long-ok!',
        CREDENTIAL_ENCRYPTION_KEY: 'a-very-strong-unique-production-enc-key-64-chars-long-ok!',
        TRADINGVIEW_WEBHOOK_SECRET: 'strong-unique-webhook-secret-24ch',
        ADMIN_EMAIL: 'secops@example.com',
        ADMIN_PASSWORD: 'StrongProdPassword!98765',
        DATABASE_URL: 'mysql://produser:StrongDbPass@db.internal:3306/tradepulse_prod',
      } as NodeJS.ProcessEnv),
    ).not.toThrow();
  });

  it('enforces CSRF tokens on cookie-authenticated mutations and revokes sessions on logout', async () => {
    const loginRes = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@tradepulse.local', password: 'ChangeMeStrong!2026' }),
    });
    expect(loginRes.status).toBe(200);
    const setCookies = loginRes.headers.getSetCookie();
    sessionCookie = setCookies.find((c) => c.startsWith('tradepulse_session='))!.split(';')[0];
    csrfCookie = setCookies.find((c) => c.startsWith('tradepulse_csrf='))!.split(';')[0];
    csrfToken = csrfCookie.split('=')[1];

    // Cookie mutation WITHOUT X-CSRF-Token must be rejected with 403
    const noCsrf = await fetch(`${baseUrl}/scanner/run`, {
      method: 'POST',
      headers: {
        Cookie: `${sessionCookie}; ${csrfCookie}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ timeframe: 'M5' }),
    });
    expect(noCsrf.status).toBe(403);

    // Cookie mutation WITH matching X-CSRF-Token succeeds
    const withCsrf = await fetch(`${baseUrl}/scanner/run`, {
      method: 'POST',
      headers: {
        Cookie: `${sessionCookie}; ${csrfCookie}`,
        'X-CSRF-Token': csrfToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ timeframe: 'M5' }),
    });
    expect(withCsrf.status).toBe(200);

    // Logout revokes session so the same cookie can no longer access /auth/me
    const logoutRes = await fetch(`${baseUrl}/auth/logout`, {
      method: 'POST',
      headers: {
        Cookie: `${sessionCookie}; ${csrfCookie}`,
        'X-CSRF-Token': csrfToken,
      },
    });
    expect(logoutRes.status).toBe(200);

    const afterLogout = await fetch(`${baseUrl}/auth/me`, {
      headers: { Cookie: sessionCookie },
    });
    expect(afterLogout.status).toBe(401);
  });

  it('verifies timing-safe secret comparison and never leaks broker credentials on auth errors (Defect 20)', async () => {
    expect(verifyTimingSafeSecret('my-secret-123', 'my-secret-123')).toBe(true);
    expect(verifyTimingSafeSecret('my-secret-124', 'my-secret-123')).toBe(false);

    // Re-login to test broker connect redaction
    const loginRes = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@tradepulse.local', password: 'ChangeMeStrong!2026' }),
    });
    const setCookies = loginRes.headers.getSetCookie();
    const sCookie = setCookies.find((c) => c.startsWith('tradepulse_session='))!.split(';')[0];
    const cCookie = setCookies.find((c) => c.startsWith('tradepulse_csrf='))!.split(';')[0];
    const cTok = cCookie.split('=')[1];

    const secretApiKey = 'SUPER_SECRET_ANGEL_KEY_999';
    const secretMpin = '884422';
    const secretTotp = 'JBSWY3DPEHPK3PXP';

    const authMock = vi.spyOn(AngelOneSmartApiAdapter.prototype, 'authenticate')
      .mockRejectedValueOnce(new Error(
        `${secretApiKey} ${secretApiKey} ${secretMpin} ${secretMpin} ${secretTotp} ${secretTotp} MOCK_PRIVATE_TOKEN`
      ));

    const brkRes = await fetch(`${baseUrl}/brokers/connect`, {
      method: 'POST',
      headers: {
        Cookie: `${sCookie}; ${cCookie}`,
        'X-CSRF-Token': cTok,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        provider: 'ANGEL_ONE',
        label: 'Test',
        apiKey: secretApiKey,
        clientCode: 'TESTUSER1',
        mpin: secretMpin,
        totpSecret: secretTotp,
      }),
    });
    expect(brkRes.status).toBe(502);
    expect(authMock).toHaveBeenCalledTimes(1);
    const errText = await brkRes.text();
    expect(errText).not.toContain(secretApiKey);
    expect(errText).not.toContain(secretMpin);
    expect(errText).not.toContain(secretTotp);
    expect(errText).not.toContain('MOCK_PRIVATE_TOKEN');
    expect(JSON.parse(errText).error.code).toBe('BROKER_AUTH_FAILED');

  });
});
