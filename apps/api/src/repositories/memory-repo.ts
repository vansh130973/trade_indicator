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

/**
 * Isolated in-memory repository strictly for non-DB unit/test execution (`STORAGE_MODE=memory` when NODE_ENV=test).
 * Forbidden in production.
 */
export class MemoryPlatformRepository implements PlatformRepository {
  readonly kind = 'memory' as const;

  private users: UserRecord[] = [];
  private sessions = new Map<string, SessionRecord>();
  private instruments: InstrumentSpec[] = [
    { id: 'inst_nifty', exchangeCode: 'NSE', symbol: 'NIFTY 50', tradingSymbol: 'NIFTY', name: 'NIFTY 50 Index', segment: 'INDEX', instrumentToken: '99926000', tickSize: 0.05, lotSize: 75, shortable: false, hasVolume: false, hasVwap: false, timezone: 'Asia/Kolkata', currency: 'INR' },
    { id: 'inst_banknifty', exchangeCode: 'NSE', symbol: 'BANK NIFTY', tradingSymbol: 'BANKNIFTY', name: 'NIFTY Bank Index', segment: 'INDEX', instrumentToken: '99926009', tickSize: 0.05, lotSize: 30, shortable: false, hasVolume: false, hasVwap: false, timezone: 'Asia/Kolkata', currency: 'INR' },
    { id: 'inst_finnifty', exchangeCode: 'NSE', symbol: 'FINNIFTY', tradingSymbol: 'FINNIFTY', name: 'NIFTY Financial Services', segment: 'INDEX', instrumentToken: '99926037', tickSize: 0.05, lotSize: 65, shortable: false, hasVolume: false, hasVwap: false, timezone: 'Asia/Kolkata', currency: 'INR' },
    { id: 'inst_midcp', exchangeCode: 'NSE', symbol: 'MIDCPNIFTY', tradingSymbol: 'MIDCPNIFTY', name: 'NIFTY Midcap Select', segment: 'INDEX', instrumentToken: '99926074', tickSize: 0.05, lotSize: 120, shortable: false, hasVolume: false, hasVwap: false, timezone: 'Asia/Kolkata', currency: 'INR' },
    { id: 'inst_sensex', exchangeCode: 'BSE', symbol: 'SENSEX', tradingSymbol: 'SENSEX', name: 'S&P BSE SENSEX', segment: 'INDEX', instrumentToken: '99919000', tickSize: 0.05, lotSize: 20, shortable: false, hasVolume: false, hasVwap: false, timezone: 'Asia/Kolkata', currency: 'INR' },
    { id: 'inst_reliance', exchangeCode: 'NSE', symbol: 'RELIANCE', tradingSymbol: 'RELIANCE-EQ', name: 'Reliance Industries Ltd', segment: 'EQUITY', instrumentToken: '2885', tickSize: 0.05, lotSize: 1, shortable: true, hasVolume: true, hasVwap: true, timezone: 'Asia/Kolkata', currency: 'INR' },
    { id: 'inst_tcs', exchangeCode: 'NSE', symbol: 'TCS', tradingSymbol: 'TCS-EQ', name: 'Tata Consultancy Services', segment: 'EQUITY', instrumentToken: '11536', tickSize: 0.05, lotSize: 1, shortable: true, hasVolume: true, hasVwap: true, timezone: 'Asia/Kolkata', currency: 'INR' },
    { id: 'inst_hdfcbank', exchangeCode: 'NSE', symbol: 'HDFCBANK', tradingSymbol: 'HDFCBANK-EQ', name: 'HDFC Bank Ltd', segment: 'EQUITY', instrumentToken: '1333', tickSize: 0.05, lotSize: 1, shortable: true, hasVolume: true, hasVwap: true, timezone: 'Asia/Kolkata', currency: 'INR' },
    { id: 'inst_infy', exchangeCode: 'NSE', symbol: 'INFY', tradingSymbol: 'INFY-EQ', name: 'Infosys Ltd', segment: 'EQUITY', instrumentToken: '1594', tickSize: 0.05, lotSize: 1, shortable: true, hasVolume: true, hasVwap: true, timezone: 'Asia/Kolkata', currency: 'INR' },
    { id: 'inst_icicibank', exchangeCode: 'NSE', symbol: 'ICICIBANK', tradingSymbol: 'ICICIBANK-EQ', name: 'ICICI Bank Ltd', segment: 'EQUITY', instrumentToken: '4963', tickSize: 0.05, lotSize: 1, shortable: true, hasVolume: true, hasVwap: true, timezone: 'Asia/Kolkata', currency: 'INR' },
  ];
  private candles = new Map<string, Candle[]>();
  private strategies = [
    {
      id: 'strat_v1',
      versionId: 'strat_ver_v1_3',
      name: 'TradePulse X Universal Smart Signal',
      slug: 'tradepulse-x-universal-v1',
      spec: structuredClone(DEFAULT_STRATEGY_SPEC),
      validated: true,
    },
  ];
  private signals: StoredSignalRecord[] = [];
  private webhookEvents = new Map<string, { processed: boolean }>();
  private backtests: BacktestSnapshot[] = [];
  private paperLocks = new Map<string, Promise<void>>();
  private brokers: Array<BrokerRecordSafe & { encryptedCredentials: string; encryptedTokens: string | null; expiresAt: Date | null; userId: string }> = [];
  private notifications: Array<NotificationRecordSafe & { userId: string; symbolKey?: string; strategySlug?: string }> = [];
  private notifSettings: NotificationSettingsSnapshot = {
    emailEnabled: false,
    emailAddress: null,
    telegramEnabled: false,
    telegramChatId: null,
    fcmEnabled: false,
    fcmToken: null,
    inAppEnabled: true,
    minScore: 70,
    cooldownMinutes: 15,
  };
  private paperAccount = {
    id: 'paper_mem_1',
    currency: 'INR',
    initialCapital: 1_000_000,
    cashBalance: 1_000_000,
    reservedCapital: 0,
    usedMargin: 0,
    totalCosts: 0,
    realizedPnl: 0,
    dailyRealizedPnl: 0,
    dailyResetDate: getIstDateString(),
    tradesToday: 0,
    consecutiveLosses: 0,
  };
  private paperOrderKeys = new Set<string>();
  private paperPositions: Array<PaperPositionSnapshot & { instrumentId: string }> = [];
  private paperTrades: PaperTradeSnapshot[] = [];
  private riskSettings: RiskSettingsSnapshot = {
    maxRiskPerTradePct: 1.0,
    maxDailyLossPct: 3.0,
    maxPortfolioExposurePct: 25.0,
    maxConcurrentPositions: 5,
    maxTradesPerSession: 8,
    consecutiveLossCooldown: 3,
    minRiskReward: 1.5,
  };

