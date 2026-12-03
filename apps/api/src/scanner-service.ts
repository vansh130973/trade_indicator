import type { AngelOneSmartApiAdapter } from '@tradepulse/broker-adapters';
import { calculateIndicatorSeries } from '@tradepulse/indicators';
import { checkExchangeSession, generateDemoCandles, resampleCandles } from '@tradepulse/market-data';
import { formatSignalNotification, NotificationDispatcher } from '@tradepulse/notifications';
import {
  DEFAULT_HTF_BY_MODE,
  DEFAULT_STRATEGY_SPEC,
  isValidTimeframePair,
  TIMEFRAME_MS,
  type Candle,
  type DataSourceMode,
  type InstrumentSpec,
  type StrategySpec,
  type Timeframe,
} from '@tradepulse/shared';
import { evaluateStrategySeries, type EvaluatedSignalWithEvents } from '@tradepulse/strategy-engine';
import type { PlatformRepository, StoredSignalRecord } from './repositories/types.js';
import { checkCandleDataFreshness, type LiveMarketPipeline } from './services/live-market.js';
import type { QueueManager } from './services/queues.js';

export interface StoredScannerRow {
  id: string;
  symbol: string;
  tradingSymbol: string;
  price: number;
  changePct: number;
  signalType: EvaluatedSignalWithEvents['signalType'];
  displayLabel: EvaluatedSignalWithEvents['displayLabel'];
  score: number;
  scoreClassification: EvaluatedSignalWithEvents['scoreClassification'];
  marketCondition: EvaluatedSignalWithEvents['marketCondition'];
  entryPrice: number;
  stopLoss: number | null;
  target1: number | null;
  target2: number | null;
  target3: number | null;
  riskRewardRatio: number | null;
  timeframe: string;
  detectedAt: number;
  isDataFresh: boolean;
  dataAgeMs: number;
  dataSource: DataSourceMode;
  strategyVersion: string;
  explanation: string;
}

export interface MarketRuntimeContext {
  mode: 'DEMO' | 'LIVE';
  liveAdapter: AngelOneSmartApiAdapter | null;
  livePipeline: LiveMarketPipeline | null;
  repo: PlatformRepository;
  notifier: NotificationDispatcher;
  queues: QueueManager | null;
  scannerResults: StoredScannerRow[];
  emitEvent?: (event: string, payload: unknown) => void;
}

export async function getInstrumentCandles(
  ctx: MarketRuntimeContext,
  instrument: InstrumentSpec,
  timeframe: Timeframe,
  options?: { count?: number; fromUtcMs?: number; toUtcMs?: number; warmupBars?: number },
): Promise<{ candles: Candle[]; dataSource: DataSourceMode; isDataFresh: boolean; dataAgeMs: number }> {
  const interval = TIMEFRAME_MS[timeframe];
  const hasExplicitRange = options?.fromUtcMs !== undefined && options?.count === undefined;
  const count = options?.count ?? 200;
  const warmupBars = options?.warmupBars ?? (hasExplicitRange ? 120 : 60);
  const toUtcMs = options?.toUtcMs ?? Date.now();
  const evalFromMs = options?.fromUtcMs ?? toUtcMs - count * interval;
  const fetchFromMs = evalFromMs - warmupBars * interval;

  if (ctx.mode === 'LIVE') {
    if (!ctx.liveAdapter || !ctx.liveAdapter.getHealth().connected) {
      throw new Error('LIVE_MODE_NO_BROKER: Live market data requires an authenticated broker session.');
    }
    if (!instrument.instrumentToken) {
      throw new Error(`Missing instrumentToken for ${instrument.tradingSymbol}`);
    }

    let candles = await ctx.liveAdapter.getHistoricalCandles({
      exchange: instrument.exchangeCode,
      symbolToken: instrument.instrumentToken,
      tradingSymbol: instrument.tradingSymbol,
      timeframe,
      fromUtcMs: fetchFromMs,
      toUtcMs,
    });
    candles = candles.filter((c) => c.timestamp >= fetchFromMs && c.timestamp <= toUtcMs);
    if (candles.length > 0) {
      await ctx.repo.upsertCandles(instrument.id, timeframe, candles);
    }

    const lastBar = candles[candles.length - 1];
    const dataAgeMs = lastBar ? Math.max(0, Date.now() - (lastBar.timestamp + interval)) : Number.MAX_SAFE_INTEGER;
    const streamFresh = ctx.livePipeline?.getAggregator().isDataFresh(instrument.tradingSymbol, interval * 2) ?? false;
    const isDataFresh = streamFresh || checkCandleDataFreshness(candles, timeframe);

    // Do NOT silently truncate when a full historical range was requested
    return {
      candles: hasExplicitRange ? candles : candles.slice(-count),
      dataSource: 'LIVE',
      isDataFresh,
      dataAgeMs,
    };
  }

  // DEMO mode explicitly labeled and anchored to requested [fetchFromMs, toUtcMs]
  const rawSpanBars = Math.ceil((toUtcMs - evalFromMs) / interval) + warmupBars + 5;
  const barsForSpan = hasExplicitRange
    ? Math.max(60, Math.min(50_000, rawSpanBars))
    : Math.max(count, Math.min(50_000, rawSpanBars));
  const trendBias =
    instrument.symbol.includes('BANK') || instrument.symbol.includes('INFY')
      ? 'BEARISH'
      : instrument.symbol.includes('SENSEX')
        ? 'SIDEWAYS'
        : 'BULLISH';

  const generated = generateDemoCandles({
    symbol: instrument.tradingSymbol,
    timeframe,
    count: barsForSpan,
    endTimeMs: toUtcMs,
    exchangeCode: instrument.exchangeCode,
    holidays: await ctx.repo.getExchangeHolidays(instrument.exchangeCode),
    trendBias,
  });

  const filtered = options?.fromUtcMs !== undefined
    ? generated.filter((c) => c.timestamp >= fetchFromMs && c.timestamp <= toUtcMs)
    : generated.slice(-count);

  return { candles: filtered, dataSource: 'DEMO', isDataFresh: true, dataAgeMs: 0 };
}

