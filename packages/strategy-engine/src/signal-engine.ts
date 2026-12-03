import { isHtfFresh, resampleCandles, validatedCandleClose, type CandleCalendarOptions } from '@tradepulse/market-data';
import {
  IncrementalIndicatorEngine,
  type IndicatorSnapshotPoint,
} from '@tradepulse/indicators';
import { calculateStopAndTargets } from '@tradepulse/risk-engine';
import {
  DEFAULT_STRATEGY_SPEC,
  RISK_DISCLAIMER,
  TIMEFRAME_MS,
  classifyScore,
  isValidTimeframePair,
  type Candle,
  type ComponentScore,
  type DataSourceMode,
  type EvaluatedSignal,
  type InstrumentSpec,
  type StrategySpec,
} from '@tradepulse/shared';
import { detectMarketCondition } from './market-condition.js';
import { analyzePriceActionAtBar } from './price-action.js';

export interface SignalLifecycleEvent {
  eventType:
    | 'SIGNAL_OPENED'
    | 'TARGET_1_HIT'
    | 'TARGET_2_HIT'
    | 'TARGET_3_HIT'
    | 'STOP_LOSS_HIT'
    | 'SIGNAL_CLOSED';
  candleTimestamp: number;
  price: number;
  message: string;
}

export interface EvaluatedSignalWithEvents extends EvaluatedSignal {
  lifecycleEvents: SignalLifecycleEvent[];
}

export interface SignalEvaluationInput {
  instrument: Pick<InstrumentSpec, 'symbol' | 'tickSize' | 'shortable' | 'hasVolume' | 'hasVwap' | 'timezone'> & Partial<Pick<InstrumentSpec, 'exchangeCode'>>;
  candles: Candle[];
  htfCandles?: Candle[];
  spec?: StrategySpec;
  isMarketOpen?: boolean;
  isDataFresh?: boolean;
  dataSource?: DataSourceMode;
  calendar?: CandleCalendarOptions;
}

interface HtfTrendSnapshot {
  bullish: boolean;
  bearish: boolean;
  htfTimestamp: number | null;
}

function getConfirmedHtfTrendAt(
  chartCandleCloseTime: number,
  htfCandles: Candle[],
  htfSnapshots: IndicatorSnapshotPoint[],
  htfIntervalMs: number,
): HtfTrendSnapshot {
  let matchedIdx = -1;
  for (let i = htfCandles.length - 1; i >= 0; i--) {
    const htfCloseTime = htfCandles[i].actualCloseTimestamp ?? htfCandles[i].timestamp + htfIntervalMs;
    if (htfCandles[i].isConfirmed && htfCloseTime <= chartCandleCloseTime) {
      matchedIdx = i;
      break;
    }
  }

  if (matchedIdx < 0) {
    return { bullish: false, bearish: false, htfTimestamp: null };
  }

  const hc = htfCandles[matchedIdx];
  const hs = htfSnapshots[matchedIdx];
  const bullish =
    hs.ema9 !== null &&
    hs.ema21 !== null &&
    hs.ema50 !== null &&
    hs.ema9 > hs.ema21 &&
    hc.close > hs.ema50 &&
    hs.supertrendDir === -1;

  const bearish =
    hs.ema9 !== null &&
    hs.ema21 !== null &&
    hs.ema50 !== null &&
    hs.ema9 < hs.ema21 &&
    hc.close < hs.ema50 &&
    hs.supertrendDir === 1;

  return { bullish, bearish, htfTimestamp: hc.timestamp };
}

/**
 * Stateful incremental signal engine guaranteeing 1:1 parity between
 * candle-by-candle live streaming and full historical batch evaluation.
 */