  async ping(): Promise<boolean> {
    return true;
  }

  async ensureBootstrapAdmin(email: string, password: string): Promise<UserRecord> {
    const found = this.users.find((u) => u.email.toLowerCase() === email.toLowerCase());
    if (found) return found;
    const user: UserRecord = {
      id: 'usr_admin_mem',
      email,
      displayName: 'TradePulse Admin',
      role: 'ADMIN',
      passwordHash: hashPassword(password),
    };
    this.users.push(user);
    return user;
  }

  async findUserByEmail(email: string): Promise<UserRecord | null> {
    return this.users.find((u) => u.email.toLowerCase() === email.toLowerCase()) ?? null;
  }

  async createSession(params: { userId: string; jti: string; expiresAt: Date }): Promise<SessionRecord> {
    const rec: SessionRecord = {
      id: `sess_${params.jti}`,
      userId: params.userId,
      jti: params.jti,
      expiresAt: params.expiresAt,
      revokedAt: null,
    };
    this.sessions.set(params.jti, rec);
    return rec;
  }

  async getValidSession(jti: string): Promise<SessionRecord | null> {
    const rec = this.sessions.get(jti);
    if (!rec || rec.revokedAt !== null || rec.expiresAt.getTime() <= Date.now()) return null;
    return rec;
  }

  async revokeSession(jti: string): Promise<void> {
    const rec = this.sessions.get(jti);
    if (rec) rec.revokedAt = new Date();
  }

