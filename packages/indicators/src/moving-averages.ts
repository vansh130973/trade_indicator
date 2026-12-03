export class IncrementalSMA {
  private readonly period: number;
  private readonly window: number[] = [];
  private sum = 0;

  constructor(period: number) {
    if (period <= 0) throw new Error('SMA period must be positive');
    this.period = period;
  }

  update(value: number): number | null {
    if (!Number.isFinite(value)) return null;
    this.window.push(value);
    this.sum += value;
    if (this.window.length > this.period) {
      this.sum -= this.window.shift()!;
    }
    return this.window.length === this.period ? this.sum / this.period : null;
  }

  get values(): readonly number[] {
    return this.window;
  }
}

export class IncrementalEMA {
  private readonly period: number;
  private readonly k: number;
  private count = 0;
  private seedSum = 0;
  private current: number | null = null;

  constructor(period: number) {
    if (period <= 0) throw new Error('EMA period must be positive');
    this.period = period;
    this.k = 2 / (period + 1);
  }

  update(value: number): number | null {
    if (!Number.isFinite(value)) return this.current;
    this.count++;
    if (this.current === null) {
      this.seedSum += value;
      if (this.count === this.period) {
        this.current = this.seedSum / this.period;
      }
      return this.current;
    }
    this.current = (value - this.current) * this.k + this.current;
    return this.current;
  }

  get value(): number | null {
    return this.current;
  }
}

export class IncrementalRMA {
  private readonly period: number;
  private count = 0;
  private seedSum = 0;
  private current: number | null = null;

  constructor(period: number) {
    if (period <= 0) throw new Error('RMA period must be positive');
    this.period = period;
  }

  update(value: number): number | null {
    if (!Number.isFinite(value)) return this.current;
    this.count++;
    if (this.current === null) {
      this.seedSum += value;
      if (this.count === this.period) {
        this.current = this.seedSum / this.period;
      }
      return this.current;
    }
    this.current = (this.current * (this.period - 1) + value) / this.period;
    return this.current;
  }

  get value(): number | null {
    return this.current;
  }
}

export class IncrementalBollingerBands {
  private readonly period: number;
  private readonly stdDevMult: number;
  private readonly window: number[] = [];

  constructor(period = 20, stdDevMult = 2) {
    this.period = period;
    this.stdDevMult = stdDevMult;
  }

  update(close: number): { upper: number | null; middle: number | null; lower: number | null } {
    if (!Number.isFinite(close)) return { upper: null, middle: null, lower: null };
    this.window.push(close);
    if (this.window.length > this.period) {
      this.window.shift();
    }
    if (this.window.length < this.period) {
      return { upper: null, middle: null, lower: null };
    }
    const mean = this.window.reduce((a, b) => a + b, 0) / this.period;
    const variance = this.window.reduce((acc, v) => acc + (v - mean) ** 2, 0) / this.period;
    const std = Math.sqrt(variance);
    return {
      upper: mean + this.stdDevMult * std,
      middle: mean,
      lower: mean - this.stdDevMult * std,
    };
  }
}

export function calculateEMA(values: number[], period: number): Array<number | null> {
  const ema = new IncrementalEMA(period);
  return values.map((v) => ema.update(v));
}

export function calculateSMA(values: number[], period: number): Array<number | null> {
  const sma = new IncrementalSMA(period);
  return values.map((v) => sma.update(v));
}
