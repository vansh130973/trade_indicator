# TradePulse X – Strategy Specification (`v1.0.0`)

## 1. Signal Taxonomy
- `LONG_ENTRY` (Display label: `BUY`) – Open a potential long setup.
- `SHORT_ENTRY` (Display label: `SELL`) – Open a potential short setup (only when instrument `shortable === true` and shorting is enabled).
- `LONG_EXIT` (Display label: `EXIT`) – Close an active long setup.
- `SHORT_EXIT` (Display label: `EXIT`) – Close an active short setup.
- `HOLD` – Existing setup remains valid without new entry trigger.
- `WAIT` – Unfavorable market conditions, insufficient data/score, or low separation.

## 2. Weighted Confirmation Scoring (0–100)
*Scores represent technical indicator confluence, NOT probabilities of profit.*

| Component | Max Weight | Bullish Criterion | Bearish Criterion |
|---|---:|---|---|
| EMA trend | 20 | `EMA9 > EMA21 > EMA50` (+ `close > EMA200` if available): 20; partial `EMA9 > EMA21 & close > EMA21`: 12 | `EMA9 < EMA21 < EMA50` (+ `close < EMA200`): 20; partial: 12 |
| RSI momentum | 10 | `55 <= RSI14 <= 70`: 10; `50 < RSI14 < 75`: 5 | `30 <= RSI14 <= 45`: 10; `25 < RSI14 < 50`: 5 |
| MACD confirmation | 10 | `MACD > Signal & Hist > 0`: 10; `MACD > Signal`: 5 | `MACD < Signal & Hist < 0`: 10; `MACD < Signal`: 5 |
| Supertrend (10,3) | 15 | Bullish (`dir === -1` / `close > ST`): 15 | Bearish (`dir === 1` / `close < ST`): 15 |
| Session VWAP | 10 | `close > VWAP`: 10 (5 neutral if index/no volume) | `close < VWAP`: 10 (5 neutral if index/no volume) |
| Volume confirmation | 10 | `RelVol >= 1.1 & close >= open`: 10 (5 neutral if unavailable) | `RelVol >= 1.1 & close <= open`: 10 (5 neutral if unavailable) |
| Support & Resistance | 15 | Clearance `>= 1.5 * ATR` before resistance & above support: 15 | Clearance `>= 1.5 * ATR` before support & below resistance: 15 |
| Higher Timeframe (HTF) | 10 | Confirmed HTF bullish EMA + Supertrend: 10 | Confirmed HTF bearish EMA + Supertrend: 10 |
| **Total** | **100** | | |

### Classifications
- `0–39`: Weak
- `40–59`: Neutral
- `60–79`: Moderate
- `80–89`: Strong
- `90–100`: Very strong

## 3. Mandatory Gate Conditions
A `LONG_ENTRY` or `SHORT_ENTRY` is emitted **only** when:
1. Candle is confirmed (`isConfirmed === true`).
2. Market data is valid, fresh, and market is open (or historical replay mode).
3. Market condition is not `SIDEWAYS_MARKET`, `HIGH_VOLATILITY` (`ATR% > 4.0%`), `INSUFFICIENT_LIQUIDITY`, `INSUFFICIENT_DATA`, or `MARKET_CLOSED`.
4. `ADX(14) >= 18` (trend strength filter).
5. Confirmed HTF trend aligns (when `requireHtfAlign === true`).
6. Minimum risk-reward `>= 1.5` (measured to Target 2 = `2R`).
7. Selected directional score `>= 70` AND `|bullishScore - bearishScore| >= 20`.
8. No active signal already open in the same direction (prevents duplicate signals).