  async listInstruments(query?: string, segment?: string): Promise<InstrumentSpec[]> {
    const q = (query ?? '').trim().toUpperCase();
    return this.instruments.filter((i) => {
      if (segment && i.segment !== segment.toUpperCase()) return false;
      if (!q) return true;
      return i.symbol.toUpperCase().includes(q) || i.tradingSymbol.toUpperCase().includes(q) || i.name.toUpperCase().includes(q);
    });
  }

  async findInstrument(symbolOrTradingSymbol: string): Promise<InstrumentSpec | null> {
    const q = symbolOrTradingSymbol.trim().toUpperCase();
    return this.instruments.find((i) => i.tradingSymbol.toUpperCase() === q || i.symbol.toUpperCase() === q) ?? null;
  }

  async getExchangeHolidays(): Promise<string[]> {
    return [];
  }

  async upsertCandles(instrumentId: string, timeframe: Timeframe, candles: Candle[]): Promise<void> {
    const key = `${instrumentId}:${timeframe}`;
    const map = new Map<number, Candle>((this.candles.get(key) ?? []).map((c) => [c.timestamp, c]));
    for (const c of candles) map.set(c.timestamp, c);
    this.candles.set(key, Array.from(map.values()).sort((a, b) => a.timestamp - b.timestamp));
  }

  async getHistoricalCandlesFromDb(params: {
    instrumentId: string;
    timeframe: Timeframe;
    fromUtcMs: number;
    toUtcMs: number;
  }): Promise<Candle[]> {
    const list = this.candles.get(`${params.instrumentId}:${params.timeframe}`) ?? [];
    return list.filter((c) => c.timestamp >= params.fromUtcMs && c.timestamp <= params.toUtcMs);
  }

  async listStrategies() {
    return this.strategies;
  }

  async createStrategy(_userId: string, input: { name: string; slug: string; spec: StrategySpec }) {
    const created = {
      id: `strat_${Date.now()}`,
      versionId: `strat_ver_${Date.now()}`,
      name: input.name,
      slug: input.slug,
      spec: input.spec,
      validated: true,
    };
    this.strategies.push(created);
    return created;
  }

  async updateStrategy(id: string, patch: { minScore?: number; minRiskReward?: number; allowShort?: boolean }) {
    const s = this.strategies.find((st) => st.id === id);
    if (!s) return null;
    if (patch.minScore !== undefined) s.spec.minScore = patch.minScore;
    if (patch.minRiskReward !== undefined) s.spec.minRiskReward = patch.minRiskReward;
    if (patch.allowShort !== undefined) s.spec.filters.allowShort = patch.allowShort;
    return s;
  }

  async persistSignal(
    instrument: InstrumentSpec,
    strategyVersionId: string,
    signal: EvaluatedSignalWithEvents,
  ): Promise<StoredSignalRecord | null> {
    const id = `sig_${instrument.tradingSymbol}_${strategyVersionId}_${signal.timeframe}_${signal.candleTimestamp}_${signal.signalType}`;
    if (this.signals.some((s) => s.id === id)) return null;
    const rec: StoredSignalRecord = {
      ...signal,
      id,
      symbol: instrument.symbol,
      tradingSymbol: instrument.tradingSymbol,
    };
    this.signals.unshift(rec);
    return rec;
  }

  async listSignals(params?: { symbol?: string; limit?: number; offset?: number }) {
    const filtered = params?.symbol
      ? this.signals.filter(
          (s) => s.symbol.toUpperCase() === params.symbol!.toUpperCase() || s.tradingSymbol.toUpperCase() === params.symbol!.toUpperCase(),
        )
      : this.signals;
    const offset = params?.offset ?? 0;
    const limit = params?.limit ?? 50;
    return { total: filtered.length, signals: filtered.slice(offset, offset + limit) };
  }

  async getSignalById(id: string): Promise<StoredSignalRecord | null> {
    return this.signals.find((s) => s.id === id) ?? null;
  }

