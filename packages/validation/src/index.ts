import { z } from 'zod';
import { isValidTimeframePair } from '@tradepulse/shared';

export const TimeframeSchema = z.enum(['M1', 'M3', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1']);
export const TradingModeSchema = z.enum(['SCALPING', 'INTRADAY', 'SWING', 'POSITIONAL']);
export const SignalTypeSchema = z.enum([
  'LONG_ENTRY',
  'SHORT_ENTRY',
  'LONG_EXIT',
  'SHORT_EXIT',
  'HOLD',
  'WAIT',
]);

export const LoginRequestSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8).max(128),
});

export const StrategyWeightsSchema = z
  .object({
    emaTrend: z.number().int().min(0).max(100),
    rsiMomentum: z.number().int().min(0).max(100),
    macdConfirmation: z.number().int().min(0).max(100),
    supertrend: z.number().int().min(0).max(100),
    vwap: z.number().int().min(0).max(100),
    volumeConfirmation: z.number().int().min(0).max(100),
    supportResistance: z.number().int().min(0).max(100),
    higherTimeframeTrend: z.number().int().min(0).max(100),
  })
  .strict()
  .refine(
    (w) =>
      w.emaTrend +
        w.rsiMomentum +
        w.macdConfirmation +
        w.supertrend +
        w.vwap +
        w.volumeConfirmation +
        w.supportResistance +
        w.higherTimeframeTrend ===
      100,
    { message: 'Strategy weights must sum to exactly 100.' },
  );

export const CreateStrategySchema = z.object({
  name: z.string().min(3).max(100),
  slug: z
    .string()
    .min(3)
    .max(64)
    .regex(/^[a-z0-9-]+$/),
  description: z.string().max(1000).optional(),
  tradingMode: TradingModeSchema,
  weights: StrategyWeightsSchema,
  minScore: z.number().int().min(40).max(95).default(70),
  minScoreGap: z.number().int().min(5).max(50).default(20),
  minRiskReward: z.number().min(1).max(10).default(1.5),
});

export const BrokerConnectSchema = z.object({
  provider: z.enum(['ANGEL_ONE', 'ZERODHA', 'UPSTOX', 'DHAN', 'BINANCE']),
  label: z.string().min(2).max(64),
  apiKey: z.string().min(4).max(256),
  clientCode: z.string().min(2).max(64),
  mpin: z.string().min(4).max(64).optional(),
  totpSecret: z.string().min(8).max(128).optional(),
  apiSecret: z.string().min(4).max(256).optional(),
  accessToken: z.string().min(4).max(1024).optional(),
});

export const TradingViewWebhookSchema = z
  .object({
    secret: z.string().optional(),
    source: z.literal('TRADINGVIEW').default('TRADINGVIEW'),
    strategyVersion: z.string().min(1).max(32),
    symbol: z.string().min(1).max(64),
    exchange: z.string().min(1).max(32).default('NSE'),
    timeframe: z.string().min(1).max(16),
    higherTimeframe: z.string().min(1).max(16).optional(),
    signalType: SignalTypeSchema,
    displayLabel: z.enum(['BUY', 'SELL', 'EXIT', 'HOLD', 'WAIT']),
    candleTimestamp: z.number().int().positive().optional(),
    candleOpenTimestamp: z.number().int().positive().optional(),
    candleCloseTimestamp: z.number().int().positive().optional(),
    alertGeneratedAt: z.number().int().positive().optional(),
    entryPrice: z.number().positive().finite(),
    stopLoss: z.number().nonnegative().finite().optional(),
    target1: z.number().nonnegative().finite().optional(),
    target2: z.number().nonnegative().finite().optional(),
    target3: z.number().nonnegative().finite().optional(),
    bullishScore: z.number().int().min(0).max(100),
    bearishScore: z.number().int().min(0).max(100),
    marketCondition: z.string().min(1).max(64),
  })
  .refine(
    (d) =>
      d.candleOpenTimestamp !== undefined ||
      d.candleTimestamp !== undefined,
    { message: 'Either candleOpenTimestamp or candleTimestamp is required.' },
  )
  .refine(
    (d) =>
      d.candleOpenTimestamp === undefined ||
      d.candleCloseTimestamp === undefined ||
      d.candleOpenTimestamp <= d.candleCloseTimestamp,
    { message: 'candleOpenTimestamp must be <= candleCloseTimestamp.' },
  );

