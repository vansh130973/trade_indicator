import type {
  Candle,
  DataSourceMode,
  EvaluatedSignal,
  InstrumentSpec,
  StrategySpec,
  Timeframe,
} from '@tradepulse/shared';
import type { EvaluatedSignalWithEvents } from '@tradepulse/strategy-engine';

export interface UserRecord {
  id: string;
  email: string;
  displayName: string;
  role: 'ADMIN' | 'USER';
  passwordHash: string;
}

export interface SessionRecord {
  id: string;
  userId: string;
  jti: string;
  expiresAt: Date;
  revokedAt: Date | null;
}

export interface StoredSignalRecord extends EvaluatedSignal {
  id: string;
  symbol: string;
  tradingSymbol: string;
}

export interface PaperAccountSnapshot {
  id: string;
  currency: string;
  initialCapital: number;
  cashBalance: number;
  reservedCapital: number;
  usedMargin: number;
  openExposure: number;
  positionMarketValue: number;
  totalCosts: number;
  realizedPnl: number;
  unrealizedPnl: number;
  dailyRealizedPnl: number;
  dailyResetDate: string | null;
  tradesToday: number;
  consecutiveLosses: number;
  equity: number;
}

export interface PaperPositionSnapshot {
  id: string;
  symbol: string;
  tradingSymbol: string;
  side: 'BUY' | 'SELL';
  quantity: number;
  avgEntryPrice: number;
  reservedCapital: number;
  usedMargin: number;
  entryCost: number;
  lastMarkPrice: number | null;
  stopLoss: number | null;
  targetPrice: number | null;
  unrealizedPnl: number;
  openedAt: string;
}

export interface PaperTradeSnapshot {
  id: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  quantity: number;
  entryPrice: number;
  exitPrice: number;
  grossPnl: number;
  costs: number;
  netPnl: number;
  exitReason: string;
  openedAt: string;
  closedAt: string;
}

export interface RiskSettingsSnapshot {
  maxRiskPerTradePct: number;
  maxDailyLossPct: number;
  maxPortfolioExposurePct: number;
  maxConcurrentPositions: number;
  maxTradesPerSession: number;
  consecutiveLossCooldown: number;
  minRiskReward: number;
}

export interface BrokerRecordSafe {
  id: string;
  provider: string;
  label: string;
  clientCode: string;
  connected: boolean;
  wsConnected: boolean;
  readOnly: boolean;
  lastError: string | null;
  updatedAt: string;
}

export interface NotificationRecordSafe {
  id: string;
  channel: 'IN_APP' | 'EMAIL' | 'TELEGRAM' | 'FCM';
  status: string;
  dedupeKey: string;
  title: string;
  body: string;
  lastError?: string | null;
  createdAt: string;
  read: boolean;
}

export interface NotificationSettingsSnapshot {
  emailEnabled: boolean;
  emailAddress: string | null;
  telegramEnabled: boolean;
  telegramChatId: string | null;
  fcmEnabled: boolean;
  fcmToken: string | null;
  inAppEnabled: boolean;
  minScore: number;
  cooldownMinutes: number;
}

export interface BacktestSnapshot {
  id: string;
  name: string;
  symbol: string;
  timeframe: string;
  higherTimeframe: string;
  startDate: string;
  endDate: string;
  status: string;
  dataSource: string;
  strategyVersionId?: string;
  createdAt: string;
  coverage?: Record<string, unknown>;
  trades: Array<Record<string, unknown>>;
  metrics: Record<string, unknown>;
}

export interface PlatformRepository {
  readonly kind: 'mysql' | 'memory';
  ping(): Promise<boolean>;
  ensureBootstrapAdmin(email: string, password: string): Promise<UserRecord>;
  findUserByEmail(email: string): Promise<UserRecord | null>;
  createSession(params: {
    userId: string;
    jti: string;
    expiresAt: Date;
    ipAddress?: string;
    userAgent?: string;
  }): Promise<SessionRecord>;
  getValidSession(jti: string): Promise<SessionRecord | null>;
  revokeSession(jti: string): Promise<void>;

  listInstruments(query?: string, segment?: string): Promise<InstrumentSpec[]>;
  findInstrument(symbolOrTradingSymbol: string): Promise<InstrumentSpec | null>;
  getExchangeHolidays(exchangeCode: string): Promise<string[]>;
  upsertCandles(instrumentId: string, timeframe: Timeframe, candles: Candle[]): Promise<void>;
  getHistoricalCandlesFromDb(params: {
    instrumentId: string;
    timeframe: Timeframe;
    fromUtcMs: number;
    toUtcMs: number;
  }): Promise<Candle[]>;