  async hasWebhookBeenProcessed(idempotencyKey: string): Promise<boolean> {
    return Boolean(this.webhookEvents.get(idempotencyKey)?.processed);
  }

  async recordWebhookEvent(params: { idempotencyKey: string; processed?: boolean }): Promise<void> {
    this.webhookEvents.set(params.idempotencyKey, { processed: Boolean(params.processed) });
  }

  private buildAccountSnapshot(): PaperAccountSnapshot {
    const unrealizedPnl = Number(this.paperPositions.reduce((a, p) => a + p.unrealizedPnl, 0).toFixed(2));
    const openExposure = Number(
      this.paperPositions.reduce((a, p) => a + (p.lastMarkPrice ?? p.avgEntryPrice) * p.quantity, 0).toFixed(2),
    );
    const positionMarketValue = Number(
      this.paperPositions.reduce((a, p) => a + p.reservedCapital + p.unrealizedPnl, 0).toFixed(2),
    );
    const equity = Number((this.paperAccount.cashBalance + this.paperAccount.reservedCapital + unrealizedPnl).toFixed(2));
    return {
      ...this.paperAccount,
      openExposure,
      positionMarketValue,
      unrealizedPnl,
      equity,
    };
  }

  async getPaperState() {
    return {
      account: this.buildAccountSnapshot(),
      positions: this.paperPositions,
      trades: this.paperTrades,
      riskSettings: this.riskSettings,
    };
  }

