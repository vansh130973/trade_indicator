import {
  DEFAULT_STRATEGY_SPEC,
  hashPassword,
  type DataSourceMode,
  type EvaluatedSignal,
  type InstrumentSpec,
  type StrategySpec,
} from '@tradepulse/shared';

export interface StoredSignalRecord extends EvaluatedSignal {
  id: string;
  symbol: string;
  tradingSymbol: string;
}

export interface StoredScannerRow {
  id: string;
  symbol: string;
  tradingSymbol: string;
  price: number;
  changePct: number;
  signalType: EvaluatedSignal['signalType'];
  displayLabel: EvaluatedSignal['displayLabel'];
  score: number;
  scoreClassification: EvaluatedSignal['scoreClassification'];
  marketCondition: EvaluatedSignal['marketCondition'];
  entryPrice: number;
  stopLoss: number | null;
  target1: number | null;
  target2: number | null;
  target3: number | null;
  riskRewardRatio: number | null;
  timeframe: string;
  detectedAt: number;
  dataSource: DataSourceMode;
  strategyVersion: string;
  explanation: string;
}

export interface PaperPositionRecord {
  id: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  quantity: number;
  avgEntryPrice: number;
  stopLoss: number | null;
  targetPrice: number | null;
  unrealizedPnl: number;
  openedAt: string;
}

export interface PaperTradeRecord {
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
  notes?: string;
  openedAt: string;
  closedAt: string;
}

export interface BacktestRecord {
  id: string;
  name: string;
  symbol: string;
  timeframe: string;
  higherTimeframe: string;
  status: 'COMPLETED' | 'FAILED';
  dataSource: string;
  createdAt: string;
  trades: Array<Record<string, unknown>>;
  metrics: Record<string, unknown>;
}

export interface NotificationRecord {
  id: string;
  channel: 'IN_APP' | 'EMAIL' | 'TELEGRAM' | 'FCM';
  status: string;
  dedupeKey: string;
  title: string;
  body: string;
  createdAt: string;
  read: boolean;
}

export interface BrokerRecord {
  id: string;
  provider: string;
  label: string;
  clientCode: string;
  encryptedCredentials: string;
  connected: boolean;
  wsConnected: boolean;
  readOnly: true;
  lastError: string | null;
  updatedAt: string;
}

export interface AuditLogRecord {
  id: string;
  userId: string;
  action: string;
  resource: string;
  details?: Record<string, unknown>;
  createdAt: string;
}

export class PlatformMemoryStore {
  readonly adminUser = {
    id: 'usr_admin_1',
    email: process.env.ADMIN_EMAIL ?? 'admin@tradepulse.local',
    displayName: 'TradePulse Admin',
    role: 'ADMIN' as const,
    passwordHash: hashPassword(process.env.ADMIN_PASSWORD ?? 'ChangeMeStrong!2026'),
  };

  readonly instruments: InstrumentSpec[] = [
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
    { id: 'inst_sbin', exchangeCode: 'NSE', symbol: 'SBIN', tradingSymbol: 'SBIN-EQ', name: 'State Bank of India', segment: 'EQUITY', instrumentToken: '3045', tickSize: 0.05, lotSize: 1, shortable: true, hasVolume: true, hasVwap: true, timezone: 'Asia/Kolkata', currency: 'INR' },
    { id: 'inst_bharti', exchangeCode: 'NSE', symbol: 'BHARTIARTL', tradingSymbol: 'BHARTIARTL-EQ', name: 'Bharti Airtel Ltd', segment: 'EQUITY', instrumentToken: '10604', tickSize: 0.05, lotSize: 1, shortable: true, hasVolume: true, hasVwap: true, timezone: 'Asia/Kolkata', currency: 'INR' },
  ];

  strategies: Array<{ id: string; name: string; slug: string; spec: StrategySpec; validated: boolean }> = [
    {
      id: 'strat_v1',
      name: 'TradePulse X Universal Smart Signal',
      slug: 'tradepulse-x-universal-v1',
      spec: structuredClone(DEFAULT_STRATEGY_SPEC),
      validated: true,
    },
  ];

  signals: StoredSignalRecord[] = [];
  scannerResults: StoredScannerRow[] = [];
  backtests: BacktestRecord[] = [];
  brokers: BrokerRecord[] = [];
  notifications: NotificationRecord[] = [];
  webhookKeys = new Set<string>();
  auditLogs: AuditLogRecord[] = [];

  notificationSettings = {
    emailEnabled: false,
    emailAddress: null as string | null,
    telegramEnabled: false,
    telegramChatId: null as string | null,
    fcmEnabled: false,
    fcmToken: null as string | null,
    inAppEnabled: true,
    minScore: 70,
    cooldownMinutes: 15,
  };

  paperAccount = {
    id: 'paper_1',
    currency: 'INR',
    initialCapital: 1_000_000,
    cashBalance: 1_000_000,
    realizedPnl: 0,
  };
  paperPositions: PaperPositionRecord[] = [];
  paperTrades: PaperTradeRecord[] = [];

  riskSettings = {
    maxRiskPerTradePct: 1.0,
    maxDailyLossPct: 3.0,
    maxPortfolioExposurePct: 25.0,
    maxConcurrentPositions: 5,
    maxTradesPerSession: 8,
    consecutiveLossCooldown: 3,
    minRiskReward: 1.5,
  };

  recordAudit(userId: string, action: string, resource: string, details?: Record<string, unknown>): void {
    this.auditLogs.unshift({
      id: `aud_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      userId,
      action,
      resource,
      details,
      createdAt: new Date().toISOString(),
    });
    if (this.auditLogs.length > 500) this.auditLogs.pop();
  }
}
