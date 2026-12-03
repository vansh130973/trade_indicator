import express, { type NextFunction, type Request, type Response } from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import swaggerUi from 'swagger-ui-express';
import {
  AngelOneSmartApiAdapter,
  PLATFORM_INTEGRATION_REGISTRY,
} from '@tradepulse/broker-adapters';
import { analyzeOiAndPcr } from '@tradepulse/indicators';
import { checkExchangeSession, resampleCandles } from '@tradepulse/market-data';
import { formatSignalNotification, NotificationDispatcher } from '@tradepulse/notifications';
import {
  createLogger,
  decryptSecret,
  encryptSecret,
  isValidTimeframePair,
  loadEnvConfig,
  RISK_DISCLAIMER,
  TIMEFRAME_MS,
  verifyHmacSignature,
  verifyTimingSafeSecret,
  type Timeframe,
} from '@tradepulse/shared';
import {
  estimateBlackScholesGreeks,
  evaluateOptionSetup,
  evaluateStrategySeries,
} from '@tradepulse/strategy-engine';
import {
  BacktestRequestSchema,
  BrokerConnectSchema,
  CreateStrategySchema,
  LoginRequestSchema,
  NotificationSettingsUpdateSchema,
  PaperOrderRequestSchema,
  TimeframeSchema,
  TradingViewWebhookSchema,
} from '@tradepulse/validation';
import {
  createAuthMiddleware,
  createCsrfMiddleware,
  generateCsrfToken,
  generateSessionJti,
  getEnvSecurityConfig,
  requireRole,
  signSessionToken,
  validateCredentials,
  type AuthenticatedRequest,
} from './auth.js';
import { openApiSpec } from './openapi.js';
import { MemoryPlatformRepository } from './repositories/memory-repo.js';
import { PrismaPlatformRepository } from './repositories/prisma-repo.js';
import type { PlatformRepository } from './repositories/types.js';
import {
  buildIndicatorOverlaySeries,
  currentScannerRows,
  getInstrumentCandles,
  persistEvaluatedSignal,
  runMarketScan,
  type MarketRuntimeContext,
} from './scanner-service.js';
import { LiveMarketPipeline } from './services/live-market.js';
import { QueueManager } from './services/queues.js';

export interface ApiAppContext {
  app: express.Express;
  repo: PlatformRepository;
  runtime: MarketRuntimeContext;
  init: () => Promise<void>;
  shutdown: () => Promise<void>;
}

