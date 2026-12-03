# TradingView Pine Script v6 Installation & Usage Guide

> **Verification Note:** No local TradingView compiler CLI exists in this workspace. Both scripts are authored strictly to Pine Script v6 specifications and must be pasted into TradingView's Pine Editor for live compilation on TradingView servers.

## Files Included
1. [tradepulse-indicator.pine](file:///home/ilogix/VanshPractice/Projects/trading_platform/indicators/tradingview/tradepulse-indicator.pine) – Chart overlay indicator with BUY/SELL/EXIT signals, Entry/SL/T1–T3 lines, confirmation dashboard, and JSON webhook alerts.
2. [tradepulse-strategy.pine](file:///home/ilogix/VanshPractice/Projects/trading_platform/indicators/tradingview/tradepulse-strategy.pine) – Matching backtesting strategy (`strategy(...)`) with commission, slippage, date range, session, and risk-based position sizing.

## Installation Steps
1. Open [TradingView](https://www.tradingview.com/chart/) and open the **Pine Editor** tab at the bottom.
2. Click **Open -> New blank indicator**, delete the template text, and paste the full contents of `tradepulse-indicator.pine`.
3. Click **Save** and then **Add to chart**.
4. Repeat with **Open -> New blank strategy** using `tradepulse-strategy.pine` when running TradingView Strategy Tester backtests.

## Setting Up Webhook Alerts
1. Ensure your TradePulse X API is accessible via HTTPS (e.g., `https://your-domain.com/api/v1/webhooks/tradingview`).
2. In the indicator settings under **5. Visuals, Theme & Webhook**, enter your `TRADINGVIEW_WEBHOOK_SECRET` (must match the backend `.env`).
3. Create an Alert in TradingView:
   - **Condition:** `TradePulse X – Universal Smart BUY & SELL Indicator v1.0` -> `Any alert() function call`.
   - **Webhook URL:** `https://your-domain.com/api/v1/webhooks/tradingview`.
   - **Frequency:** Handled inside script via `alert.freq_once_per_bar_close`.

## TradingView Subscription Limitations
- **Free (Basic):** Maximum 2 indicators per chart, 1–5 active server-side alerts, **no webhook notifications** (webhooks require Essential/Plus/Premium or higher), and delayed data on some exchanges.
- **Essential / Plus / Premium:** Required for TradingView webhook delivery to external endpoints, higher alert quotas, and second-based intervals (Premium).
- **Real-Time NSE Data:** TradingView may require an exchange real-time market data add-on for live NSE ticks; otherwise 15-minute delayed data may apply depending on symbol/plan.

## Non-Repainting Design
- Chart signals are gated by `barstate.isconfirmed`.
- Higher-timeframe (`request.security`) queries index `[1]` inside the requested expression with `lookahead = barmerge.lookahead_off`.
- Strategy backtests use `process_orders_on_close = false` so confirmed signals fill at the next bar's open.
