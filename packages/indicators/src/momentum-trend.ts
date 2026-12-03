import type { Candle } from '@tradepulse/shared';
import { IncrementalEMA, IncrementalRMA, IncrementalSMA } from './moving-averages.js';

export class IncrementalRSI {
  private readonly gainRma: IncrementalRMA;
  private readonly lossRma: IncrementalRMA;
  private prevClose: number | null = null;

  constructor(period = 14) {
    this.gainRma = new IncrementalRMA(period);
    this.lossRma = new IncrementalRMA(period);
  }

  update(close: number): number | null {
    if (this.prevClose === null) {
      this.prevClose = close;
      return null;
    }
    const delta = close - this.prevClose;
    this.prevClose = close;
    const avgGain = this.gainRma.update(delta > 0 ? delta : 0);
    const avgLoss = this.lossRma.update(delta < 0 ? -delta : 0);
    if (avgGain === null || avgLoss === null) return null;
    if (avgLoss === 0) return 100;
    if (avgGain === 0) return 0;
    const rs = avgGain / avgLoss;
    return 100 - 100 / (1 + rs);
  }
}

export class IncrementalMACD {
  private readonly fastEma: IncrementalEMA;
  private readonly slowEma: IncrementalEMA;
  private readonly signalEma: IncrementalEMA;

  constructor(fast = 12, slow = 26, signal = 9) {
    this.fastEma = new IncrementalEMA(fast);
    this.slowEma = new IncrementalEMA(slow);
    this.signalEma = new IncrementalEMA(signal);
  }

  update(close: number): { line: number | null; signal: number | null; histogram: number | null } {
    const f = this.fastEma.update(close);
    const s = this.slowEma.update(close);
    if (f === null || s === null) {
      return { line: null, signal: null, histogram: null };
    }
    const line = f - s;
    const sig = this.signalEma.update(line);
    return {
      line,
      signal: sig,
      histogram: sig !== null ? line - sig : null,
    };
  }
}

export class IncrementalATR {
  private readonly rma: IncrementalRMA;
  private prevClose: number | null = null;

  constructor(period = 14) {
    this.rma = new IncrementalRMA(period);
  }

  update(candle: Candle): number | null {
    const tr =
      this.prevClose === null
        ? candle.high - candle.low
        : Math.max(
            candle.high - candle.low,
            Math.abs(candle.high - this.prevClose),
            Math.abs(candle.low - this.prevClose),
          );
    this.prevClose = candle.close;
    return this.rma.update(tr);
  }
}

export class IncrementalSupertrend {
  private readonly atr: IncrementalATR;
  private readonly multiplier: number;
  private prevFinalUpper: number | null = null;
  private prevFinalLower: number | null = null;
  private prevClose: number | null = null;
  private prevDir: -1 | 1 | null = null;

  constructor(atrLength = 10, multiplier = 3) {
    this.atr = new IncrementalATR(atrLength);
    this.multiplier = multiplier;
  }

  update(candle: Candle): { value: number | null; direction: -1 | 1 | null } {
    const atrVal = this.atr.update(candle);
    if (atrVal === null) {
      this.prevClose = candle.close;
      return { value: null, direction: null };
    }

    const hl2 = (candle.high + candle.low) / 2;
    const basicUpper = hl2 + this.multiplier * atrVal;
    const basicLower = hl2 - this.multiplier * atrVal;

    const finalUpper =
      this.prevFinalUpper === null || this.prevClose === null
        ? basicUpper
        : basicUpper < this.prevFinalUpper || this.prevClose > this.prevFinalUpper
          ? basicUpper
          : this.prevFinalUpper;

    const finalLower =
      this.prevFinalLower === null || this.prevClose === null
        ? basicLower
        : basicLower > this.prevFinalLower || this.prevClose < this.prevFinalLower
          ? basicLower
          : this.prevFinalLower;

    let dir: -1 | 1;
    if (this.prevDir === null) {
      dir = candle.close <= finalUpper ? 1 : -1;
    } else if (this.prevDir === 1) {
      dir = candle.close > finalUpper ? -1 : 1;
    } else {
      dir = candle.close < finalLower ? 1 : -1;
    }

    const value = dir === -1 ? finalLower : finalUpper;

    this.prevFinalUpper = finalUpper;
    this.prevFinalLower = finalLower;
    this.prevClose = candle.close;
    this.prevDir = dir;

    return { value, direction: dir };
  }
}