export class IncrementalSignalEngine {
  private readonly spec: StrategySpec;
  private readonly instrument: Pick<
    InstrumentSpec,
    'symbol' | 'tickSize' | 'shortable' | 'hasVolume' | 'hasVwap' | 'timezone'
  > & Partial<Pick<InstrumentSpec, 'exchangeCode'>>;
  private readonly indicatorEngine: IncrementalIndicatorEngine;
  private readonly htfIndicatorEngine: IncrementalIndicatorEngine;
  private readonly chartCandles: Candle[] = [];
  private readonly processedHtfCandles: Candle[] = [];
  private readonly processedHtfSnapshots: IndicatorSnapshotPoint[] = [];

  private activeDirection: 0 | 1 | -1 = 0;
  private activeStopLoss: number | null = null;
  private activeTargets: { t1: number; t2: number; t3: number; t1Hit: boolean; t2Hit: boolean; t3Hit: boolean } | null =
    null;

  constructor(
    instrument: Pick<InstrumentSpec, 'symbol' | 'tickSize' | 'shortable' | 'hasVolume' | 'hasVwap' | 'timezone'> & Partial<Pick<InstrumentSpec, 'exchangeCode'>>,
    spec: StrategySpec = DEFAULT_STRATEGY_SPEC,
  ) {
    if (!isValidTimeframePair(spec.chartTimeframe, spec.higherTimeframe)) {
      throw new Error(
        `Unsupported timeframe combination: ${spec.chartTimeframe} + ${spec.higherTimeframe}`,
      );
    }
    this.instrument = instrument;
    this.spec = spec;
    this.indicatorEngine = new IncrementalIndicatorEngine({
      params: spec.indicators,
      timezone: instrument.timezone,
    });
    this.htfIndicatorEngine = new IncrementalIndicatorEngine({
      params: spec.indicators,
      timezone: instrument.timezone,
    });
  }

