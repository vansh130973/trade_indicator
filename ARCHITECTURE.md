# TradePulse X – System Architecture

## 1. High-Level Data Flow

```text
[Angel One SmartAPI / Demo Feed / TradingView Webhook]
                        │
                        ▼
       [packages/broker-adapters & market-data]
       (Normalized UTC OHLCV, confirmed-candle gate)
                        │
        ┌───────────────┴───────────────┐
        ▼                               ▼
[packages/indicators]         [MySQL 8+ (Prisma) & Redis]
(20 batch/incremental calcs)  (Candles, Snapshots, Audit)
        │
        ▼
[packages/strategy-engine]
(Market Condition -> Mandatory Filters -> 100-pt Weighted Score -> Signal)
        │
        ▼
[packages/risk-engine]
(ATR/Swing/Pct Stop-Loss, 1R/2R/3R Targets, Lot/Capital Sizing)
        │
        ├───────────────────────┬───────────────────────┐
        ▼                       ▼                       ▼
[apps/api + Socket.IO]   [apps/worker (BullMQ)]   [apps/backtesting (Python)]
(REST /api/v1 & WS)      (Scanner & Notifier)     (Event-Driven Replay & WFO)
        │
        ▼
[apps/web (React + Lightweight Charts)]
```

## 2. Non-Repainting Guarantees

1. **Chart Timeframe Confirmation:** Signals are evaluated strictly when a candle closes (`isConfirmed === true` in TypeScript/Python, `barstate.isconfirmed` in Pine Script v6).
2. **Higher Timeframe Confirmation:** Multi-timeframe indicators use only the most recently **closed** higher timeframe bar (`[1]` with `barmerge.lookahead_off` in Pine Script; `htfCandle.closeTime <= ltfCandle.closeTime` in TS/Python).
3. **Swing Points & Price Action:** Swing highs/lows with left/right pivot length `L/R` are emitted and available only after `R` subsequent confirmed candles have closed (`detectionIndex = pivotIndex + R`).
4. **Immutability:** Confirmed signals written to MySQL (`signals` table) have a unique constraint `(instrument_id, strategy_version_id, timeframe, candle_timestamp, signal_type)` and are never retroactively altered.

## 2. Persistence & Security Architecture (v1.1)

- **MySQL + Prisma Repositories:** `apps/api` persists users, `user_sessions` (for JWT `jti` expiration & logout revocation), strategies, instruments, candles, signals, encrypted broker accounts, notifications, backtests, `webhook_events`, audit logs, and transactional paper trading ledger state (`prisma.$transaction`). `MemoryPlatformRepository` is restricted to isolated test mode (`STORAGE_MODE=memory`, forbidden in `NODE_ENV=production`).
- **No Automatic Order Execution:** Broker adapters implement read-only market data, quotes, option chains, and WebSocket feeds. Order placement methods are intentionally omitted from the runtime adapter interface.
- **Credential Protection & Production Fail-Fast:** `loadEnvConfig()` rejects missing or example-default `JWT_SECRET`, `CREDENTIAL_ENCRYPTION_KEY`, `TRADINGVIEW_WEBHOOK_SECRET`, `ADMIN_PASSWORD`, and `DATABASE_URL` when `NODE_ENV=production`. Broker secrets are AES-256-GCM encrypted at rest and redacted from logs and error responses.
- **CSRF & Session Security:** Cookie-authenticated mutations require matching `tradepulse_csrf` cookie + `X-CSRF-Token` header + Origin verification. Webhook endpoints verify HMAC-SHA256 or timing-safe shared secrets (`verifyTimingSafeSecret`) and persist `idempotency_key` in MySQL.

## 4. Platform Parity Strategy

All three execution environments—**Pine Script v6**, **Node.js TypeScript (`packages/indicators`, `packages/strategy-engine`)**, and **Python (`apps/backtesting`)**—implement the exact same mathematical definitions for EMA, SMA, Wilder's RSI, MACD, Wilder's ATR/ADX, Supertrend, Session VWAP, Bollinger Bands, Stochastic RSI, and weighted scoring (`v1.0.0`). Parity tests in `tests/parity/` validate deterministic agreement on shared reference datasets.