export class IncrementalADX {
  private readonly trRma: IncrementalRMA;
  private readonly plusDmRma: IncrementalRMA;
  private readonly minusDmRma: IncrementalRMA;
  private readonly adxRma: IncrementalRMA;
  private prevCandle: Candle | null = null;

  constructor(period = 14) {
    this.trRma = new IncrementalRMA(period);
    this.plusDmRma = new IncrementalRMA(period);
    this.minusDmRma = new IncrementalRMA(period);
    this.adxRma = new IncrementalRMA(period);
  }

  update(candle: Candle): { adx: number | null; plusDi: number | null; minusDi: number | null } {
    if (this.prevCandle === null) {
      this.prevCandle = candle;
      return { adx: null, plusDi: null, minusDi: null };
    }

    const upMove = candle.high - this.prevCandle.high;
    const downMove = this.prevCandle.low - candle.low;
    const plusDm = upMove > downMove && upMove > 0 ? upMove : 0;
    const minusDm = downMove > upMove && downMove > 0 ? downMove : 0;

    const tr = Math.max(
      candle.high - candle.low,
      Math.abs(candle.high - this.prevCandle.close),
      Math.abs(candle.low - this.prevCandle.close),
    );
    this.prevCandle = candle;

    const trSmooth = this.trRma.update(tr);
    const pSmooth = this.plusDmRma.update(plusDm);
    const mSmooth = this.minusDmRma.update(minusDm);

    if (trSmooth === null || pSmooth === null || mSmooth === null || trSmooth === 0) {
      return { adx: null, plusDi: null, minusDi: null };
    }

    const plusDi = (100 * pSmooth) / trSmooth;
    const minusDi = (100 * mSmooth) / trSmooth;
    const diSum = plusDi + minusDi;
    const dx = diSum === 0 ? 0 : (100 * Math.abs(plusDi - minusDi)) / diSum;
    const adx = this.adxRma.update(dx);
    return { adx, plusDi, minusDi };
  }
}

export class IncrementalStochRSI {
  private readonly rsi: IncrementalRSI;
  private readonly stochPeriod: number;
  private readonly rsiWindow: number[] = [];
  private readonly kSma: IncrementalSMA;
  private readonly dSma: IncrementalSMA;

  constructor(rsiPeriod = 14, stochPeriod = 14, smoothK = 3, smoothD = 3) {
    this.rsi = new IncrementalRSI(rsiPeriod);
    this.stochPeriod = stochPeriod;
    this.kSma = new IncrementalSMA(smoothK);
    this.dSma = new IncrementalSMA(smoothD);
  }

  update(close: number): { k: number | null; d: number | null } {
    const rsiVal = this.rsi.update(close);
    if (rsiVal === null) return { k: null, d: null };
    this.rsiWindow.push(rsiVal);
    if (this.rsiWindow.length > this.stochPeriod) {
      this.rsiWindow.shift();
    }
    if (this.rsiWindow.length < this.stochPeriod) {
      return { k: null, d: null };
    }
    const minRsi = Math.min(...this.rsiWindow);
    const maxRsi = Math.max(...this.rsiWindow);
    const rawK = maxRsi === minRsi ? 50 : ((rsiVal - minRsi) / (maxRsi - minRsi)) * 100;
    const k = this.kSma.update(rawK);
    const d = k !== null ? this.dSma.update(k) : null;
    return { k, d };
  }
}