  private async withPaperLock<T>(userId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.paperLocks.get(userId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const nextChain = prev.then(() => gate);
    this.paperLocks.set(userId, nextChain);
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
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
    idempotencyKey?: string;
    notes?: string;
  }) {
    return this.withPaperLock(params.userId, async () => {
      if (params.idempotencyKey && this.paperOrderKeys.has(params.idempotencyKey)) {
        return { duplicate: true, status: 'FILLED' as const, account: this.buildAccountSnapshot() };
      }
      const todayIst = getIstDateString();
      if (this.paperAccount.dailyResetDate !== todayIst) {
        this.paperAccount.dailyResetDate = todayIst;
        this.paperAccount.dailyRealizedPnl = 0;
        this.paperAccount.tradesToday = 0;
      }
      if (params.quantity % params.instrument.lotSize !== 0) {
        throw new Error(`INVALID_LOT_SIZE: Quantity must be multiple of lot size ${params.instrument.lotSize}.`);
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

      const slip = 0.0005;
      const execPrice = roundToTickStrict(
        params.marketPrice * (params.side === 'BUY' ? 1 + slip : 1 - slip),
        params.instrument.tickSize,
      );

      if (params.orderType === 'LIMIT' && params.limitPrice !== undefined) {
        if (params.side === 'BUY' && execPrice > params.limitPrice) {
          throw new Error(`LIMIT_NOT_MET: Fill price ${execPrice} after slippage exceeds BUY limit ${params.limitPrice}.`);
        }
        if (params.side === 'SELL' && execPrice < params.limitPrice) {
          throw new Error(`LIMIT_NOT_MET: Fill price ${execPrice} after slippage is below SELL limit ${params.limitPrice}.`);
        }
      }
    const oppIdx = this.paperPositions.findIndex(
      (p) => p.instrumentId === params.instrument.id && p.side !== params.side,
    );

    if (oppIdx >= 0) {
      const opp = this.paperPositions[oppIdx];
      if (params.quantity > opp.quantity) {
        throw new Error(`OVERSIZED_CLOSE_ORDER: Cannot close ${params.quantity} when open is ${opp.quantity}.`);
      }
      const closeRatio = params.quantity / opp.quantity;
      const mult = opp.side === 'BUY' ? 1 : -1;
      const grossPnl = Number(((execPrice - opp.avgEntryPrice) * params.quantity * mult).toFixed(2));
      const exitCost = calculateTransactionCosts({ turnover: execPrice * params.quantity, commissionPct: 0.03, slippagePct: 0 });
      const propEntryCost = Number((opp.entryCost * closeRatio).toFixed(4));
      const totalCost = Number((propEntryCost + exitCost).toFixed(2));
      const netPnl = Number((grossPnl - totalCost).toFixed(2));
      const released = Number((opp.reservedCapital * closeRatio).toFixed(2));
      const releasedMargin = Number((opp.usedMargin * closeRatio).toFixed(2));

      this.paperAccount.cashBalance = Number((this.paperAccount.cashBalance + released + grossPnl - exitCost).toFixed(2));
      this.paperAccount.reservedCapital = Number(Math.max(0, this.paperAccount.reservedCapital - released).toFixed(2));
      this.paperAccount.usedMargin = Number(Math.max(0, this.paperAccount.usedMargin - releasedMargin).toFixed(2));
      this.paperAccount.totalCosts = Number((this.paperAccount.totalCosts + exitCost).toFixed(2));
      this.paperAccount.realizedPnl = Number((this.paperAccount.realizedPnl + netPnl).toFixed(2));
      this.paperAccount.dailyRealizedPnl = Number((this.paperAccount.dailyRealizedPnl + netPnl).toFixed(2));
      this.paperAccount.tradesToday += 1;
      this.paperAccount.consecutiveLosses = netPnl < 0 ? this.paperAccount.consecutiveLosses + 1 : 0;

      const trade: PaperTradeSnapshot = {
        id: `pt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        symbol: params.instrument.symbol,
        side: opp.side,
        quantity: params.quantity,
        entryPrice: opp.avgEntryPrice,
        exitPrice: execPrice,
        grossPnl,
        costs: totalCost,
        netPnl,
        exitReason: params.notes ?? 'MANUAL_PAPER_CLOSE',
        openedAt: opp.openedAt,
        closedAt: new Date().toISOString(),
      };
      this.paperTrades.unshift(trade);
      if (params.quantity === opp.quantity) {
        this.paperPositions.splice(oppIdx, 1);
      } else {
        opp.quantity -= params.quantity;
        opp.reservedCapital = Number((opp.reservedCapital - released).toFixed(2));
        opp.usedMargin = Number((opp.usedMargin - releasedMargin).toFixed(2));
        opp.entryCost = Number((opp.entryCost - propEntryCost).toFixed(4));
      }
      if (params.idempotencyKey) this.paperOrderKeys.add(params.idempotencyKey);
      return { status: 'FILLED' as const, trade, account: this.buildAccountSnapshot() };
    }

    if (params.side === 'SELL' && !params.instrument.shortable) {
      throw new Error(`SHORT_NOT_ALLOWED: ${params.instrument.symbol} is not shortable.`);
    }
    if (params.stopLoss !== undefined) {
      if (params.side === 'BUY' && params.stopLoss >= execPrice) {
        throw new Error('INVALID_STOP_LOSS: BUY stop-loss must be below entry.');
      }
      if (params.side === 'SELL' && params.stopLoss <= execPrice) {
        throw new Error('INVALID_STOP_LOSS: SELL stop-loss must be above entry.');
      }
    }
    if (params.targetPrice !== undefined) {
      if (params.side === 'BUY' && params.targetPrice <= execPrice) {
        throw new Error('INVALID_TARGET: BUY target must be above entry.');
      }
      if (params.side === 'SELL' && params.targetPrice >= execPrice) {
        throw new Error('INVALID_TARGET: SELL target must be below entry.');
      }
    }

    const sameSide = this.paperPositions.find(
      (p) => p.instrumentId === params.instrument.id && p.side === params.side,
    );
    const dailyLossPct =
      this.paperAccount.dailyRealizedPnl < 0
        ? (Math.abs(this.paperAccount.dailyRealizedPnl) / this.paperAccount.initialCapital) * 100
        : 0;
    const riskCheck = checkPortfolioRiskLimits({
      dailyRealizedLossPct: dailyLossPct,
      maxDailyLossPct: this.riskSettings.maxDailyLossPct,
      openPositionsCount: sameSide ? this.paperPositions.length - 1 : this.paperPositions.length,
      maxConcurrentPositions: this.riskSettings.maxConcurrentPositions,
      tradesToday: this.paperAccount.tradesToday,
      maxTradesPerSession: this.riskSettings.maxTradesPerSession,
      consecutiveLosses: this.paperAccount.consecutiveLosses,
      consecutiveLossCooldown: this.riskSettings.consecutiveLossCooldown,
    });
    if (!riskCheck.allowed) throw new Error(`RISK_LIMIT_BLOCKED: ${riskCheck.reasons.join(' ')}`);

    const marginMult = params.instrument.segment.includes('FUTURES') ? 0.25 : 1.0;
    const notional = Number((execPrice * params.quantity).toFixed(2));
    const reqCap = Number((notional * marginMult).toFixed(2));
    const entryCost = calculateTransactionCosts({ turnover: notional, commissionPct: 0.03, slippagePct: 0 });
    const currentExposure = this.paperPositions.reduce((s, p) => s + p.avgEntryPrice * p.quantity, 0);
    const maxExposure = this.paperAccount.initialCapital * (this.riskSettings.maxPortfolioExposurePct / 100);
    if (currentExposure + notional > maxExposure) {
      throw new Error(`MAX_EXPOSURE_EXCEEDED: Exposure limit exceeded.`);
    }
    if (reqCap + entryCost > this.paperAccount.cashBalance) {
      throw new Error(`INSUFFICIENT_CAPITAL: Required ₹${(reqCap + entryCost).toFixed(2)} > cash ₹${this.paperAccount.cashBalance.toFixed(2)}.`);
    }

    this.paperAccount.cashBalance = Number((this.paperAccount.cashBalance - reqCap - entryCost).toFixed(2));
    this.paperAccount.reservedCapital = Number((this.paperAccount.reservedCapital + reqCap).toFixed(2));
    this.paperAccount.usedMargin = Number((this.paperAccount.usedMargin + reqCap).toFixed(2));
    this.paperAccount.totalCosts = Number((this.paperAccount.totalCosts + entryCost).toFixed(2));
    this.paperAccount.tradesToday += 1;

    let pos: PaperPositionSnapshot & { instrumentId: string };
    if (sameSide) {
      const totalQty = sameSide.quantity + params.quantity;
      sameSide.avgEntryPrice = Number(
        ((sameSide.avgEntryPrice * sameSide.quantity + execPrice * params.quantity) / totalQty).toFixed(4),
      );
      sameSide.quantity = totalQty;
      sameSide.reservedCapital = Number((sameSide.reservedCapital + reqCap).toFixed(2));
      sameSide.usedMargin = Number((sameSide.usedMargin + reqCap).toFixed(2));
      sameSide.entryCost = Number((sameSide.entryCost + entryCost).toFixed(4));
      pos = sameSide;
    } else {
      pos = {
        id: `pos_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        instrumentId: params.instrument.id,
        symbol: params.instrument.symbol,
        tradingSymbol: params.instrument.tradingSymbol,
        side: params.side,
        quantity: params.quantity,
        avgEntryPrice: execPrice,
        reservedCapital: reqCap,
        usedMargin: reqCap,
        entryCost,
        lastMarkPrice: params.marketPrice,
        stopLoss: params.stopLoss ?? null,
        targetPrice: params.targetPrice ?? null,
        unrealizedPnl: 0,
        openedAt: new Date().toISOString(),
      };
      this.paperPositions.push(pos);
    }
      if (params.idempotencyKey) this.paperOrderKeys.add(params.idempotencyKey);
      return { status: 'FILLED' as const, position: pos, account: this.buildAccountSnapshot() };
    });
  }

  async markPaperPositionsToMarket(userId: string, quotesBySymbol: Map<string, number>) {
    const autoClosedTrades: PaperTradeSnapshot[] = [];
    for (const pos of [...this.paperPositions]) {
      const ltp = quotesBySymbol.get(pos.tradingSymbol) ?? quotesBySymbol.get(pos.symbol);
      if (ltp === undefined || ltp <= 0) continue;
      const hitSl = pos.stopLoss !== null && ((pos.side === 'BUY' && ltp <= pos.stopLoss) || (pos.side === 'SELL' && ltp >= pos.stopLoss));
      const hitTp = pos.targetPrice !== null && ((pos.side === 'BUY' && ltp >= pos.targetPrice) || (pos.side === 'SELL' && ltp <= pos.targetPrice));
      if (hitSl || hitTp) {
        const inst = await this.findInstrument(pos.tradingSymbol);
        if (inst) {
          const res = await this.executePaperOrder({
            userId,
            instrument: inst,
            side: pos.side === 'BUY' ? 'SELL' : 'BUY',
            quantity: pos.quantity,
            orderType: 'MARKET',
            marketPrice: hitSl ? pos.stopLoss! : pos.targetPrice!,
            notes: hitSl ? 'AUTO_STOP_LOSS' : 'AUTO_TARGET_HIT',
          });
          if (res.trade) autoClosedTrades.push(res.trade);
        }
      } else {
        const mult = pos.side === 'BUY' ? 1 : -1;
        pos.lastMarkPrice = ltp;
        pos.unrealizedPnl = Number(((ltp - pos.avgEntryPrice) * pos.quantity * mult).toFixed(2));
      }
    }
    return { autoClosedTrades, account: this.buildAccountSnapshot(), positions: this.paperPositions };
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
    dataSource: string;
  }): Promise<BacktestSnapshot> {
    const rec: BacktestSnapshot = {
      id: `bt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: params.name,
      symbol: params.symbol,
      timeframe: params.timeframe,
      higherTimeframe: params.higherTimeframe,
      startDate: params.startDate.toISOString(),
      endDate: params.endDate.toISOString(),
      status: 'RUNNING',
      dataSource: params.dataSource,
      strategyVersionId: params.strategyVersionId,
      createdAt: new Date().toISOString(),
      trades: [],
      metrics: {},
    };
    this.backtests.unshift(rec);
    return rec;
  }

  async completeBacktestResult(params: {
    backtestId: string;
    instrumentId: string;
    symbol: string;
    dataSource: string;
    coverage?: Record<string, unknown>;
    trades: Array<Record<string, unknown>>;
    metrics: Record<string, unknown>;
  }): Promise<BacktestSnapshot> {
    const idx = this.backtests.findIndex((b) => b.id === params.backtestId);
    if (idx < 0) {
      throw new Error(`Backtest ${params.backtestId} not found`);
    }
    const updated: BacktestSnapshot = {
      ...this.backtests[idx],
      status: 'COMPLETED',
      dataSource: params.dataSource,
      coverage: params.coverage,
      trades: params.trades,
      metrics: params.metrics,
    };
    this.backtests[idx] = updated;
    return updated;
  }

  async failBacktestResult(backtestId: string, errorMessage: string): Promise<void> {
    const idx = this.backtests.findIndex((b) => b.id === backtestId);
    if (idx >= 0) {
      this.backtests[idx] = {
        ...this.backtests[idx],
        status: 'FAILED',
        metrics: { error: errorMessage },
      };
    }
  }

  async saveBacktestResult(params: {
    strategyVersionId?: string;
    name: string;
    symbol: string;
    timeframe: Timeframe;
    higherTimeframe: Timeframe;
    startDate: Date;
    endDate: Date;
    dataSource: string;
    coverage?: Record<string, unknown>;
    trades: Array<Record<string, unknown>>;
    metrics: Record<string, unknown>;
  }): Promise<BacktestSnapshot> {
    const rec: BacktestSnapshot = {
      id: `bt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: params.name,
      symbol: params.symbol,
      timeframe: params.timeframe,
      higherTimeframe: params.higherTimeframe,
      startDate: params.startDate.toISOString(),
      endDate: params.endDate.toISOString(),
      status: 'COMPLETED',
      dataSource: params.dataSource,
      strategyVersionId: params.strategyVersionId,
      createdAt: new Date().toISOString(),
      coverage: params.coverage,
      trades: params.trades,
      metrics: params.metrics,
    };
    this.backtests.unshift(rec);
    return rec;
  }

