import crypto from 'node:crypto';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

function hashPasswordScrypt(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

async function main(): Promise<void> {
  const adminEmail = process.env.ADMIN_EMAIL ?? 'admin@tradepulse.local';
  const adminPassword = process.env.ADMIN_PASSWORD ?? 'ChangeMeStrong!2026';

  const admin = await prisma.user.upsert({
    where: { email: adminEmail },
    update: {},
    create: {
      email: adminEmail,
      passwordHash: hashPasswordScrypt(adminPassword),
      displayName: 'TradePulse Admin',
      role: 'ADMIN',
      isActive: true,
    },
  });

  await prisma.userSetting.upsert({
    where: { userId: admin.id },
    update: {},
    create: {
      userId: admin.id,
      theme: 'dark',
      defaultTradingMode: 'INTRADAY',
      defaultTimeframe: 'M5',
      higherTimeframe: 'M15',
      timezone: 'Asia/Kolkata',
      demoMode: true,
      commercialDisabled: true,
    },
  });

  await prisma.notificationSetting.upsert({
    where: { userId: admin.id },
    update: {},
    create: {
      userId: admin.id,
      inAppEnabled: true,
      emailEnabled: false,
      telegramEnabled: false,
      fcmEnabled: false,
      minScore: 70,
      cooldownMinutes: 15,
      enabledEvents: ['LONG_ENTRY', 'SHORT_ENTRY', 'LONG_EXIT', 'SHORT_EXIT'],
    },
  });

  const existingRisk = await prisma.riskSetting.findFirst({ where: { userId: admin.id } });
  if (!existingRisk) {
    await prisma.riskSetting.create({
      data: {
        userId: admin.id,
        name: 'Default Conservative',
        maxRiskPerTradePct: 1.0,
        maxDailyLossPct: 3.0,
        maxPortfolioExposurePct: 25.0,
        maxConcurrentPositions: 5,
        maxTradesPerSession: 8,
        consecutiveLossCooldown: 3,
        minRiskReward: 1.5,
        stopLossMethod: 'ATR',
        atrMultiplier: 1.5,
        trailingStopEnabled: true,
        breakEvenAt1R: true,
        isActive: true,
      },
    });
  }

  const existingPaper = await prisma.paperTradingAccount.findFirst({ where: { userId: admin.id } });
  if (!existingPaper) {
    await prisma.paperTradingAccount.create({
      data: {
        userId: admin.id,
        name: 'Default INR Paper Account',
        currency: 'INR',
        initialCapital: 1000000,
        cashBalance: 1000000,
        realizedPnl: 0,
        isActive: true,
      },
    });
  }

  // Exchanges
  const nse = await prisma.exchange.upsert({
    where: { code: 'NSE' },
    update: {},
    create: {
      code: 'NSE',
      name: 'National Stock Exchange of India',
      country: 'IN',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
    },
  });

  const bse = await prisma.exchange.upsert({
    where: { code: 'BSE' },
    update: {},
    create: {
      code: 'BSE',
      name: 'Bombay Stock Exchange',
      country: 'IN',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
    },
  });

  const nfo = await prisma.exchange.upsert({
    where: { code: 'NFO' },
    update: {},
    create: {
      code: 'NFO',
      name: 'NSE Futures & Options',
      country: 'IN',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
    },
  });

  await prisma.marketSession.upsert({
    where: { exchangeId_name: { exchangeId: nse.id, name: 'REGULAR' } },
    update: {},
    create: {
      exchangeId: nse.id,
      name: 'REGULAR',
      preOpenStart: '09:00',
      marketOpenTime: '09:15',
      marketCloseTime: '15:30',
      daysOfWeek: '1,2,3,4,5',
    },
  });

  await prisma.marketSession.upsert({
    where: { exchangeId_name: { exchangeId: bse.id, name: 'REGULAR' } },
    update: {},
    create: {
      exchangeId: bse.id,
      name: 'REGULAR',
      preOpenStart: '09:00',
      marketOpenTime: '09:15',
      marketCloseTime: '15:30',
      daysOfWeek: '1,2,3,4,5',
    },
  });

  await prisma.marketSession.upsert({
    where: { exchangeId_name: { exchangeId: nfo.id, name: 'REGULAR' } },
    update: {},
    create: {
      exchangeId: nfo.id,
      name: 'REGULAR',
      preOpenStart: '09:00',
      marketOpenTime: '09:15',
      marketCloseTime: '15:30',
      daysOfWeek: '1,2,3,4,5',
    },
  });

  // Initial NSE Indices & Equities (tokens follow standard Angel One master schema placeholders until synced)
  const seedInstruments = [
    { exchangeId: nse.id, symbol: 'NIFTY 50', tradingSymbol: 'NIFTY', name: 'NIFTY 50 Index', segment: 'INDEX' as const, instrumentToken: '99926000', tickSize: 0.05, lotSize: 75, shortable: false, hasVolume: false, hasVwap: false },
    { exchangeId: nse.id, symbol: 'BANK NIFTY', tradingSymbol: 'BANKNIFTY', name: 'NIFTY Bank Index', segment: 'INDEX' as const, instrumentToken: '99926009', tickSize: 0.05, lotSize: 30, shortable: false, hasVolume: false, hasVwap: false },
    { exchangeId: nse.id, symbol: 'FINNIFTY', tradingSymbol: 'FINNIFTY', name: 'NIFTY Financial Services Index', segment: 'INDEX' as const, instrumentToken: '99926037', tickSize: 0.05, lotSize: 65, shortable: false, hasVolume: false, hasVwap: false },
    { exchangeId: nse.id, symbol: 'MIDCPNIFTY', tradingSymbol: 'MIDCPNIFTY', name: 'NIFTY Midcap Select Index', segment: 'INDEX' as const, instrumentToken: '99926074', tickSize: 0.05, lotSize: 120, shortable: false, hasVolume: false, hasVwap: false },
    { exchangeId: bse.id, symbol: 'SENSEX', tradingSymbol: 'SENSEX', name: 'S&P BSE SENSEX Index', segment: 'INDEX' as const, instrumentToken: '99919000', tickSize: 0.05, lotSize: 20, shortable: false, hasVolume: false, hasVwap: false },
    { exchangeId: nse.id, symbol: 'RELIANCE', tradingSymbol: 'RELIANCE-EQ', name: 'Reliance Industries Ltd', segment: 'EQUITY' as const, instrumentToken: '2885', tickSize: 0.05, lotSize: 1, shortable: true, hasVolume: true, hasVwap: true },
    { exchangeId: nse.id, symbol: 'TCS', tradingSymbol: 'TCS-EQ', name: 'Tata Consultancy Services Ltd', segment: 'EQUITY' as const, instrumentToken: '11536', tickSize: 0.05, lotSize: 1, shortable: true, hasVolume: true, hasVwap: true },
    { exchangeId: nse.id, symbol: 'HDFCBANK', tradingSymbol: 'HDFCBANK-EQ', name: 'HDFC Bank Ltd', segment: 'EQUITY' as const, instrumentToken: '1333', tickSize: 0.05, lotSize: 1, shortable: true, hasVolume: true, hasVwap: true },
    { exchangeId: nse.id, symbol: 'INFY', tradingSymbol: 'INFY-EQ', name: 'Infosys Ltd', segment: 'EQUITY' as const, instrumentToken: '1594', tickSize: 0.05, lotSize: 1, shortable: true, hasVolume: true, hasVwap: true },
    { exchangeId: nse.id, symbol: 'ICICIBANK', tradingSymbol: 'ICICIBANK-EQ', name: 'ICICI Bank Ltd', segment: 'EQUITY' as const, instrumentToken: '4963', tickSize: 0.05, lotSize: 1, shortable: true, hasVolume: true, hasVwap: true },
    { exchangeId: nse.id, symbol: 'SBIN', tradingSymbol: 'SBIN-EQ', name: 'State Bank of India', segment: 'EQUITY' as const, instrumentToken: '3045', tickSize: 0.05, lotSize: 1, shortable: true, hasVolume: true, hasVwap: true },
    { exchangeId: nse.id, symbol: 'BHARTIARTL', tradingSymbol: 'BHARTIARTL-EQ', name: 'Bharti Airtel Ltd', segment: 'EQUITY' as const, instrumentToken: '10604', tickSize: 0.05, lotSize: 1, shortable: true, hasVolume: true, hasVwap: true },
    { exchangeId: nse.id, symbol: 'ITC', tradingSymbol: 'ITC-EQ', name: 'ITC Ltd', segment: 'EQUITY' as const, instrumentToken: '1660', tickSize: 0.05, lotSize: 1, shortable: true, hasVolume: true, hasVwap: true },
    { exchangeId: nse.id, symbol: 'LT', tradingSymbol: 'LT-EQ', name: 'Larsen & Toubro Ltd', segment: 'EQUITY' as const, instrumentToken: '11483', tickSize: 0.05, lotSize: 1, shortable: true, hasVolume: true, hasVwap: true },
    { exchangeId: nse.id, symbol: 'TATAMOTORS', tradingSymbol: 'TATAMOTORS-EQ', name: 'Tata Motors Ltd', segment: 'EQUITY' as const, instrumentToken: '3456', tickSize: 0.05, lotSize: 1, shortable: true, hasVolume: true, hasVwap: true },
  ];

  const createdInstruments: { id: string; symbol: string }[] = [];
  for (const inst of seedInstruments) {
    const record = await prisma.instrument.upsert({
      where: { exchangeId_tradingSymbol: { exchangeId: inst.exchangeId, tradingSymbol: inst.tradingSymbol } },
      update: {},
      create: inst,
    });
    createdInstruments.push({ id: record.id, symbol: record.symbol });
  }

  // Default Watchlist
  const watchlist = await prisma.watchlist.upsert({
    where: { userId_name: { userId: admin.id, name: 'NIFTY Core & Indices' } },
    update: {},
    create: {
      userId: admin.id,
      name: 'NIFTY Core & Indices',
      description: 'Default Indian market indices and high-liquidity NSE large caps',
      isDefault: true,
    },
  });

  for (let i = 0; i < createdInstruments.length; i++) {
    await prisma.watchlistItem.upsert({
      where: {
        watchlistId_instrumentId: {
          watchlistId: watchlist.id,
          instrumentId: createdInstruments[i].id,
        },
      },
      update: {},
      create: {
        watchlistId: watchlist.id,
        instrumentId: createdInstruments[i].id,
        sortOrder: i,
      },
    });
  }

  // Default Strategy v1.0
  const strategy = await prisma.strategy.upsert({
    where: { slug: 'tradepulse-x-universal-v1' },
    update: {},
    create: {
      userId: admin.id,
      slug: 'tradepulse-x-universal-v1',
      name: 'TradePulse X Universal Smart Signal',
      description: 'Deterministic multi-timeframe rule-based BUY/SELL/EXIT confirmation engine.',
      tradingMode: 'INTRADAY',
      isSystem: true,
      isActive: true,
    },
  });

  const version = await prisma.strategyVersion.upsert({
    where: { strategyId_version: { strategyId: strategy.id, version: 'v1.4.0' } },
    update: {},
    create: {
      strategyId: strategy.id,
      version: 'v1.4.0',
      weightsConfig: {
        emaTrend: 20,
        rsiMomentum: 10,
        macdConfirmation: 10,
        supertrend: 15,
        vwap: 10,
        volumeConfirmation: 10,
        supportResistance: 15,
        higherTimeframeTrend: 10,
      },
      indicatorConfig: {
        emaFast: 9,
        emaMid: 21,
        emaSlow: 50,
        emaTrend: 200,
        rsiLength: 14,
        rsiBullMin: 55,
        rsiBullMax: 70,
        rsiBearMin: 30,
        rsiBearMax: 45,
        macdFast: 12,
        macdSlow: 26,
        macdSignal: 9,
        supertrendAtrLength: 10,
        supertrendMultiplier: 3,
        adxLength: 14,
        adxMinTrend: 18,
        atrLength: 14,
        relVolLength: 20,
        relVolMin: 1.1,
      },
      filterConfig: {
        requireCandleConfirmed: true,
        requireHtfConfirmation: true,
        blockSidewaysMarket: true,
        blockLowLiquidity: true,
        blockOpeningMinutes: 10,
        maxAtrPctVolatility: 4.0,
      },
      minScore: 70,
      minScoreGap: 20,
      minRiskReward: 1.5,
      isValidated: true,
      isPublished: true,
      changelog: 'Initial deterministic v1.0.0 weighted confirmation specification.',
    },
  });

  const modeDefaults = [
    { tradingMode: 'SCALPING' as const, chartTimeframe: 'M1' as const, higherTimeframe: 'M5' as const },
    { tradingMode: 'INTRADAY' as const, chartTimeframe: 'M5' as const, higherTimeframe: 'M15' as const },
    { tradingMode: 'SWING' as const, chartTimeframe: 'H1' as const, higherTimeframe: 'H4' as const },
    { tradingMode: 'POSITIONAL' as const, chartTimeframe: 'D1' as const, higherTimeframe: 'W1' as const },
  ];

  for (const md of modeDefaults) {
    await prisma.strategySetting.upsert({
      where: {
        strategyVersionId_tradingMode: {
          strategyVersionId: version.id,
          tradingMode: md.tradingMode,
        },
      },
      update: {},
      create: {
        strategyVersionId: version.id,
        tradingMode: md.tradingMode,
        chartTimeframe: md.chartTimeframe,
        higherTimeframe: md.higherTimeframe,
        allowShort: true,
        requireHtfAlign: true,
      },
    });
  }

  console.log('Seeded TradePulse X initial data successfully.');
}

main()
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
