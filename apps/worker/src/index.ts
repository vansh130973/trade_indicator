import { PrismaClient, type Prisma } from '@prisma/client';
import { Queue, Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import { generateDemoCandles, resampleCandles } from '@tradepulse/market-data';
import { NotificationDispatcher } from '@tradepulse/notifications';
import {
  createLogger,
  DEFAULT_STRATEGY_SPEC,
  loadEnvConfig,
  TIMEFRAME_MS,
  type Candle,
  type Timeframe,
} from '@tradepulse/shared';
import { evaluateStrategySeries } from '@tradepulse/strategy-engine';

const env = loadEnvConfig();
const logger = createLogger('worker');

const connection = new Redis(env.REDIS_URL, {
  maxRetriesPerRequest: null,
  enableReadyCheck: true,
});

const prisma = new PrismaClient({ datasources: { db: { url: env.DATABASE_URL } } });

export const SCANNER_QUEUE_NAME = 'tradepulse-scanner';
export const NOTIFICATION_QUEUE_NAME = 'tradepulse-notifications';
export const BACKTEST_QUEUE_NAME = 'tradepulse-backtests';

export interface BacktestJobData {
  backtestId: string;
  userId: string;
  instrumentId: string;
  symbol: string;
  endpoint: '/backtests/run' | '/backtests/walk-forward';
  useWalkForward: boolean;
  backtestDataSource: string;
  name: string;
  payload: Record<string, unknown>;
}

export interface ScanJobData {
  mode: 'DEMO' | 'LIVE';
  symbol: string;
  timeframe: Timeframe;
}

export interface NotificationJobData {
  userId: string;
  signalId?: string;
  channel: 'IN_APP' | 'EMAIL' | 'TELEGRAM' | 'FCM';
  dedupeKey: string;
  symbolKey: string;
  strategySlug: string;
  cooldownMinutes: number;
  title: string;
  body: string;
  recipient?: string;
}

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

export function startWorkers() {
  const scannerQueue = new Queue<ScanJobData>(SCANNER_QUEUE_NAME, { connection });

  const scannerWorker = new Worker<ScanJobData>(
    SCANNER_QUEUE_NAME,
    async (job: Job<ScanJobData>) => {
      const mode = job.data.mode ?? env.MARKET_DATA_MODE;
      if (mode === 'LIVE') {
        // Query persisted live candles from MySQL rather than generating demo candles
        const inst = await prisma.instrument.findFirst({
          where: {
            OR: [{ tradingSymbol: job.data.symbol }, { symbol: job.data.symbol }],
          },
          include: { exchange: true },
        });
        if (!inst) {
          throw new Error(`Unknown live instrument: ${job.data.symbol}`);
        }
        const rows = await prisma.candle.findMany({
          where: { instrumentId: inst.id, timeframe: job.data.timeframe, dataSource: 'LIVE', isConfirmed: true },
          orderBy: { timestamp: 'desc' },
          take: 200,
        });
        if (rows.length < 60) {
          return { skipped: 'INSUFFICIENT_LIVE_CANDLES', count: rows.length };
        }
        const candles: Candle[] = rows.reverse().map((r) => ({
          timestamp: r.timestamp.getTime(),
          open: Number(r.open),
          high: Number(r.high),
          low: Number(r.low),
          close: Number(r.close),
          volume: Number(r.volume),
          isConfirmed: r.isConfirmed,
          dataSource: 'LIVE',
        }));
        const interval = TIMEFRAME_MS[job.data.timeframe];
        const ageMs = Date.now() - (candles[candles.length - 1].timestamp + interval);
        const isFresh = ageMs <= interval * 3;
        const htf = resampleCandles(candles, DEFAULT_STRATEGY_SPEC.higherTimeframe, Date.now(), {
          exchangeCode: inst.exchange.code,
          timezone: inst.exchange.timezone,
          sourceIntervalMs: interval,
        });
        const signals = evaluateStrategySeries({
          instrument: {
            symbol: inst.symbol,
            tickSize: Number(inst.tickSize),
            shortable: inst.shortable,
            hasVolume: inst.hasVolume,
            hasVwap: inst.hasVwap,
            timezone: inst.exchange.timezone,
          },
          candles,
          htfCandles: htf,
          spec: { ...DEFAULT_STRATEGY_SPEC, chartTimeframe: job.data.timeframe },
          isDataFresh: isFresh,
          dataSource: 'LIVE',
        });
        const latest = signals[signals.length - 1];
        await connection.set(
          `tradepulse:scan:LIVE:${job.data.symbol}:${job.data.timeframe}`,
          JSON.stringify(latest),
          'EX',
          300,
        );
        return { mode: 'LIVE', symbol: job.data.symbol, signalType: latest.signalType, score: latest.selectedScore };
      }

      const candles = generateDemoCandles({
        symbol: job.data.symbol,
        timeframe: job.data.timeframe,
        count: 180,
        trendBias: 'BULLISH',
      });
      const htf = resampleCandles(
        candles,
        DEFAULT_STRATEGY_SPEC.higherTimeframe,
        candles[candles.length - 1].timestamp + TIMEFRAME_MS[job.data.timeframe],
      );
      const signals = evaluateStrategySeries({
        instrument: {
          symbol: job.data.symbol,
          tickSize: 0.05,
          shortable: true,
          hasVolume: true,
          hasVwap: true,
          timezone: 'Asia/Kolkata',
        },
        candles,
        htfCandles: htf,
        spec: { ...DEFAULT_STRATEGY_SPEC, chartTimeframe: job.data.timeframe },
        dataSource: 'DEMO',
      });
      const latest = signals[signals.length - 1];
      await connection.set(
        `tradepulse:scan:DEMO:${job.data.symbol}:${job.data.timeframe}`,
        JSON.stringify(latest),
        'EX',
        300,
      );
      return { mode: 'DEMO', symbol: job.data.symbol, signalType: latest.signalType, score: latest.selectedScore };
    },
    { connection, concurrency: 4 },
  );

  const notificationWorker = new Worker<NotificationJobData>(
    NOTIFICATION_QUEUE_NAME,
    async (job: Job<NotificationJobData>) => {
      const data = job.data;
      const result = await notifier.sendWithRetry(
        {
          dedupeKey: data.dedupeKey,
          channel: data.channel,
          title: data.title,
          body: data.body,
          recipient: data.recipient,
        },
        `${data.symbolKey}:${data.strategySlug}`,
        data.cooldownMinutes ?? 15,
        3,
        true, // DB handles persistent gate; retries occur inside BullMQ/dispatcher
      );

      await prisma.notification.upsert({
        where: { dedupeKey: data.dedupeKey },
        update: {
          status: result.status,
          attempts: result.attempts,
          lastError: result.error ?? null,
          sentAt: result.status === 'SENT' ? new Date() : null,
        },
        create: {
          userId: data.userId,
          signalId: data.signalId,
          channel: data.channel,
          status: result.status,
          dedupeKey: data.dedupeKey,
          symbolKey: data.symbolKey,
          strategySlug: data.strategySlug,
          title: data.title,
          body: data.body,
          attempts: result.attempts,
          lastError: result.error ?? null,
          sentAt: result.status === 'SENT' ? new Date() : null,
        },
      });

      if (result.status === 'FAILED') {
        throw new Error(result.error ?? 'Notification delivery failed');
      }
      return result;
    },
    { connection, concurrency: 2 },
  );

  const backtestWorker = new Worker<BacktestJobData>(
    BACKTEST_QUEUE_NAME,
    async (job: Job<BacktestJobData>) => {
      const data = job.data;
      try {
        const pyRes = await fetch(`${env.BACKTEST_SERVICE_URL}${data.endpoint}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data.payload),
          signal: AbortSignal.timeout(120_000),
        });
        if (!pyRes.ok) {
          const errBody = await pyRes.json().catch(() => ({}));
          throw new Error((errBody as { detail?: string }).detail ?? `Backtesting service HTTP ${pyRes.status}`);
        }
        const pyData = (await pyRes.json()) as Record<string, unknown>;
        const folds = (pyData.folds as Array<{ out_of_sample_metrics: Record<string, unknown> }>) ?? [];
        const metrics: Record<string, unknown> = data.useWalkForward
          ? { ...(folds[folds.length - 1]?.out_of_sample_metrics ?? {}), walk_forward_folds: folds }
          : ((pyData.metrics as Record<string, unknown>) ?? {});
        const trades = data.useWalkForward ? [] : ((pyData.trades as Array<Record<string, unknown>>) ?? []);
        const coverage = (pyData.coverage as Record<string, unknown>) ?? undefined;

        await prisma.backtest.update({
          where: { id: data.backtestId },
          data: {
            status: 'COMPLETED',
            completedAt: new Date(),
            dataSource: String(pyData.data_source ?? data.backtestDataSource),
            config: { symbol: data.symbol, coverage: coverage ?? null } as Prisma.InputJsonValue,
            trades: {
              create: trades.map((t) => ({
                instrumentId: data.instrumentId,
                side: String(t.side) === 'SHORT' || String(t.side) === 'SELL' ? 'SELL' : 'BUY',
                quantity: Number(t.quantity),
                entryTime: new Date(Number(t.entry_time)),
                exitTime: new Date(Number(t.exit_time)),
                entryPrice: Number(t.entry_price),
                exitPrice: Number(t.exit_price),
                stopLoss: t.stop_loss ? Number(t.stop_loss) : null,
                targetPrice: t.target_price ? Number(t.target_price) : null,
                grossPnl: Number(t.gross_pnl),
                costs: Number(t.costs),
                netPnl: Number(t.net_pnl),
                rMultiple: t.r_multiple !== undefined ? Number(t.r_multiple) : null,
                exitReason: String(t.exit_reason ?? 'UNKNOWN'),
              })),
            },
            metrics: {
              create: {
                totalTrades: Number(metrics.total_trades ?? 0),
                winningTrades: Number(metrics.winning_trades ?? 0),
                losingTrades: Number(metrics.losing_trades ?? 0),
                winRatePct: Number(metrics.win_rate_pct ?? 0),
                grossProfit: Number(metrics.gross_profit ?? 0),
                grossLoss: Number(metrics.gross_loss ?? 0),
                netProfit: Number(metrics.net_profit ?? 0),
                profitFactor:
                  metrics.profit_factor !== null && metrics.profit_factor !== undefined
                    ? Number(metrics.profit_factor)
                    : 0,
                maxDrawdownPct: Number(metrics.max_drawdown_pct ?? 0),
                sharpeRatio: Number(metrics.sharpe_ratio ?? 0),
                sortinoRatio: Number(metrics.sortino_ratio ?? 0),
                expectancy: Number(metrics.expectancy ?? 0),
                avgRiskReward: Number(metrics.avg_risk_reward ?? 0),
                maxConsecutiveWins: Number(metrics.max_consecutive_wins ?? 0),
                maxConsecutiveLoss: Number(metrics.max_consecutive_loss ?? 0),
                totalCosts: Number(metrics.total_costs ?? 0),
                exposurePct: Number(metrics.exposure_pct ?? 0),
                benchmarkReturnPct:
                  metrics.benchmark_return_pct !== null && metrics.benchmark_return_pct !== undefined
                    ? Number(metrics.benchmark_return_pct)
                    : null,
                equityCurve: (metrics.equity_curve ?? []) as Prisma.InputJsonValue,
                monthlyReturns: {
                  monthly_pnl: metrics.monthly_pnl ?? {},
                  monthly_returns_pct: metrics.monthly_returns_pct ?? {},
                  open_positions_at_end: metrics.open_positions_at_end ?? 0,
                  profit_factor_defined: metrics.profit_factor_defined ?? metrics.profit_factor !== null,
                  trade_sharpe_ratio: metrics.trade_sharpe_ratio ?? metrics.sharpe_ratio ?? 0,
                  trade_sortino_ratio: metrics.trade_sortino_ratio ?? metrics.sortino_ratio ?? 0,
                  annualized_sharpe_ratio: metrics.annualized_sharpe_ratio ?? 0,
                  annualized_sortino_ratio: metrics.annualized_sortino_ratio ?? 0,
                  return_period_basis: metrics.return_period_basis ?? null,
                  walk_forward_folds: metrics.walk_forward_folds ?? null,
                } as Prisma.InputJsonValue,
              },
            },
          },
        });
        return { backtestId: data.backtestId, status: 'COMPLETED' };
      } catch (err) {
        await prisma.backtest
          .update({
            where: { id: data.backtestId },
            data: { status: 'FAILED', completedAt: new Date(), config: { symbol: data.symbol, error: (err as Error).message } },
          })
          .catch(() => undefined);
        throw err;
      }
    },
    { connection, concurrency: 2 },
  );

  scannerWorker.on('failed', (job, err) => {
    logger.error({ jobId: job?.id, error: err.message }, 'Scanner job failed');
  });
  notificationWorker.on('failed', (job, err) => {
    logger.error({ jobId: job?.id, error: err.message }, 'Notification job failed');
  });
  backtestWorker.on('failed', (job, err) => {
    logger.error({ jobId: job?.id, error: err.message }, 'Backtest job failed');
  });

  logger.info('BullMQ scanner, notification, and backtest workers started');
  return { scannerQueue, scannerWorker, notificationWorker, backtestWorker };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const workers = startWorkers();
  process.on('SIGTERM', async () => {
    await workers.scannerWorker.close();
    await workers.notificationWorker.close();
    await workers.backtestWorker.close();
    await workers.scannerQueue.close();
    await prisma.$disconnect();
    await connection.quit();
    process.exit(0);
  });
}
