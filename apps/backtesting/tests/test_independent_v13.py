"""Independent v1.2/v1.3 regression test suite (strategy config, walk-forward, calendar, metrics, external HTF, empty ranges, lifecycle)."""

from __future__ import annotations

from datetime import datetime, timezone
from zoneinfo import ZoneInfo
import pandas as pd
import pytest
from fastapi.testclient import TestClient

from app.engine import resample_confirmed_htf, run_backtest, walk_forward_validate
from app.main import app
from app.metrics import compute_backtest_metrics


IST = ZoneInfo("Asia/Kolkata")


def _make_nse_sessions(days: int = 4, *, trend: str = "UP", start_day: int = 16) -> list[dict]:
    """Generate synthetic NSE session-aligned M5 bars (09:15..15:25 IST, 75 bars/day) with zero weekends."""
    bars: list[dict] = []
    price = 1000.0 if trend == "UP" else 2000.0
    d_offset = 0
    sessions_built = 0
    bar_idx = 0
    while sessions_built < days:
        dt_local = datetime(2026, 11, start_day + d_offset, 9, 15, tzinfo=IST)
        d_offset += 1
        if dt_local.weekday() >= 5:
            continue
        sessions_built += 1
        start_ms = int(dt_local.astimezone(timezone.utc).timestamp() * 1000)
        for slot in range(75):
            ts = start_ms + slot * 300_000
            if trend == "UP":
                # Gentle zigzag pullback then steady uptrend
                step = 0.0022 if bar_idx >= 55 else 0.0008
                if slot in (20, 45) and bar_idx >= 70:
                    step = -0.001
            elif trend == "DOWN":
                step = -0.0022 if bar_idx >= 55 else -0.0008
            else:
                step = 0.0002 if slot % 2 == 0 else -0.0002
            o = round(price, 2)
            c = round(max(10.0, o * (1 + step)), 2)
            h = round(max(o, c) * 1.0018, 2)
            lo = round(min(o, c) * 0.9982, 2)
            bars.append(
                {
                    "timestamp": ts,
                    "open": o,
                    "high": h,
                    "low": lo,
                    "close": c,
                    "volume": 120_000.0 + (slot % 5) * 15_000.0,
                    "isConfirmed": True,
                }
            )
            price = c
            bar_idx += 1
    return bars


def test_1_strategy_config_rejects_unknown_keys_bad_weight_sums_and_applies_settings() -> None:
    candles = _make_nse_sessions(3, trend="UP")
    client = TestClient(app)

    # Unknown / mismatched weight key (`ema` instead of canonical `emaTrend`) MUST reject with 400/422, not fall back silently
    bad_weights = {
        "ema": 20,
        "rsi": 10,
        "macd": 10,
        "supertrend": 15,
        "vwap": 10,
        "volume": 10,
        "sr": 15,
        "htf": 10,
    }
    r_bad = client.post(
        "/backtests/run",
        json={"candles": candles, "weights": bad_weights, "data_source": "SYNTHETIC_FIXTURE"},
    )
    assert r_bad.status_code in (400, 422)

    # Weight sum != 100 MUST reject
    r_sum = client.post(
        "/backtests/run",
        json={
            "candles": candles,
            "weights": {
                "emaTrend": 30,
                "rsiMomentum": 10,
                "macdConfirmation": 10,
                "supertrend": 15,
                "vwap": 10,
                "volumeConfirmation": 10,
                "supportResistance": 15,
                "higherTimeframeTrend": 10,
            },
            "data_source": "SYNTHETIC_FIXTURE",
        },
    )
    assert r_sum.status_code in (400, 422)

    # Unknown root payload field MUST reject (`extra="forbid"`)
    r_unknown = client.post(
        "/backtests/run",
        json={"candles": candles, "unknownSettingXYZ": 123, "data_source": "SYNTHETIC_FIXTURE"},
    )
    assert r_unknown.status_code in (400, 422)

    # Parameter sensitivity: verify changing risk_per_trade_pct, min_score_gap, min_risk_reward, sl_method, and session filter changes outcomes
    base_res = run_backtest(
        candles,
        risk_per_trade_pct=0.2,
        min_score=60,
        min_score_gap=10,
        min_risk_reward=1.5,
        adx_min=10.0,
        rel_vol_min=0.8,
        sl_method="ATR",
        data_source="SYNTHETIC_FIXTURE",
    )
    assert len(base_res["trades"]) >= 1

    high_risk = run_backtest(
        candles,
        risk_per_trade_pct=2.5,
        min_score=60,
        min_score_gap=10,
        min_risk_reward=1.5,
        adx_min=10.0,
        rel_vol_min=0.8,
        sl_method="ATR",
        data_source="SYNTHETIC_FIXTURE",
    )
    assert high_risk["trades"][0]["quantity"] > base_res["trades"][0]["quantity"]

    pct_sl = run_backtest(
        candles,
        min_score=60,
        min_score_gap=10,
        adx_min=10.0,
        rel_vol_min=0.8,
        sl_method="PERCENTAGE",
        pct_stop_loss=3.0,
        data_source="SYNTHETIC_FIXTURE",
    )
    assert pct_sl["trades"][0]["stop_loss"] != base_res["trades"][0]["stop_loss"]

    strict_rr = run_backtest(
        candles,
        min_score=60,
        min_score_gap=10,
        min_risk_reward=4.0,
        target_r_multiple=2.0,
        adx_min=10.0,
        rel_vol_min=0.8,
        data_source="SYNTHETIC_FIXTURE",
    )
    assert strict_rr["metrics"]["total_trades"] == 0

    strict_gap = run_backtest(
        candles,
        min_score=60,
        min_score_gap=60,
        adx_min=10.0,
        rel_vol_min=0.8,
        data_source="SYNTHETIC_FIXTURE",
    )
    assert strict_gap["metrics"]["total_trades"] <= base_res["metrics"]["total_trades"]


