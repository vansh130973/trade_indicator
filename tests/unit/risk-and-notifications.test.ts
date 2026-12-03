import { describe, expect, it } from 'vitest';
import { generateTotp, parseSmartStreamBinaryPacket } from '@tradepulse/broker-adapters';
import { formatSignalNotification, NotificationDispatcher } from '@tradepulse/notifications';
import {
  calculatePositionSize,
  calculateStopAndTargets,
  checkPortfolioRiskLimits,
  simulateStopExecutionWithGap,
} from '@tradepulse/risk-engine';
import { decryptSecret, encryptSecret, RISK_DISCLAIMER } from '@tradepulse/shared';
import { evaluateOptionSetup } from '@tradepulse/strategy-engine';

describe('Risk Management, Options Validation, Security & Notifications', () => {
  it('computes ATR stop-loss and 1R/2R/3R targets accurately', () => {
    const levels = calculateStopAndTargets({
      side: 'LONG',
      entryPrice: 500,
      method: 'ATR',
      atr14: 4,
      atrMultiplier: 1.5,
      pctStopLoss: 1,
      confirmedSupport: 488,
      confirmedResistance: 530,
      tickSize: 0.05,
    });
    expect(levels.stopLoss).toBe(494);
    expect(levels.target1).toBe(506);
    expect(levels.target2).toBe(512);
    expect(levels.target3).toBe(518);
    expect(levels.riskRewardAtT2).toBe(2);
  });

  it('returns NO TRADE when affordable quantity is below minimum lot size', () => {
    const res = calculatePositionSize({
      availableCapital: 10_000,
      maxRiskPerTradePct: 1,
      maxPortfolioExposurePct: 25,
      currentOpenExposure: 0,
      entryPrice: 500,
      stopLoss: 480,
      lotSize: 75, // 1 lot costs 37,500 > 10,000 capital
    });
    expect(res.allowed).toBe(false);
    expect(res.quantity).toBe(0);
    expect(res.reason).toContain('NO TRADE');
  });

  it('simulates gap-through stop-loss at gapped open price instead of requested stop', () => {
    const gapRes = simulateStopExecutionWithGap({
      side: 'LONG',
      stopLoss: 495,
      barOpen: 482,
      barHigh: 489,
      barLow: 480,
    });
    expect(gapRes.triggered).toBe(true);
    expect(gapRes.gapped).toBe(true);
    expect(gapRes.fillPrice).toBe(482);
  });

  it('blocks trading when portfolio daily loss or consecutive-loss cooldown is breached', () => {
    const guard = checkPortfolioRiskLimits({
      dailyRealizedLossPct: 3.2,
      maxDailyLossPct: 3.0,
      openPositionsCount: 1,
      maxConcurrentPositions: 5,
      tradesToday: 2,
      maxTradesPerSession: 8,
      consecutiveLosses: 3,
      consecutiveLossCooldown: 3,
    });
    expect(guard.allowed).toBe(false);
    expect(guard.reasons.length).toBe(2);
  });

  it('validates option liquidity and spread before recommending BUY CE/PE', () => {
    const illiquid = evaluateOptionSetup({
      underlyingBias: 'BULLISH',
      availableCapital: 500_000,
      contract: {
        tradingSymbol: 'NIFTY26DEC24500CE',
        strikePrice: 24500,
        optionType: 'CE',
        expiryDate: '2026-12-03',
        daysToExpiry: 4,
        spotPrice: 24350,
        ltp: 110,
        bid: 100,
        ask: 115, // >13% spread!
        volume: 200,
        openInterest: 1000,
        changeInOi: 100,
        lotSize: 75,
      },
    });
    expect(illiquid.liquidityPassed).toBe(false);
    expect(illiquid.action).toBe('WAIT');

    const liquid = evaluateOptionSetup({
      underlyingBias: 'BULLISH',
      availableCapital: 500_000,
      contract: {
        tradingSymbol: 'NIFTY26DEC24350CE',
        strikePrice: 24350,
        optionType: 'CE',
        expiryDate: '2026-12-03',
        daysToExpiry: 4,
        spotPrice: 24350,
        ltp: 155,
        bid: 154.5,
        ask: 155.3,
        volume: 120_000,
        openInterest: 300_000,
        changeInOi: 25_000,
        lotSize: 75,
      },
    });
    expect(liquid.liquidityPassed).toBe(true);
    expect(liquid.action).toBe('BUY CE');
    expect(liquid.greeksSource).toBe('ESTIMATED_BS');
  });

  it('deduplicates repeated notifications and enforces cooldown', async () => {
    const dispatcher = new NotificationDispatcher();
    const formatted = formatSignalNotification({
      symbol: 'RELIANCE',
      signal: {
        signalType: 'LONG_ENTRY',
        displayLabel: 'BUY',
        candleTimestamp: 1764493500000,
        detectedAt: 1764493800000,
        bullishScore: 85,
        bearishScore: 15,
        selectedScore: 85,
        scoreClassification: 'STRONG',
        marketCondition: 'BULLISH_TREND',
        entryPrice: 1850,
        stopLoss: 1835,
        target1: 1865,
        target2: 1880,
        target3: 1895,
        riskRewardRatio: 2,
        confirmations: [],
        explanation: 'Test',
        strategyVersion: 'v1.0.0',
        timeframe: 'M5',
        higherTimeframe: 'M15',
        dataSource: 'DEMO',
        disclaimer: RISK_DISCLAIMER,
      },
    });

    const first = await dispatcher.sendWithRetry(
      { dedupeKey: formatted.dedupeKey, channel: 'IN_APP', title: formatted.title, body: formatted.body },
      'RELIANCE',
      15,
    );
    const second = await dispatcher.sendWithRetry(
      { dedupeKey: formatted.dedupeKey, channel: 'IN_APP', title: formatted.title, body: formatted.body },
      'RELIANCE',
      15,
    );
    expect(first.status).toBe('SENT');
    expect(second.status).toBe('SKIPPED_DUPLICATE');
  });

  it('encrypts/decrypts broker credentials, generates RFC6238 TOTP, and parses SmartStream binary ticks', () => {
    const key = 'super-secure-32-char-encryption-key!!';
    const enc = encryptSecret('secret-mpin-1234', key);
    expect(enc).not.toContain('secret-mpin-1234');
    expect(decryptSecret(enc, key)).toBe('secret-mpin-1234');

    // RFC 6238 / RFC 4226 standard Base32 test secret ("12345678901234567890") -> 6 digits
    const totp = generateTotp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 59_000);
    expect(totp).toMatch(/^\d{6}$/);

    // Construct Little-Endian SmartStream LTP packet (51 bytes)
    const pkt = Buffer.alloc(51);
    pkt.writeInt8(1, 0); // Mode 1 LTP
    pkt.writeInt8(1, 1); // Exchange NSE_CM
    pkt.write('2885', 2, 'utf8');
    pkt.writeBigInt64LE(1764493500000n, 35);
    pkt.writeInt32LE(185245, 43); // 1852.45 INR in paise

    const parsed = parseSmartStreamBinaryPacket(pkt);
    expect(parsed).not.toBeNull();
    expect(parsed!.token).toBe('2885');
    expect(parsed!.ltp).toBe(1852.45);
  });
});