export function createApiApp(options?: {
  mode?: 'DEMO' | 'LIVE';
  storageMode?: 'mysql' | 'memory';
  databaseUrl?: string;
  enableQueues?: boolean;
  emitEvent?: (event: string, payload: unknown) => void;
}): ApiAppContext {
  const env = loadEnvConfig();
  const logger = createLogger('api');
  const sec = getEnvSecurityConfig();
  const mode = options?.mode ?? env.MARKET_DATA_MODE;
  const storageMode = options?.storageMode ?? env.STORAGE_MODE ?? 'mysql';

  if (env.NODE_ENV === 'production' && storageMode === 'memory') {
    throw new Error('PRODUCTION_SECURITY_CONFIG_ERROR: In-memory store is forbidden in production.');
  }

  const repo: PlatformRepository =
    storageMode === 'memory'
      ? new MemoryPlatformRepository()
      : new PrismaPlatformRepository(options?.databaseUrl ?? env.DATABASE_URL);

  const notifier = new NotificationDispatcher({
    smtp:
      env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS
        ? {
            host: env.SMTP_HOST,
            port: env.SMTP_PORT ?? 587,
            secure: Boolean(env.SMTP_SECURE),
            user: env.SMTP_USER,
            pass: env.SMTP_PASS,
            from: env.SMTP_FROM ?? 'noreply@tradepulse.local',
          }
        : undefined,
    telegram: env.TELEGRAM_BOT_TOKEN ? { botToken: env.TELEGRAM_BOT_TOKEN } : undefined,
    fcm:
      env.FIREBASE_PROJECT_ID && env.FIREBASE_CLIENT_EMAIL && env.FIREBASE_PRIVATE_KEY
        ? {
            projectId: env.FIREBASE_PROJECT_ID,
            clientEmail: env.FIREBASE_CLIENT_EMAIL,
            privateKey: env.FIREBASE_PRIVATE_KEY,
          }
        : undefined,
  });

  const queues = options?.enableQueues === false ? null : new QueueManager(env.REDIS_URL);

  const runtime: MarketRuntimeContext = {
    mode,
    liveAdapter: null,
    livePipeline: null,
    repo,
    notifier,
    queues,
    scannerResults: [],
    emitEvent: options?.emitEvent,
  };

  runtime.livePipeline = new LiveMarketPipeline(repo, options?.emitEvent, async (inst, signalId) => {
    try {
      const saved = await repo.getSignalById(signalId);
      const admin = await repo.findUserByEmail(env.ADMIN_EMAIL);
      const strategies = await repo.listStrategies();
      const activeStrat = strategies[0];
      if (!saved || !admin || !activeStrat) return;

      const settings = await repo.getNotificationSettings(admin.id);
      if (saved.selectedScore < settings.minScore) return;

      const formatted = formatSignalNotification({ symbol: inst.symbol, signal: saved });
      const channels: Array<{ channel: 'IN_APP' | 'EMAIL' | 'TELEGRAM' | 'FCM'; recipient?: string; enabled: boolean }> = [
        { channel: 'IN_APP', enabled: settings.inAppEnabled },
        { channel: 'EMAIL', enabled: settings.emailEnabled, recipient: settings.emailAddress ?? undefined },
        { channel: 'TELEGRAM', enabled: settings.telegramEnabled, recipient: settings.telegramChatId ?? undefined },
        { channel: 'FCM', enabled: settings.fcmEnabled, recipient: settings.fcmToken ?? undefined },
      ];

      for (const ch of channels) {
        if (!ch.enabled) continue;
        const dedupeKey = `${formatted.dedupeKey}:${ch.channel}`;
        const gate = await repo.checkPersistentNotificationGate({
          userId: admin.id,
          dedupeKey,
          symbolKey: inst.tradingSymbol,
          strategySlug: activeStrat.slug,
          cooldownMinutes: settings.cooldownMinutes,
        });
        if (!gate.allowed) continue;

        if (queues && ch.channel !== 'IN_APP') {
          await queues.enqueueNotificationJob({
            userId: admin.id,
            signalId: saved.id,
            channel: ch.channel,
            dedupeKey,
            symbolKey: inst.tradingSymbol,
            strategySlug: activeStrat.slug,
            cooldownMinutes: settings.cooldownMinutes,
            title: formatted.title,
            body: formatted.body,
            recipient: ch.recipient,
          });
          await repo.recordNotification({
            userId: admin.id,
            signalId: saved.id,
            channel: ch.channel,
            status: 'PENDING',
            dedupeKey,
            symbolKey: inst.tradingSymbol,
            strategySlug: activeStrat.slug,
            title: formatted.title,
            body: formatted.body,
            attempts: 0,
          });
          continue;
        }

        const delivery = await notifier.sendWithRetry(
          {
            dedupeKey,
            channel: ch.channel,
            title: formatted.title,
            body: formatted.body,
            recipient: ch.recipient,
          },
          `${inst.tradingSymbol}:${activeStrat.slug}`,
          settings.cooldownMinutes,
          3,
          true,
        );
        const rec = await repo.recordNotification({
          userId: admin.id,
          signalId: saved.id,
          channel: ch.channel,
          status: delivery.status,
          dedupeKey,
          symbolKey: inst.tradingSymbol,
          strategySlug: activeStrat.slug,
          title: formatted.title,
          body: formatted.body,
          attempts: delivery.attempts,
          lastError: delivery.error,
        });
        if (delivery.status === 'SENT') {
          runtime.emitEvent?.('notification:new', rec);
        }
      }
    } catch (err) {
      logger.error({ err: (err as Error).message, signalId }, 'Failed to dispatch notifications for live signal');
    }
  });

  const init = async () => {
    await repo.ensureBootstrapAdmin(env.ADMIN_EMAIL, env.ADMIN_PASSWORD);
    if (queues) {
      await queues.init();
    }
    if (runtime.mode === 'LIVE') {
      const activeAcc = await repo.getActiveAngelOneAccount();
      if (activeAcc) {
        try {
          const creds = JSON.parse(
            decryptSecret(activeAcc.encryptedCredentials, env.CREDENTIAL_ENCRYPTION_KEY),
          ) as { apiKey: string; clientCode: string; mpin?: string; totpSecret?: string };
          const adapter = new AngelOneSmartApiAdapter();
          await adapter.authenticate(creds);
          runtime.liveAdapter = adapter;
          await runtime.livePipeline?.startWithAdapter(adapter, activeAcc.id, activeAcc.userId, 'M5');
        } catch (err) {
          logger.error({ err: (err as Error).message }, 'Failed to auto-resume persisted Angel One session');
          await repo.updateBrokerSessionState(activeAcc.id, {
            connected: false,
            wsConnected: false,
            lastError: (err as Error).message,
          });
        }
      }
    }
  };

  const shutdown = async () => {
    runtime.livePipeline?.stop();
    if (runtime.liveAdapter) {
      await runtime.liveAdapter.disconnect();
    }
    await queues?.close();
    if (repo instanceof PrismaPlatformRepository) {
      await repo.prisma.$disconnect();
    }
  };

  const app = express();
  const proxySetting = env.TRUST_PROXY === 'false' ? false : /^\d+$/.test(env.TRUST_PROXY) ? Number(env.TRUST_PROXY) : env.TRUST_PROXY;
  app.set('trust proxy', proxySetting);
  app.use(helmet());
  app.use(
    cors({
      origin: env.WEB_URL,
      credentials: true,
    }),
  );
  app.use(cookieParser());
  app.use(
    express.json({
      limit: '1mb',
      verify: (req, _res, buf) => {
        (req as Request & { rawBody?: string }).rawBody = buf.toString('utf8');
      },
    }),
  );

  const apiLimiter = rateLimit({
    windowMs: 60_000,
    max: 300,
    standardHeaders: true,
    legacyHeaders: false,
  });
  const loginLimiter = rateLimit({
    windowMs: 15 * 60_000,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false,
  });

  const requireAuth = createAuthMiddleware(
    repo,
    () => sec.jwtSecret,
    () => sec.cookieName,
  );
  const requireCsrf = createCsrfMiddleware(() => sec.csrfCookieName, env.WEB_URL);

  const v1 = express.Router();
  v1.use(apiLimiter);

  v1.get('/openapi.json', (_req, res) => res.json(openApiSpec));
  v1.use('/docs', swaggerUi.serve, swaggerUi.setup(openApiSpec));

  v1.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'tradepulse-api',
      version: '1.4.0',
      mode: runtime.mode,
      storage: repo.kind,
      timestampUtc: new Date().toISOString(),
    });
  });

  v1.get('/ready', async (_req, res) => {
    let dbHealthy = false;
    try {
      dbHealthy = await repo.ping();
    } catch {
      dbHealthy = false;
    }
    const redisHealthy = queues ? await queues.ping() : false;
    const status = dbHealthy ? 200 : 503;
    res.status(status).json({
      ready: dbHealthy,
      database: dbHealthy ? 'connected' : 'unavailable',
      redis: redisHealthy ? 'connected' : 'unavailable',
      mode: runtime.mode,
      brokerConnected: Boolean(runtime.liveAdapter?.getHealth().connected),
      commercialSignalsDisabled: true,
    });
  });

  // =========================================================================
  // AUTHENTICATION & SESSIONS
  // =========================================================================
  v1.post('/auth/login', loginLimiter, async (req, res, next) => {
    try {
      const parsed = LoginRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: { code: 'VALIDATION_ERROR', details: parsed.error.flatten() } });
        return;
      }

      const { email, password } = parsed.data;
      const user = await repo.findUserByEmail(email);
      if (!user || !validateCredentials(password, user.passwordHash)) {
        await repo.recordAudit(null, 'LOGIN_FAILED', 'auth', { email });
        res.status(401).json({ error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' } });
        return;
      }

      const jti = generateSessionJti();
      const csrfToken = generateCsrfToken();
      const expiresAt = new Date(Date.now() + sec.ttlHours * 3600_000);
      await repo.createSession({
        userId: user.id,
        jti,
        expiresAt,
        ipAddress: req.ip,
        userAgent: req.header('user-agent'),
      });

      const token = signSessionToken(
        { userId: user.id, email: user.email, role: user.role, jti },
        sec.jwtSecret,
        sec.ttlHours,
      );

      res.cookie(sec.cookieName, token, {
        httpOnly: true,
        sameSite: 'lax',
        secure: sec.isProd,
        maxAge: sec.ttlHours * 3600_000,
      });
      res.cookie(sec.csrfCookieName, csrfToken, {
        httpOnly: false,
        sameSite: 'lax',
        secure: sec.isProd,
        maxAge: sec.ttlHours * 3600_000,
      });

      await repo.recordAudit(user.id, 'LOGIN_SUCCESS', 'auth');

      res.json({
        user: {
          id: user.id,
          email: user.email,
          displayName: user.displayName,
          role: user.role,
        },
        csrfToken,
        mode: runtime.mode,
        disclaimer: RISK_DISCLAIMER,
      });
    } catch (err) {
      next(err);
    }
  });

  v1.post('/auth/logout', requireAuth, requireCsrf, async (req: AuthenticatedRequest, res, next) => {
    try {
      if (req.user?.jti) {
        await repo.revokeSession(req.user.jti);
        await repo.recordAudit(req.user.userId, 'LOGOUT', 'auth');
      }
      res.clearCookie(sec.cookieName);
      res.clearCookie(sec.csrfCookieName);
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  v1.get('/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({
      user: {
        id: req.user!.userId,
        email: req.user!.email,
        role: req.user!.role,
      },
      mode: runtime.mode,
      disclaimer: RISK_DISCLAIMER,
    });
  });

  // =========================================================================
  // MARKET DATA
  // =========================================================================
  v1.get('/market/status', requireAuth, async (_req, res, next) => {
    try {
      const [nseHol, bseHol] = await Promise.all([
        repo.getExchangeHolidays('NSE'),
        repo.getExchangeHolidays('BSE'),
      ]);
      res.json({
        mode: runtime.mode,
        exchanges: {
          NSE: checkExchangeSession(Date.now(), 'NSE', nseHol),
          BSE: checkExchangeSession(Date.now(), 'BSE', bseHol),
        },
        brokerConnected: Boolean(runtime.liveAdapter?.getHealth().connected),
        wsConnected: Boolean(runtime.liveAdapter?.getHealth().wsConnected),
        disclaimer: RISK_DISCLAIMER,
      });
    } catch (err) {
      next(err);
    }
  });

  v1.get('/market/instruments', requireAuth, async (req, res, next) => {
    try {
      const q = req.query.q ? String(req.query.q) : undefined;
      const segment = req.query.segment ? String(req.query.segment) : undefined;
      const instruments = await repo.listInstruments(q, segment);
      res.json({ instruments, dataSource: runtime.mode });
    } catch (err) {
      next(err);
    }
  });

  v1.get('/market/quotes', requireAuth, async (req, res, next) => {
    try {
      const symbolsParam = String(req.query.symbols ?? 'NIFTY,BANKNIFTY,FINNIFTY,SENSEX')
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);

      const all = await repo.listInstruments();
      const matched = all.filter(
        (i) => symbolsParam.includes(i.symbol.toUpperCase()) || symbolsParam.includes(i.tradingSymbol.toUpperCase()),
      );

      if (runtime.mode === 'LIVE') {
        if (!runtime.liveAdapter?.getHealth().connected) {
          res.status(503).json({
            error: {
              code: 'LIVE_BROKER_DISCONNECTED',
              message: 'Live mode requires an authenticated broker connection. No fake data will be substituted.',
            },
          });
          return;
        }
        const liveQuotes = await runtime.liveAdapter.getLiveQuotes(
          matched.map((m) => ({
            exchange: m.exchangeCode,
            symbolToken: m.instrumentToken ?? '',
            tradingSymbol: m.tradingSymbol,
          })),
        );
        res.json({ quotes: liveQuotes, dataSource: 'LIVE' });
        return;
      }

      const quotes = [];
      for (const inst of matched) {
        const { candles } = await getInstrumentCandles(runtime, inst, 'M5', { count: 30 });
        const last = candles[candles.length - 1];
        const prev = candles[candles.length - 2] ?? last;
        const change = Number((last.close - prev.close).toFixed(2));
        const changePct = Number(((change / prev.close) * 100).toFixed(2));
        quotes.push({
          symbol: inst.symbol,
          tradingSymbol: inst.tradingSymbol,
          exchange: inst.exchangeCode,
          ltp: last.close,
          open: last.open,
          high: last.high,
          low: last.low,
          prevClose: prev.close,
          change,
          changePct,
          volume: last.volume,
          timestamp: last.timestamp,
          isDataFresh: true,
          dataSource: 'DEMO',
        });
      }
      res.json({ quotes, dataSource: 'DEMO' });
    } catch (err) {
      next(err);
    }
  });

  v1.get('/market/candles', requireAuth, async (req, res, next) => {
    try {
      const symbolQuery = String(req.query.symbol ?? 'RELIANCE-EQ').toUpperCase();
      const tfParsed = TimeframeSchema.safeParse(req.query.timeframe ?? 'M5');
      if (!tfParsed.success) {
        res.status(400).json({ error: { code: 'INVALID_TIMEFRAME', message: 'Unsupported timeframe requested.' } });
        return;
      }
      const timeframe: Timeframe = tfParsed.data;
      const inst = await repo.findInstrument(symbolQuery);
      if (!inst) {
        res.status(404).json({ error: { code: 'UNKNOWN_INSTRUMENT', message: `Instrument ${symbolQuery} not found.` } });
        return;
      }

      const { candles, dataSource, isDataFresh, dataAgeMs, qualityReason } = await getInstrumentCandles(runtime, inst, timeframe, {
        count: 220, forSignals: true,
      });
      const strategies = await repo.listStrategies();
      const baseSpec = strategies[0].spec;
      const htf = timeframe === 'D1' || timeframe === 'W1' ? 'W1' : timeframe === 'H1' || timeframe === 'H4' ? 'H4' : timeframe === 'M15' || timeframe === 'M30' ? 'H1' : timeframe === 'M1' ? 'M5' : 'M15';
      const spec = { ...baseSpec, chartTimeframe: timeframe, higherTimeframe: htf as Timeframe };
      const holidays = await repo.getExchangeHolidays(inst.exchangeCode);
      const htfCandles = resampleCandles(
        candles,
        spec.higherTimeframe,
        runtime.mode === 'DEMO' ? candles[candles.length - 1].timestamp + TIMEFRAME_MS[timeframe] : Date.now(),
        { exchangeCode: inst.exchangeCode, timezone: inst.timezone, sourceIntervalMs: TIMEFRAME_MS[timeframe], holidays },
      );

      const session = checkExchangeSession(Date.now(), inst.exchangeCode, holidays);
      const indicators = buildIndicatorOverlaySeries(candles, inst.timezone);
      const signals = runtime.mode === 'LIVE' && (qualityReason || !isDataFresh || !session.isOpen) ? [] : evaluateStrategySeries({
        instrument: inst,
        candles,
        htfCandles,
        calendar: { exchangeCode: inst.exchangeCode, timezone: inst.timezone, holidays },
        spec,
        isMarketOpen: runtime.mode === 'DEMO' ? true : session.isOpen,
        isDataFresh,
        dataSource,
      });

      res.json({
        instrument: inst,
        timeframe,
        higherTimeframe: spec.higherTimeframe,
        dataSource,
        isDataFresh,
        dataAgeMs,
        qualityReason: qualityReason ?? (runtime.mode === 'LIVE' && !session.isOpen ? 'MARKET_CLOSED' : null),
        candles,
        indicators,
        signals: signals.filter((s) => s.signalType !== 'WAIT' && s.signalType !== 'HOLD'),
        latestEvaluation: signals[signals.length - 1] ?? null,
        disclaimer: RISK_DISCLAIMER,
      });
    } catch (err) {
      next(err);
    }
  });

  // =========================================================================
  // SIGNALS & SCANNER
  // =========================================================================
  v1.get('/signals', requireAuth, async (req, res, next) => {
    try {
      const symbol = req.query.symbol ? String(req.query.symbol) : undefined;
      const limit = req.query.limit ? Math.min(200, Math.max(1, Number(req.query.limit))) : 50;
      const offset = req.query.offset ? Math.max(0, Number(req.query.offset)) : 0;
      const { signals, total } = await repo.listSignals({ symbol, limit, offset });
      res.json({ signals, total, limit, offset, dataSource: runtime.mode });
    } catch (err) {
      next(err);
    }
  });

  v1.get('/signals/latest', requireAuth, async (_req, res, next) => {
    try {
      const { signals } = await repo.listSignals({ limit: 20 });
      res.json({ signals, dataSource: runtime.mode, disclaimer: RISK_DISCLAIMER });
    } catch (err) {
      next(err);
    }
  });

  v1.get('/signals/:id', requireAuth, async (req, res, next) => {
    try {
      const sig = await repo.getSignalById(String(req.params.id));
      if (!sig) {
        res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Signal not found.' } });
        return;
      }
      res.json({ signal: sig });
    } catch (err) {
      next(err);
    }
  });

  v1.get('/signals/:id/explanation', requireAuth, async (req, res, next) => {
    try {
      const sig = await repo.getSignalById(String(req.params.id));
      if (!sig) {
        res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Signal not found.' } });
        return;
      }
      res.json({
        id: sig.id,
        signalType: sig.signalType,
        displayLabel: sig.displayLabel,
        score: sig.selectedScore,
        scoreClassification: sig.scoreClassification,
        marketCondition: sig.marketCondition,
        explanation: sig.explanation,
        confirmations: sig.confirmations,
        disclaimer: RISK_DISCLAIMER,
      });
    } catch (err) {
      next(err);
    }
  });

  v1.get('/scanner', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      if (runtime.scannerResults.length === 0 && runtime.mode === 'DEMO') {
        await runMarketScan(runtime, req.user!.userId);
      }
      const strategies = await repo.listStrategies();
      res.json({
        results: currentScannerRows(runtime),
        mode: runtime.mode,
        strategyVersion: strategies[0]?.spec.version ?? 'v1.4.0',
      });
    } catch (err) {
      next(err);
    }
  });

  v1.post('/scanner/run', requireAuth, requireCsrf, async (req: AuthenticatedRequest, res, next) => {
    try {
      const tfParsed = TimeframeSchema.safeParse(req.body?.timeframe ?? 'M5');
      if (!tfParsed.success) {
        res.status(400).json({ error: { code: 'INVALID_TIMEFRAME', message: 'Unsupported timeframe.' } });
        return;
      }
      const symbols = Array.isArray(req.body?.symbols) ? req.body.symbols.map(String) : undefined;
      const results = await runMarketScan(runtime, req.user!.userId, { timeframe: tfParsed.data, symbols });
      res.json({ results, scannedCount: results.length, mode: runtime.mode });
    } catch (err) {
      next(err);
    }
  });

  v1.get('/scanner/results', requireAuth, (_req, res) => {
    res.json({ results: currentScannerRows(runtime), mode: runtime.mode });
  });

  // =========================================================================
  // STRATEGIES
  // =========================================================================
  v1.get('/strategies', requireAuth, async (_req, res, next) => {
    try {
      res.json({ strategies: await repo.listStrategies() });
    } catch (err) {
      next(err);
    }
  });

  v1.post('/strategies', requireAuth, requireCsrf, requireRole('ADMIN'), async (req: AuthenticatedRequest, res, next) => {
    try {
      const parsed = CreateStrategySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: { code: 'VALIDATION_ERROR', details: parsed.error.flatten() } });
        return;
      }
      const list = await repo.listStrategies();
      const base = structuredClone(list[0].spec);
      const created = await repo.createStrategy(req.user!.userId, {
        name: parsed.data.name,
        slug: parsed.data.slug,
        description: parsed.data.description,
        spec: {
          ...base,
          tradingMode: parsed.data.tradingMode,
          weights: parsed.data.weights,
          minScore: parsed.data.minScore,
          minScoreGap: parsed.data.minScoreGap,
          minRiskReward: parsed.data.minRiskReward,
        },
      });
      await repo.recordAudit(req.user!.userId, 'STRATEGY_CREATED', 'strategies', { slug: created.slug });
      res.status(201).json({ strategy: created });
    } catch (err) {
      next(err);
    }
  });

  v1.patch('/strategies/:id', requireAuth, requireCsrf, requireRole('ADMIN'), async (req: AuthenticatedRequest, res, next) => {
    try {
      const updated = await repo.updateStrategy(String(req.params.id), {
        minScore: typeof req.body?.minScore === 'number' ? req.body.minScore : undefined,
        minRiskReward: typeof req.body?.minRiskReward === 'number' ? req.body.minRiskReward : undefined,
        allowShort: typeof req.body?.allowShort === 'boolean' ? req.body.allowShort : undefined,
      });
      if (!updated) {
        res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Strategy not found.' } });
        return;
      }
      await repo.recordAudit(req.user!.userId, 'STRATEGY_UPDATED', 'strategies', { id: updated.id });
      res.json({ strategy: updated });
    } catch (err) {
      next(err);
    }
  });

  v1.post('/strategies/:id/validate', requireAuth, requireCsrf, async (req, res, next) => {
    try {
      const list = await repo.listStrategies();
      const strat = list.find((s) => s.id === req.params.id);
      if (!strat) {
        res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Strategy not found.' } });
        return;
      }
      const w = strat.spec.weights;
      const sum =
        w.emaTrend +
        w.rsiMomentum +
        w.macdConfirmation +
        w.supertrend +
        w.vwap +
        w.volumeConfirmation +
        w.supportResistance +
        w.higherTimeframeTrend;
      const valid = sum === 100 && strat.spec.minScore >= 40 && strat.spec.minRiskReward >= 1.0;
      res.json({ valid, weightSum: sum, strategy: strat });
    } catch (err) {
      next(err);
    }
  });

  // =========================================================================
  // BACKTESTING (Authoritative Python Engine Only - No Fake Fallback)
  // =========================================================================
  v1.post('/backtests', requireAuth, requireCsrf, async (req: AuthenticatedRequest, res, next) => {
    try {
      const parsed = BacktestRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: { code: 'VALIDATION_ERROR', details: parsed.error.flatten() } });
        return;
      }
      const p = parsed.data;
      if (!isValidTimeframePair(p.timeframe, p.higherTimeframe)) {
        res.status(422).json({
          error: {
            code: 'INVALID_TIMEFRAME_PAIR',
            message: `Higher timeframe ${p.higherTimeframe} must be strictly greater than chart timeframe ${p.timeframe}.`,
          },
        });
        return;
      }

      const inst = await repo.findInstrument(p.symbol);
      if (!inst) {
        res.status(404).json({ error: { code: 'UNKNOWN_INSTRUMENT', message: `Instrument '${p.symbol}' was not found.` } });
        return;
      }

      const strategies = await repo.listStrategies();
      const strat = p.strategyId ? strategies.find((s) => s.id === p.strategyId) : strategies[0];
      if (!strat) {
        res.status(404).json({
          error: {
            code: 'UNKNOWN_STRATEGY',
            message: `Strategy '${p.strategyId}' was not found.`,
          },
        });
        return;
      }

      const startMs = Date.parse(p.startDate);
      const endMs = Date.parse(p.endDate);
      // Full historical range retrieval with indicator warmup (NO 600-candle truncation)
      const { candles, dataSource } = await getInstrumentCandles(runtime, inst, p.timeframe, {
        fromUtcMs: startMs,
        toUtcMs: endMs,
        warmupBars: 120,
      });

      const holidays = await repo.getExchangeHolidays(inst.exchangeCode);
      const htfCandles = resampleCandles(candles, p.higherTimeframe, endMs, {
        exchangeCode: inst.exchangeCode,
        timezone: inst.timezone,
        sourceIntervalMs: TIMEFRAME_MS[p.timeframe],
        holidays,
      });
      const backtestDataSource = dataSource === 'DEMO' ? 'SYNTHETIC_FIXTURE' : 'VERIFIED_HISTORICAL';

      const pyPayload: Record<string, unknown> = {
        candles,
        htf_candles: htfCandles,
        chart_timeframe: p.timeframe,
        higher_timeframe: p.higherTimeframe,
        initial_capital: p.initialCapital,
        commission_pct: p.commissionPct,
        slippage_pct: p.slippagePct,
        risk_per_trade_pct: p.riskPerTradePct ?? 1.0,
        min_score: typeof req.body?.minScore === 'number' ? p.minScore : strat.spec.minScore,
        min_score_gap: p.minScoreGap ?? strat.spec.minScoreGap,
        min_risk_reward: p.minRiskReward ?? strat.spec.minRiskReward,
        adx_min: strat.spec.indicators.adxMinTrend,
        rel_vol_min: strat.spec.indicators.relVolMin,
        sl_method: p.slMethod ?? strat.spec.slMethod,
        atr_sl_mult: typeof req.body?.atrSlMultiplier === 'number' ? p.atrSlMultiplier : strat.spec.atrSlMultiplier,
        pct_stop_loss: p.pctStopLoss ?? strat.spec.pctStopLoss,
        target_r_multiple: typeof req.body?.targetRMultiple === 'number' ? p.targetRMultiple : 2.0,
        allow_short: typeof req.body?.allowShort === 'boolean' ? p.allowShort : strat.spec.filters.allowShort,
        shortable: inst.shortable,
        require_htf_align: strat.spec.filters.requireHtfConfirmation,
        trailing_stop: p.trailingStop ?? false,
        break_even_at_1r: p.breakEvenAt1R ?? true,
        use_session_filter: p.useSessionFilter ?? false,
        session_window: p.sessionWindow ?? '0925-1515',
        block_opening_minutes: strat.spec.filters.blockOpeningMinutes,
        max_atr_pct_volatility: strat.spec.filters.maxAtrPctVolatility,
        lot_size: inst.lotSize,
        tick_size: inst.tickSize,
        has_volume: inst.hasVolume,
        exchange_code: inst.exchangeCode,
        holidays,
        requested_start_ms: startMs,
        requested_end_ms: endMs,
        evaluation_start_ms: startMs,
        evaluation_end_ms: endMs,
        splits: p.splits,
        in_sample_ratio: p.inSampleRatio,
        weights: strat.spec.weights,
        indicator_params: strat.spec.indicators,
        strategy_id: strat.id,
        strategy_version_id: strat.versionId,
        strategy_version: strat.spec.version,
        data_source: backtestDataSource,
      };

      const endpoint: '/backtests/run' | '/backtests/walk-forward' = p.useWalkForward
        ? '/backtests/walk-forward'
        : '/backtests/run';

      // Asynchronous background job mode for long historical ranges
      if (p.async) {
        const pending = await repo.createPendingBacktest({
          userId: req.user!.userId,
          strategyId: strat.id,
          strategyVersionId: strat.versionId,
          instrumentId: inst.id,
          name: p.useWalkForward ? `${p.name} (Walk-Forward)` : p.name,
          symbol: inst.tradingSymbol,
          timeframe: p.timeframe,
          higherTimeframe: p.higherTimeframe,
          startDate: new Date(p.startDate),
          endDate: new Date(p.endDate),
          initialCapital: p.initialCapital,
          commissionPct: p.commissionPct,
          slippagePct: p.slippagePct,
          dataSource: backtestDataSource,
        });

        const enqueued = await queues?.enqueueBacktestJob({
          backtestId: pending.id,
          userId: req.user!.userId,
          instrumentId: inst.id,
          symbol: inst.tradingSymbol,
          endpoint,
          useWalkForward: p.useWalkForward,
          backtestDataSource,
          name: pending.name,
          payload: pyPayload,
        });

        if (!enqueued) {
          // In-process async fallback when BullMQ/Redis is disabled
          setImmediate(async () => {
            try {
              const pyRes = await fetch(`${env.BACKTEST_SERVICE_URL}${endpoint}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(pyPayload),
                signal: AbortSignal.timeout(120_000),
              });
              if (!pyRes.ok) {
                const errBody = await pyRes.json().catch(() => ({}));
                throw new Error((errBody as { detail?: string }).detail ?? `HTTP ${pyRes.status}`);
              }
              const pyData = (await pyRes.json()) as Record<string, unknown>;
              const folds = (pyData.folds as Array<{ out_of_sample_metrics: Record<string, unknown> }>) ?? [];
              const metrics = p.useWalkForward
                ? { ...(folds[folds.length - 1]?.out_of_sample_metrics ?? {}), walk_forward_folds: folds }
                : ((pyData.metrics as Record<string, unknown>) ?? {});
              const trades = p.useWalkForward ? [] : ((pyData.trades as Array<Record<string, unknown>>) ?? []);
              await repo.completeBacktestResult({
                backtestId: pending.id,
                instrumentId: inst.id,
                symbol: inst.tradingSymbol,
                dataSource: String(pyData.data_source ?? backtestDataSource),
                coverage: (pyData.coverage as Record<string, unknown>) ?? undefined,
                trades,
                metrics,
              });
            } catch (bgErr) {
              await repo.failBacktestResult(pending.id, (bgErr as Error).message);
            }
          });
        }

        await repo.recordAudit(req.user!.userId, 'BACKTEST_QUEUED', 'backtests', {
          id: pending.id,
          strategyVersionId: strat.versionId,
        });
        res.status(202).json({ backtest: pending });
        return;
      }

      let pyRes: globalThis.Response;
      try {
        pyRes = await fetch(`${env.BACKTEST_SERVICE_URL}${endpoint}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(pyPayload),
          signal: AbortSignal.timeout(60_000),
        });
      } catch (err) {
        res.status(503).json({
          error: {
            code: 'BACKTEST_SERVICE_UNAVAILABLE',
            message: `Authoritative Python backtesting service unreachable: ${(err as Error).message}`,
          },
        });
        return;
      }

      if (!pyRes.ok) {
        const errBody = (await pyRes.json().catch(() => ({}))) as { detail?: unknown };
        const detailMsg =
          typeof errBody.detail === 'string'
            ? errBody.detail
            : errBody.detail
              ? JSON.stringify(errBody.detail)
              : `Backtesting service HTTP ${pyRes.status}`;
        res.status(pyRes.status >= 400 && pyRes.status < 500 ? pyRes.status : 502).json({
          error: {
            code: 'BACKTEST_EXECUTION_ERROR',
            message: detailMsg,
          },
        });
        return;
      }

      const pyData = (await pyRes.json()) as Record<string, unknown>;
      const coverage = (pyData.coverage as Record<string, unknown>) ?? undefined;

      if (p.useWalkForward) {
        const folds = (pyData.folds as Array<{ out_of_sample_metrics: Record<string, unknown> }>) ?? [];
        const lastOos = folds[folds.length - 1]?.out_of_sample_metrics ?? {};
        const record = await repo.saveBacktestResult({
          userId: req.user!.userId,
          strategyId: strat.id,
          strategyVersionId: strat.versionId,
          instrumentId: inst.id,
          name: `${p.name} (Walk-Forward)`,
          symbol: inst.tradingSymbol,
          timeframe: p.timeframe,
          higherTimeframe: p.higherTimeframe,
          startDate: new Date(p.startDate),
          endDate: new Date(p.endDate),
          initialCapital: p.initialCapital,
          commissionPct: p.commissionPct,
          slippagePct: p.slippagePct,
          dataSource: String(pyData.data_source ?? backtestDataSource),
          coverage,
          trades: [],
          metrics: { ...lastOos, walk_forward_folds: folds },
        });
        await repo.recordAudit(req.user!.userId, 'WALK_FORWARD_RUN', 'backtests', {
          id: record.id,
          strategyVersionId: strat.versionId,
        });
        res.status(201).json({ backtest: record, walkForward: pyData });
        return;
      }

      const record = await repo.saveBacktestResult({
        userId: req.user!.userId,
        strategyId: strat.id,
        strategyVersionId: strat.versionId,
        instrumentId: inst.id,
        name: p.name,
        symbol: inst.tradingSymbol,
        timeframe: p.timeframe,
        higherTimeframe: p.higherTimeframe,
        startDate: new Date(p.startDate),
        endDate: new Date(p.endDate),
        initialCapital: p.initialCapital,
        commissionPct: p.commissionPct,
        slippagePct: p.slippagePct,
        dataSource: String(pyData.data_source ?? backtestDataSource),
        coverage,
        trades: (pyData.trades as Array<Record<string, unknown>>) ?? [],
        metrics: (pyData.metrics as Record<string, unknown>) ?? {},
      });
      await repo.recordAudit(req.user!.userId, 'BACKTEST_RUN', 'backtests', {
        id: record.id,
        strategyVersionId: strat.versionId,
      });
      res.status(201).json({ backtest: record });
    } catch (err) {
      next(err);
    }
  });

  v1.get('/backtests', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      res.json({ backtests: await repo.listBacktests(req.user!.userId) });
    } catch (err) {
      next(err);
    }
  });

  v1.get('/backtests/:id', requireAuth, async (req, res, next) => {
    try {
      const bt = await repo.getBacktestById(String(req.params.id));
      if (!bt) {
        res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Backtest not found.' } });
        return;
      }
      res.json({ backtest: bt });
    } catch (err) {
      next(err);
    }
  });

  v1.get('/backtests/:id/trades', requireAuth, async (req, res, next) => {
    try {
      const bt = await repo.getBacktestById(String(req.params.id));
      if (!bt) {
        res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Backtest not found.' } });
        return;
      }
      res.json({ trades: bt.trades });
    } catch (err) {
      next(err);
    }
  });

  v1.get('/backtests/:id/metrics', requireAuth, async (req, res, next) => {
    try {
      const bt = await repo.getBacktestById(String(req.params.id));
      if (!bt) {
        res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Backtest not found.' } });
        return;
      }
      res.json({ metrics: bt.metrics, dataSource: bt.dataSource });
    } catch (err) {
      next(err);
    }
  });

  // =========================================================================
  // PAPER TRADING (Simulated Ledger with Transactions & Controlled Market Fill)
  // =========================================================================
  v1.get('/paper/account', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const state = await repo.getPaperState(req.user!.userId);
      res.json({ account: state.account, riskSettings: state.riskSettings });
    } catch (err) {
      next(err);
    }
  });

  v1.get('/paper/positions', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const state = await repo.getPaperState(req.user!.userId);
      res.json({ positions: state.positions });
    } catch (err) {
      next(err);
    }
  });

  v1.post('/paper/orders', requireAuth, requireCsrf, async (req: AuthenticatedRequest, res, next) => {
    try {
      const parsed = PaperOrderRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: { code: 'VALIDATION_ERROR', details: parsed.error.flatten() } });
        return;
      }
      const order = parsed.data;
      const inst = await repo.findInstrument(order.symbol);
      if (!inst) {
        res.status(404).json({ error: { code: 'UNKNOWN_INSTRUMENT', message: `Instrument '${order.symbol}' not found.` } });
        return;
      }

      // Controlled server-side market price resolution (do NOT trust arbitrary client fill prices)
      let marketPrice = 0;
      const nowMs = Date.now();
      if (runtime.mode === 'LIVE') {
        const cachedQuote = runtime.livePipeline?.getLatestQuote(inst.tradingSymbol);
        const cachedValid =
          cachedQuote &&
          Number.isFinite(cachedQuote.timestamp) &&
          cachedQuote.timestamp <= nowMs + 60_000 &&
          nowMs - cachedQuote.timestamp <= 60_000;
        if (cachedValid && cachedQuote) {
          marketPrice = cachedQuote.ltp;
        } else if (runtime.liveAdapter?.getHealth().connected && inst.instrumentToken) {
          const quotes = await runtime.liveAdapter.getLiveQuotes([
            { exchange: inst.exchangeCode, symbolToken: inst.instrumentToken, tradingSymbol: inst.tradingSymbol },
          ]);
          const q = quotes[0];
          const qValid =
            q &&
            Number.isFinite(q.timestamp) &&
            q.timestamp <= nowMs + 60_000 &&
            nowMs - q.timestamp <= 60_000;
          marketPrice = qValid ? q.ltp : 0;
        }
        if (marketPrice <= 0) {
          res.status(503).json({
            error: {
              code: 'LIVE_QUOTE_UNAVAILABLE',
              message: 'Cannot execute paper order in LIVE mode without a fresh non-future validated market quote.',
            },
          });
          return;
        }
      } else {
        const { candles } = await getInstrumentCandles(runtime, inst, 'M5', { count: 30 });
        marketPrice = candles[candles.length - 1]?.close ?? 0;
      }

      const result = await repo.executePaperOrder({
        userId: req.user!.userId,
        instrument: inst,
        side: order.side,
        quantity: order.quantity,
        orderType: order.orderType,
        limitPrice: order.limitPrice,
        marketPrice,
        stopLoss: order.stopLoss,
        targetPrice: order.targetPrice,
        signalId: order.signalId,
        idempotencyKey: order.idempotencyKey,
        notes: order.notes,
      });

      await repo.recordAudit(req.user!.userId, 'PAPER_ORDER_FILLED', 'paper_orders', {
        symbol: inst.tradingSymbol,
        side: order.side,
        quantity: order.quantity,
        duplicate: Boolean(result.duplicate),
      });

      const updated = await repo.getPaperState(req.user!.userId);
      runtime.emitEvent?.('paper:position-update', {
        positions: updated.positions,
        account: updated.account,
      });

      res.status(result.duplicate ? 200 : 201).json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Paper order failed';
      if (
        msg.startsWith('INVALID_') ||
        msg.startsWith('OVERSIZED_') ||
        msg.startsWith('SHORT_NOT_ALLOWED') ||
        msg.startsWith('RISK_LIMIT_BLOCKED') ||
        msg.startsWith('MAX_EXPOSURE_EXCEEDED') ||
        msg.startsWith('INSUFFICIENT_CAPITAL') ||
        msg.startsWith('LIMIT_NOT_MET')
      ) {
        const [code, ...rest] = msg.split(':');
        res.status(422).json({ error: { code, message: rest.join(':').trim() } });
        return;
      }
      next(err);
    }
  });

  v1.get('/paper/trades', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const state = await repo.getPaperState(req.user!.userId);
      res.json({ trades: state.trades });
    } catch (err) {
      next(err);
    }
  });

  // =========================================================================
  // BROKERS (Read-Only Market Data Only - Zero Secrets Exposed)
  // =========================================================================
  v1.get('/brokers', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      res.json({
        brokers: await repo.listBrokers(req.user!.userId),
        registry: PLATFORM_INTEGRATION_REGISTRY,
      });
    } catch (err) {
      next(err);
    }
  });

  v1.post('/brokers/connect', requireAuth, requireCsrf, requireRole('ADMIN'), async (req: AuthenticatedRequest, res, next) => {
    try {
      const parsed = BrokerConnectSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: { code: 'VALIDATION_ERROR', details: parsed.error.flatten() } });
        return;
      }

      const data = parsed.data;
      if (data.provider !== 'ANGEL_ONE') {
        res.status(501).json({
          error: {
            code: 'PROVIDER_NOT_VERIFIED',
            message: `${data.provider} adapter is Phase 2/3 and requires official API verification before connecting.`,
          },
        });
        return;
      }

      const adapter = new AngelOneSmartApiAdapter();
      let tokens;
      try {
        tokens = await adapter.authenticate({
          apiKey: data.apiKey,
          clientCode: data.clientCode,
          mpin: data.mpin,
          totpSecret: data.totpSecret,
        });
      } catch {
        // Never expose raw broker errors or credential values.
        const safeMsg = 'Angel One authentication failed.';
        runtime.emitEvent?.('broker:error', { provider: data.provider, message: safeMsg });
        res.status(502).json({ error: { code: 'BROKER_AUTH_FAILED', message: safeMsg } });
        return;
      }

      const encryptedCreds = encryptSecret(
        JSON.stringify({
          apiKey: data.apiKey,
          clientCode: data.clientCode,
          mpin: data.mpin,
          totpSecret: data.totpSecret,
        }),
        env.CREDENTIAL_ENCRYPTION_KEY,
      );
      const encryptedTokens = encryptSecret(JSON.stringify(tokens), env.CREDENTIAL_ENCRYPTION_KEY);

      const safe = await repo.saveBrokerConnection({
        userId: req.user!.userId,
        provider: 'ANGEL_ONE',
        label: data.label,
        clientCode: data.clientCode,
        encryptedCredentials: encryptedCreds,
        encryptedTokens,
        expiresAt: new Date(tokens.expiresAt),
      });

      runtime.liveAdapter = adapter;
      await runtime.livePipeline?.startWithAdapter(adapter, safe.id, req.user!.userId, 'M5');
      await repo.recordAudit(req.user!.userId, 'BROKER_CONNECTED', 'brokers', { provider: data.provider });
      runtime.emitEvent?.('broker:connected', { provider: data.provider, label: data.label });
      res.json({ broker: safe });
    } catch (err) {
      next(err);
    }
  });

  v1.post('/brokers/disconnect', requireAuth, requireCsrf, requireRole('ADMIN'), async (req: AuthenticatedRequest, res, next) => {
    try {
      runtime.livePipeline?.stop();
      if (runtime.liveAdapter) {
        await runtime.liveAdapter.disconnect();
        runtime.liveAdapter = null;
      }
      await repo.disconnectBrokers(req.user!.userId);
      await repo.recordAudit(req.user!.userId, 'BROKER_DISCONNECTED', 'brokers');
      runtime.emitEvent?.('broker:disconnected', { at: new Date().toISOString() });
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  v1.get('/brokers/status', requireAuth, (_req, res) => {
    res.json({
      mode: runtime.mode,
      angelOneHealth: runtime.liveAdapter?.getHealth() ?? {
        connected: false,
        wsConnected: false,
        lastHeartbeatAt: null,
        lastError: null,
        subscribedTokensCount: 0,
      },
      registry: PLATFORM_INTEGRATION_REGISTRY,
    });
  });

  // =========================================================================
  // OPTIONS ANALYTICS
  // =========================================================================
  v1.get('/options/chain', requireAuth, (req, res) => {
    if (runtime.mode === 'LIVE' && !runtime.liveAdapter?.getHealth().connected) {
      res.status(503).json({
        error: {
          code: 'LIVE_BROKER_DISCONNECTED',
          message: 'Option chain in LIVE mode requires an authenticated broker connection.',
        },
      });
      return;
    }

    const underlying = String(req.query.underlying ?? 'NIFTY').toUpperCase();
    const spot = underlying.includes('BANK') ? 51850 : 24320;
    const step = underlying.includes('BANK') ? 100 : 50;
    const lotSize = underlying.includes('BANK') ? 30 : 75;
    const atm = Math.round(spot / step) * step;

    const strikes = [];
    let totalCallOi = 0;
    let totalPutOi = 0;

    for (let offset = -5; offset <= 5; offset++) {
      const strike = atm + offset * step;
      const dist = Math.abs(strike - spot);
      const ceLtp = Number(Math.max(12, Math.max(0, spot - strike) + 145 * Math.exp(-dist / (step * 4))).toFixed(2));
      const peLtp = Number(Math.max(12, Math.max(0, strike - spot) + 140 * Math.exp(-dist / (step * 4))).toFixed(2));
      const ceOi = Math.round(180_000 + (offset >= 0 ? 140_000 : 40_000) * Math.exp(-dist / (step * 5)));
      const peOi = Math.round(190_000 + (offset <= 0 ? 150_000 : 35_000) * Math.exp(-dist / (step * 5)));
      totalCallOi += ceOi;
      totalPutOi += peOi;

      const ceGreeks = estimateBlackScholesGreeks({ spot, strike, timeYears: 4 / 365, volatility: 0.145, optionType: 'CE' });
      const peGreeks = estimateBlackScholesGreeks({ spot, strike, timeYears: 4 / 365, volatility: 0.15, optionType: 'PE' });

      strikes.push({
        strikePrice: strike,
        lotSize,
        ce: {
          tradingSymbol: `${underlying}26DEC${strike}CE`,
          ltp: ceLtp,
          bid: Number((ceLtp * 0.995).toFixed(2)),
          ask: Number((ceLtp * 1.005).toFixed(2)),
          oi: ceOi,
          changeInOi: Math.round(ceOi * 0.08),
          volume: Math.round(ceOi * 1.6),
          greeksSource: 'ESTIMATED_BS',
          ...ceGreeks,
        },
        pe: {
          tradingSymbol: `${underlying}26DEC${strike}PE`,
          ltp: peLtp,
          bid: Number((peLtp * 0.995).toFixed(2)),
          ask: Number((peLtp * 1.005).toFixed(2)),
          oi: peOi,
          changeInOi: Math.round(peOi * 0.11),
          volume: Math.round(peOi * 1.5),
          greeksSource: 'ESTIMATED_BS',
          ...peGreeks,
        },
      });
    }

    const pcr = analyzeOiAndPcr({ totalCallOi, totalPutOi });
    res.json({
      underlying,
      expiryDate: '2026-12-03',
      spotPrice: spot,
      dataSource: 'DEMO',
      greeksSource: 'ESTIMATED_BS',
      pcr,
      strikes,
    });
  });

  v1.get('/options/analytics', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const underlying = String(req.query.underlying ?? 'NIFTY').toUpperCase();
      const bias = String(req.query.bias ?? 'BULLISH').toUpperCase() as 'BULLISH' | 'BEARISH' | 'NEUTRAL';
      const spot = underlying.includes('BANK') ? 51850 : 24320;
      const lotSize = underlying.includes('BANK') ? 30 : 75;
      const strike = Math.round(spot / 50) * 50;
      const paper = await repo.getPaperState(req.user!.userId);

      const ceEval = evaluateOptionSetup({
        underlyingBias: bias,
        availableCapital: paper.account.cashBalance,
        contract: {
          tradingSymbol: `${underlying}26DEC${strike}CE`,
          strikePrice: strike,
          optionType: 'CE',
          expiryDate: '2026-12-03',
          daysToExpiry: 4,
          spotPrice: spot,
          ltp: 155,
          bid: 154.2,
          ask: 155.5,
          volume: 120_000,
          openInterest: 240_000,
          changeInOi: 18_500,
          lotSize,
          impliedVolatility: 0.145,
        },
      });

      const peEval = evaluateOptionSetup({
        underlyingBias: bias,
        availableCapital: paper.account.cashBalance,
        contract: {
          tradingSymbol: `${underlying}26DEC${strike}PE`,
          strikePrice: strike,
          optionType: 'PE',
          expiryDate: '2026-12-03',
          daysToExpiry: 4,
          spotPrice: spot,
          ltp: 148,
          bid: 147.2,
          ask: 148.6,
          volume: 110_000,
          openInterest: 265_000,
          changeInOi: 22_100,
          lotSize,
          impliedVolatility: 0.15,
        },
      });

      res.json({
        underlying,
        spotPrice: spot,
        nakedSellingEnabled: false,
        evaluations: [ceEval, peEval],
        disclaimer: RISK_DISCLAIMER,
      });
    } catch (err) {
      next(err);
    }
  });

  // =========================================================================
  // NOTIFICATIONS
  // =========================================================================
  v1.get('/notifications', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const [notifications, settings] = await Promise.all([
        repo.listNotifications(req.user!.userId),
        repo.getNotificationSettings(req.user!.userId),
      ]);
      res.json({
        notifications,
        settings,
        channelAvailability: notifier.getChannelAvailability(),
      });
    } catch (err) {
      next(err);
    }
  });

  v1.post('/notifications/test', requireAuth, requireCsrf, async (req: AuthenticatedRequest, res, next) => {
    try {
      const channel = (req.body?.channel ?? 'IN_APP') as 'IN_APP' | 'EMAIL' | 'TELEGRAM' | 'FCM';
      const settings = await repo.getNotificationSettings(req.user!.userId);
      const recipient =
        channel === 'EMAIL'
          ? settings.emailAddress ?? undefined
          : channel === 'TELEGRAM'
            ? settings.telegramChatId ?? undefined
            : channel === 'FCM'
              ? settings.fcmToken ?? undefined
              : undefined;

      const dedupeKey = `test:${channel}:${Date.now()}`;
      const result = await notifier.sendWithRetry(
        {
          dedupeKey,
          channel,
          title: 'TradePulse X – Test Notification',
          body: `Test delivery verification at ${new Date().toISOString()} (${runtime.mode} mode).`,
          recipient,
        },
        `TEST_${Date.now()}`,
        0,
        1,
        true,
      );

      const rec = await repo.recordNotification({
        userId: req.user!.userId,
        channel,
        status: result.status,
        dedupeKey,
        title: 'TradePulse X – Test Notification',
        body: `Test notification via ${channel}.`,
        attempts: result.attempts,
        lastError: result.error,
      });

      if (result.status !== 'SENT') {
        res.status(422).json({
          error: {
            code: 'NOTIFICATION_DELIVERY_FAILED',
            message: result.error ?? `Failed to deliver test notification on ${channel}.`,
          },
          result,
          notification: rec,
        });
        return;
      }

      runtime.emitEvent?.('notification:new', rec);
      res.json({ result, notification: rec });
    } catch (err) {
      next(err);
    }
  });

  v1.patch('/notifications/settings', requireAuth, requireCsrf, async (req: AuthenticatedRequest, res, next) => {
    try {
      const parsed = NotificationSettingsUpdateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: { code: 'VALIDATION_ERROR', details: parsed.error.flatten() } });
        return;
      }
      const settings = await repo.updateNotificationSettings(req.user!.userId, parsed.data);
      await repo.recordAudit(req.user!.userId, 'NOTIFICATION_SETTINGS_UPDATED', 'notifications');
      res.json({ settings });
    } catch (err) {
      next(err);
    }
  });

  // =========================================================================
  // TRADINGVIEW WEBHOOK INGESTION (Timing-Safe + Persistent Idempotency)
  // =========================================================================
  v1.post('/webhooks/tradingview', async (req: Request & { rawBody?: string }, res, next) => {
    try {
      const sigHeader = req.header('X-TradePulse-Signature');
      const bodySecret = typeof req.body?.secret === 'string' ? req.body.secret : undefined;
      const expectedSecret = env.TRADINGVIEW_WEBHOOK_SECRET;

      const hmacOk = sigHeader && req.rawBody ? verifyHmacSignature(req.rawBody, sigHeader, expectedSecret) : false;
      const sharedOk = bodySecret ? verifyTimingSafeSecret(bodySecret, expectedSecret) : false;

      if (!hmacOk && !sharedOk) {
        res.status(401).json({ error: { code: 'INVALID_WEBHOOK_SECRET', message: 'Webhook verification failed.' } });
        return;
      }

      if (runtime.mode === 'LIVE') {
        res.status(503).json({ error: { code: 'LIVE_PREVIEW_ONLY', message: 'Live signal dispatch is held pending integrity verification.' } });
        return;
      }
      const parsed = TradingViewWebhookSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: { code: 'VALIDATION_ERROR', details: parsed.error.flatten() } });
        return;
      }

      const p = parsed.data;
      const nowMs = Date.now();
      const candleTs = (p.candleCloseTimestamp ?? p.candleTimestamp ?? p.candleOpenTimestamp)!;
      const alertTs = p.alertGeneratedAt ?? candleTs;
      const alertAgeMs = nowMs - alertTs;
      if (alertAgeMs > 15 * 60_000 || alertAgeMs < -120_000) {
        res.status(409).json({
          error: { code: 'STALE_WEBHOOK', message: 'Webhook alertGeneratedAt timestamp outside replay window.' },
        });
        return;
      }

      const idempotencyKey = `${p.symbol}:${p.strategyVersion}:${p.timeframe}:${candleTs}:${p.signalType}`;
      if (await repo.hasWebhookBeenProcessed(idempotencyKey)) {
        res.status(200).json({ status: 'DUPLICATE_IGNORED', idempotencyKey });
        return;
      }

      // Scrub shared secret before any DB persistence across both success and error branches
      const redactedPayload = { ...req.body, ...(req.body?.secret ? { secret: '[REDACTED]' } : {}) } as Record<
        string,
        unknown
      >;

      const inst = await repo.findInstrument(p.symbol);
      if (!inst) {
        await repo.recordWebhookEvent({
          source: 'TRADINGVIEW',
          idempotencyKey,
          eventTimestamp: new Date(candleTs),
          signatureValid: true,
          payload: redactedPayload,
          processed: false,
          error: `Unknown instrument ${p.symbol}`,
        });
        res.status(404).json({ error: { code: 'UNKNOWN_INSTRUMENT', message: `Instrument ${p.symbol} not registered.` } });
        return;
      }

      const strategies = await repo.listStrategies();
      const strat = strategies[0];
      const admin = (await repo.findUserByEmail(env.ADMIN_EMAIL))!;
      const selectedScore = p.signalType.includes('SHORT') ? p.bearishScore : p.bullishScore;

      let created;
      try {
        created = await persistEvaluatedSignal(
          runtime,
          admin.id,
          inst,
          strat.versionId,
          strat.slug,
          {
            signalType: p.signalType,
            displayLabel: p.displayLabel,
            candleTimestamp: candleTs,
            detectedAt: alertTs,
            bullishScore: p.bullishScore,
            bearishScore: p.bearishScore,
            selectedScore,
            scoreClassification:
              selectedScore >= 90
                ? 'VERY_STRONG'
                : selectedScore >= 80
                  ? 'STRONG'
                  : selectedScore >= 60
                    ? 'MODERATE'
                    : selectedScore >= 40
                      ? 'NEUTRAL'
                      : 'WEAK',
            marketCondition: 'BULLISH_TREND',
            entryPrice: p.entryPrice,
            stopLoss: p.stopLoss ?? null,
            target1: p.target1 ?? null,
            target2: p.target2 ?? null,
            target3: p.target3 ?? null,
            riskRewardRatio:
              p.stopLoss && p.target2 && Math.abs(p.entryPrice - p.stopLoss) > 0
                ? Number((Math.abs(p.target2 - p.entryPrice) / Math.abs(p.entryPrice - p.stopLoss)).toFixed(2))
                : null,
            confirmations: [],
            explanation: `Ingested via TradingView webhook (${p.marketCondition}).`,
            strategyVersion: p.strategyVersion,
            timeframe: (TimeframeSchema.safeParse(p.timeframe).success ? p.timeframe : 'M5') as Timeframe,
            higherTimeframe: 'M15',
            dataSource: 'LIVE',
            disclaimer: RISK_DISCLAIMER,
            lifecycleEvents: [],
          },
        );
      } catch (persistErr) {
        await repo.recordWebhookEvent({
          source: 'TRADINGVIEW',
          idempotencyKey,
          eventTimestamp: new Date(candleTs),
          signatureValid: true,
          payload: redactedPayload,
          processed: false,
          error: (persistErr as Error).message,
        });
        throw persistErr;
      }

      await repo.recordWebhookEvent({
        source: 'TRADINGVIEW',
        idempotencyKey,
        eventTimestamp: new Date(candleTs),
        signatureValid: true,
        payload: redactedPayload,
        processed: true,
      });

      res.status(201).json({ status: 'PROCESSED', idempotencyKey, signal: created });
    } catch (err) {
      next(err);
    }
  });

  app.use('/api/v1', v1);

  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    logger.error({ err: err.message }, 'Unhandled API error');
    const isLiveBlocked = err.message.startsWith('LIVE_MODE_NO_BROKER');
    res.status(isLiveBlocked ? 503 : 500).json({
      error: {
        code: isLiveBlocked ? 'LIVE_BROKER_REQUIRED' : 'INTERNAL_ERROR',
        message: isLiveBlocked ? err.message : 'An unexpected server error occurred.',
      },
    });
  });

  return { app, repo, runtime, init, shutdown };
}