def test_2_walk_forward_respects_requested_evaluation_dates_and_warmup_isolation() -> None:
    candles = _make_nse_sessions(4, trend="UP")  # 300 bars
    eval_start = candles[120]["timestamp"]
    eval_end = candles[269]["timestamp"]

    wf = walk_forward_validate(
        candles,
        splits=2,
        min_score=60,
        evaluation_start_ms=eval_start,
        evaluation_end_ms=eval_end,
        data_source="SYNTHETIC_FIXTURE",
    )
    assert len(wf["folds"]) == 2
    assert wf["folds"][0]["in_sample_period"]["start_ms"] >= eval_start
    assert wf["folds"][-1]["out_of_sample_period"]["end_ms"] <= eval_end

    # Invalid fold configuration rejected before evaluation
    with pytest.raises(ValueError):
        walk_forward_validate(candles, splits=1, data_source="SYNTHETIC_FIXTURE")


def test_3_nse_two_complete_sessions_zero_missing_candles() -> None:
    candles = _make_nse_sessions(2, trend="UP")  # Exact 150 bars (75 + 75)
    assert len(candles) == 150
    res = run_backtest(
        candles,
        evaluation_start_ms=candles[0]["timestamp"],
        evaluation_end_ms=candles[-1]["timestamp"],
        requested_start_ms=candles[0]["timestamp"],
        requested_end_ms=candles[-1]["timestamp"],
        exchange_code="NSE",
        min_score=60,
        data_source="SYNTHETIC_FIXTURE",
    )
    assert res["coverage"]["missing_candles"] == 0
    assert res["coverage"]["missing_candles_estimate"] == 0


def test_4_financial_metrics_initial_capital_drawdown_and_sortino() -> None:
    # Peak = initial_capital 100000 -> drop to 90000 -> recover to 95000 => 10% max drawdown even if 100000 isn't in eq list!
    eq_without_initial = [
        {"timestamp": 1764500000000, "equity": 90_000.0},
        {"timestamp": 1764500300000, "equity": 95_000.0},
    ]
    trades = [
        {"net_pnl": -10_000.0, "gross_pnl": -9_950.0, "costs": 50.0, "r_multiple": -1.0, "exit_reason": "STOP_LOSS"},
        {"net_pnl": 5_000.0, "gross_pnl": 5_050.0, "costs": 50.0, "r_multiple": 0.5, "exit_reason": "TARGET_HIT"},
    ]
    m = compute_backtest_metrics(trades, eq_without_initial, initial_capital=100_000.0, chart_timeframe="D1")
    assert m["max_drawdown_pct"] == 10.0

    # Zero-profit with loss (all losses -> PF = 0.0, defined = True) vs undefined Sortino when zero downside deviation
    all_win_eq = [
        {"timestamp": 1764500000000, "equity": 100_000.0},
        {"timestamp": 1764586400000, "equity": 101_000.0},
        {"timestamp": 1764672800000, "equity": 102_000.0},
    ]
    m_win = compute_backtest_metrics(
        [{"net_pnl": 2000.0, "gross_pnl": 2020.0, "costs": 20.0, "r_multiple": 2.0, "exit_reason": "TARGET_HIT"}],
        all_win_eq,
        initial_capital=100_000.0,
        chart_timeframe="D1",
    )
    assert m_win["profit_factor"] is None
    assert m_win["profit_factor_defined"] is False
    assert m_win["sortino_ratio"] is None

    # Trade-level Sortino with single negative return is well-defined when calculated over all returns vs target MAR=0
    assert m["trade_sortino_ratio"] is not None


