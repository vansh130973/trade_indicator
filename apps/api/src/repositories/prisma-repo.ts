import { Prisma, PrismaClient } from '@prisma/client';
import {
  calculateTransactionCosts,
  checkPortfolioRiskLimits,
  isTickAligned,
  roundToTickStrict,
} from '@tradepulse/risk-engine';
import {
  DEFAULT_STRATEGY_SPEC,
  hashPassword,
  type Candle,
  type DataSourceMode,
  type InstrumentSpec,
  type StrategySpec,
  type Timeframe,
} from '@tradepulse/shared';
import type { EvaluatedSignalWithEvents } from '@tradepulse/strategy-engine';
import type {
  BacktestSnapshot,
  BrokerRecordSafe,
  NotificationRecordSafe,
  NotificationSettingsSnapshot,
  PaperAccountSnapshot,
  PaperPositionSnapshot,
  PaperTradeSnapshot,
  PlatformRepository,
  RiskSettingsSnapshot,
  SessionRecord,
  StoredSignalRecord,
  UserRecord,
} from './types.js';

function getIstDateString(date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function toNum(d: Prisma.Decimal | number | null | undefined): number {
  if (d === null || d === undefined) return 0;
  return typeof d === 'number' ? d : Number(d.toString());
}

export class PrismaPlatformRepository implements PlatformRepository {
  readonly kind = 'mysql' as const;
  readonly prisma: PrismaClient;

  constructor(databaseUrl?: string) {
    this.prisma = new PrismaClient(
      databaseUrl ? { datasources: { db: { url: databaseUrl } } } : undefined,
    );
  }

  async ping(): Promise<boolean> {
    await this.prisma.$queryRaw`SELECT 1`;
    return true;
  }

  async ensureBootstrapAdmin(email: string, password: string): Promise<UserRecord> {
    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing) {
      await this.ensureUserDefaults(existing.id);
      return {
        id: existing.id,
        email: existing.email,
        displayName: existing.displayName,
        role: existing.role,
        passwordHash: existing.passwordHash,
      };
    }

    const created = await this.prisma.user.create({
      data: {
        email,
        passwordHash: hashPassword(password),
        displayName: 'TradePulse Admin',
        role: 'ADMIN',
        isActive: true,
      },
    });
    await this.ensureUserDefaults(created.id);
    return {
      id: created.id,
      email: created.email,
      displayName: created.displayName,
      role: created.role,
      passwordHash: created.passwordHash,
    };
  }

  private async ensureUserDefaults(userId: string): Promise<void> {
    await this.prisma.userSetting.upsert({
      where: { userId },
      update: {},
      create: {
        userId,
        theme: 'dark',
        defaultTradingMode: 'INTRADAY',
        defaultTimeframe: 'M5',
        higherTimeframe: 'M15',
        timezone: 'Asia/Kolkata',
        demoMode: process.env.MARKET_DATA_MODE !== 'LIVE',
        commercialDisabled: true,
      },
    });
    await this.prisma.notificationSetting.upsert({
      where: { userId },
      update: {},
      create: {
        userId,
        inAppEnabled: true,
        minScore: 70,
        cooldownMinutes: 15,
      },
    });
    const risk = await this.prisma.riskSetting.findFirst({ where: { userId, isActive: true } });
    if (!risk) {
      await this.prisma.riskSetting.create({ data: { userId, isActive: true } });
    }
    const paper = await this.prisma.paperTradingAccount.findFirst({ where: { userId, isActive: true } });
    if (!paper) {
      await this.prisma.paperTradingAccount.create({
        data: { userId, isActive: true, dailyResetDate: getIstDateString() },
      });
    }
  }

  async findUserByEmail(email: string): Promise<UserRecord | null> {
    const u = await this.prisma.user.findUnique({ where: { email } });
    if (!u || !u.isActive) return null;
    return {
      id: u.id,
      email: u.email,
      displayName: u.displayName,
      role: u.role,
      passwordHash: u.passwordHash,
    };
  }

  async createSession(params: {
    userId: string;
    jti: string;
    expiresAt: Date;
    ipAddress?: string;
    userAgent?: string;
  }): Promise<SessionRecord> {
    const rec = await this.prisma.userSession.create({
      data: {
        userId: params.userId,
        jti: params.jti,
        expiresAt: params.expiresAt,
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      },
    });
    await this.prisma.user.update({
      where: { id: params.userId },
      data: { lastLoginAt: new Date() },
    });
    return rec;
  }

  async getValidSession(jti: string): Promise<SessionRecord | null> {
    const rec = await this.prisma.userSession.findUnique({ where: { jti } });
    if (!rec || rec.revokedAt !== null || rec.expiresAt.getTime() <= Date.now()) {
      return null;
    }
    return rec;
  }

  async revokeSession(jti: string): Promise<void> {
    await this.prisma.userSession.updateMany({
      where: { jti, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async listInstruments(query?: string, segment?: string): Promise<InstrumentSpec[]> {
    const rows = await this.prisma.instrument.findMany({
      where: {
        isActive: true,
        ...(segment ? { segment: segment as never } : {}),
        ...(query
          ? {
              OR: [
                { symbol: { contains: query } },
                { tradingSymbol: { contains: query } },
                { name: { contains: query } },
              ],
            }
          : {}),
      },
      include: { exchange: true },
      orderBy: { symbol: 'asc' },
    });

    return rows.map((r) => ({
      id: r.id,
      exchangeCode: r.exchange.code,
      symbol: r.symbol,
      tradingSymbol: r.tradingSymbol,
      name: r.name,
      segment: r.segment,
      instrumentToken: r.instrumentToken ?? undefined,
      tickSize: toNum(r.tickSize),
      lotSize: r.lotSize,
      expiryDate: r.expiryDate?.toISOString(),
      strikePrice: r.strikePrice ? toNum(r.strikePrice) : undefined,
      optionType: (r.optionType as 'CE' | 'PE' | null) ?? undefined,
      underlying: r.underlying ?? undefined,
      shortable: r.shortable,
      hasVolume: r.hasVolume,
      hasVwap: r.hasVwap,
      timezone: r.exchange.timezone,
      currency: r.exchange.currency,
    }));
  }

  async findInstrument(symbolOrTradingSymbol: string): Promise<InstrumentSpec | null> {
    const q = symbolOrTradingSymbol.trim().toUpperCase();
    const rows = await this.prisma.instrument.findMany({
      where: {
        isActive: true,
        OR: [{ tradingSymbol: q }, { symbol: q }],
      },
      include: { exchange: true },
      take: 1,
    });
    const r = rows[0];
    if (!r) return null;
    return {
      id: r.id,
      exchangeCode: r.exchange.code,
      symbol: r.symbol,
      tradingSymbol: r.tradingSymbol,
      name: r.name,
      segment: r.segment,
      instrumentToken: r.instrumentToken ?? undefined,
      tickSize: toNum(r.tickSize),
      lotSize: r.lotSize,
      expiryDate: r.expiryDate?.toISOString(),
      strikePrice: r.strikePrice ? toNum(r.strikePrice) : undefined,
      optionType: (r.optionType as 'CE' | 'PE' | null) ?? undefined,
      underlying: r.underlying ?? undefined,
      shortable: r.shortable,
      hasVolume: r.hasVolume,
      hasVwap: r.hasVwap,
      timezone: r.exchange.timezone,
      currency: r.exchange.currency,
    };
  }

  async getExchangeHolidays(exchangeCode: string): Promise<string[]> {
    const rows = await this.prisma.marketHoliday.findMany({
      where: { exchange: { code: exchangeCode } },
      select: { holidayDate: true },
    });
    return rows.map((r) => r.holidayDate.toISOString().slice(0, 10));
  }

  async upsertCandles(instrumentId: string, timeframe: Timeframe, candles: Candle[]): Promise<void> {
    for (const c of candles) {
      const ts = new Date(c.timestamp);
      await this.prisma.candle.upsert({
        where: {
          instrumentId_timeframe_timestamp: {
            instrumentId,
            timeframe,
            timestamp: ts,
          },
        },
        update: {
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          volume: c.volume,
          openInterest: c.openInterest ?? null,
          isConfirmed: c.isConfirmed,
          dataSource: c.dataSource ?? 'DEMO',
        },
        create: {
          instrumentId,
          timeframe,
          timestamp: ts,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          volume: c.volume,
          openInterest: c.openInterest ?? null,
          isConfirmed: c.isConfirmed,
          dataSource: c.dataSource ?? 'DEMO',
        },
      });
    }
  }

  async getHistoricalCandlesFromDb(params: {
    instrumentId: string;
    timeframe: Timeframe;
    fromUtcMs: number;
    toUtcMs: number;
  }): Promise<Candle[]> {
    const rows = await this.prisma.candle.findMany({
      where: {
        instrumentId: params.instrumentId,
        timeframe: params.timeframe,
        timestamp: {
          gte: new Date(params.fromUtcMs),
          lte: new Date(params.toUtcMs),
        },
      },
      orderBy: { timestamp: 'asc' },
    });
    return rows.map((r) => ({
      timestamp: r.timestamp.getTime(),
      open: toNum(r.open),
      high: toNum(r.high),
      low: toNum(r.low),
      close: toNum(r.close),
      volume: toNum(r.volume),
      openInterest: r.openInterest ? toNum(r.openInterest) : undefined,
      isConfirmed: r.isConfirmed,
      dataSource: r.dataSource as DataSourceMode,
    }));
  }

  async listStrategies() {
    const rows = await this.prisma.strategy.findMany({
      where: { isActive: true },
      include: {
        versions: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          include: { settings: true },
        },
      },
      orderBy: { createdAt: 'asc' },
    });

    return rows
      .filter((s) => s.versions.length > 0)
      .map((s) => {
        const v = s.versions[0];
        const setting = v.settings[0];
        const spec: StrategySpec = {
          ...structuredClone(DEFAULT_STRATEGY_SPEC),
          version: v.version,
          tradingMode: s.tradingMode,
          chartTimeframe: setting?.chartTimeframe ?? 'M5',
          higherTimeframe: setting?.higherTimeframe ?? 'M15',
          weights: (v.weightsConfig as unknown as StrategySpec['weights']) ?? DEFAULT_STRATEGY_SPEC.weights,
          indicators: (v.indicatorConfig as unknown as StrategySpec['indicators']) ?? DEFAULT_STRATEGY_SPEC.indicators,
          filters: {
            ...DEFAULT_STRATEGY_SPEC.filters,
            ...((v.filterConfig as Partial<StrategySpec['filters']>) ?? {}),
            allowShort: setting?.allowShort ?? true,
          },
          minScore: v.minScore,
          minScoreGap: v.minScoreGap,
          minRiskReward: toNum(v.minRiskReward),
        };
        return {
          id: s.id,
          versionId: v.id,
          name: s.name,
          slug: s.slug,
          spec,
          validated: v.isValidated,
        };
      });
  }

  async createStrategy(
    userId: string,
    input: { name: string; slug: string; description?: string; spec: StrategySpec },
  ) {
    const created = await this.prisma.strategy.create({
      data: {
        userId,
        name: input.name,
        slug: input.slug,
        description: input.description,
        tradingMode: input.spec.tradingMode,
        versions: {
          create: {
            version: input.spec.version,
            weightsConfig: input.spec.weights as unknown as Prisma.InputJsonValue,
            indicatorConfig: input.spec.indicators as unknown as Prisma.InputJsonValue,
            filterConfig: input.spec.filters as unknown as Prisma.InputJsonValue,
            minScore: input.spec.minScore,
            minScoreGap: input.spec.minScoreGap,
            minRiskReward: input.spec.minRiskReward,
            isValidated: true,
            isPublished: true,
            settings: {
              create: {
                tradingMode: input.spec.tradingMode,
                chartTimeframe: input.spec.chartTimeframe,
                higherTimeframe: input.spec.higherTimeframe,
                allowShort: input.spec.filters.allowShort,
                requireHtfAlign: input.spec.filters.requireHtfConfirmation,
              },
            },
          },
        },
      },
      include: { versions: true },
    });

    return {
      id: created.id,
      versionId: created.versions[0].id,
      name: created.name,
      slug: created.slug,
      spec: input.spec,
      validated: true,
    };
  }

  async updateStrategy(
    id: string,
    patch: { minScore?: number; minRiskReward?: number; allowShort?: boolean },
  ) {
    const existing = await this.prisma.strategy.findUnique({
      where: { id },
      include: { versions: { orderBy: { createdAt: 'desc' }, take: 1 } },
    });
    if (!existing || existing.versions.length === 0) return null;
    const v = existing.versions[0];

    await this.prisma.strategyVersion.update({
      where: { id: v.id },
      data: {
        ...(patch.minScore !== undefined ? { minScore: patch.minScore } : {}),
        ...(patch.minRiskReward !== undefined ? { minRiskReward: patch.minRiskReward } : {}),
      },
    });
    if (patch.allowShort !== undefined) {
      await this.prisma.strategySetting.updateMany({
        where: { strategyVersionId: v.id },
        data: { allowShort: patch.allowShort },
      });
    }
    const all = await this.listStrategies();
    return all.find((s) => s.id === id) ?? null;
  }

  async persistSignal(
    instrument: InstrumentSpec,
    strategyVersionId: string,
    signal: EvaluatedSignalWithEvents,
  ): Promise<StoredSignalRecord | null> {
    const candleTs = new Date(signal.candleTimestamp);
    const existing = await this.prisma.signal.findUnique({
      where: {
        instrumentId_strategyVersionId_timeframe_candleTimestamp_signalType: {
          instrumentId: instrument.id,
          strategyVersionId,
          timeframe: signal.timeframe,
          candleTimestamp: candleTs,
          signalType: signal.signalType,
        },
      },
    });
    if (existing) return null;

    const created = await this.prisma.signal.create({
      data: {
        instrumentId: instrument.id,
        strategyVersionId,
        timeframe: signal.timeframe,
        higherTimeframe: signal.higherTimeframe,
        candleTimestamp: candleTs,
        detectedAt: new Date(signal.detectedAt),
        signalType: signal.signalType,
        displayLabel: signal.displayLabel,
        bullishScore: signal.bullishScore,
        bearishScore: signal.bearishScore,
        selectedScore: signal.selectedScore,
        scoreClassification: signal.scoreClassification,
        marketCondition: signal.marketCondition,
        entryPrice: signal.entryPrice,
        stopLoss: signal.stopLoss,
        target1: signal.target1,
        target2: signal.target2,
        target3: signal.target3,
        riskRewardRatio: signal.riskRewardRatio,
        dataSource: signal.dataSource,
        explanation: signal.explanation,
        confirmations: {
          create: signal.confirmations.map((c) => ({
            component: c.component,
            weight: c.weight,
            bullishPts: c.bullishPts,
            bearishPts: c.bearishPts,
            passed: c.passed,
            reason: c.reason,
            values: (c.values ?? {}) as Prisma.InputJsonValue,
          })),
        },
        events: {
          create: signal.lifecycleEvents.map((ev) => ({
            eventType: ev.eventType,
            price: ev.price,
            message: ev.message,
          })),
        },
      },
    });

    return {
      ...signal,
      id: created.id,
      symbol: instrument.symbol,
      tradingSymbol: instrument.tradingSymbol,
    };
  }

  async listSignals(params?: { symbol?: string; limit?: number; offset?: number }) {
    const where: Prisma.SignalWhereInput = params?.symbol
      ? {
          instrument: {
            OR: [
              { symbol: params.symbol.toUpperCase() },
              { tradingSymbol: params.symbol.toUpperCase() },
            ],
          },
        }
      : {};

    const [total, rows] = await Promise.all([
      this.prisma.signal.count({ where }),
      this.prisma.signal.findMany({
        where,
        include: {
          instrument: true,
          strategyVersion: true,
          confirmations: true,
        },
        orderBy: { detectedAt: 'desc' },
        take: params?.limit ?? 50,
        skip: params?.offset ?? 0,
      }),
    ]);

    return {
      total,
      signals: rows.map((r) => ({
        id: r.id,
        symbol: r.instrument.symbol,
        tradingSymbol: r.instrument.tradingSymbol,
        signalType: r.signalType,
        displayLabel: r.displayLabel,
        candleTimestamp: r.candleTimestamp.getTime(),
        detectedAt: r.detectedAt.getTime(),
        bullishScore: r.bullishScore,
        bearishScore: r.bearishScore,
        selectedScore: r.selectedScore,
        scoreClassification: r.scoreClassification,
        marketCondition: r.marketCondition,
        entryPrice: toNum(r.entryPrice),
        stopLoss: r.stopLoss ? toNum(r.stopLoss) : null,
        target1: r.target1 ? toNum(r.target1) : null,
        target2: r.target2 ? toNum(r.target2) : null,
        target3: r.target3 ? toNum(r.target3) : null,
        riskRewardRatio: r.riskRewardRatio ? toNum(r.riskRewardRatio) : null,
        confirmations: r.confirmations.map((c) => ({
          component: c.component,
          weight: c.weight,
          bullishPts: c.bullishPts,
          bearishPts: c.bearishPts,
          passed: c.passed,
          reason: c.reason,
          values: (c.values as Record<string, number | string | boolean | null>) ?? undefined,
        })),
        explanation: r.explanation,
        strategyVersion: r.strategyVersion.version,
        timeframe: r.timeframe,
        higherTimeframe: r.higherTimeframe,
        dataSource: r.dataSource as DataSourceMode,
        disclaimer: 'Technical confirmation scores measure indicator alignment, not probability of profit.',
      })),
    };
  }

  async getSignalById(id: string): Promise<StoredSignalRecord | null> {
    const r = await this.prisma.signal.findUnique({
      where: { id },
      include: { instrument: true, strategyVersion: true, confirmations: true },
    });
    if (!r) return null;
    return {
      id: r.id,
      symbol: r.instrument.symbol,
      tradingSymbol: r.instrument.tradingSymbol,
      signalType: r.signalType,
      displayLabel: r.displayLabel,
      candleTimestamp: r.candleTimestamp.getTime(),
      detectedAt: r.detectedAt.getTime(),
      bullishScore: r.bullishScore,
      bearishScore: r.bearishScore,
      selectedScore: r.selectedScore,
      scoreClassification: r.scoreClassification,
      marketCondition: r.marketCondition,
      entryPrice: toNum(r.entryPrice),
      stopLoss: r.stopLoss ? toNum(r.stopLoss) : null,
      target1: r.target1 ? toNum(r.target1) : null,
      target2: r.target2 ? toNum(r.target2) : null,
      target3: r.target3 ? toNum(r.target3) : null,
      riskRewardRatio: r.riskRewardRatio ? toNum(r.riskRewardRatio) : null,
      confirmations: r.confirmations.map((c) => ({
        component: c.component,
        weight: c.weight,
        bullishPts: c.bullishPts,
        bearishPts: c.bearishPts,
        passed: c.passed,
        reason: c.reason,
      })),
      explanation: r.explanation,
      strategyVersion: r.strategyVersion.version,
      timeframe: r.timeframe,
      higherTimeframe: r.higherTimeframe,
      dataSource: r.dataSource as DataSourceMode,
      disclaimer: 'Technical confirmation scores measure indicator alignment, not probability of profit.',
    };
  }

  async hasWebhookBeenProcessed(idempotencyKey: string): Promise<boolean> {
    const existing = await this.prisma.webhookEvent.findUnique({ where: { idempotencyKey } });
    return Boolean(existing && existing.processed);
  }

  async recordWebhookEvent(params: {
    source: string;
    idempotencyKey: string;
    eventTimestamp: Date;
    signatureValid: boolean;
    payload: Record<string, unknown>;
    processed: boolean;
    error?: string;
  }): Promise<void> {
    await this.prisma.webhookEvent.upsert({
      where: { idempotencyKey: params.idempotencyKey },
      update: { processed: params.processed, error: params.error ?? null },
      create: {
        source: params.source,
        idempotencyKey: params.idempotencyKey,
        eventTimestamp: params.eventTimestamp,
        signatureValid: params.signatureValid,
        payload: params.payload as Prisma.InputJsonValue,
        processed: params.processed,
        error: params.error ?? null,
      },
    });
  }

  private buildAccountSnapshot(
    acc: {
      id: string;
      currency: string;
      initialCapital: Prisma.Decimal;
      cashBalance: Prisma.Decimal;
      reservedCapital: Prisma.Decimal;
      usedMargin: Prisma.Decimal;
      totalCosts: Prisma.Decimal;
      realizedPnl: Prisma.Decimal;
      dailyRealizedPnl: Prisma.Decimal;
      dailyResetDate: string | null;
      tradesToday: number;
      consecutiveLosses: number;
    },
    positions: PaperPositionSnapshot[],
  ): PaperAccountSnapshot {
    const cashBalance = toNum(acc.cashBalance);
    const reservedCapital = toNum(acc.reservedCapital);
    const usedMargin = toNum(acc.usedMargin);
    const unrealizedPnl = Number(positions.reduce((a, p) => a + p.unrealizedPnl, 0).toFixed(2));
    const openExposure = Number(
      positions.reduce((a, p) => a + (p.lastMarkPrice ?? p.avgEntryPrice) * p.quantity, 0).toFixed(2),
    );
    const positionMarketValue = Number(
      positions.reduce((a, p) => a + p.reservedCapital + p.unrealizedPnl, 0).toFixed(2),
    );
    const equity = Number((cashBalance + reservedCapital + unrealizedPnl).toFixed(2));

    return {
      id: acc.id,
      currency: acc.currency,
      initialCapital: toNum(acc.initialCapital),
      cashBalance,
      reservedCapital,
      usedMargin,
      openExposure,
      positionMarketValue,
      totalCosts: toNum(acc.totalCosts),
      realizedPnl: toNum(acc.realizedPnl),
      unrealizedPnl,
      dailyRealizedPnl: toNum(acc.dailyRealizedPnl),
      dailyResetDate: acc.dailyResetDate,
      tradesToday: acc.tradesToday,
      consecutiveLosses: acc.consecutiveLosses,
      equity,
    };
  }

  async getPaperState(userId: string) {
    await this.ensureUserDefaults(userId);
    const acc = (await this.prisma.paperTradingAccount.findFirst({ where: { userId, isActive: true } }))!;
    const risk = (await this.prisma.riskSetting.findFirst({ where: { userId, isActive: true } }))!;
    const posRows = await this.prisma.paperPosition.findMany({
      where: { accountId: acc.id, status: 'OPEN' },
      include: { instrument: true },
      orderBy: { openedAt: 'desc' },
    });
    const tradeRows = await this.prisma.paperTrade.findMany({
      where: { accountId: acc.id },
      include: { instrument: true },
      orderBy: { closedAt: 'desc' },
      take: 100,
    });

    const positions: PaperPositionSnapshot[] = posRows.map((p) => ({
      id: p.id,
      symbol: p.instrument.symbol,
      tradingSymbol: p.instrument.tradingSymbol,
      side: p.side,
      quantity: p.quantity,
      avgEntryPrice: toNum(p.avgEntryPrice),
      reservedCapital: toNum(p.reservedCapital),
      usedMargin: toNum(p.usedMargin),
      entryCost: toNum(p.entryCost),
      lastMarkPrice: p.lastMarkPrice ? toNum(p.lastMarkPrice) : null,
      stopLoss: p.stopLoss ? toNum(p.stopLoss) : null,
      targetPrice: p.target2 ? toNum(p.target2) : null,
      unrealizedPnl: toNum(p.unrealizedPnl),
      openedAt: p.openedAt.toISOString(),
    }));

    const trades: PaperTradeSnapshot[] = tradeRows.map((t) => ({
      id: t.id,
      symbol: t.instrument.symbol,
      side: t.side,
      quantity: t.quantity,
      entryPrice: toNum(t.entryPrice),
      exitPrice: toNum(t.exitPrice),
      grossPnl: toNum(t.grossPnl),
      costs: toNum(t.costs),
      netPnl: toNum(t.netPnl),
      exitReason: t.exitReason,
      openedAt: t.openedAt.toISOString(),
      closedAt: t.closedAt.toISOString(),
    }));

    const riskSettings: RiskSettingsSnapshot = {
      maxRiskPerTradePct: toNum(risk.maxRiskPerTradePct),
      maxDailyLossPct: toNum(risk.maxDailyLossPct),
      maxPortfolioExposurePct: toNum(risk.maxPortfolioExposurePct),
      maxConcurrentPositions: risk.maxConcurrentPositions,
      maxTradesPerSession: risk.maxTradesPerSession,
      consecutiveLossCooldown: risk.consecutiveLossCooldown,
      minRiskReward: toNum(risk.minRiskReward),
    };

    return {
      account: this.buildAccountSnapshot(acc, positions),
      positions,
      trades,
      riskSettings,
    };
  }

  async executePaperOrder(params: {
    userId: string;
    instrument: InstrumentSpec;
    side: 'BUY' | 'SELL';
    quantity: number;
    orderType: 'MARKET' | 'LIMIT';
    limitPrice?: number;
    marketPrice: number;
    stopLoss?: number;
    targetPrice?: number;
    signalId?: string;
    idempotencyKey?: string;
    notes?: string;
  }) {
    await this.ensureUserDefaults(params.userId);
    const todayIst = getIstDateString();

    return this.prisma.$transaction(
      async (tx) => {
        // Pessimistic InnoDB row lock serializes concurrent paper orders per account
        await tx.$queryRaw`SELECT id FROM paper_trading_accounts WHERE user_id = ${params.userId} AND is_active = 1 FOR UPDATE`;

        if (params.idempotencyKey) {
          const dup = await tx.paperOrder.findUnique({ where: { idempotencyKey: params.idempotencyKey } });
          if (dup) {
            const state = await this.getPaperState(params.userId);
            return { duplicate: true, status: 'FILLED' as const, account: state.account };
          }
        }

        let acc = (await tx.paperTradingAccount.findFirst({ where: { userId: params.userId, isActive: true } }))!;
        const risk = (await tx.riskSetting.findFirst({ where: { userId: params.userId, isActive: true } }))!;

        // Daily session reset
        if (acc.dailyResetDate !== todayIst) {
          acc = await tx.paperTradingAccount.update({
            where: { id: acc.id },
            data: { dailyResetDate: todayIst, dailyRealizedPnl: 0, tradesToday: 0 },
          });
        }

        if (params.quantity % params.instrument.lotSize !== 0) {
          throw new Error(`INVALID_LOT_SIZE: Quantity ${params.quantity} must be a multiple of lot size ${params.instrument.lotSize}.`);
        }

        if (
          !Number.isFinite(params.instrument.tickSize) ||
          params.instrument.tickSize <= 0 ||
          params.instrument.tickSize >= params.marketPrice * 0.5
        ) {
          throw new Error(`INVALID_TICK_SIZE: Tick size ${params.instrument.tickSize} is invalid for market price ${params.marketPrice}.`);
        }

        if (params.limitPrice !== undefined && !isTickAligned(params.limitPrice, params.instrument.tickSize)) {
          throw new Error(`INVALID_TICK_SIZE: Limit price ${params.limitPrice} is not aligned to tick size ${params.instrument.tickSize}.`);
        }
        if (params.stopLoss !== undefined && !isTickAligned(params.stopLoss, params.instrument.tickSize)) {
          throw new Error(`INVALID_TICK_SIZE: Stop-loss ${params.stopLoss} is not aligned to tick size ${params.instrument.tickSize}.`);
        }
        if (params.targetPrice !== undefined && !isTickAligned(params.targetPrice, params.instrument.tickSize)) {
          throw new Error(`INVALID_TICK_SIZE: Target price ${params.targetPrice} is not aligned to tick size ${params.instrument.tickSize}.`);
        }

        const slippageRate = 0.0005;
        const rawExecPrice = params.marketPrice * (params.side === 'BUY' ? 1 + slippageRate : 1 - slippageRate);
        const execPrice = roundToTickStrict(rawExecPrice, params.instrument.tickSize);

        // Enforce limit price AFTER simulated slippage and tick rounding
        if (params.orderType === 'LIMIT' && params.limitPrice !== undefined) {
          if (params.side === 'BUY' && execPrice > params.limitPrice) {
            throw new Error(`LIMIT_NOT_MET: Fill price ${execPrice} after slippage exceeds BUY limit ${params.limitPrice}.`);
          }
          if (params.side === 'SELL' && execPrice < params.limitPrice) {
            throw new Error(`LIMIT_NOT_MET: Fill price ${execPrice} after slippage is below SELL limit ${params.limitPrice}.`);
          }
        }

        const slippageAmt = Number((Math.abs(execPrice - params.marketPrice) * params.quantity).toFixed(4));

      const openPositions = await tx.paperPosition.findMany({
        where: { accountId: acc.id, status: 'OPEN' },
        include: { instrument: true },
      });
      const oppositePos = openPositions.find(
        (p) => p.instrumentId === params.instrument.id && p.side !== params.side,
      );

      // CASE 1: Closing or reducing an opposite open position
      if (oppositePos) {
        if (params.quantity > oppositePos.quantity) {
          throw new Error(
            `OVERSIZED_CLOSE_ORDER: Cannot close ${params.quantity} units when open position is ${oppositePos.quantity}.`,
          );
        }

        const closeRatio = params.quantity / oppositePos.quantity;
        const mult = oppositePos.side === 'BUY' ? 1 : -1;
        const avgEntry = toNum(oppositePos.avgEntryPrice);
        const grossPnl = Number(((execPrice - avgEntry) * params.quantity * mult).toFixed(2));
        const exitCost = calculateTransactionCosts({
          turnover: execPrice * params.quantity,
          commissionPct: 0.03,
          slippagePct: 0, // slippage already reflected in execPrice
        });
        const proportionalEntryCost = Number((toNum(oppositePos.entryCost) * closeRatio).toFixed(4));
        const totalRoundTripCost = Number((proportionalEntryCost + exitCost).toFixed(2));
        const netRoundTripPnl = Number((grossPnl - totalRoundTripCost).toFixed(2));

        const releasedCapital = Number((toNum(oppositePos.reservedCapital) * closeRatio).toFixed(2));
        const releasedMargin = Number((toNum(oppositePos.usedMargin) * closeRatio).toFixed(2));
        const cashDelta = Number((releasedCapital + grossPnl - exitCost).toFixed(2));

        const nextCash = Number((toNum(acc.cashBalance) + cashDelta).toFixed(2));
        const nextReserved = Number(Math.max(0, toNum(acc.reservedCapital) - releasedCapital).toFixed(2));
        const nextMargin = Number(Math.max(0, toNum(acc.usedMargin) - releasedMargin).toFixed(2));
        const nextRealized = Number((toNum(acc.realizedPnl) + netRoundTripPnl).toFixed(2));
        const nextDailyRealized = Number((toNum(acc.dailyRealizedPnl) + netRoundTripPnl).toFixed(2));
        const nextConsecLoss = netRoundTripPnl < 0 ? acc.consecutiveLosses + 1 : 0;

        acc = await tx.paperTradingAccount.update({
          where: { id: acc.id },
          data: {
            cashBalance: nextCash,
            reservedCapital: nextReserved,
            usedMargin: nextMargin,
            totalCosts: Number((toNum(acc.totalCosts) + exitCost).toFixed(2)),
            realizedPnl: nextRealized,
            dailyRealizedPnl: nextDailyRealized,
            tradesToday: acc.tradesToday + 1,
            consecutiveLosses: nextConsecLoss,
          },
        });

        await tx.paperOrder.create({
          data: {
            accountId: acc.id,
            instrumentId: params.instrument.id,
            signalId: params.signalId,
            idempotencyKey: params.idempotencyKey,
            side: params.side,
            quantity: params.quantity,
            orderType: params.orderType,
            requestedPrice: params.marketPrice,
            executedPrice: execPrice,
            commission: exitCost,
            slippage: slippageAmt,
            status: 'FILLED',
            notes: params.notes ?? 'CLOSE_POSITION',
            filledAt: new Date(),
          },
        });

        const closedAt = new Date();
        const trade = await tx.paperTrade.create({
          data: {
            accountId: acc.id,
            instrumentId: params.instrument.id,
            side: oppositePos.side,
            quantity: params.quantity,
            entryPrice: avgEntry,
            exitPrice: execPrice,
            grossPnl,
            costs: totalRoundTripCost,
            netPnl: netRoundTripPnl,
            exitReason: params.notes ?? 'MANUAL_PAPER_CLOSE',
            openedAt: oppositePos.openedAt,
            closedAt,
          },
        });

        if (params.quantity === oppositePos.quantity) {
          await tx.paperPosition.update({
            where: { id: oppositePos.id },
            data: {
              status: 'CLOSED',
              closedAt,
              unrealizedPnl: 0,
              reservedCapital: 0,
              usedMargin: 0,
            },
          });
        } else {
          const remQty = oppositePos.quantity - params.quantity;
          await tx.paperPosition.update({
            where: { id: oppositePos.id },
            data: {
              quantity: remQty,
              reservedCapital: Number((toNum(oppositePos.reservedCapital) - releasedCapital).toFixed(2)),
              usedMargin: Number((toNum(oppositePos.usedMargin) - releasedMargin).toFixed(2)),
              entryCost: Number((toNum(oppositePos.entryCost) - proportionalEntryCost).toFixed(4)),
              lastMarkPrice: params.marketPrice,
              unrealizedPnl: Number(((params.marketPrice - avgEntry) * remQty * mult).toFixed(2)),
            },
          });
        }

        const remainingOpen = await tx.paperPosition.findMany({
          where: { accountId: acc.id, status: 'OPEN' },
          include: { instrument: true },
        });
        const posSnaps: PaperPositionSnapshot[] = remainingOpen.map((p) => ({
          id: p.id,
          symbol: p.instrument.symbol,
          tradingSymbol: p.instrument.tradingSymbol,
          side: p.side,
          quantity: p.quantity,
          avgEntryPrice: toNum(p.avgEntryPrice),
          reservedCapital: toNum(p.reservedCapital),
          usedMargin: toNum(p.usedMargin),
          entryCost: toNum(p.entryCost),
          lastMarkPrice: p.lastMarkPrice ? toNum(p.lastMarkPrice) : null,
          stopLoss: p.stopLoss ? toNum(p.stopLoss) : null,
          targetPrice: p.target2 ? toNum(p.target2) : null,
          unrealizedPnl: toNum(p.unrealizedPnl),
          openedAt: p.openedAt.toISOString(),
        }));

        return {
          status: 'FILLED' as const,
          trade: {
            id: trade.id,
            symbol: params.instrument.symbol,
            side: trade.side,
            quantity: trade.quantity,
            entryPrice: toNum(trade.entryPrice),
            exitPrice: toNum(trade.exitPrice),
            grossPnl: toNum(trade.grossPnl),
            costs: toNum(trade.costs),
            netPnl: toNum(trade.netPnl),
            exitReason: trade.exitReason,
            openedAt: trade.openedAt.toISOString(),
            closedAt: trade.closedAt.toISOString(),
          },
          account: this.buildAccountSnapshot(acc, posSnaps),
        };
      }

      // CASE 2: Opening or averaging a position
      if (params.side === 'SELL' && !params.instrument.shortable) {
        throw new Error(`SHORT_NOT_ALLOWED: ${params.instrument.symbol} is not shortable.`);
      }
      if (params.stopLoss !== undefined) {
        if (params.side === 'BUY' && params.stopLoss >= execPrice) {
          throw new Error(`INVALID_STOP_LOSS: BUY stop-loss (${params.stopLoss}) must be below entry (${execPrice}).`);
        }
        if (params.side === 'SELL' && params.stopLoss <= execPrice) {
          throw new Error(`INVALID_STOP_LOSS: SELL stop-loss (${params.stopLoss}) must be above entry (${execPrice}).`);
        }
      }
      if (params.targetPrice !== undefined) {
        if (params.side === 'BUY' && params.targetPrice <= execPrice) {
          throw new Error(`INVALID_TARGET: BUY target (${params.targetPrice}) must be above entry (${execPrice}).`);
        }
        if (params.side === 'SELL' && params.targetPrice >= execPrice) {
          throw new Error(`INVALID_TARGET: SELL target (${params.targetPrice}) must be below entry (${execPrice}).`);
        }
      }

      const sameSidePos = openPositions.find(
        (p) => p.instrumentId === params.instrument.id && p.side === params.side,
      );
      const dailyLossPct =
        toNum(acc.dailyRealizedPnl) < 0
          ? (Math.abs(toNum(acc.dailyRealizedPnl)) / toNum(acc.initialCapital)) * 100
          : 0;

      const riskCheck = checkPortfolioRiskLimits({
        dailyRealizedLossPct: dailyLossPct,
        maxDailyLossPct: toNum(risk.maxDailyLossPct),
        openPositionsCount: sameSidePos ? openPositions.length - 1 : openPositions.length,
        maxConcurrentPositions: risk.maxConcurrentPositions,
        tradesToday: acc.tradesToday,
        maxTradesPerSession: risk.maxTradesPerSession,
        consecutiveLosses: acc.consecutiveLosses,
        consecutiveLossCooldown: risk.consecutiveLossCooldown,
      });
      if (!riskCheck.allowed) {
        throw new Error(`RISK_LIMIT_BLOCKED: ${riskCheck.reasons.join(' ')}`);
      }

      const marginMult = params.instrument.segment.includes('FUTURES') ? 0.25 : 1.0;
      const notional = Number((execPrice * params.quantity).toFixed(2));
      const requiredCapital = Number((notional * marginMult).toFixed(2));
      const entryCost = calculateTransactionCosts({
        turnover: notional,
        commissionPct: 0.03,
        slippagePct: 0, // slippage already reflected in execPrice
      });

      const currentExposure = openPositions.reduce(
        (sum, p) => sum + toNum(p.avgEntryPrice) * p.quantity,
        0,
      );
      const maxExposure = toNum(acc.initialCapital) * (toNum(risk.maxPortfolioExposurePct) / 100);
      if (currentExposure + notional > maxExposure) {
        throw new Error(
          `MAX_EXPOSURE_EXCEEDED: New exposure ₹${(currentExposure + notional).toFixed(2)} exceeds limit ₹${maxExposure.toFixed(2)}.`,
        );
      }

      const availableCash = toNum(acc.cashBalance);
      if (requiredCapital + entryCost > availableCash) {
        throw new Error(
          `INSUFFICIENT_CAPITAL: Required ₹${(requiredCapital + entryCost).toFixed(2)} exceeds available cash ₹${availableCash.toFixed(2)}.`,
        );
      }

      acc = await tx.paperTradingAccount.update({
        where: { id: acc.id },
        data: {
          cashBalance: Number((availableCash - requiredCapital - entryCost).toFixed(2)),
          reservedCapital: Number((toNum(acc.reservedCapital) + requiredCapital).toFixed(2)),
          usedMargin: Number((toNum(acc.usedMargin) + requiredCapital).toFixed(2)),
          totalCosts: Number((toNum(acc.totalCosts) + entryCost).toFixed(2)),
          tradesToday: acc.tradesToday + 1,
        },
      });

      await tx.paperOrder.create({
        data: {
          accountId: acc.id,
          instrumentId: params.instrument.id,
          signalId: params.signalId,
          idempotencyKey: params.idempotencyKey,
          side: params.side,
          quantity: params.quantity,
          orderType: params.orderType,
          requestedPrice: params.marketPrice,
          executedPrice: execPrice,
          reservedAmount: requiredCapital,
          stopLoss: params.stopLoss,
          targetPrice: params.targetPrice,
          commission: entryCost,
          slippage: slippageAmt,
          status: 'FILLED',
          notes: params.notes,
          filledAt: new Date(),
        },
      });

      let savedPos;
      if (sameSidePos) {
        const totalQty = sameSidePos.quantity + params.quantity;
        const weightedEntry = Number(
          ((toNum(sameSidePos.avgEntryPrice) * sameSidePos.quantity + execPrice * params.quantity) / totalQty).toFixed(4),
        );
        savedPos = await tx.paperPosition.update({
          where: { id: sameSidePos.id },
          data: {
            quantity: totalQty,
            avgEntryPrice: weightedEntry,
            reservedCapital: Number((toNum(sameSidePos.reservedCapital) + requiredCapital).toFixed(2)),
            usedMargin: Number((toNum(sameSidePos.usedMargin) + requiredCapital).toFixed(2)),
            entryCost: Number((toNum(sameSidePos.entryCost) + entryCost).toFixed(4)),
            lastMarkPrice: params.marketPrice,
            stopLoss: params.stopLoss ?? sameSidePos.stopLoss,
            target2: params.targetPrice ?? sameSidePos.target2,
          },
          include: { instrument: true },
        });
      } else {
        savedPos = await tx.paperPosition.create({
          data: {
            accountId: acc.id,
            instrumentId: params.instrument.id,
            side: params.side,
            quantity: params.quantity,
            avgEntryPrice: execPrice,
            reservedCapital: requiredCapital,
            usedMargin: requiredCapital,
            entryCost,
            lastMarkPrice: params.marketPrice,
            stopLoss: params.stopLoss,
            target2: params.targetPrice,
            unrealizedPnl: 0,
            status: 'OPEN',
          },
          include: { instrument: true },
        });
      }

      const allOpen = await tx.paperPosition.findMany({
        where: { accountId: acc.id, status: 'OPEN' },
        include: { instrument: true },
      });
      const posSnaps: PaperPositionSnapshot[] = allOpen.map((p) => ({
        id: p.id,
        symbol: p.instrument.symbol,
        tradingSymbol: p.instrument.tradingSymbol,
        side: p.side,
        quantity: p.quantity,
        avgEntryPrice: toNum(p.avgEntryPrice),
        reservedCapital: toNum(p.reservedCapital),
        usedMargin: toNum(p.usedMargin),
        entryCost: toNum(p.entryCost),
        lastMarkPrice: p.lastMarkPrice ? toNum(p.lastMarkPrice) : null,
        stopLoss: p.stopLoss ? toNum(p.stopLoss) : null,
        targetPrice: p.target2 ? toNum(p.target2) : null,
        unrealizedPnl: toNum(p.unrealizedPnl),
        openedAt: p.openedAt.toISOString(),
      }));

      return {
        status: 'FILLED' as const,
        position: posSnaps.find((p) => p.id === savedPos.id)!,
        account: this.buildAccountSnapshot(acc, posSnaps),
      };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
  }

  async markPaperPositionsToMarket(userId: string, quotesBySymbol: Map<string, number>) {
    const state = await this.getPaperState(userId);
    const autoClosedTrades: PaperTradeSnapshot[] = [];

    for (const pos of state.positions) {
      const ltp = quotesBySymbol.get(pos.tradingSymbol) ?? quotesBySymbol.get(pos.symbol);
      if (ltp === undefined || ltp <= 0) continue;

      const hitSl =
        pos.stopLoss !== null &&
        ((pos.side === 'BUY' && ltp <= pos.stopLoss) || (pos.side === 'SELL' && ltp >= pos.stopLoss));
      const hitTp =
        pos.targetPrice !== null &&
        ((pos.side === 'BUY' && ltp >= pos.targetPrice) || (pos.side === 'SELL' && ltp <= pos.targetPrice));

      if (hitSl || hitTp) {
        const inst = await this.findInstrument(pos.tradingSymbol);
        if (inst) {
          const closeRes = await this.executePaperOrder({
            userId,
            instrument: inst,
            side: pos.side === 'BUY' ? 'SELL' : 'BUY',
            quantity: pos.quantity,
            orderType: 'MARKET',
            marketPrice: hitSl ? pos.stopLoss! : pos.targetPrice!,
            notes: hitSl ? 'AUTO_STOP_LOSS' : 'AUTO_TARGET_HIT',
          });
          if (closeRes.trade) autoClosedTrades.push(closeRes.trade);
        }
      } else {
        const mult = pos.side === 'BUY' ? 1 : -1;
        const unrealized = Number(((ltp - pos.avgEntryPrice) * pos.quantity * mult).toFixed(2));
        await this.prisma.paperPosition.update({
          where: { id: pos.id },
          data: { lastMarkPrice: ltp, unrealizedPnl: unrealized },
        });
      }
    }

    const updated = await this.getPaperState(userId);
    return {
      autoClosedTrades,
      account: updated.account,
      positions: updated.positions,
    };
  }

  async createPendingBacktest(params: {
    userId: string;
    strategyId: string;
    strategyVersionId: string;
    instrumentId: string;
    name: string;
    symbol: string;
    timeframe: Timeframe;
    higherTimeframe: Timeframe;
    startDate: Date;
    endDate: Date;
    initialCapital: number;
    commissionPct: number;
    slippagePct: number;
    dataSource: DataSourceMode | string;
  }): Promise<BacktestSnapshot> {
    const bt = await this.prisma.backtest.create({
      data: {
        userId: params.userId,
        strategyId: params.strategyId,
        strategyVersionId: params.strategyVersionId,
        name: params.name,
        timeframe: params.timeframe,
        higherTimeframe: params.higherTimeframe,
        startDate: params.startDate,
        endDate: params.endDate,
        initialCapital: params.initialCapital,
        commissionPct: params.commissionPct,
        slippagePct: params.slippagePct,
        dataSource: String(params.dataSource),
        status: 'RUNNING',
        config: { symbol: params.symbol, instrumentId: params.instrumentId },
      },
    });
    return {
      id: bt.id,
      name: bt.name,
      symbol: params.symbol,
      timeframe: bt.timeframe,
      higherTimeframe: bt.higherTimeframe,
      startDate: bt.startDate.toISOString(),
      endDate: bt.endDate.toISOString(),
      status: bt.status,
      dataSource: bt.dataSource,
      strategyVersionId: bt.strategyVersionId,
      createdAt: bt.createdAt.toISOString(),
      trades: [],
      metrics: {},
    };
  }

  async completeBacktestResult(params: {
    backtestId: string;
    instrumentId: string;
    symbol: string;
    dataSource: DataSourceMode | string;
    coverage?: Record<string, unknown>;
    trades: Array<Record<string, unknown>>;
    metrics: Record<string, unknown>;
  }): Promise<BacktestSnapshot> {
    const bt = await this.prisma.backtest.update({
      where: { id: params.backtestId },
      data: {
        status: 'COMPLETED',
        completedAt: new Date(),
        dataSource: String(params.dataSource),
        config: { symbol: params.symbol, coverage: params.coverage ?? null } as Prisma.InputJsonValue,
        trades: {
          create: params.trades.map((t) => ({
            instrumentId: params.instrumentId,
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
            totalTrades: Number(params.metrics.total_trades ?? 0),
            winningTrades: Number(params.metrics.winning_trades ?? 0),
            losingTrades: Number(params.metrics.losing_trades ?? 0),
            winRatePct: Number(params.metrics.win_rate_pct ?? 0),
            grossProfit: Number(params.metrics.gross_profit ?? 0),
            grossLoss: Number(params.metrics.gross_loss ?? 0),
            netProfit: Number(params.metrics.net_profit ?? 0),
            profitFactor:
              params.metrics.profit_factor !== null && params.metrics.profit_factor !== undefined
                ? Number(params.metrics.profit_factor)
                : 0,
            maxDrawdownPct: Number(params.metrics.max_drawdown_pct ?? 0),
            sharpeRatio: Number(params.metrics.sharpe_ratio ?? 0),
            sortinoRatio: Number(params.metrics.sortino_ratio ?? 0),
            expectancy: Number(params.metrics.expectancy ?? 0),
            avgRiskReward: Number(params.metrics.avg_risk_reward ?? 0),
            maxConsecutiveWins: Number(params.metrics.max_consecutive_wins ?? 0),
            maxConsecutiveLoss: Number(params.metrics.max_consecutive_loss ?? 0),
            totalCosts: Number(params.metrics.total_costs ?? 0),
            exposurePct: Number(params.metrics.exposure_pct ?? 0),
            benchmarkReturnPct:
              params.metrics.benchmark_return_pct !== null && params.metrics.benchmark_return_pct !== undefined
                ? Number(params.metrics.benchmark_return_pct)
                : null,
            equityCurve: (params.metrics.equity_curve ?? []) as Prisma.InputJsonValue,
            monthlyReturns: {
              monthly_pnl: params.metrics.monthly_pnl ?? {},
              monthly_returns_pct: params.metrics.monthly_returns_pct ?? {},
              open_positions_at_end: params.metrics.open_positions_at_end ?? 0,
              profit_factor_defined: params.metrics.profit_factor_defined ?? params.metrics.profit_factor !== null,
              trade_sharpe_ratio: params.metrics.trade_sharpe_ratio ?? params.metrics.sharpe_ratio ?? 0,
              trade_sortino_ratio: params.metrics.trade_sortino_ratio ?? params.metrics.sortino_ratio ?? 0,
              annualized_sharpe_ratio: params.metrics.annualized_sharpe_ratio ?? 0,
              annualized_sortino_ratio: params.metrics.annualized_sortino_ratio ?? 0,
              return_period_basis: params.metrics.return_period_basis ?? null,
              walk_forward_folds: params.metrics.walk_forward_folds ?? null,
            } as Prisma.InputJsonValue,
          },
        },
      },
      include: { trades: true, metrics: true },
    });
    return this.mapBacktestRow(bt);
  }

  async failBacktestResult(backtestId: string, errorMessage: string): Promise<void> {
    await this.prisma.backtest.update({
      where: { id: backtestId },
      data: {
        status: 'FAILED',
        completedAt: new Date(),
        config: { error: errorMessage },
      },
    });
  }

  async saveBacktestResult(params: {
    userId: string;
    strategyId: string;
    strategyVersionId: string;
    instrumentId: string;
    name: string;
    symbol: string;
    timeframe: Timeframe;
    higherTimeframe: Timeframe;
    startDate: Date;
    endDate: Date;
    initialCapital: number;
    commissionPct: number;
    slippagePct: number;
    dataSource: DataSourceMode | string;
    coverage?: Record<string, unknown>;
    trades: Array<Record<string, unknown>>;
    metrics: Record<string, unknown>;
  }): Promise<BacktestSnapshot> {
    const bt = await this.prisma.backtest.create({
      data: {
        userId: params.userId,
        strategyId: params.strategyId,
        strategyVersionId: params.strategyVersionId,
        name: params.name,
        timeframe: params.timeframe,
        higherTimeframe: params.higherTimeframe,
        startDate: params.startDate,
        endDate: params.endDate,
        initialCapital: params.initialCapital,
        commissionPct: params.commissionPct,
        slippagePct: params.slippagePct,
        dataSource: String(params.dataSource),
        status: 'COMPLETED',
        completedAt: new Date(),
        config: { symbol: params.symbol, coverage: params.coverage ?? null } as Prisma.InputJsonValue,
        trades: {
          create: params.trades.map((t) => ({
            instrumentId: params.instrumentId,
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
            totalTrades: Number(params.metrics.total_trades ?? 0),
            winningTrades: Number(params.metrics.winning_trades ?? 0),
            losingTrades: Number(params.metrics.losing_trades ?? 0),
            winRatePct: Number(params.metrics.win_rate_pct ?? 0),
            grossProfit: Number(params.metrics.gross_profit ?? 0),
            grossLoss: Number(params.metrics.gross_loss ?? 0),
            netProfit: Number(params.metrics.net_profit ?? 0),
            profitFactor:
              params.metrics.profit_factor !== null && params.metrics.profit_factor !== undefined
                ? Number(params.metrics.profit_factor)
                : 0,
            maxDrawdownPct: Number(params.metrics.max_drawdown_pct ?? 0),
            sharpeRatio: Number(params.metrics.sharpe_ratio ?? 0),
            sortinoRatio: Number(params.metrics.sortino_ratio ?? 0),
            expectancy: Number(params.metrics.expectancy ?? 0),
            avgRiskReward: Number(params.metrics.avg_risk_reward ?? 0),
            maxConsecutiveWins: Number(params.metrics.max_consecutive_wins ?? 0),
            maxConsecutiveLoss: Number(params.metrics.max_consecutive_loss ?? 0),
            totalCosts: Number(params.metrics.total_costs ?? 0),
            exposurePct: Number(params.metrics.exposure_pct ?? 0),
            benchmarkReturnPct:
              params.metrics.benchmark_return_pct !== null && params.metrics.benchmark_return_pct !== undefined
                ? Number(params.metrics.benchmark_return_pct)
                : null,
            equityCurve: (params.metrics.equity_curve ?? []) as Prisma.InputJsonValue,
            monthlyReturns: {
              monthly_pnl: params.metrics.monthly_pnl ?? {},
              monthly_returns_pct: params.metrics.monthly_returns_pct ?? {},
              open_positions_at_end: params.metrics.open_positions_at_end ?? 0,
              profit_factor_defined: params.metrics.profit_factor_defined ?? params.metrics.profit_factor !== null,
              trade_sharpe_ratio: params.metrics.trade_sharpe_ratio ?? params.metrics.sharpe_ratio ?? 0,
              trade_sortino_ratio: params.metrics.trade_sortino_ratio ?? params.metrics.sortino_ratio ?? 0,
              annualized_sharpe_ratio: params.metrics.annualized_sharpe_ratio ?? 0,
              annualized_sortino_ratio: params.metrics.annualized_sortino_ratio ?? 0,
              return_period_basis: params.metrics.return_period_basis ?? null,
              walk_forward_folds: params.metrics.walk_forward_folds ?? null,
            } as Prisma.InputJsonValue,
          },
        },
      },
    });

    return {
      id: bt.id,
      name: bt.name,
      symbol: params.symbol,
      timeframe: bt.timeframe,
      higherTimeframe: bt.higherTimeframe,
      startDate: bt.startDate.toISOString(),
      endDate: bt.endDate.toISOString(),
      status: bt.status,
      dataSource: bt.dataSource,
      strategyVersionId: bt.strategyVersionId,
      createdAt: bt.createdAt.toISOString(),
      coverage: params.coverage,
      trades: params.trades,
      metrics: params.metrics,
    };
  }

  async listBacktests(userId: string): Promise<BacktestSnapshot[]> {
    const rows = await this.prisma.backtest.findMany({
      where: { userId },
      include: { trades: true, metrics: true },
      orderBy: { createdAt: 'desc' },
      take: 30,
    });
    return rows.map((r) => this.mapBacktestRow(r));
  }

  async getBacktestById(id: string): Promise<BacktestSnapshot | null> {
    const r = await this.prisma.backtest.findUnique({
      where: { id },
      include: { trades: true, metrics: true },
    });
    return r ? this.mapBacktestRow(r) : null;
  }

  private mapBacktestRow(r: {
    id: string;
    name: string;
    strategyVersionId?: string;
    timeframe: Timeframe;
    higherTimeframe: Timeframe;
    startDate: Date;
    endDate: Date;
    status: string;
    dataSource: string;
    config: Prisma.JsonValue;
    createdAt: Date;
    trades: Array<{
      side: string;
      quantity: number;
      entryTime: Date;
      exitTime: Date;
      entryPrice: Prisma.Decimal;
      exitPrice: Prisma.Decimal;
      stopLoss: Prisma.Decimal | null;
      targetPrice: Prisma.Decimal | null;
      grossPnl: Prisma.Decimal;
      costs: Prisma.Decimal;
      netPnl: Prisma.Decimal;
      rMultiple: Prisma.Decimal | null;
      exitReason: string;
    }>;
    metrics: {
      totalTrades: number;
      winningTrades: number;
      losingTrades: number;
      winRatePct: Prisma.Decimal;
      grossProfit: Prisma.Decimal;
      grossLoss: Prisma.Decimal;
      netProfit: Prisma.Decimal;
      profitFactor: Prisma.Decimal;
      maxDrawdownPct: Prisma.Decimal;
      sharpeRatio: Prisma.Decimal;
      sortinoRatio: Prisma.Decimal;
      expectancy: Prisma.Decimal;
      avgRiskReward: Prisma.Decimal;
      maxConsecutiveWins: number;
      maxConsecutiveLoss: number;
      totalCosts: Prisma.Decimal;
      exposurePct: Prisma.Decimal;
      benchmarkReturnPct: Prisma.Decimal | null;
      equityCurve: Prisma.JsonValue;
      monthlyReturns: Prisma.JsonValue;
    } | null;
  }): BacktestSnapshot {
    const cfg = (r.config as { symbol?: string; coverage?: Record<string, unknown> } | null) ?? {};
    const m = r.metrics;
    const monthly = (m?.monthlyReturns as Record<string, unknown> | null) ?? {};
    const profitFactorDefined =
      monthly.profit_factor_defined !== undefined ? Boolean(monthly.profit_factor_defined) : Boolean(m && m.losingTrades > 0);
    return {
      id: r.id,
      name: r.name,
      symbol: cfg.symbol ?? 'UNKNOWN',
      timeframe: r.timeframe,
      higherTimeframe: r.higherTimeframe,
      startDate: r.startDate.toISOString(),
      endDate: r.endDate.toISOString(),
      status: r.status,
      dataSource: r.dataSource,
      strategyVersionId: r.strategyVersionId,
      createdAt: r.createdAt.toISOString(),
      coverage: cfg.coverage ?? undefined,
      trades: r.trades.map((t) => ({
        side: t.side === 'SELL' ? 'SHORT' : 'BUY',
        quantity: t.quantity,
        entry_time: t.entryTime.getTime(),
        exit_time: t.exitTime.getTime(),
        entry_price: toNum(t.entryPrice),
        exit_price: toNum(t.exitPrice),
        stop_loss: t.stopLoss ? toNum(t.stopLoss) : null,
        target_price: t.targetPrice ? toNum(t.targetPrice) : null,
        gross_pnl: toNum(t.grossPnl),
        costs: toNum(t.costs),
        net_pnl: toNum(t.netPnl),
        r_multiple: t.rMultiple ? toNum(t.rMultiple) : null,
        exit_reason: t.exitReason,
      })),
      metrics: m
        ? {
            total_trades: m.totalTrades,
            winning_trades: m.winningTrades,
            losing_trades: m.losingTrades,
            win_rate_pct: toNum(m.winRatePct),
            gross_profit: toNum(m.grossProfit),
            gross_loss: toNum(m.grossLoss),
            net_profit: toNum(m.netProfit),
            profit_factor: profitFactorDefined ? toNum(m.profitFactor) : null,
            profit_factor_defined: profitFactorDefined,
            max_drawdown_pct: toNum(m.maxDrawdownPct),
            sharpe_ratio: toNum(m.sharpeRatio),
            sortino_ratio: toNum(m.sortinoRatio),
            trade_sharpe_ratio: monthly.trade_sharpe_ratio ?? toNum(m.sharpeRatio),
            trade_sortino_ratio: monthly.trade_sortino_ratio ?? toNum(m.sortinoRatio),
            annualized_sharpe_ratio: monthly.annualized_sharpe_ratio ?? 0,
            annualized_sortino_ratio: monthly.annualized_sortino_ratio ?? 0,
            return_period_basis: monthly.return_period_basis ?? null,
            expectancy: toNum(m.expectancy),
            avg_risk_reward: toNum(m.avgRiskReward),
            max_consecutive_wins: m.maxConsecutiveWins,
            max_consecutive_loss: m.maxConsecutiveLoss,
            total_costs: toNum(m.totalCosts),
            exposure_pct: toNum(m.exposurePct),
            benchmark_return_pct: m.benchmarkReturnPct ? toNum(m.benchmarkReturnPct) : null,
            equity_curve: (m.equityCurve as Array<{ timestamp: number; equity: number }>) ?? [],
            monthly_pnl: monthly.monthly_pnl ?? {},
            monthly_returns_pct: monthly.monthly_returns_pct ?? {},
            open_positions_at_end: monthly.open_positions_at_end ?? 0,
            walk_forward_folds: monthly.walk_forward_folds ?? undefined,
          }
        : {},
    };
  }

  async saveBrokerConnection(params: {
    userId: string;
    provider: 'ANGEL_ONE';
    label: string;
    clientCode: string;
    encryptedCredentials: string;
    encryptedTokens: string;
    expiresAt: Date;
  }): Promise<BrokerRecordSafe> {
    await this.prisma.brokerAccount.updateMany({
      where: { userId: params.userId, provider: params.provider, isActive: true },
      data: { isActive: false },
    });

    const acc = await this.prisma.brokerAccount.create({
      data: {
        userId: params.userId,
        provider: params.provider,
        label: params.label,
        clientCode: params.clientCode,
        encryptedCredentials: params.encryptedCredentials,
        readOnly: true,
        isActive: true,
        sessions: {
          create: {
            status: 'CONNECTED',
            encryptedTokens: params.encryptedTokens,
            expiresAt: params.expiresAt,
            lastHeartbeatAt: new Date(),
            wsConnected: false,
          },
        },
      },
      include: { sessions: { orderBy: { createdAt: 'desc' }, take: 1 } },
    });

    return {
      id: acc.id,
      provider: acc.provider,
      label: acc.label,
      clientCode: acc.clientCode ?? '',
      connected: true,
      wsConnected: false,
      readOnly: acc.readOnly,
      lastError: null,
      updatedAt: acc.updatedAt.toISOString(),
    };
  }

  async getActiveAngelOneAccount() {
    const acc = await this.prisma.brokerAccount.findFirst({
      where: { provider: 'ANGEL_ONE', isActive: true },
      include: { sessions: { orderBy: { createdAt: 'desc' }, take: 1 } },
      orderBy: { updatedAt: 'desc' },
    });
    if (!acc) return null;
    const sess = acc.sessions[0];
    return {
      id: acc.id,
      userId: acc.userId,
      clientCode: acc.clientCode ?? '',
      encryptedCredentials: acc.encryptedCredentials,
      encryptedTokens: sess?.encryptedTokens ?? null,
      expiresAt: sess?.expiresAt ?? null,
    };
  }

  async updateBrokerSessionState(
    accountId: string,
    patch: {
      connected: boolean;
      wsConnected: boolean;
      encryptedTokens?: string;
      expiresAt?: Date;
      lastHeartbeatAt?: Date;
      lastError?: string | null;
    },
  ): Promise<void> {
    const latest = await this.prisma.brokerSession.findFirst({
      where: { brokerAccountId: accountId },
      orderBy: { createdAt: 'desc' },
    });
    if (!latest) return;
    await this.prisma.brokerSession.update({
      where: { id: latest.id },
      data: {
        status: patch.connected ? 'CONNECTED' : patch.lastError ? 'ERROR' : 'DISCONNECTED',
        wsConnected: patch.wsConnected,
        ...(patch.encryptedTokens !== undefined ? { encryptedTokens: patch.encryptedTokens } : {}),
        ...(patch.expiresAt !== undefined ? { expiresAt: patch.expiresAt } : {}),
        ...(patch.lastHeartbeatAt !== undefined ? { lastHeartbeatAt: patch.lastHeartbeatAt } : {}),
        ...(patch.lastError !== undefined ? { lastError: patch.lastError } : {}),
      },
    });
  }

  async disconnectBrokers(userId: string): Promise<void> {
    const accounts = await this.prisma.brokerAccount.findMany({
      where: { userId, isActive: true },
      select: { id: true },
    });
    if (accounts.length === 0) return;
    await this.prisma.brokerSession.updateMany({
      where: { brokerAccountId: { in: accounts.map((a) => a.id) } },
      data: { status: 'DISCONNECTED', wsConnected: false },
    });
  }

  async listBrokers(userId: string): Promise<BrokerRecordSafe[]> {
    const rows = await this.prisma.brokerAccount.findMany({
      where: { userId, isActive: true },
      include: { sessions: { orderBy: { createdAt: 'desc' }, take: 1 } },
      orderBy: { updatedAt: 'desc' },
    });
    return rows.map((r) => {
      const s = r.sessions[0];
      return {
        id: r.id,
        provider: r.provider,
        label: r.label,
        clientCode: r.clientCode ?? '',
        connected: s?.status === 'CONNECTED',
        wsConnected: s?.wsConnected ?? false,
        readOnly: r.readOnly,
        lastError: s?.lastError ?? null,
        updatedAt: r.updatedAt.toISOString(),
      };
    });
  }

  async getNotificationSettings(userId: string): Promise<NotificationSettingsSnapshot> {
    await this.ensureUserDefaults(userId);
    const s = (await this.prisma.notificationSetting.findUnique({ where: { userId } }))!;
    return {
      emailEnabled: s.emailEnabled,
      emailAddress: s.emailAddress,
      telegramEnabled: s.telegramEnabled,
      telegramChatId: s.telegramChatId,
      fcmEnabled: s.fcmEnabled,
      fcmToken: s.fcmToken,
      inAppEnabled: s.inAppEnabled,
      minScore: s.minScore,
      cooldownMinutes: s.cooldownMinutes,
    };
  }

  async updateNotificationSettings(
    userId: string,
    patch: Partial<NotificationSettingsSnapshot>,
  ): Promise<NotificationSettingsSnapshot> {
    await this.ensureUserDefaults(userId);
    const s = await this.prisma.notificationSetting.update({
      where: { userId },
      data: patch,
    });
    return {
      emailEnabled: s.emailEnabled,
      emailAddress: s.emailAddress,
      telegramEnabled: s.telegramEnabled,
      telegramChatId: s.telegramChatId,
      fcmEnabled: s.fcmEnabled,
      fcmToken: s.fcmToken,
      inAppEnabled: s.inAppEnabled,
      minScore: s.minScore,
      cooldownMinutes: s.cooldownMinutes,
    };
  }

  async checkPersistentNotificationGate(params: {
    userId: string;
    dedupeKey: string;
    symbolKey: string;
    strategySlug: string;
    cooldownMinutes: number;
  }): Promise<{ allowed: boolean; reason?: string }> {
    const dup = await this.prisma.notification.findUnique({ where: { dedupeKey: params.dedupeKey } });
    if (dup) {
      return { allowed: false, reason: 'Duplicate notification already persisted in database' };
    }
    if (params.cooldownMinutes > 0) {
      const cutoff = new Date(Date.now() - params.cooldownMinutes * 60_000);
      const recent = await this.prisma.notification.findFirst({
        where: {
          userId: params.userId,
          symbolKey: params.symbolKey,
          strategySlug: params.strategySlug,
          status: 'SENT',
          createdAt: { gte: cutoff },
        },
        orderBy: { createdAt: 'desc' },
      });
      if (recent) {
        return {
          allowed: false,
          reason: `Persistent cooldown active for ${params.symbolKey} (${params.cooldownMinutes}m)`,
        };
      }
    }
    return { allowed: true };
  }

  async recordNotification(params: {
    userId: string;
    signalId?: string;
    channel: 'IN_APP' | 'EMAIL' | 'TELEGRAM' | 'FCM';
    status: 'PENDING' | 'SENT' | 'FAILED' | 'SKIPPED_DUPLICATE';
    dedupeKey: string;
    symbolKey?: string;
    strategySlug?: string;
    title: string;
    body: string;
    attempts: number;
    lastError?: string;
  }): Promise<NotificationRecordSafe> {
    const rec = await this.prisma.notification.upsert({
      where: { dedupeKey: params.dedupeKey },
      update: {
        status: params.status,
        attempts: params.attempts,
        lastError: params.lastError ?? null,
        sentAt: params.status === 'SENT' ? new Date() : null,
      },
      create: {
        userId: params.userId,
        signalId: params.signalId,
        channel: params.channel,
        status: params.status,
        dedupeKey: params.dedupeKey,
        symbolKey: params.symbolKey,
        strategySlug: params.strategySlug,
        title: params.title,
        body: params.body,
        attempts: params.attempts,
        lastError: params.lastError ?? null,
        sentAt: params.status === 'SENT' ? new Date() : null,
      },
    });
    return {
      id: rec.id,
      channel: rec.channel as NotificationRecordSafe['channel'],
      status: rec.status,
      dedupeKey: rec.dedupeKey,
      title: rec.title,
      body: rec.body,
      lastError: rec.lastError,
      createdAt: rec.createdAt.toISOString(),
      read: rec.readAt !== null,
    };
  }

  async listNotifications(userId: string, limit = 50): Promise<NotificationRecordSafe[]> {
    const rows = await this.prisma.notification.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
    return rows.map((r) => ({
      id: r.id,
      channel: r.channel as NotificationRecordSafe['channel'],
      status: r.status,
      dedupeKey: r.dedupeKey,
      title: r.title,
      body: r.body,
      lastError: r.lastError,
      createdAt: r.createdAt.toISOString(),
      read: r.readAt !== null,
    }));
  }

  async recordAudit(
    userId: string | null,
    action: string,
    resource: string,
    details?: Record<string, unknown>,
  ): Promise<void> {
    await this.prisma.auditLog.create({
      data: {
        userId,
        action,
        resource,
        details: (details ?? {}) as Prisma.InputJsonValue,
      },
    });
  }
}