export async function runMarketScan(
  ctx: MarketRuntimeContext,
  userId: string,
  options?: { timeframe?: Timeframe; strategySpec?: StrategySpec; symbols?: string[] },
): Promise<StoredScannerRow[]> {
  const strategies = await ctx.repo.listStrategies();
  const activeStrat = strategies[0];
  const baseSpec = options?.strategySpec ?? activeStrat?.spec ?? DEFAULT_STRATEGY_SPEC;
  const timeframe = options?.timeframe ?? baseSpec.chartTimeframe;
  const higherTimeframe =
    timeframe === 'M1'
      ? DEFAULT_HTF_BY_MODE.SCALPING.higher
      : timeframe === 'M5'
        ? DEFAULT_HTF_BY_MODE.INTRADAY.higher
        : timeframe === 'M15'
          ? 'H1'
          : timeframe === 'H1'
            ? DEFAULT_HTF_BY_MODE.SWING.higher
            : timeframe === 'D1'
              ? DEFAULT_HTF_BY_MODE.POSITIONAL.higher
              : baseSpec.higherTimeframe;

  if (!isValidTimeframePair(timeframe, higherTimeframe)) {
    throw new Error(`Invalid timeframe pair: ${timeframe} + ${higherTimeframe}`);
  }

  const spec: StrategySpec = { ...baseSpec, chartTimeframe: timeframe, higherTimeframe };
  const allInstruments = await ctx.repo.listInstruments();
  const targetInstruments = options?.symbols?.length
    ? allInstruments.filter(
        (i) => options.symbols!.includes(i.symbol) || options.symbols!.includes(i.tradingSymbol),
      )
    : allInstruments;

  const rows: StoredScannerRow[] = [];

  for (const inst of targetInstruments) {
    try {
      const { candles, dataSource, isDataFresh, dataAgeMs } = await getInstrumentCandles(ctx, inst, timeframe, {
        count: 200,
      });
      if (candles.length < 2) continue;

      const holidays = await ctx.repo.getExchangeHolidays(inst.exchangeCode);
      const htfCandles = resampleCandles(
        candles,
        higherTimeframe,
        ctx.mode === 'DEMO' ? candles[candles.length - 1].timestamp + TIMEFRAME_MS[timeframe] : Date.now(),
        {
          exchangeCode: inst.exchangeCode,
          timezone: inst.timezone,
          sourceIntervalMs: TIMEFRAME_MS[timeframe],
          holidays,
        },
      );
      const session = checkExchangeSession(Date.now(), inst.exchangeCode, holidays);

      const evaluated = evaluateStrategySeries({
        instrument: inst,
        candles,
        htfCandles,
        calendar: { exchangeCode: inst.exchangeCode, timezone: inst.timezone, holidays },
        spec,
        isMarketOpen: ctx.mode === 'DEMO' ? true : session.isOpen,
        isDataFresh,
        dataSource,
      });

      const latest = evaluated[evaluated.length - 1];
      const prevBar = candles[candles.length - 2];
      const lastBar = candles[candles.length - 1];
      const changePct = Number((((lastBar.close - prevBar.close) / prevBar.close) * 100).toFixed(2));

      const row: StoredScannerRow = {
        id: `scan_${inst.tradingSymbol}_${timeframe}`,
        symbol: inst.symbol,
        tradingSymbol: inst.tradingSymbol,
        price: lastBar.close,
        changePct,
        signalType: latest.signalType,
        displayLabel: latest.displayLabel,
        score: latest.selectedScore,
        scoreClassification: latest.scoreClassification,
        marketCondition: latest.marketCondition,
        entryPrice: latest.entryPrice,
        stopLoss: latest.stopLoss,
        target1: latest.target1,
        target2: latest.target2,
        target3: latest.target3,
        riskRewardRatio: latest.riskRewardRatio,
        timeframe,
        detectedAt: latest.detectedAt,
        isDataFresh,
        dataAgeMs,
        dataSource,
        strategyVersion: spec.version,
        explanation: latest.explanation,
      };
      rows.push(row);

      if (
        isDataFresh &&
        (latest.signalType === 'LONG_ENTRY' ||
          latest.signalType === 'SHORT_ENTRY' ||
          latest.signalType === 'LONG_EXIT' ||
          latest.signalType === 'SHORT_EXIT') &&
        activeStrat
      ) {
        await persistEvaluatedSignal(ctx, userId, inst, activeStrat.versionId, activeStrat.slug, latest);
      }

      if (ctx.queues) {
        await ctx.queues.enqueueScanJob({
          mode: ctx.mode,
          symbol: inst.tradingSymbol,
          timeframe,
        });
      }
    } catch (err) {
      if (ctx.mode === 'LIVE') throw err;
    }
  }

  ctx.scannerResults = rows.sort((a, b) => b.score - a.score);
  ctx.emitEvent?.('scanner:update', { results: ctx.scannerResults, updatedAt: Date.now() });
  return ctx.scannerResults;
}