def test_5_external_htf_candles_validation_interval_alignment_and_staleness() -> None:
    candles = _make_nse_sessions(2, trend="UP")
    client = TestClient(app)

    # Supplying 5-minute candles as 15-minute HTF candles MUST be rejected (HTTP 400)
    r_bad_htf = client.post(
        "/backtests/run",
        json={
            "candles": candles,
            "htf_candles": candles,  # M5 spacing passed for higher_timeframe="M15"
            "chart_timeframe": "M5",
            "higher_timeframe": "M15",
            "data_source": "SYNTHETIC_FIXTURE",
        },
    )
    assert r_bad_htf.status_code in (400, 422)

    # Stale HTF candles (only covering day 1, hours behind day 2 bar) must NOT keep confirming day 2 signals
    htf_all = resample_confirmed_htf(pd.DataFrame(candles), "M15", 300_000, exchange_code="NSE").to_dict("records")
    stale_htf = htf_all[:10]
    res_stale = run_backtest(
        candles,
        htf_candles=stale_htf,
        require_htf_align=True,
        min_score=55,
        data_source="SYNTHETIC_FIXTURE",
    )
    # Day 2 bars cannot get HTF-confirmed entries from stale day 1 HTF bars
    day2_start = candles[75]["timestamp"]
    assert all(tr["entry_time"] < day2_start for tr in res_stale["trades"])

    # Daily, Weekly (with Friday exchange holiday), and shortened-session HTF confirmation
    day1_open = candles[0]["timestamp"]
    shortened = {"2026-11-16": "10:15"}
    d1_short = resample_confirmed_htf(
        pd.DataFrame(candles[:12]),
        "D1",
        300_000,
        exchange_code="NSE",
        shortened_close_by_date=shortened,
    )
    assert len(d1_short) == 1 and bool(d1_short.iloc[0]["isConfirmed"]) is True

    # 5 trading days Mon..Thu when Fri 2026-11-20 is a holiday -> W1 closes Thu 15:30 and confirms!
    mon_to_thu = _make_nse_sessions(4, trend="UP", start_day=16)
    w1_hol = resample_confirmed_htf(
        pd.DataFrame(mon_to_thu),
        "W1",
        300_000,
        exchange_code="NSE",
        holidays=["2026-11-20"],
    )
    assert len(w1_hol) == 1 and bool(w1_hol.iloc[0]["isConfirmed"]) is True
    _ = day1_open


def test_6_empty_evaluation_period_rejected_and_partial_coverage_reported() -> None:
    candles = _make_nse_sessions(2, trend="UP")
    client = TestClient(app)

    future_start = candles[-1]["timestamp"] + 10 * 86_400_000
    future_end = future_start + 86_400_000
    r_empty = client.post(
        "/backtests/run",
        json={
            "candles": candles,
            "evaluation_start_ms": future_start,
            "evaluation_end_ms": future_end,
            "requested_start_ms": future_start,
            "requested_end_ms": future_end,
            "data_source": "SYNTHETIC_FIXTURE",
        },
    )
    assert r_empty.status_code in (400, 422)

    # Partial coverage detected cleanly when requested_start_ms is earlier open trading hour than first data bar
    res_partial = run_backtest(
        candles[10:],
        evaluation_start_ms=candles[10]["timestamp"],
        evaluation_end_ms=candles[-1]["timestamp"],
        requested_start_ms=candles[0]["timestamp"],
        requested_end_ms=candles[-1]["timestamp"],
        exchange_code="NSE",
        min_score=60,
        data_source="SYNTHETIC_FIXTURE",
    )
    assert res_partial["coverage"]["actual_start_ms"] == candles[10]["timestamp"]
    assert res_partial["coverage"]["partial_coverage"] is True


