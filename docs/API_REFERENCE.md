# TradePulse X – API Reference (`/api/v1`)

Interactive OpenAPI / Swagger UI is served at `GET /api/v1/docs` and raw schema at `GET /api/v1/openapi.json`.

## Authentication
- `POST /api/v1/auth/login` – Sets `HttpOnly` `SameSite=Lax` session cookie.
- `POST /api/v1/auth/logout` – Clears session cookie.
- `GET /api/v1/auth/me` – Returns authenticated user and current `DEMO` / `LIVE` mode.

## Core Endpoints
- Market: `GET /market/status`, `GET /market/instruments`, `GET /market/quotes`, `GET /market/candles`
- Signals: `GET /signals`, `GET /signals/latest`, `GET /signals/:id`, `GET /signals/:id/explanation`
- Scanner: `GET /scanner`, `POST /scanner/run`, `GET /scanner/results`
- Strategies: `GET /strategies`, `POST /strategies`, `PATCH /strategies/:id`, `POST /strategies/:id/validate`
- Backtesting: `POST /backtests`, `GET /backtests`, `GET /backtests/:id`, `GET /backtests/:id/trades`, `GET /backtests/:id/metrics`
- Paper Trading: `GET /paper/account`, `GET /paper/positions`, `POST /paper/orders`, `GET /paper/trades`
- Brokers (Read-Only): `GET /brokers`, `POST /brokers/connect`, `POST /brokers/disconnect`, `GET /brokers/status`
- Options: `GET /options/chain`, `GET /options/analytics`
- Notifications: `GET /notifications`, `POST /notifications/test`, `PATCH /notifications/settings`
- Webhooks: `POST /webhooks/tradingview`
- Health: `GET /health`, `GET /ready`
