import { execSync } from 'node:child_process';
import http from 'node:http';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApiApp } from '../../apps/api/src/app.js';

const TEST_DB_URL = (() => {
  const value = process.env.TEST_DATABASE_URL;

  if (!value) {
    throw new Error('TEST_DATABASE_URL_REQUIRED');
  }

  const url = new URL(value);

  if (
    url.protocol !== 'mysql:' ||
    !['127.0.0.1', 'localhost'].includes(url.hostname) ||
    url.port !== '13306' ||
    url.pathname !== '/tradepulse_x_test'
  ) {
    throw new Error('UNSAFE_TEST_DATABASE');
  }

  return value;
})();

describe('Real MySQL Prisma Integration & Restart Persistence Tests (Defects 11 & 15)', () => {
  let prisma: PrismaClient;

  beforeAll(async () => {
    // Deploy actual Prisma migrations and seed into isolated tradepulse_x_test database
    execSync('npx --workspace=@tradepulse/database prisma migrate deploy --schema=prisma/schema.prisma', {
      env: { ...process.env, DATABASE_URL: TEST_DB_URL },
      stdio: 'pipe',
    });
    execSync('npm --workspace=@tradepulse/database run seed', {
      env: { ...process.env, DATABASE_URL: TEST_DB_URL },
      stdio: 'pipe',
    });

    prisma = new PrismaClient({ datasources: { db: { url: TEST_DB_URL } } });
    // Clean transient test records from prior runs while keeping seed catalog
    await prisma.webhookEvent.deleteMany({});
    await prisma.paperTrade.deleteMany({});
    await prisma.paperPosition.deleteMany({});
    await prisma.paperOrder.deleteMany({});
    await prisma.paperTradingAccount.updateMany({
      data: {
        cashBalance: 1_000_000,
        reservedCapital: 0,
        usedMargin: 0,
        totalCosts: 0,
        realizedPnl: 0,
        dailyRealizedPnl: 0,
        tradesToday: 0,
        consecutiveLosses: 0,
      },
    });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('persists strategies, paper ledger balances, and webhook idempotency across full API restarts (Defects 11 & 15)', async () => {
    // --- INSTANCE 1 ---
    const ctx1 = createApiApp({
      mode: 'DEMO',
      storageMode: 'mysql',
      databaseUrl: TEST_DB_URL,
      enableQueues: false,
    });
    await ctx1.init();
    const srv1 = http.createServer(ctx1.app);
    await new Promise<void>((resolve) => srv1.listen(0, '127.0.0.1', resolve));
    const url1 = `http://127.0.0.1:${(srv1.address() as { port: number }).port}/api/v1`;

    // Verify readiness reports MySQL connected
    const readyRes = await fetch(`${url1}/ready`);
    expect(readyRes.status).toBe(200);
    const readyJson = (await readyRes.json()) as { database: string };
    expect(readyJson.database).toBe('connected');

    const login1 = await fetch(`${url1}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@tradepulse.local', password: 'ChangeMeStrong!2026' }),
    });
    const cookies1 = login1.headers.getSetCookie();
    const sCookie1 = cookies1.find((c) => c.startsWith('tradepulse_session='))!.split(';')[0];
    const cCookie1 = cookies1.find((c) => c.startsWith('tradepulse_csrf='))!.split(';')[0];
    const csrf1 = cCookie1.split('=')[1];

    // Place a persistent paper order in Instance 1
    const orderRes = await fetch(`${url1}/paper/orders`, {
      method: 'POST',
      headers: {
        Cookie: `${sCookie1}; ${cCookie1}`,
        'X-CSRF-Token': csrf1,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        symbol: 'RELIANCE-EQ',
        side: 'BUY',
        quantity: 20,
        idempotencyKey: `mysql-persist-ord-${Date.now()}`,
      }),
    });
    expect(orderRes.status).toBe(201);

    // Ingest a TradingView webhook in Instance 1
    const whTs = Date.now();
    const webhookPayload = {
      secret: 'dev-webhook-secret',
      source: 'TRADINGVIEW',
      strategyVersion: 'v1.1.0',
      symbol: 'TCS',
      exchange: 'NSE',
      timeframe: 'M5',
      signalType: 'LONG_ENTRY',
      displayLabel: 'BUY',
      candleTimestamp: whTs,
      entryPrice: 4120,
      stopLoss: 4090,
      target1: 4150,
      target2: 4180,
      target3: 4210,
      bullishScore: 86,
      bearishScore: 14,
      marketCondition: 'Bullish Trend',
    };
    const wh1 = await fetch(`${url1}/webhooks/tradingview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(webhookPayload),
    });
    expect(wh1.status).toBe(201);

    // Shut down Instance 1 completely
    await ctx1.shutdown();
    await new Promise<void>((resolve) => srv1.close(() => resolve()));

    // --- INSTANCE 2 (Simulating Full Process Restart) ---
    const ctx2 = createApiApp({
      mode: 'DEMO',
      storageMode: 'mysql',
      databaseUrl: TEST_DB_URL,
      enableQueues: false,
    });
    await ctx2.init();
    const srv2 = http.createServer(ctx2.app);
    await new Promise<void>((resolve) => srv2.listen(0, '127.0.0.1', resolve));
    const url2 = `http://127.0.0.1:${(srv2.address() as { port: number }).port}/api/v1`;

    // Old session token from Instance 1 MUST still work because user_sessions is in MySQL!
    const accAfterRestart = await fetch(`${url2}/paper/account`, {
      headers: { Cookie: sCookie1 },
    });
    expect(accAfterRestart.status).toBe(200);
    const accJson = (await accAfterRestart.json()) as {
      account: { reservedCapital: number; cashBalance: number; tradesToday: number };
    };
    expect(accJson.account.reservedCapital).toBeGreaterThan(0);
    expect(accJson.account.cashBalance).toBeLessThan(1_000_000);
    expect(accJson.account.tradesToday).toBe(1);

    // Defect 15: Re-delivering the exact same webhook after restart MUST return DUPLICATE_IGNORED
    const whDup = await fetch(`${url2}/webhooks/tradingview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(webhookPayload),
    });
    expect(whDup.status).toBe(200);
    const whDupJson = (await whDup.json()) as { status: string };
    expect(whDupJson.status).toBe('DUPLICATE_IGNORED');

    // v1.2 Security: Unknown-instrument failed webhook MUST scrub secret before storing payload AND permit retry if processed=false
    const failWh = await fetch(`${url2}/webhooks/tradingview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...webhookPayload,
        symbol: 'UNKNOWN_SCRUB_TEST',
        candleTimestamp: whTs,
      }),
    });
    expect(failWh.status).toBe(404);
    const storedFailWh = await prisma.webhookEvent.findFirst({
      where: { idempotencyKey: { contains: 'UNKNOWN_SCRUB_TEST' } },
    });
    expect(storedFailWh).not.toBeNull();
    expect(storedFailWh!.processed).toBe(false);
    expect((storedFailWh!.payload as Record<string, unknown>).secret).toBe('[REDACTED]');

    // Retry with valid symbol after transient processed=false failure -> succeeds cleanly
    const retryKeyTs = whTs - 10_000;
    await ctx2.repo.recordWebhookEvent({
      source: 'TRADINGVIEW',
      idempotencyKey: `INFY:v1.2.0:M5:${retryKeyTs}:LONG_ENTRY`,
      eventTimestamp: new Date(retryKeyTs),
      signatureValid: true,
      payload: { secret: '[REDACTED]' },
      processed: false,
      error: 'Simulated transient error',
    });
    const retryRes = await fetch(`${url2}/webhooks/tradingview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...webhookPayload,
        strategyVersion: 'v1.2.0',
        symbol: 'INFY',
        candleTimestamp: retryKeyTs,
      }),
    });
    expect(retryRes.status).toBe(201);

    // v1.2 Concurrency: Concurrent Promise.all paper BUY orders serialize via MySQL FOR UPDATE so cash never goes negative
    const login2 = await fetch(`${url2}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@tradepulse.local', password: 'ChangeMeStrong!2026' }),
    });
    const cookies2 = login2.headers.getSetCookie();
    const sCookie2 = cookies2.find((c) => c.startsWith('tradepulse_session='))!.split(';')[0];
    const cCookie2 = cookies2.find((c) => c.startsWith('tradepulse_csrf='))!.split(';')[0];
    const csrf2 = cCookie2.split('=')[1];

    // Send 4 concurrent large orders on INFY (portfolio exposure cap = ₹250,000 -> ~₹85k per 30qty order, only 2 can fit under ₹250k!)
    const concurrentOrders = await Promise.all(
      [1, 2, 3, 4].map((idx) =>
        fetch(`${url2}/paper/orders`, {
          method: 'POST',
          headers: {
            Cookie: `${sCookie2}; ${cCookie2}`,
            'X-CSRF-Token': csrf2,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            symbol: 'INFY-EQ',
            side: 'BUY',
            quantity: 60,
            idempotencyKey: `concurrent-race-${Date.now()}-${idx}`,
          }),
        }),
      ),
    );
    const okCount = concurrentOrders.filter((r) => r.status === 201).length;
    const rejCount = concurrentOrders.filter((r) => r.status === 422).length;
    expect(okCount).toBeGreaterThanOrEqual(1);
    expect(rejCount).toBeGreaterThanOrEqual(1);
    const finalAcc = await ctx2.repo.getPaperState((await ctx2.repo.findUserByEmail('admin@tradepulse.local'))!.id);
    expect(finalAcc.account.cashBalance).toBeGreaterThanOrEqual(0);
    expect(finalAcc.account.openExposure).toBeLessThanOrEqual(250_000.01);

    await ctx2.shutdown();
    await new Promise<void>((resolve) => srv2.close(() => resolve()));
  });
});
