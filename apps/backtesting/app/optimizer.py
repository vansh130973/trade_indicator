"""Research-only parameter grid & random search optimizer (never auto-deployed to live signals)."""

from __future__ import annotations

import itertools
import random
from typing import Any

from .engine import run_backtest


def grid_search_parameters(
    candles: list[dict[str, Any]],
    min_scores: list[int] | None = None,
    atr_mults: list[float] | None = None,
    target_rs: list[float] | None = None,
    **base_kwargs: Any,
) -> list[dict[str, Any]]:
    min_scores = min_scores or [65, 70, 75]
    atr_mults = atr_mults or [1.2, 1.5, 2.0]
    target_rs = target_rs or [1.5, 2.0, 2.5]

    results: list[dict[str, Any]] = []
    kwargs = dict(base_kwargs)
    kwargs.setdefault("data_source", "RESEARCH_ONLY")
    for ms, am, tr in itertools.product(min_scores, atr_mults, target_rs):
        res = run_backtest(candles, min_score=ms, atr_sl_mult=am, target_r_multiple=tr, **kwargs)
        m = res["metrics"]
        results.append(
            {
                "params": {"min_score": ms, "atr_sl_mult": am, "target_r_multiple": tr},
                "net_profit": m["net_profit"],
                "profit_factor": m["profit_factor"],
                "profit_factor_defined": m.get("profit_factor_defined", m["profit_factor"] is not None),
                "max_drawdown_pct": m["max_drawdown_pct"],
                "sharpe_ratio": m["sharpe_ratio"],
                "annualized_sharpe_ratio": m.get("annualized_sharpe_ratio"),
                "total_trades": m["total_trades"],
            }
        )
    results.sort(key=lambda r: (r["sharpe_ratio"] if r["sharpe_ratio"] is not None else float("-inf"), r["net_profit"]), reverse=True)
    return results


def random_search_parameters(
    candles: list[dict[str, Any]],
    iterations: int = 8,
    seed: int = 42,
    **base_kwargs: Any,
) -> list[dict[str, Any]]:
    rng = random.Random(seed)
    results: list[dict[str, Any]] = []
    kwargs = dict(base_kwargs)
    kwargs.setdefault("data_source", "RESEARCH_ONLY")
    for _ in range(iterations):
        ms = rng.choice([60, 65, 70, 75, 80])
        am = round(rng.uniform(1.0, 2.5), 2)
        tr = round(rng.uniform(1.5, 3.0), 2)
        res = run_backtest(candles, min_score=ms, atr_sl_mult=am, target_r_multiple=tr, **kwargs)
        m = res["metrics"]
        results.append(
            {
                "params": {"min_score": ms, "atr_sl_mult": am, "target_r_multiple": tr},
                "net_profit": m["net_profit"],
                "profit_factor": m["profit_factor"],
                "profit_factor_defined": m.get("profit_factor_defined", m["profit_factor"] is not None),
                "max_drawdown_pct": m["max_drawdown_pct"],
                "sharpe_ratio": m["sharpe_ratio"],
                "annualized_sharpe_ratio": m.get("annualized_sharpe_ratio"),
                "total_trades": m["total_trades"],
            }
        )
    results.sort(key=lambda r: (r["sharpe_ratio"] if r["sharpe_ratio"] is not None else float("-inf"), r["net_profit"]), reverse=True)
    return results