  async listBacktests(): Promise<BacktestSnapshot[]> {
    return this.backtests;
  }

  async getBacktestById(id: string): Promise<BacktestSnapshot | null> {
    return this.backtests.find((b) => b.id === id) ?? null;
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
    const rec = {
      id: `brk_${Date.now()}`,
      userId: params.userId,
      provider: params.provider,
      label: params.label,
      clientCode: params.clientCode,
      encryptedCredentials: params.encryptedCredentials,
      encryptedTokens: params.encryptedTokens,
      expiresAt: params.expiresAt,
      connected: true,
      wsConnected: false,
      readOnly: true,
      lastError: null,
      updatedAt: new Date().toISOString(),
    };
    this.brokers = [rec, ...this.brokers.filter((b) => b.provider !== params.provider)];
    const { encryptedCredentials: _c, encryptedTokens: _t, expiresAt: _e, userId: _u, ...safe } = rec;
    return safe;
  }

  async getActiveAngelOneAccount() {
    const b = this.brokers.find((x) => x.provider === 'ANGEL_ONE' && x.connected);
    if (!b) return null;
    return {
      id: b.id,
      userId: b.userId,
      clientCode: b.clientCode,
      encryptedCredentials: b.encryptedCredentials,
      encryptedTokens: b.encryptedTokens,
      expiresAt: b.expiresAt,
    };
  }