def test_7_positive_and_negative_trade_lifecycle_cases() -> None:
    bull = _make_nse_sessions(3, trend="UP")
    res_bull = run_backtest(
        bull,
        min_score=60,
        min_score_gap=10,
        adx_min=10.0,
        rel_vol_min=0.8,
        data_source="SYNTHETIC_FIXTURE",
    )
    assert len(res_bull["trades"]) >= 1
    assert any(t["side"] == "BUY" for t in res_bull["trades"])

    bear = _make_nse_sessions(3, trend="DOWN")
    res_bear = run_backtest(
        bear,
        min_score=60,
        min_score_gap=10,
        adx_min=10.0,
        rel_vol_min=0.8,
        allow_short=True,
        shortable=True,
        data_source="SYNTHETIC_FIXTURE",
    )
    assert len(res_bear["trades"]) >= 1
    assert any(t["side"] == "SHORT" for t in res_bear["trades"])

    # Non-shortable blocks all SHORT entries on the exact same bearish setup
    res_noshort = run_backtest(
        bear,
        min_score=60,
        min_score_gap=10,
        adx_min=10.0,
        rel_vol_min=0.8,
        allow_short=True,
        shortable=False,
        data_source="SYNTHETIC_FIXTURE",
    )
    assert all(t["side"] != "SHORT" for t in res_noshort["trades"])

    # Insufficient capital skips unaffordable trades (initial_capital smaller than 1 share price)
    res_poor = run_backtest(
        bull,
        initial_capital=100.0,
        min_score=60,
        min_score_gap=10,
        adx_min=10.0,
        rel_vol_min=0.8,
        data_source="SYNTHETIC_FIXTURE",
    )
    assert res_poor["metrics"]["total_trades"] == 0

    # Target hit lifecycle verification: steady uptrend + target_r_multiple=1.2
    res_tp = run_backtest(
        bull,
        min_score=55,
        min_score_gap=5,
        min_risk_reward=1.0,
        target_r_multiple=1.2,
        adx_min=8.0,
        rel_vol_min=0.5,
        trend_exit_enabled=False,
        data_source="SYNTHETIC_FIXTURE",
    )
    assert any(t["exit_reason"] == "TARGET_HIT" for t in res_tp["trades"])

    # Gap-down STOP_LOSS_GAP execution right after an active BUY entry
    gap_bars = _make_nse_sessions(3, trend="UP")
    entry_ts = res_bull["trades"][0]["entry_time"]
    entry_idx = next(i for i, b in enumerate(gap_bars) if b["timestamp"] == entry_ts)
    gap_idx = entry_idx + 1
    prev_c = gap_bars[gap_idx - 1]["close"]
    gap_bars[gap_idx]["open"] = round(prev_c * 0.92, 2)
    gap_bars[gap_idx]["high"] = round(prev_c * 0.925, 2)
    gap_bars[gap_idx]["low"] = round(prev_c * 0.915, 2)
    gap_bars[gap_idx]["close"] = round(prev_c * 0.92, 2)
    res_gap = run_backtest(
        gap_bars,
        min_score=60,
        min_score_gap=10,
        adx_min=10.0,
        rel_vol_min=0.8,
        data_source="SYNTHETIC_FIXTURE",
    )
    assert res_gap["trades"][0]["exit_reason"] == "STOP_LOSS_GAP"
    assert res_gap["trades"][0]["exit_price"] < prev_c * 0.93

    # Intra-bar STOP_LOSS execution (open above SL, low pierces below SL)
    sl_bars = _make_nse_sessions(3, trend="UP")
    sl_idx = entry_idx + 1
    sl_lvl = float(res_bull["trades"][0]["stop_loss"])
    sl_bars[sl_idx]["low"] = round(sl_lvl * 0.99, 2)
    sl_bars[sl_idx]["close"] = round(sl_lvl * 0.995, 2)
    res_sl = run_backtest(
        sl_bars,
        min_score=60,
        min_score_gap=10,
        adx_min=10.0,
        rel_vol_min=0.8,
        data_source="SYNTHETIC_FIXTURE",
    )
    assert res_sl["trades"][0]["exit_reason"] == "STOP_LOSS"

    # TREND_EXIT execution: allow trade to reverse without hitting SL or TP -> closes cleanly with TREND_EXIT
    trend_rev = _make_nse_sessions(3, trend="UP")
    for idx in range(entry_idx + 2, len(trend_rev)):
        prev = trend_rev[idx - 1]["close"]
        o = round(prev * 0.999, 2)
        c = round(o * 0.998, 2)
        trend_rev[idx]["open"] = o
        trend_rev[idx]["high"] = round(o * 1.001, 2)
        trend_rev[idx]["low"] = round(c * 0.999, 2)
        trend_rev[idx]["close"] = c
    res_trev = run_backtest(
        trend_rev,
        min_score=60,
        min_score_gap=10,
        adx_min=10.0,
        rel_vol_min=0.8,
        atr_sl_mult=5.0,  # wide stop so EMA/Supertrend trend exit triggers before SL
        data_source="SYNTHETIC_FIXTURE",
    )
    assert any(t["exit_reason"] == "TREND_EXIT" for t in res_trev["trades"])
