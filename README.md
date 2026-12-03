# TradePulse X v1.4.0 – Universal Smart BUY & SELL Indicator & Signal Platform

> **Disclaimer:** TradePulse X is designed strictly for **personal quantitative research, technical analysis, paper trading, and manual trading notifications**. It does **not** automatically execute broker orders, does **not** guarantee profits or win rates, and is **not** SEBI-registered investment advice. Commercial signal distribution is disabled by default.

## Overview

TradePulse X is a production-oriented, modular trading signal platform combining:

1. **TradingView Pine Script v6** (`indicators/tradingview/tradepulse-indicator.pine` & `tradepulse-strategy.pine`) with intended confirmed-candle behavior (compiler/replay verification pending) (`barstate.isconfirmed` + confirmed HTF `request.security(..., lookahead = barmerge.lookahead_on)`).
2. **Deterministic Signal & Risk Engine** (`packages/indicators`, `packages/strategy-engine`, `packages/risk-engine`) written in strict TypeScript with incremental and batch parity.
3. **Broker Adapter Architecture** (`packages/broker-adapters`) starting with implemented read-only **Angel One SmartAPI** adapter (live verification pending) (`apiconnect.angelone.in`, WebSocket v2 `wss://smartapisocket.angelone.in/smart-stream`, `OpenAPIScripMaster.json`), plus extensible adapters for Phase 2/3 platforms.
4. **Python Event-Driven Backtesting & Research Engine** (`apps/backtesting`) using FastAPI, Pandas, NumPy, and Pytest with realistic slippage, brokerage/taxes, gap handling, and walk-forward validation.
5. **Node.js REST API & BullMQ Worker** (`apps/api`, `apps/worker`) backed by **MySQL 8+ (Prisma ORM)** and **Redis**, with Socket.IO real-time streaming and multi-channel deduplicated notifications (In-App, Email SMTP, Telegram, Firebase Cloud Messaging, TradingView Webhooks).
6. **React Trading Terminal Dashboard** (`apps/web`) built with Vite, TypeScript, Tailwind CSS, Zustand, TanStack Query, and TradingView Lightweight Charts.

## Monorepo Structure

```text
tradepulse-x/
├── apps/
│   ├── web/               # React + Vite + Lightweight Charts dashboard
│   ├── api/               # Express + Socket.IO + Swagger REST API (/api/v1)
│   ├── worker/            # BullMQ scanner & notification background worker
│   └── backtesting/       # Python FastAPI + Pandas/NumPy event-driven backtester
├── packages/
│   ├── shared/            # Types, constants, config, logger, crypto utilities
│   ├── market-data/       # Market sessions, holidays, candle aggregator, demo feed
│   ├── indicators/        # 20 deterministic technical indicators (batch + incremental)
│   ├── strategy-engine/   # Scoring, market conditions, price action, non-repainting engine
│   ├── risk-engine/       # Position sizing, ATR/swing/pct stops, daily limits, R:R
│   ├── broker-adapters/   # Common BrokerAdapter interface + Angel One SmartAPI
│   ├── notifications/     # Deduplicated Email, Telegram, FCM, In-App dispatcher
│   └── validation/        # Zod request/response/external payload schemas
├── indicators/
│   ├── tradingview/       # Pine Script v6 indicator & strategy
│   ├── metatrader4/       # Phase 3 MQL4 placeholder/readme
│   └── metatrader5/       # Phase 3 MQL5 placeholder/readme
├── database/              # Prisma schema, MySQL migrations, seed scripts
├── infrastructure/        # Dockerfiles & Nginx reverse proxy
├── scripts/               # Backup, restore, and benchmark utilities
├── tests/                 # Unit, integration, parity, security, e2e tests
└── docs/                  # Strategy, TradingView, API, and Deployment guides
```

## Quick Start (Development)

1. **Copy environment template:**
   ```bash
   cp .env.example .env
   ```
2. **Install dependencies:**
   ```bash
   npm ci
   ```
3. **Database setup (MySQL 8+ & Redis):**
   ```bash
   npm run db:generate
   npm run db:migrate
   npm run db:seed
   ```
4. **Run automated tests & lint:**
   ```bash
   npm run lint
   npm run build
   npm run typecheck
   npm test
   npm run test:security
   (cd apps/backtesting && .venv/bin/pytest -v)
   npm run test:core
   ```
5. **Create clean source-only release archive:**
   ```bash
   npm run package:release
   ```
6. **Start services in development:**
   ```bash
   npm run dev:api
   npm run dev:worker
   npm run dev:web
   ```

See [docs/DEPLOYMENT_GUIDE.md](docs/DEPLOYMENT_GUIDE.md) for Docker Compose and Ubuntu VPS production setup.

## v1.4 release candidate

See [TEST_REPORT.md](TEST_REPORT.md) for actual independent test results and [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md) for unresolved verification gates. Start in DEMO mode only. No real `.env` is distributed. Copy `.env.example`, set unique local secrets, and configure the database before starting. Rotate any real secrets included in earlier archives.

### Python service setup

```bash
cd apps/backtesting
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python -m pytest -q
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Indian-equity candle timestamps are UTC epoch milliseconds of session-aligned candle opens (09:15 IST anchor), including daily session opens and Monday weekly anchors. The engine rejects invalid session bars rather than silently including them; holiday/shortened-session calendars must be supplied accurately. Native HTF data without aggregation counts is treated as externally supplied data, not independently certified. For aggregated external HTF bars the optional count metadata must be complete and consistent with the declared chart timeframe. Coverage is based on the requested calendar grid, separate from warmup.