  async updateBrokerSessionState(accountId: string, patch: { connected: boolean; wsConnected: boolean; lastError?: string | null }) {
    const b = this.brokers.find((x) => x.id === accountId);
    if (b) {
      b.connected = patch.connected;
      b.wsConnected = patch.wsConnected;
      if (patch.lastError !== undefined) b.lastError = patch.lastError;
    }
  }

  async disconnectBrokers(): Promise<void> {
    for (const b of this.brokers) {
      b.connected = false;
      b.wsConnected = false;
    }
  }

  async listBrokers(): Promise<BrokerRecordSafe[]> {
    return this.brokers.map(({ encryptedCredentials: _c, encryptedTokens: _t, expiresAt: _e, userId: _u, ...safe }) => safe);
  }

  async getNotificationSettings(): Promise<NotificationSettingsSnapshot> {
    return this.notifSettings;
  }

  async updateNotificationSettings(_userId: string, patch: Partial<NotificationSettingsSnapshot>) {
    this.notifSettings = { ...this.notifSettings, ...patch };
    return this.notifSettings;
  }

  async checkPersistentNotificationGate(params: {
    dedupeKey: string;
    symbolKey: string;
    strategySlug: string;
    cooldownMinutes: number;
  }) {
    if (this.notifications.some((n) => n.dedupeKey === params.dedupeKey)) {
      return { allowed: false, reason: 'Duplicate notification suppressed' };
    }
    if (params.cooldownMinutes > 0) {
      const cutoff = Date.now() - params.cooldownMinutes * 60_000;
      const recent = this.notifications.find(
        (n) =>
          n.symbolKey === params.symbolKey &&
          n.strategySlug === params.strategySlug &&
          n.status === 'SENT' &&
          Date.parse(n.createdAt) >= cutoff,
      );
      if (recent) return { allowed: false, reason: `Cooldown active (${params.cooldownMinutes}m)` };
    }
    return { allowed: true };
  }

  async recordNotification(params: {
    userId: string;
    channel: 'IN_APP' | 'EMAIL' | 'TELEGRAM' | 'FCM';
    status: 'PENDING' | 'SENT' | 'FAILED' | 'SKIPPED_DUPLICATE';
    dedupeKey: string;
    symbolKey?: string;
    strategySlug?: string;
    title: string;
    body: string;
    lastError?: string;
  }): Promise<NotificationRecordSafe> {
    const rec = {
      id: `notif_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      userId: params.userId,
      channel: params.channel,
      status: params.status,
      dedupeKey: params.dedupeKey,
      symbolKey: params.symbolKey,
      strategySlug: params.strategySlug,
      title: params.title,
      body: params.body,
      lastError: params.lastError ?? null,
      createdAt: new Date().toISOString(),
      read: false,
    };
    this.notifications.unshift(rec);
    return rec;
  }

  async listNotifications(_userId: string, limit = 50): Promise<NotificationRecordSafe[]> {
    return this.notifications.slice(0, limit);
  }

  async recordAudit(): Promise<void> {}
}