export async function persistEvaluatedSignal(
  ctx: MarketRuntimeContext,
  userId: string,
  inst: InstrumentSpec,
  strategyVersionId: string,
  strategySlug: string,
  signal: EvaluatedSignalWithEvents,
): Promise<StoredSignalRecord | null> {
  const saved = await ctx.repo.persistSignal(inst, strategyVersionId, signal);
  if (!saved) return null;

  const eventName =
    signal.signalType === 'LONG_EXIT' || signal.signalType === 'SHORT_EXIT' ? 'signal:exit' : 'signal:new';
  ctx.emitEvent?.(eventName, saved);

  const settings = await ctx.repo.getNotificationSettings(userId);
  if (signal.selectedScore < settings.minScore) {
    return saved;
  }

  const formatted = formatSignalNotification({ symbol: inst.symbol, signal });
  const channels: Array<{ channel: 'IN_APP' | 'EMAIL' | 'TELEGRAM' | 'FCM'; recipient?: string; enabled: boolean }> = [
    { channel: 'IN_APP', enabled: settings.inAppEnabled },
    { channel: 'EMAIL', enabled: settings.emailEnabled, recipient: settings.emailAddress ?? undefined },
    { channel: 'TELEGRAM', enabled: settings.telegramEnabled, recipient: settings.telegramChatId ?? undefined },
    { channel: 'FCM', enabled: settings.fcmEnabled, recipient: settings.fcmToken ?? undefined },
  ];

  for (const ch of channels) {
    if (!ch.enabled) continue;
    const dedupeKey = `${formatted.dedupeKey}:${ch.channel}`;
    const gate = await ctx.repo.checkPersistentNotificationGate({
      userId,
      dedupeKey,
      symbolKey: inst.tradingSymbol,
      strategySlug,
      cooldownMinutes: settings.cooldownMinutes,
    });
    if (!gate.allowed) continue;

    if (ctx.queues && ch.channel !== 'IN_APP') {
      await ctx.queues.enqueueNotificationJob({
        userId,
        signalId: saved.id,
        channel: ch.channel,
        dedupeKey,
        symbolKey: inst.tradingSymbol,
        strategySlug,
        cooldownMinutes: settings.cooldownMinutes,
        title: formatted.title,
        body: formatted.body,
        recipient: ch.recipient,
      });
      await ctx.repo.recordNotification({
        userId,
        signalId: saved.id,
        channel: ch.channel,
        status: 'PENDING',
        dedupeKey,
        symbolKey: inst.tradingSymbol,
        strategySlug,
        title: formatted.title,
        body: formatted.body,
        attempts: 0,
      });
      continue;
    }

    const delivery = await ctx.notifier.sendWithRetry(
      {
        dedupeKey,
        channel: ch.channel,
        title: formatted.title,
        body: formatted.body,
        recipient: ch.recipient,
      },
      `${inst.tradingSymbol}:${strategySlug}`,
      settings.cooldownMinutes,
      3,
      true,
    );

    const rec = await ctx.repo.recordNotification({
      userId,
      signalId: saved.id,
      channel: ch.channel,
      status: delivery.status,
      dedupeKey,
      symbolKey: inst.tradingSymbol,
      strategySlug,
      title: formatted.title,
      body: formatted.body,
      attempts: delivery.attempts,
      lastError: delivery.error,
    });

    if (delivery.status === 'SENT') {
      ctx.emitEvent?.('notification:new', rec);
    }
  }

  return saved;
}

export function buildIndicatorOverlaySeries(candles: Candle[], timezone = 'Asia/Kolkata') {
  return calculateIndicatorSeries(candles, { timezone });
}
