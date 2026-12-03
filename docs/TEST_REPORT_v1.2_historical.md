# TradePulse X – Automated Test & Verification Report (v1.2)

> Every status entry reflects commands actually executed in this workspace. External services requiring live credentials or external compilers are explicitly marked `BLOCKED` / `UNVERIFIED`.

## Verified Commands & Counts

1. **Prisma Schema & MySQL Migrations**
   - `prisma validate --schema=prisma/schema.prisma`: **PASSED**
   - `prisma generate --schema=prisma/schema.prisma`: **PASSED** (Prisma Client v6.19.3)
   - `prisma migrate deploy` (`20261130000000_init` + `20261130120000_v1_1_ledger_sessions`) on Docker MySQL `tradepulse_x` and isolated test DB `tradepulse_x_test`: **PASSED**

2. **Lint, Build & Typecheck (All 12 Workspaces)**
   - `npm run lint` (`eslint .`): **PASSED** (0 errors)
   - `npm run build`: **PASSED** (topological packages + `api`, `worker`, `web` Vite bundle, `database`)
   - `npm run typecheck`: **PASSED** (0 errors)

3. **Vitest Unit, Parity, Integration, WebSocket & MySQL Persistence (`npm test`)**
   - `tests/unit/indicators-and-market-data.test.ts`: **5/5 PASSED** (batch vs incremental parity, sanitization/gaps, index VWAP/RelVol handling, missing first-bar incomplete HTF detection vs complete HTF confirmation, NSE session hours, OI/PCR)
   - `tests/unit/risk-and-notifications.test.ts`: **7/7 PASSED**
   - `tests/parity/non-repainting-and-parity.test.ts`: **8/8 PASSED** (prefix replay invariant, batch vs `IncrementalSignalEngine` parity, incomplete HTF rejection, stale live candle blocking, lifecycle events, TS vs Python indicator parity within `1e-6`, TS vs Python session-aware HTF aggregation parity across missing first/middle/final bars & D1/shortened closes, `LiveCandleAggregator` cumulative-to-delta volume & future/out-of-order tick rejection, `roundToTickStrict` / `calculateStopAndTargets` strict zero-rounding guard)
   - `tests/integration/api-and-security.test.ts`: **8/8 PASSED** (auth/CSRF, unknown instruments, invalid date ranges, unknown `strategyId` 404 rejection, >600-bar historical date range retrieval, 503 when Python backtester down, paper capital reservation & single-charged entry cost & oversized close rejection, tick misalignment & post-slippage LIMIT rejection, consecutive-loss limit, historical date control, D1 multi-day webhook `candleOpenTimestamp`/`candleCloseTimestamp`/`alertGeneratedAt` ingestion, LIVE mode 503 guard)
   - `tests/integration/security.test.ts` (`npm run test:security`): **3/3 PASSED** (production default secret rejection, CSRF & logout revocation, timing-safe secret & broker credential non-leakage)
   - `tests/integration/mysql-persistence.test.ts`: **1/1 PASSED** (real MySQL `tradepulse_x_test` restart persistence for sessions/paper ledger/webhooks, secret scrubbing on failed webhooks, retry after `processed: false`, concurrent `Promise.all` paper orders serialized via MySQL `SELECT ... FOR UPDATE`)
   - `tests/integration/websocket.test.ts`: **1/1 PASSED** (unauthenticated socket rejection + live `market:status` & `scanner:update` events)
   - **Total Vitest:** **7 test files, 33/33 PASSED** (`npm run test:security`: **3/3 PASSED**)

4. **Python Backtesting & FastAPI Suite (`apps/backtesting/.venv/bin/pytest -v`)**
   - `tests/test_backtesting.py`: **14/14 PASSED** (no-lookahead, determinism/CSV/monthly split, walk-forward, FastAPI endpoints, 240 unconfirmed rejection -> 400, high<low -> 422, 60 duplicate timestamps -> 400, timeframe aggregation/validation, non-shortable enforcement, small-price/incompatible tick rejection -> 400, missing `isConfirmed` -> 422 & timeframe spacing mismatch -> 400 & `UNSPECIFIED` default source, missing first/middle/final HTF component rejection, zero-loss `profit_factor: None` (`profit_factor_defined: False`) & trade vs annualized Sharpe/MTM monthly returns, 240-bar walk-forward & warmup/evaluation date isolation)

5. **Playwright Headless Chrome E2E (`npm run test:e2e`)**
   - `tests/e2e/app.spec.ts`: **1/1 PASSED** against live Docker `http://127.0.0.1:8080` (Login, Dashboard, Market Scanner, Paper Trading, Backtesting, Settings)

6. **Docker Compose & Container Health**
   - `docker compose config -q`: **PASSED**
   - `docker compose up -d --build`: **PASSED** (6 containers up: `web`, `api`, `worker`, `backtesting`, `mysql`, `redis`; `/api/v1/health` returns `version: "1.2.0"`, `/api/v1/ready` returns `200 OK` with `database: "connected"`, `redis: "connected"`, Python `/health` returns `version: "1.2.0"`)

7. **Synthetic Multi-Regime Strategy Evaluation (`scripts/validate-strategy.ts`)**
   - Executed across 5 `SYNTHETIC_FIXTURE` cases (`RELIANCE-EQ`, `TCS-EQ`, `HDFCBANK-EQ`, `INFY-EQ`, `NIFTY` on `M5+M15` and `M15+H1`, 3-fold walk-forward). **NOT** real historical NSE market data (blocked on authorized NSE historical feed).

## External Blockers / Unverified Integrations
- **TradingView Pine Script v6 Compilation:** **UNVERIFIED** (no local Pine Script compiler binary; requires pasting into TradingView Pine Editor).
- **Angel One SmartAPI Live Session & Live NSE Data:** **BLOCKED / UNVERIFIED** (requires authorized `ANGEL_ONE_API_KEY`, `CLIENT_CODE`, `MPIN`, `TOTP_SECRET` credentials).
- **Authorized Historical NSE Dataset Validation (Phase 11):** **BLOCKED** on authorized historical market data source (only synthetic regime fixtures evaluated).
- **External Email SMTP / Telegram / Firebase Cloud Messaging Live Delivery:** **UNVERIFIED** without live SMTP/Telegram/Firebase credentials (test harness verified honest `422 NOTIFICATION_DELIVERY_FAILED` when unconfigured).
- **Phase 2/3 Brokers (Zerodha, Upstox, Dhan, Groww, Binance, MT4/MT5):** **PLANNED / UNVERIFIED**.
