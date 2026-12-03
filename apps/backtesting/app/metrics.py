"""Performance metrics calculation for TradePulse X backtests (v1.4.0)."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any
import numpy as np

# Approximate NSE trading periods per year (6.25h/day * 252 trading days)
PERIODS_PER_YEAR: dict[str, int] = {
    "M1": 375 * 252,
    "M3": 125 * 252,
    "M5": 75 * 252,
    "M15": 25 * 252,
    "M30": 13 * 252,
    "H1": 7 * 252,
    "H4": 2 * 252,
    "D1": 252,
    "W1": 52,
}


def compute_backtest_metrics(
    trades: list[dict[str, Any]],
    equity_curve: list[dict[str, Any]],
    initial_capital: float,
    benchmark_return_pct: float | None = None,
    total_bars: int = 0,
    bars_in_market: int = 0,
    open_positions_at_end: int = 0,
    chart_timeframe: str = "M5",
    target_return: float = 0.0,
) -> dict[str, Any]:
    if initial_capital <= 0 or not np.isfinite(initial_capital):
        raise ValueError(f"initial_capital must be finite and positive (got {initial_capital}).")

    eq_vals = (
        np.array([float(p["equity"]) for p in equity_curve], dtype=float)
        if equity_curve
        else np.array([], dtype=float)
    )

    # Always include initial_capital as the baseline equity point so early losses from peak=initial_capital count cleanly
    baseline_eq = (
        np.concatenate([np.array([float(initial_capital)], dtype=float), eq_vals])
        if len(eq_vals) > 0
        else np.array([float(initial_capital)], dtype=float)
    )
    peaks = np.maximum.accumulate(baseline_eq)
    drawdowns = np.where(peaks > 0, (peaks - baseline_eq) / peaks * 100.0, 0.0)
    max_drawdown_pct = round(float(np.max(drawdowns)), 4)

    # Mark-to-market monthly P&L and percentage returns from equity curve
    monthly_pnl: dict[str, float] = {}
    monthly_returns_pct: dict[str, float] = {}
    if equity_curve:
        month_prev_close_eq = float(initial_capital)
        current_month: str | None = None
        last_month_eq = float(initial_capital)
        for pt in equity_curve:
            mkey = datetime.fromtimestamp(pt["timestamp"] / 1000.0, tz=timezone.utc).strftime("%Y-%m")
            eq = float(pt["equity"])
            if current_month is None:
                current_month = mkey
                month_prev_close_eq = float(initial_capital)
            elif mkey != current_month:
                month_prev_close_eq = max(last_month_eq, 1e-6)
                current_month = mkey
            pnl = round(eq - month_prev_close_eq, 2)
            monthly_pnl[mkey] = pnl
            monthly_returns_pct[mkey] = round((pnl / max(month_prev_close_eq, 1e-6)) * 100.0, 4)
            last_month_eq = eq

    # Annualized MTM equity-curve Sharpe / Sortino (relative to baseline initial_capital -> period return series)
    periods_per_year = PERIODS_PER_YEAR.get(chart_timeframe, 252)
    annualized_sharpe: float | None = None
    annualized_sortino: float | None = None
    if len(baseline_eq) >= 3:
        prev_eq = np.where(baseline_eq[:-1] > 0, baseline_eq[:-1], np.nan)
        period_rets = (baseline_eq[1:] - baseline_eq[:-1]) / prev_eq
        period_rets = period_rets[np.isfinite(period_rets)]
        if len(period_rets) >= 2:
            mean_p = float(np.mean(period_rets))
            std_p = float(np.std(period_rets, ddof=1))
            if std_p > 1e-12:
                annualized_sharpe = round((mean_p / std_p) * float(np.sqrt(periods_per_year)), 4)
            downside_p = np.minimum(0.0, period_rets - target_return)
            down_dev_p = float(np.sqrt(np.mean(downside_p ** 2)))
            if down_dev_p > 1e-12:
                annualized_sortino = round(((mean_p - target_return) / down_dev_p) * float(np.sqrt(periods_per_year)), 4)

    total_trades = len(trades)
    if total_trades == 0:
        return {
            "total_trades": 0,
            "winning_trades": 0,
            "losing_trades": 0,
            "win_rate_pct": 0.0,
            "gross_profit": 0.0,
            "gross_loss": 0.0,
            "net_profit": 0.0,
            "net_return_pct": 0.0,
            "profit_factor": None,
            "profit_factor_defined": False,
            "max_drawdown_pct": max_drawdown_pct,
            "sharpe_ratio": None,
            "sharpe_defined": False,
            "sortino_ratio": None,
            "sortino_defined": False,
            "trade_sharpe_ratio": None,
            "trade_sortino_ratio": None,
            "annualized_sharpe_ratio": annualized_sharpe,
            "annualized_sortino_ratio": annualized_sortino,
            "target_return_mar": target_return,
            "return_period_basis": f"MTM_{chart_timeframe} ({periods_per_year} periods/yr)",
            "expectancy": 0.0,
            "avg_risk_reward": 0.0,
            "max_consecutive_wins": 0,
            "max_consecutive_loss": 0,
            "total_costs": 0.0,
            "exposure_pct": 0.0,
            "open_positions_at_end": open_positions_at_end,
            "benchmark_return_pct": round(benchmark_return_pct, 2) if benchmark_return_pct is not None else None,
            "equity_curve": equity_curve,
            "monthly_pnl": monthly_pnl,
            "monthly_returns_pct": monthly_returns_pct,
        }

    net_pnls = np.array([float(t["net_pnl"]) for t in trades], dtype=float)
    gross_pnls = np.array([float(t["gross_pnl"]) for t in trades], dtype=float)
    costs = float(sum(float(t["costs"]) for t in trades))

    wins = net_pnls[net_pnls > 0]
    losses = net_pnls[net_pnls <= 0]
    winning_trades = int(len(wins))
    losing_trades = int(len(losses))
    win_rate_pct = round((winning_trades / total_trades) * 100.0, 2)

    gross_profit = round(float(np.sum(gross_pnls[gross_pnls > 0])), 2)
    gross_loss = round(float(abs(np.sum(gross_pnls[gross_pnls < 0]))), 2)
    net_profit = round(float(np.sum(net_pnls)), 2)
    net_return_pct = round((net_profit / initial_capital) * 100.0, 4)

    net_win_sum = float(np.sum(net_pnls[net_pnls > 0]))
    net_loss_sum = float(abs(np.sum(net_pnls[net_pnls < 0])))
    if net_loss_sum > 0:
        profit_factor: float | None = round(net_win_sum / net_loss_sum, 4)
        profit_factor_defined = True
    else:
        # Zero loss trades (or zero P&L with no losses): profit factor is mathematically undefined
        profit_factor = None
        profit_factor_defined = False

    max_cw = 0
    max_cl = 0
    cw = 0
    cl = 0
    for pnl in net_pnls:
        if pnl > 0:
            cw += 1
            cl = 0
            max_cw = max(max_cw, cw)
        else:
            cl += 1
            cw = 0
            max_cl = max(max_cl, cl)

    # Trade-based Sharpe / Sortino (downside deviation uses MAR target_return across ALL trades)
    returns = net_pnls / initial_capital
    mean_ret = float(np.mean(returns))
    std_ret = float(np.std(returns, ddof=1)) if len(returns) > 1 else 0.0
    downside_trade = np.minimum(0.0, returns - target_return)
    down_dev_trade = float(np.sqrt(np.mean(downside_trade ** 2)))

    trade_sharpe: float | None = round((mean_ret / std_ret) * float(np.sqrt(total_trades)), 4) if std_ret > 1e-12 else None
    trade_sortino: float | None = (
        round(((mean_ret - target_return) / down_dev_trade) * float(np.sqrt(total_trades)), 4)
        if down_dev_trade > 1e-12
        else None
    )

    final_sharpe = annualized_sharpe if annualized_sharpe is not None else trade_sharpe
    final_sortino = annualized_sortino if annualized_sortino is not None else trade_sortino

    expectancy = round(mean_ret * initial_capital, 4)
    avg_rr = round(float(np.mean([float(t.get("r_multiple", 0.0)) for t in trades])), 3)
    exposure_pct = round((bars_in_market / total_bars) * 100.0, 2) if total_bars > 0 else 0.0

    return {
        "total_trades": total_trades,
        "winning_trades": winning_trades,
        "losing_trades": losing_trades,
        "win_rate_pct": win_rate_pct,
        "gross_profit": gross_profit,
        "gross_loss": gross_loss,
        "net_profit": net_profit,
        "net_return_pct": net_return_pct,
        "profit_factor": profit_factor,
        "profit_factor_defined": profit_factor_defined,
        "max_drawdown_pct": max_drawdown_pct,
        "sharpe_ratio": final_sharpe,
        "sharpe_defined": final_sharpe is not None,
        "sortino_ratio": final_sortino,
        "sortino_defined": final_sortino is not None,
        "trade_sharpe_ratio": trade_sharpe,
        "trade_sortino_ratio": trade_sortino,
        "annualized_sharpe_ratio": annualized_sharpe,
        "annualized_sortino_ratio": annualized_sortino,
        "target_return_mar": target_return,
        "return_period_basis": f"MTM_{chart_timeframe} ({periods_per_year} periods/yr)",
        "expectancy": expectancy,
        "avg_risk_reward": avg_rr,
        "max_consecutive_wins": max_cw,
        "max_consecutive_loss": max_cl,
        "total_costs": round(costs, 2),
        "exposure_pct": exposure_pct,
        "open_positions_at_end": open_positions_at_end,
        "benchmark_return_pct": round(benchmark_return_pct, 2) if benchmark_return_pct is not None else None,
        "equity_curve": equity_curve,
        "monthly_pnl": monthly_pnl,
        "monthly_returns_pct": monthly_returns_pct,
    }