  listStrategies(): Promise<Array<{ id: string; versionId: string; name: string; slug: string; spec: StrategySpec; validated: boolean }>>;
  createStrategy(userId: string, input: {
    name: string;
    slug: string;
    description?: string;
    spec: StrategySpec;
  }): Promise<{ id: string; versionId: string; name: string; slug: string; spec: StrategySpec; validated: boolean }>;
  updateStrategy(id: string, patch: { minScore?: number; minRiskReward?: number; allowShort?: boolean }): Promise<{ id: string; versionId: string; name: string; slug: string; spec: StrategySpec; validated: boolean } | null>;

  persistSignal(instrument: InstrumentSpec, strategyVersionId: string, signal: EvaluatedSignalWithEvents): Promise<StoredSignalRecord | null>;
  listSignals(params?: { symbol?: string; limit?: number; offset?: number }): Promise<{ signals: StoredSignalRecord[]; total: number }>;
  getSignalById(id: string): Promise<StoredSignalRecord | null>;

  hasWebhookBeenProcessed(idempotencyKey: string): Promise<boolean>;
  recordWebhookEvent(params: {
    source: string;
    idempotencyKey: string;
    eventTimestamp: Date;
    signatureValid: boolean;
    payload: Record<string, unknown>;
    processed: boolean;
    error?: string;
  }): Promise<void>;

  getPaperState(userId: string): Promise<{
    account: PaperAccountSnapshot;
    positions: PaperPositionSnapshot[];
    trades: PaperTradeSnapshot[];
    riskSettings: RiskSettingsSnapshot;
  }>;
  executePaperOrder(params: {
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
  }): Promise<{
    duplicate?: boolean;
    status: 'FILLED';
    position?: PaperPositionSnapshot;
    trade?: PaperTradeSnapshot;
    account: PaperAccountSnapshot;
  }>;
  markPaperPositionsToMarket(userId: string, quotesBySymbol: Map<string, number>): Promise<{
    autoClosedTrades: PaperTradeSnapshot[];
    account: PaperAccountSnapshot;
    positions: PaperPositionSnapshot[];
  }>;

  createPendingBacktest(params: {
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
  }): Promise<BacktestSnapshot>;
  completeBacktestResult(params: {
    backtestId: string;
    instrumentId: string;
    symbol: string;
    dataSource: DataSourceMode | string;
    coverage?: Record<string, unknown>;
    trades: Array<Record<string, unknown>>;
    metrics: Record<string, unknown>;
  }): Promise<BacktestSnapshot>;
  failBacktestResult(backtestId: string, errorMessage: string): Promise<void>;
  saveBacktestResult(params: {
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
  }): Promise<BacktestSnapshot>;
  listBacktests(userId: string): Promise<BacktestSnapshot[]>;
  getBacktestById(id: string): Promise<BacktestSnapshot | null>;

  saveBrokerConnection(params: {
    userId: string;
    provider: 'ANGEL_ONE';
    label: string;
    clientCode: string;
    encryptedCredentials: string;
    encryptedTokens: string;
    expiresAt: Date;
  }): Promise<BrokerRecordSafe>;
  getActiveAngelOneAccount(): Promise<{
    id: string;
    userId: string;
    clientCode: string;
    encryptedCredentials: string;
    encryptedTokens: string | null;
    expiresAt: Date | null;
  } | null>;
  updateBrokerSessionState(accountId: string, patch: {
    connected: boolean;
    wsConnected: boolean;
    encryptedTokens?: string;
    expiresAt?: Date;
    lastHeartbeatAt?: Date;
    lastError?: string | null;
  }): Promise<void>;
  disconnectBrokers(userId: string): Promise<void>;
  listBrokers(userId: string): Promise<BrokerRecordSafe[]>;

  getNotificationSettings(userId: string): Promise<NotificationSettingsSnapshot>;
  updateNotificationSettings(userId: string, patch: Partial<NotificationSettingsSnapshot>): Promise<NotificationSettingsSnapshot>;
  checkPersistentNotificationGate(params: {
    userId: string;
    dedupeKey: string;
    symbolKey: string;
    strategySlug: string;
    cooldownMinutes: number;
  }): Promise<{ allowed: boolean; reason?: string }>;
  recordNotification(params: {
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
  }): Promise<NotificationRecordSafe>;
  listNotifications(userId: string, limit?: number): Promise<NotificationRecordSafe[]>;

  recordAudit(userId: string | null, action: string, resource: string, details?: Record<string, unknown>): Promise<void>;
}