  update(
    candle: Candle,
    context?: {
      htfCandles?: Candle[];
      isMarketOpen?: boolean;
      isDataFresh?: boolean;
      dataSource?: DataSourceMode;
      calendar?: CandleCalendarOptions;
    },
  ): EvaluatedSignalWithEvents {
    const spec = this.spec;
    const dataSource = context?.dataSource ?? candle.dataSource ?? 'DEMO';
    const ltfMs = TIMEFRAME_MS[spec.chartTimeframe];
    const htfMs = TIMEFRAME_MS[spec.higherTimeframe];
    const calendar: CandleCalendarOptions = {
      exchangeCode: this.instrument.exchangeCode ?? (this.instrument.timezone === 'Asia/Kolkata' ? 'NSE' : 'CRYPTO'),
      timezone: this.instrument.timezone,
      ...context?.calendar,
    };
    const chartClose = validatedCandleClose(candle, spec.chartTimeframe, calendar);

    if (chartClose === null || (this.chartCandles.length > 0 && candle.timestamp <= this.chartCandles[this.chartCandles.length - 1].timestamp)) {
      return {
        signalType: 'WAIT',
        displayLabel: 'WAIT',
        candleTimestamp: candle.timestamp,
        detectedAt: chartClose ?? candle.timestamp + ltfMs,
        bullishScore: 0,
        bearishScore: 0,
        selectedScore: 0,
        scoreClassification: 'WEAK',
        marketCondition: 'CONSOLIDATION',
        entryPrice: candle.close,
        stopLoss: null,
        target1: null,
        target2: null,
        target3: null,
        riskRewardRatio: null,
        confirmations: [],
        explanation: 'Candle is unconfirmed, invalid, outside its session, or already processed.',
        strategyVersion: spec.version,
        timeframe: spec.chartTimeframe,
        higherTimeframe: spec.higherTimeframe,
        dataSource,
        disclaimer: RISK_DISCLAIMER,
        lifecycleEvents: [],
      };
    }

    const barIndex = this.chartCandles.length;
    this.chartCandles.push(candle);
    const snap = this.indicatorEngine.update(candle);

    const htfCandles = context?.htfCandles ?? [];
    // Revisit incomplete bars when they become confirmed in the next snapshot.
    let lastHtf = this.processedHtfCandles.at(-1)?.timestamp ?? -1;
    for (const hc of htfCandles) {
      if (hc.timestamp <= lastHtf) continue;
      const closeTime = validatedCandleClose(hc, spec.higherTimeframe, { ...calendar, componentIntervalMs: ltfMs });
      if (closeTime === null || closeTime > chartClose) continue;
      const validated = { ...hc, actualCloseTimestamp: closeTime };
      this.processedHtfCandles.push(validated);
      this.processedHtfSnapshots.push(this.htfIndicatorEngine.update(validated));
      lastHtf = hc.timestamp;
    }

    const conditionRes = detectMarketCondition({
      candle,
      snapshot: snap,
      barIndex,
      spec,
      isMarketOpen: context?.isMarketOpen ?? true,
      isDataFresh: context?.isDataFresh ?? true,
      hasVolume: this.instrument.hasVolume,
    });

    let htfTrend = getConfirmedHtfTrendAt(
      chartClose,
      this.processedHtfCandles,
      this.processedHtfSnapshots,
      htfMs,
    );
    const lastHtfClose = this.processedHtfCandles.at(-1)?.actualCloseTimestamp;
    if (lastHtfClose === undefined || !isHtfFresh(lastHtfClose, chartClose, spec.higherTimeframe, calendar)) {
      htfTrend = { bullish: false, bearish: false, htfTimestamp: null };
    }

    const pa = analyzePriceActionAtBar(
      this.chartCandles,
      barIndex,
      snap.confirmedResistance,
      snap.confirmedSupport,
    );

    const w = spec.weights;
    const confirmations: ComponentScore[] = [];

    // 1. EMA Trend (20)
    const emaBullFull =
      snap.ema9 !== null &&
      snap.ema21 !== null &&
      snap.ema50 !== null &&
      snap.ema9 > snap.ema21 &&
      snap.ema21 > snap.ema50 &&
      (snap.ema200 === null || candle.close > snap.ema200);
    const emaBullPartial = snap.ema9 !== null && snap.ema21 !== null && snap.ema9 > snap.ema21 && candle.close > snap.ema21;
    const bullEmaPts = emaBullFull ? w.emaTrend : emaBullPartial ? Math.round(w.emaTrend * 0.6) : 0;

    const emaBearFull =
      snap.ema9 !== null &&
      snap.ema21 !== null &&
      snap.ema50 !== null &&
      snap.ema9 < snap.ema21 &&
      snap.ema21 < snap.ema50 &&
      (snap.ema200 === null || candle.close < snap.ema200);
    const emaBearPartial = snap.ema9 !== null && snap.ema21 !== null && snap.ema9 < snap.ema21 && candle.close < snap.ema21;
    const bearEmaPts = emaBearFull ? w.emaTrend : emaBearPartial ? Math.round(w.emaTrend * 0.6) : 0;

    confirmations.push({
      component: 'EMA Trend',
      weight: w.emaTrend,
      bullishPts: bullEmaPts,
      bearishPts: bearEmaPts,
      passed: bullEmaPts >= Math.round(w.emaTrend * 0.6) || bearEmaPts >= Math.round(w.emaTrend * 0.6),
      reason: emaBullFull
        ? 'EMA 9 > 21 > 50 and price above EMA 200'
        : emaBearFull
          ? 'EMA 9 < 21 < 50 and price below EMA 200'
          : 'Partial or mixed EMA alignment',
      values: { ema9: snap.ema9, ema21: snap.ema21, ema50: snap.ema50, ema200: snap.ema200 },
    });

    // 2. RSI Momentum (10)
    const rsi = snap.rsi14;
    const bullRsiPts =
      rsi !== null && rsi >= spec.indicators.rsiBullMin && rsi <= spec.indicators.rsiBullMax
        ? w.rsiMomentum
        : rsi !== null && rsi > 50 && rsi < 75
          ? Math.round(w.rsiMomentum * 0.5)
          : 0;
    const bearRsiPts =
      rsi !== null && rsi >= spec.indicators.rsiBearMin && rsi <= spec.indicators.rsiBearMax
        ? w.rsiMomentum
        : rsi !== null && rsi < 50 && rsi > 25
          ? Math.round(w.rsiMomentum * 0.5)
          : 0;

    confirmations.push({
      component: 'RSI Momentum',
      weight: w.rsiMomentum,
      bullishPts: bullRsiPts,
      bearishPts: bearRsiPts,
      passed: bullRsiPts === w.rsiMomentum || bearRsiPts === w.rsiMomentum,
      reason: rsi !== null ? `RSI(14) = ${rsi.toFixed(2)}` : 'RSI warming up',
      values: { rsi14: rsi },
    });

    // 3. MACD Confirmation (10)
    const bullMacdPts =
      snap.macdLine !== null && snap.macdSignal !== null && snap.macdHistogram !== null
        ? snap.macdLine > snap.macdSignal && snap.macdHistogram > 0
          ? w.macdConfirmation
          : snap.macdLine > snap.macdSignal
            ? Math.round(w.macdConfirmation * 0.5)
            : 0
        : 0;
    const bearMacdPts =
      snap.macdLine !== null && snap.macdSignal !== null && snap.macdHistogram !== null
        ? snap.macdLine < snap.macdSignal && snap.macdHistogram < 0
          ? w.macdConfirmation
          : snap.macdLine < snap.macdSignal
            ? Math.round(w.macdConfirmation * 0.5)
            : 0
        : 0;

    confirmations.push({
      component: 'MACD Confirmation',
      weight: w.macdConfirmation,
      bullishPts: bullMacdPts,
      bearishPts: bearMacdPts,
      passed: bullMacdPts === w.macdConfirmation || bearMacdPts === w.macdConfirmation,
      reason:
        snap.macdLine !== null && snap.macdSignal !== null
          ? `MACD ${snap.macdLine.toFixed(2)} vs Signal ${snap.macdSignal.toFixed(2)}`
          : 'MACD warming up',
      values: { macdLine: snap.macdLine, macdSignal: snap.macdSignal, macdHist: snap.macdHistogram },
    });

    // 4. Supertrend (15)
    const bullStPts = snap.supertrendDir === -1 ? w.supertrend : 0;
    const bearStPts = snap.supertrendDir === 1 ? w.supertrend : 0;
    confirmations.push({
      component: 'Supertrend',
      weight: w.supertrend,
      bullishPts: bullStPts,
      bearishPts: bearStPts,
      passed: snap.supertrendDir !== null,
      reason:
        snap.supertrendDir === -1
          ? `Bullish Supertrend (${snap.supertrendValue?.toFixed(2)})`
          : snap.supertrendDir === 1
            ? `Bearish Supertrend (${snap.supertrendValue?.toFixed(2)})`
            : 'Supertrend warming up',
      values: { supertrend: snap.supertrendValue, dir: snap.supertrendDir },
    });

    // 5. Session VWAP (10)
    const hasVwap = this.instrument.hasVwap && snap.vwap !== null;
    const bullVwapPts = !hasVwap ? Math.round(w.vwap * 0.5) : candle.close > snap.vwap! ? w.vwap : 0;
    const bearVwapPts = !hasVwap ? Math.round(w.vwap * 0.5) : candle.close < snap.vwap! ? w.vwap : 0;
    confirmations.push({
      component: 'Session VWAP',
      weight: w.vwap,
      bullishPts: bullVwapPts,
      bearishPts: bearVwapPts,
      passed: !hasVwap || candle.close !== snap.vwap,
      reason: hasVwap
        ? `Close ${candle.close.toFixed(2)} vs VWAP ${snap.vwap!.toFixed(2)}`
        : 'VWAP not applicable for this instrument (neutral partial credit)',
      values: { vwap: snap.vwap },
    });

    // 6. Relative Volume (10)
    const hasVol = this.instrument.hasVolume && snap.relVolume !== null;
    const bullVolPts = !hasVol
      ? Math.round(w.volumeConfirmation * 0.5)
      : snap.relVolume! >= spec.indicators.relVolMin && candle.close >= candle.open
        ? w.volumeConfirmation
        : snap.relVolume! >= 0.9
          ? Math.round(w.volumeConfirmation * 0.4)
          : 0;
    const bearVolPts = !hasVol
      ? Math.round(w.volumeConfirmation * 0.5)
      : snap.relVolume! >= spec.indicators.relVolMin && candle.close <= candle.open
        ? w.volumeConfirmation
        : snap.relVolume! >= 0.9
          ? Math.round(w.volumeConfirmation * 0.4)
          : 0;
    confirmations.push({
      component: 'Volume Confirmation',
      weight: w.volumeConfirmation,
      bullishPts: bullVolPts,
      bearishPts: bearVolPts,
      passed: !hasVol || snap.relVolume! >= spec.indicators.relVolMin,
      reason: hasVol
        ? `Relative volume ${snap.relVolume!.toFixed(2)}x`
        : 'Volume data unavailable (neutral partial credit)',
      values: { relVolume: snap.relVolume },
    });

    // 7. Support & Resistance Clearance + Price Action (15)
    const atr = snap.atr14 ?? candle.close * 0.01;
    const distRes =
      snap.confirmedResistance !== null && snap.confirmedResistance > candle.close
        ? snap.confirmedResistance - candle.close
        : atr * 4;
    const distSup =
      snap.confirmedSupport !== null && snap.confirmedSupport < candle.close
        ? candle.close - snap.confirmedSupport
        : atr * 4;
    const resClearance = distRes >= atr * 1.5 || pa.breakoutUp;
    const supClearance = distSup >= atr * 1.5 || pa.breakdownDown;

    const bullSrPts =
      resClearance && (snap.confirmedSupport === null || candle.close > snap.confirmedSupport)
        ? w.supportResistance
        : Math.round(w.supportResistance * 0.33);
    const bearSrPts =
      supClearance && (snap.confirmedResistance === null || candle.close < snap.confirmedResistance)
        ? w.supportResistance
        : Math.round(w.supportResistance * 0.33);

    confirmations.push({
      component: 'Support & Resistance',
      weight: w.supportResistance,
      bullishPts: bullSrPts,
      bearishPts: bearSrPts,
      passed: resClearance || supClearance,
      reason: `Structure: ${pa.structureBias}${pa.patterns.length ? ` | Patterns: ${pa.patterns.join(', ')}` : ''}`,
      values: {
        confirmedSupport: snap.confirmedSupport,
        confirmedResistance: snap.confirmedResistance,
      },
    });

    // 8. Higher Timeframe Trend (10)
    const bullHtfPts = htfTrend.bullish ? w.higherTimeframeTrend : 0;
    const bearHtfPts = htfTrend.bearish ? w.higherTimeframeTrend : 0;
    confirmations.push({
      component: 'Higher Timeframe Trend',
      weight: w.higherTimeframeTrend,
      bullishPts: bullHtfPts,
      bearishPts: bearHtfPts,
      passed: htfTrend.bullish || htfTrend.bearish,
      reason: htfTrend.bullish
        ? `Confirmed ${spec.higherTimeframe} trend is bullish`
        : htfTrend.bearish
          ? `Confirmed ${spec.higherTimeframe} trend is bearish`
          : `Confirmed ${spec.higherTimeframe} trend is neutral/mixed`,
      values: { htfTimestamp: htfTrend.htfTimestamp },
    });

    const bullishScore = confirmations.reduce((acc, c) => acc + c.bullishPts, 0);
    const bearishScore = confirmations.reduce((acc, c) => acc + c.bearishPts, 0);

    const bullLevels = calculateStopAndTargets({
      side: 'LONG',
      entryPrice: candle.close,
      method: spec.slMethod,
      atr14: snap.atr14,
      atrMultiplier: spec.atrSlMultiplier,
      pctStopLoss: spec.pctStopLoss,
      confirmedSupport: snap.confirmedSupport,
      confirmedResistance: snap.confirmedResistance,
      tickSize: this.instrument.tickSize,
    });

    const bearLevels = calculateStopAndTargets({
      side: 'SHORT',
      entryPrice: candle.close,
      method: spec.slMethod,
      atr14: snap.atr14,
      atrMultiplier: spec.atrSlMultiplier,
      pctStopLoss: spec.pctStopLoss,
      confirmedSupport: snap.confirmedSupport,
      confirmedResistance: snap.confirmedResistance,
      tickSize: this.instrument.tickSize,
    });

    // Check active signal lifecycle target / stop-loss hits on confirmed close
    const lifecycleEvents: SignalLifecycleEvent[] = [];
    let slBreached = false;
    if (this.activeDirection === 1 && this.activeStopLoss !== null) {
      if (candle.low <= this.activeStopLoss) {
        slBreached = true;
        lifecycleEvents.push({
          eventType: 'STOP_LOSS_HIT',
          candleTimestamp: candle.timestamp,
          price: this.activeStopLoss,
          message: `Stop-loss ${this.activeStopLoss} breached on confirmed bar.`,
        });
      } else if (this.activeTargets) {
        if (!this.activeTargets.t1Hit && candle.high >= this.activeTargets.t1) {
          this.activeTargets.t1Hit = true;
          lifecycleEvents.push({
            eventType: 'TARGET_1_HIT',
            candleTimestamp: candle.timestamp,
            price: this.activeTargets.t1,
            message: `Target 1 (${this.activeTargets.t1}) reached.`,
          });
        }
        if (!this.activeTargets.t2Hit && candle.high >= this.activeTargets.t2) {
          this.activeTargets.t2Hit = true;
          lifecycleEvents.push({
            eventType: 'TARGET_2_HIT',
            candleTimestamp: candle.timestamp,
            price: this.activeTargets.t2,
            message: `Target 2 (${this.activeTargets.t2}) reached.`,
          });
        }
        if (!this.activeTargets.t3Hit && candle.high >= this.activeTargets.t3) {
          this.activeTargets.t3Hit = true;
          lifecycleEvents.push({
            eventType: 'TARGET_3_HIT',
            candleTimestamp: candle.timestamp,
            price: this.activeTargets.t3,
            message: `Target 3 (${this.activeTargets.t3}) reached.`,
          });
        }
      }
    } else if (this.activeDirection === -1 && this.activeStopLoss !== null) {
      if (candle.high >= this.activeStopLoss) {
        slBreached = true;
        lifecycleEvents.push({
          eventType: 'STOP_LOSS_HIT',
          candleTimestamp: candle.timestamp,
          price: this.activeStopLoss,
          message: `Stop-loss ${this.activeStopLoss} breached on confirmed bar.`,
        });
      } else if (this.activeTargets) {
        if (!this.activeTargets.t1Hit && candle.low <= this.activeTargets.t1) {
          this.activeTargets.t1Hit = true;
          lifecycleEvents.push({
            eventType: 'TARGET_1_HIT',
            candleTimestamp: candle.timestamp,
            price: this.activeTargets.t1,
            message: `Target 1 (${this.activeTargets.t1}) reached.`,
          });
        }
        if (!this.activeTargets.t2Hit && candle.low <= this.activeTargets.t2) {
          this.activeTargets.t2Hit = true;
          lifecycleEvents.push({
            eventType: 'TARGET_2_HIT',
            candleTimestamp: candle.timestamp,
            price: this.activeTargets.t2,
            message: `Target 2 (${this.activeTargets.t2}) reached.`,
          });
        }
        if (!this.activeTargets.t3Hit && candle.low <= this.activeTargets.t3) {
          this.activeTargets.t3Hit = true;
          lifecycleEvents.push({
            eventType: 'TARGET_3_HIT',
            candleTimestamp: candle.timestamp,
            price: this.activeTargets.t3,
            message: `Target 3 (${this.activeTargets.t3}) reached.`,
          });
        }
      }
    }

    const bullGatePass =
      conditionRes.tradable &&
      (!spec.filters.requireHtfConfirmation || htfTrend.bullish) &&
      resClearance &&
      bullLevels.riskRewardAtT2 >= spec.minRiskReward &&
      bullishScore >= spec.minScore &&
      bullishScore - bearishScore >= spec.minScoreGap;

    const canShort = spec.filters.allowShort && this.instrument.shortable;
    const bearGatePass =
      canShort &&
      conditionRes.tradable &&
      (!spec.filters.requireHtfConfirmation || htfTrend.bearish) &&
      supClearance &&
      bearLevels.riskRewardAtT2 >= spec.minRiskReward &&
      bearishScore >= spec.minScore &&
      bearishScore - bullishScore >= spec.minScoreGap;

    const longExitTrigger =
      this.activeDirection === 1 &&
      (slBreached ||
        this.activeTargets?.t3Hit === true ||
        snap.supertrendDir === 1 ||
        (snap.ema9 !== null && snap.ema21 !== null && snap.ema9 < snap.ema21) ||
        bullishScore < 45);

    const shortExitTrigger =
      this.activeDirection === -1 &&
      (slBreached ||
        this.activeTargets?.t3Hit === true ||
        snap.supertrendDir === -1 ||
        (snap.ema9 !== null && snap.ema21 !== null && snap.ema9 > snap.ema21) ||
        bearishScore < 45);

    let signalType: EvaluatedSignal['signalType'] = 'WAIT';
    let displayLabel: EvaluatedSignal['displayLabel'] = 'WAIT';
    let levels = bullishScore >= bearishScore ? bullLevels : bearLevels;
    let explanation = conditionRes.reasons.join(' ');

    if (bullGatePass && this.activeDirection !== 1) {
      signalType = 'LONG_ENTRY';
      displayLabel = 'BUY';
      levels = bullLevels;
      this.activeDirection = 1;
      this.activeStopLoss = bullLevels.stopLoss;
      this.activeTargets = {
        t1: bullLevels.target1,
        t2: bullLevels.target2,
        t3: bullLevels.target3,
        t1Hit: false,
        t2Hit: false,
        t3Hit: false,
      };
      explanation = `BUY setup confirmed (Score ${bullishScore}/100 vs Bear ${bearishScore}/100, R:R 1:${bullLevels.riskRewardAtT2}). Reference close: ${candle.close}.`;
      lifecycleEvents.push({
        eventType: 'SIGNAL_OPENED',
        candleTimestamp: candle.timestamp,
        price: candle.close,
        message: explanation,
      });
    } else if (bearGatePass && this.activeDirection !== -1) {
      signalType = 'SHORT_ENTRY';
      displayLabel = 'SELL';
      levels = bearLevels;
      this.activeDirection = -1;
      this.activeStopLoss = bearLevels.stopLoss;
      this.activeTargets = {
        t1: bearLevels.target1,
        t2: bearLevels.target2,
        t3: bearLevels.target3,
        t1Hit: false,
        t2Hit: false,
        t3Hit: false,
      };
      explanation = `SELL setup confirmed (Score ${bearishScore}/100 vs Bull ${bullishScore}/100, R:R 1:${bearLevels.riskRewardAtT2}). Reference close: ${candle.close}.`;
      lifecycleEvents.push({
        eventType: 'SIGNAL_OPENED',
        candleTimestamp: candle.timestamp,
        price: candle.close,
        message: explanation,
      });
    } else if (longExitTrigger) {
      signalType = 'LONG_EXIT';
      displayLabel = 'EXIT';
      this.activeDirection = 0;
      this.activeStopLoss = null;
      this.activeTargets = null;
      explanation = slBreached
        ? 'Long exit triggered by stop-loss breach.'
        : 'Long exit triggered by trend reversal, EMA cross, target completion, or score decay.';
      lifecycleEvents.push({
        eventType: 'SIGNAL_CLOSED',
        candleTimestamp: candle.timestamp,
        price: candle.close,
        message: explanation,
      });
    } else if (shortExitTrigger) {
      signalType = 'SHORT_EXIT';
      displayLabel = 'EXIT';
      this.activeDirection = 0;
      this.activeStopLoss = null;
      this.activeTargets = null;
      explanation = slBreached
        ? 'Short exit triggered by stop-loss breach.'
        : 'Short exit triggered by trend reversal, EMA cross, target completion, or score decay.';
      lifecycleEvents.push({
        eventType: 'SIGNAL_CLOSED',
        candleTimestamp: candle.timestamp,
        price: candle.close,
        message: explanation,
      });
    } else if (this.activeDirection !== 0) {
      signalType = 'HOLD';
      displayLabel = 'HOLD';
      explanation = `Holding active ${this.activeDirection === 1 ? 'LONG' : 'SHORT'} setup; exit criteria not triggered.`;
    } else {
      signalType = 'WAIT';
      displayLabel = 'WAIT';
      if (!explanation) {
        explanation = `No qualified setup (Bull ${bullishScore}, Bear ${bearishScore}, threshold ${spec.minScore}).`;
      }
    }

    const selectedScore =
      signalType === 'SHORT_ENTRY' || signalType === 'SHORT_EXIT' || this.activeDirection === -1
        ? bearishScore
        : Math.max(bullishScore, bearishScore);

    return {
      signalType,
      displayLabel,
      candleTimestamp: candle.timestamp,
      detectedAt: chartClose,
      bullishScore,
      bearishScore,
      selectedScore,
      scoreClassification: classifyScore(selectedScore),
      marketCondition: conditionRes.condition,
      entryPrice: candle.close,
      stopLoss: signalType === 'WAIT' || signalType === 'LONG_EXIT' || signalType === 'SHORT_EXIT' ? null : levels.stopLoss,
      target1: signalType === 'WAIT' || signalType === 'LONG_EXIT' || signalType === 'SHORT_EXIT' ? null : levels.target1,
      target2: signalType === 'WAIT' || signalType === 'LONG_EXIT' || signalType === 'SHORT_EXIT' ? null : levels.target2,
      target3: signalType === 'WAIT' || signalType === 'LONG_EXIT' || signalType === 'SHORT_EXIT' ? null : levels.target3,
      riskRewardRatio: signalType === 'WAIT' ? null : levels.riskRewardAtT2,
      confirmations,
      explanation,
      strategyVersion: spec.version,
      timeframe: spec.chartTimeframe,
      higherTimeframe: spec.higherTimeframe,
      dataSource,
      disclaimer: RISK_DISCLAIMER,
      lifecycleEvents,
    };
  }
}

export function evaluateStrategySeries(input: SignalEvaluationInput): EvaluatedSignalWithEvents[] {
  const spec = input.spec ?? DEFAULT_STRATEGY_SPEC;
  const engine = new IncrementalSignalEngine(input.instrument, spec);
  const htfCandles = input.htfCandles ?? resampleCandles(input.candles, spec.higherTimeframe, undefined, {
    exchangeCode: input.instrument.exchangeCode ?? (input.instrument.timezone === 'Asia/Kolkata' ? 'NSE' : 'CRYPTO'),
    timezone: input.instrument.timezone,
    ...input.calendar,
    sourceIntervalMs: TIMEFRAME_MS[spec.chartTimeframe],
  });
  return input.candles.map((c) =>
    engine.update(c, {
      htfCandles,
      isMarketOpen: input.isMarketOpen,
      isDataFresh: input.isDataFresh,
      dataSource: input.dataSource,
      calendar: input.calendar,
    }),
  );
}
