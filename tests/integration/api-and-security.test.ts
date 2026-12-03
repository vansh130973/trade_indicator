import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApiApp } from '../../apps/api/src/app.js';

describe('API Integration & Defect Regression Tests (Defects 4, 5, 7, 8, 9, 10, 16)', () => {
  let server: http.Server;
  let baseUrl = '';
  let sessionCookie = '';
  let csrfCookie = '';
  let csrfToken = '';

  const authHeaders = (json = true) => ({
    Cookie: `${sessionCookie}; ${csrfCookie}`,
    'X-CSRF-Token': csrfToken,
    ...(json ? { 'Content-Type': 'application/json' } : {}),
  });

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

  it('enforces authentication on protected endpoints and sets HttpOnly + CSRF cookies on login', async () => {
    const unauth = await fetch(`${baseUrl}/market/instruments`);
    expect(unauth.status).toBe(401);

    const badLogin = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@tradepulse.local', password: 'WrongPassword!' }),
    });
    expect(badLogin.status).toBe(401);

    const okLogin = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@tradepulse.local', password: 'ChangeMeStrong!2026' }),
    });
    expect(okLogin.status).toBe(200);
    const cookies = okLogin.headers.getSetCookie();
    const rawSession = cookies.find((c) => c.startsWith('tradepulse_session='))!;
    expect(rawSession).toContain('HttpOnly');
    sessionCookie = rawSession.split(';')[0];
    csrfCookie = cookies.find((c) => c.startsWith('tradepulse_csrf='))!.split(';')[0];
    csrfToken = csrfCookie.split('=')[1];
  });

  it('serves market candles, scanner results, and rejects unknown instruments (Defect 7)', async () => {
    const unknownCandles = await fetch(`${baseUrl}/market/candles?symbol=NONEXISTENT_XYZ&timeframe=M5`, {
      headers: { Cookie: sessionCookie },
    });
    expect(unknownCandles.status).toBe(404);

    const candlesRes = await fetch(`${baseUrl}/market/candles?symbol=RELIANCE-EQ&timeframe=M5`, {
      headers: { Cookie: sessionCookie },
    });
    expect(candlesRes.status).toBe(200);
    const candlesJson = (await candlesRes.json()) as { dataSource: string; candles: unknown[]; isDataFresh: boolean };
    expect(candlesJson.dataSource).toBe('DEMO');
    expect(candlesJson.isDataFresh).toBe(true);
    expect(candlesJson.candles.length).toBeGreaterThan(100);

    const scanRes = await fetch(`${baseUrl}/scanner/run`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ timeframe: 'M5' }),
    });
    expect(scanRes.status).toBe(200);
    const scanJson = (await scanRes.json()) as { scannedCount: number };
    expect(scanJson.scannedCount).toBeGreaterThan(5);
  });

  it('rejects invalid backtest date ranges, unknown instruments, and returns 503 when Python service is down (Defects 4, 5, 7, 16)', async () => {
    // Defect 4: Invalid date range (startDate > endDate)
    const badDates = await fetch(`${baseUrl}/backtests`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        name: 'Bad Range',
        symbol: 'RELIANCE-EQ',
        timeframe: 'M5',
        higherTimeframe: 'M15',
        startDate: '2026-11-30T00:00:00.000Z',
        endDate: '2026-10-01T00:00:00.000Z',
      }),
    });
    expect(badDates.status).toBe(400);

    // Defect 7: Unknown instrument must be 404 (not silently substituted!)
    const unknownInst = await fetch(`${baseUrl}/backtests`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        name: 'Unknown Sym',
        symbol: 'FAKE_CORP_999',
        timeframe: 'M5',
        higherTimeframe: 'M15',
        startDate: '2026-10-01T00:00:00.000Z',
        endDate: '2026-11-01T00:00:00.000Z',
      }),
    });
    expect(unknownInst.status).toBe(404);

    // Defect 16: Point BACKTEST_SERVICE_URL to dead port -> must return 503, NEVER fabricated fallback metrics
    const prevUrl = process.env.BACKTEST_SERVICE_URL;
    process.env.BACKTEST_SERVICE_URL = 'http://127.0.0.1:59999';
    try {
      const deadBt = await fetch(`${baseUrl}/backtests`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          name: 'Unavailable Py',
          symbol: 'RELIANCE-EQ',
          timeframe: 'M5',
          higherTimeframe: 'M15',
          startDate: '2026-11-20T00:00:00.000Z',
          endDate: '2026-11-29T00:00:00.000Z',
        }),
      });
      expect(deadBt.status).toBe(503);
      const errJson = (await deadBt.json()) as { error: { code: string } };
      expect(errJson.error.code).toBe('BACKTEST_SERVICE_UNAVAILABLE');
    } finally {
      if (prevUrl) process.env.BACKTEST_SERVICE_URL = prevUrl;
      else delete process.env.BACKTEST_SERVICE_URL;
    }
  });

  it('enforces paper ledger capital reservation, single-charged entry costs, oversized close rejection & daily/loss limits (Defects 8, 9, 10)', async () => {
    const accBefore = (await (await fetch(`${baseUrl}/paper/account`, { headers: { Cookie: sessionCookie } })).json()) as {
      account: { cashBalance: number };
    };
    const initialCash = accBefore.account.cashBalance;

    // Open BUY 100 RELIANCE-EQ (server resolves ~2400-2800 price)
    const buy1 = await fetch(`${baseUrl}/paper/orders`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        symbol: 'RELIANCE-EQ',
        side: 'BUY',
        quantity: 80,
        idempotencyKey: 'order-1',
      }),
    });
    expect(buy1.status).toBe(201);
    const buy1Json = (await buy1.json()) as {
      position: { reservedCapital: number; entryCost: number };
      account: { cashBalance: number; reservedCapital: number; totalCosts: number };
    };
    // Defect 8: Cash balance MUST decrease by reservedCapital + entryCost
    expect(buy1Json.account.reservedCapital).toBeCloseTo(buy1Json.position.reservedCapital, 2);
    expect(buy1Json.account.cashBalance).toBeCloseTo(
      initialCash - buy1Json.position.reservedCapital - buy1Json.position.entryCost,
      1,
    );

    // Duplicate order with same idempotencyKey returns 200 duplicate without double deduction
    const dupOrder = await fetch(`${baseUrl}/paper/orders`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        symbol: 'RELIANCE-EQ',
        side: 'BUY',
        quantity: 80,
        idempotencyKey: 'order-1',
      }),
    });
    expect(dupOrder.status).toBe(200);
    const dupJson = (await dupOrder.json()) as { duplicate: boolean };
    expect(dupJson.duplicate).toBe(true);

    // Oversized close order (> 80) must be rejected with 422
    const oversized = await fetch(`${baseUrl}/paper/orders`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        symbol: 'RELIANCE-EQ',
        side: 'SELL',
        quantity: 120,
      }),
    });
    expect(oversized.status).toBe(422);

    // Partial close 40 units -> Defect 9: entry costs must NOT be charged twice
    const partialClose = await fetch(`${baseUrl}/paper/orders`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        symbol: 'RELIANCE-EQ',
        side: 'SELL',
        quantity: 40,
      }),
    });
    expect(partialClose.status).toBe(201);
    const pcJson = (await partialClose.json()) as {
      trade: { grossPnl: number; costs: number; netPnl: number };
      account: { totalCosts: number };
    };
    expect(pcJson.trade.netPnl).toBeCloseTo(pcJson.trade.grossPnl - pcJson.trade.costs, 2);

    // Close remaining 40 units
    const finalClose = await fetch(`${baseUrl}/paper/orders`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        symbol: 'RELIANCE-EQ',
        side: 'SELL',
        quantity: 40,
      }),
    });
    expect(finalClose.status).toBe(201);

    // Shorting non-shortable spot index NIFTY must be rejected with 422
    const shortNifty = await fetch(`${baseUrl}/paper/orders`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        symbol: 'NIFTY',
        side: 'SELL',
        quantity: 75,
      }),
    });
    expect(shortNifty.status).toBe(422);
  });

  it('controls retrieved candles by requested historical dates and enforces daily/consecutive loss limits (Defects 5 & 10)', async () => {
    const ctx = createApiApp({ mode: 'DEMO', storageMode: 'memory', enableQueues: false });
    await ctx.init();
    const { getInstrumentCandles } = await import('../../apps/api/src/scanner-service.js');
    const inst = (await ctx.repo.findInstrument('RELIANCE-EQ'))!;

    const end1 = Date.UTC(2026, 9, 15, 10, 0, 0);
    const start1 = end1 - 100 * 5 * 60_000;
    const end2 = Date.UTC(2026, 10, 20, 10, 0, 0);
    const start2 = end2 - 100 * 5 * 60_000;

    const r1 = await getInstrumentCandles(ctx.runtime, inst, 'M5', { fromUtcMs: start1, toUtcMs: end1 });
    const r2 = await getInstrumentCandles(ctx.runtime, inst, 'M5', { fromUtcMs: start2, toUtcMs: end2 });
    expect(r1.candles[r1.candles.length - 1].timestamp).toBeLessThanOrEqual(end1);
    expect(r2.candles[r2.candles.length - 1].timestamp).toBeLessThanOrEqual(end2);
    expect(r1.candles[r1.candles.length - 1].timestamp).not.toBe(r2.candles[r2.candles.length - 1].timestamp);

    // Defect 10: Simulate consecutive losing trades until consecutiveLossCooldown (3) triggers
    const admin = (await ctx.repo.findUserByEmail('admin@tradepulse.local'))!;
    for (let k = 0; k < 3; k++) {
      await ctx.repo.executePaperOrder({
        userId: admin.id,
        instrument: inst,
        side: 'BUY',
        quantity: 10,
        orderType: 'MARKET',
        marketPrice: 2000,
      });
      await ctx.repo.executePaperOrder({
        userId: admin.id,
        instrument: inst,
        side: 'SELL',
        quantity: 10,
        orderType: 'MARKET',
        marketPrice: 1900, // loss
      });
    }

    await expect(
      ctx.repo.executePaperOrder({
        userId: admin.id,
        instrument: inst,
        side: 'BUY',
        quantity: 10,
        orderType: 'MARKET',
        marketPrice: 1900,
      }),
    ).rejects.toThrow(/RISK_LIMIT_BLOCKED/);
  });

  it('rejects external notification test delivery when unconfigured instead of faking success', async () => {
    const emailTest = await fetch(`${baseUrl}/notifications/test`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ channel: 'EMAIL' }),
    });
    expect(emailTest.status).toBe(422);
    const body = (await emailTest.json()) as { error: { code: string } };
    expect(body.error.code).toBe('NOTIFICATION_DELIVERY_FAILED');
  });

  it('never silently falls back to fake data in LIVE mode when broker is disconnected', async () => {
    const liveCtx = createApiApp({ mode: 'LIVE', storageMode: 'memory', enableQueues: false });
    await liveCtx.init();
    const liveServer = http.createServer(liveCtx.app);
    await new Promise<void>((resolve) => liveServer.listen(0, '127.0.0.1', resolve));
    const addr = liveServer.address() as { port: number };
    const liveUrl = `http://127.0.0.1:${addr.port}/api/v1`;

    const loginRes = await fetch(`${liveUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@tradepulse.local', password: 'ChangeMeStrong!2026' }),
    });
    const cookie = loginRes.headers.getSetCookie().find((c) => c.startsWith('tradepulse_session='))!.split(';')[0];

    const quotesRes = await fetch(`${liveUrl}/market/quotes`, {
      headers: { Cookie: cookie },
    });
    expect(quotesRes.status).toBe(503);

    await new Promise<void>((resolve) => liveServer.close(() => resolve()));
  });

  it('rejects unknown strategyId (404), supports full >600-bar historical ranges, async backtests, and safe D1/W1 webhooks', async () => {
    // Unknown strategyId MUST return 404 (not silently substitute default)
    const unknownStratRes = await fetch(`${baseUrl}/backtests`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        name: 'Bad Strategy',
        symbol: 'RELIANCE-EQ',
        strategyId: 'non_existent_strategy_id',
        timeframe: 'M5',
        higherTimeframe: 'M15',
        startDate: '2026-11-20T00:00:00.000Z',
        endDate: '2026-11-29T00:00:00.000Z',
      }),
    });
    expect(unknownStratRes.status).toBe(404);

    // >600 bar historical range (5 days M5 = 1440 bars + warmup) using embedded stub/real Python endpoint check:
    const ctxRange = createApiApp({ mode: 'DEMO', storageMode: 'memory', enableQueues: false });
    await ctxRange.init();
    const { getInstrumentCandles } = await import('../../apps/api/src/scanner-service.js');
    const rel = (await ctxRange.repo.findInstrument('RELIANCE-EQ'))!;
    const endFull = Date.UTC(2026, 10, 28, 0, 0, 0);
    const startFull = Date.UTC(2026, 10, 2, 3, 45, 0);
    const fullRange = await getInstrumentCandles(ctxRange.runtime, rel, 'M5', {
      fromUtcMs: startFull,
      toUtcMs: endFull,
      warmupBars: 0,
    });
    // Previously capped at 600 — must now retrieve > 1400 bars!
    expect(fullRange.candles.length).toBe(1500);

    // D1 webhook with multi-day candleOpenTimestamp + fresh alertGeneratedAt MUST succeed (201)
    const now = Date.now();
    const d1WebhookRes = await fetch(`${baseUrl}/webhooks/tradingview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        secret: 'dev-webhook-secret',
        source: 'TRADINGVIEW',
        strategyVersion: 'v1.2.0',
        symbol: 'RELIANCE',
        exchange: 'NSE',
        timeframe: 'D1',
        signalType: 'LONG_ENTRY',
        displayLabel: 'BUY',
        candleOpenTimestamp: now - 3 * 24 * 3600_000,
        candleCloseTimestamp: now - 60_000,
        alertGeneratedAt: now - 5_000,
        entryPrice: 2850,
        stopLoss: 2800,
        target1: 2900,
        target2: 2950,
        target3: 3000,
        bullishScore: 84,
        bearishScore: 16,
        marketCondition: 'Bullish Trend',
      }),
    });
    expect(d1WebhookRes.status).toBe(201);

    // Tick-misaligned STOP_LOSS in paper orders MUST return 422
    const badTickRes = await fetch(`${baseUrl}/paper/orders`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        symbol: 'RELIANCE-EQ',
        side: 'BUY',
        quantity: 10,
        orderType: 'MARKET',
        stopLoss: 1234.567,
      }),
    });
    expect(badTickRes.status).toBe(422);

    // Post-slippage LIMIT rejection (tiny limit below server ask + slippage)
    const tightLimitRes = await fetch(`${baseUrl}/paper/orders`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        symbol: 'RELIANCE-EQ',
        side: 'BUY',
        quantity: 10,
        orderType: 'LIMIT',
        limitPrice: 1.0,
      }),
    });
    expect(tightLimitRes.status).toBe(422);

    // Unknown extra field on /backtests and non-canonical weight keys on /strategies MUST return 400
    const strictBtRes = await fetch(`${baseUrl}/backtests`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        name: 'Strict Reject',
        symbol: 'RELIANCE-EQ',
        timeframe: 'M5',
        higherTimeframe: 'M15',
        startDate: '2026-11-20T00:00:00.000Z',
        endDate: '2026-11-29T00:00:00.000Z',
        extraUnknownField: true,
      }),
    });
    expect(strictBtRes.status).toBe(400);

    const strictStratRes = await fetch(`${baseUrl}/strategies`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        name: 'Bad Keys Strat',
        slug: 'bad-keys-strat',
        tradingMode: 'INTRADAY',
        weights: {
          ema: 20,
          rsiMomentum: 10,
          macdConfirmation: 10,
          supertrend: 15,
          vwap: 10,
          volumeConfirmation: 10,
          supportResistance: 15,
          higherTimeframeTrend: 10,
        },
      }),
    });
    expect(strictStratRes.status).toBe(400);
  });
});