export const PaperOrderRequestSchema = z.object({
  symbol: z.string().min(1).max(64),
  side: z.enum(['BUY', 'SELL']),
  quantity: z.number().int().positive(),
  orderType: z.enum(['MARKET', 'LIMIT']).default('MARKET'),
  limitPrice: z.number().positive().finite().optional(),
  requestedPrice: z.number().positive().finite().optional(),
  stopLoss: z.number().positive().finite().optional(),
  targetPrice: z.number().positive().finite().optional(),
  signalId: z.string().optional(),
  idempotencyKey: z.string().min(4).max(128).optional(),
  notes: z.string().max(500).optional(),
});

export const BacktestRequestSchema = z
  .object({
    name: z.string().min(3).max(100),
    symbol: z.string().min(1).max(64),
    strategyId: z.string().optional(),
    timeframe: TimeframeSchema,
    higherTimeframe: TimeframeSchema,
    startDate: z.string().datetime(),
    endDate: z.string().datetime(),
    initialCapital: z.number().positive().finite().default(1_000_000),
    commissionPct: z.number().min(0).max(2).finite().default(0.03),
    slippagePct: z.number().min(0).max(2).finite().default(0.05),
    riskPerTradePct: z.number().positive().max(10).finite().optional(),
    minScore: z.number().int().min(40).max(95).default(70),
    minScoreGap: z.number().int().min(0).max(60).optional(),
    minRiskReward: z.number().min(1).max(10).finite().optional(),
    slMethod: z.enum(['ATR', 'SWING', 'PERCENTAGE']).optional(),
    atrSlMultiplier: z.number().min(0.5).max(5).finite().default(1.5),
    pctStopLoss: z.number().min(0.1).max(15).finite().optional(),
    targetRMultiple: z.number().min(1).max(5).finite().default(2.0),
    allowShort: z.boolean().default(true),
    trailingStop: z.boolean().optional(),
    breakEvenAt1R: z.boolean().optional(),
    useSessionFilter: z.boolean().optional(),
    sessionWindow: z.string().regex(/^\d{4}-\d{4}$/).optional(),
    splits: z.number().int().min(2).max(12).default(3),
    inSampleRatio: z.number().min(0.4).max(0.9).finite().default(0.7),
    useWalkForward: z.boolean().default(false),
    async: z.boolean().default(false),
  })
  .strict()
  .refine((d) => Date.parse(d.startDate) < Date.parse(d.endDate), {
    message: 'startDate must be strictly earlier than endDate.',
    path: ['startDate'],
  })
  .refine((d) => isValidTimeframePair(d.timeframe, d.higherTimeframe), {
    message: 'higherTimeframe must be a valid timeframe strictly higher than chart timeframe.',
    path: ['higherTimeframe'],
  });

export const NotificationSettingsUpdateSchema = z.object({
  emailEnabled: z.boolean().optional(),
  emailAddress: z.string().email().nullable().optional(),
  telegramEnabled: z.boolean().optional(),
  telegramChatId: z.string().max(64).nullable().optional(),
  fcmEnabled: z.boolean().optional(),
  fcmToken: z.string().max(512).nullable().optional(),
  inAppEnabled: z.boolean().optional(),
  minScore: z.number().int().min(0).max(100).optional(),
  cooldownMinutes: z.number().int().min(0).max(1440).optional(),
});

export const AngelOneLoginResponseSchema = z.object({
  status: z.boolean(),
  message: z.string(),
  errorcode: z.string().optional(),
  data: z
    .object({
      jwtToken: z.string(),
      refreshToken: z.string(),
      feedToken: z.string(),
    })
    .nullable()
    .optional(),
});

export const AngelOneCandleResponseSchema = z.object({
  status: z.boolean(),
  message: z.string(),
  errorcode: z.string().optional(),
  data: z
    .array(z.tuple([z.string(), z.number(), z.number(), z.number(), z.number(), z.number()]))
    .nullable()
    .optional(),
});
