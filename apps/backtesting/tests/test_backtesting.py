from __future__ import annotations

import math
from datetime import datetime, timedelta, timezone
from fastapi.testclient import TestClient

from app.engine import run_backtest, walk_forward_validate
from app.indicators import compute_indicators
from app.main import app


def fixture_timestamp(i: int, interval_ms: int = 300_000) -> int:
    per_day = (375 * 60_000 + interval_ms - 1) // interval_ms
    day_index, bar_index = divmod(i, per_day)
    day = datetime(2026, 11, 16, 3, 45, tzinfo=timezone.utc)
    day += timedelta(days=(day_index // 5) * 7 + day_index % 5)
    return int(day.timestamp() * 1000) + bar_index * interval_ms


def make_synthetic_candles(count: int = 240, *, is_confirmed: bool = True, interval_ms: int = 300_000) -> list[dict]:
    candles = []
    base_ts = 1764493500000
    price = 1000.0
    for i in range(count):
        drift = 0.004 if (i // 55) % 2 == 0 else -0.0035
        open_p = round(price, 2)
        close_p = round(max(50.0, open_p * (1 + drift + 0.001 * math.sin(i / 3.0))), 2)
        high_p = round(max(open_p, close_p) * 1.003, 2)
        low_p = round(min(open_p, close_p) * 0.997, 2)
        candles.append(
            {
                "timestamp": fixture_timestamp(i, interval_ms),
                "open": open_p,
                "high": high_p,
                "low": low_p,
                "close": close_p,
                "volume": 100_000 + (i % 7) * 25_000,
                "isConfirmed": is_confirmed,
            }
        )
        price = close_p
    return candles


def test_indicators_no_lookahead() -> None:
    candles = make_synthetic_candles(120)
    import pandas as pd

    full_df = compute_indicators(pd.DataFrame(candles))
    trunc_df = compute_indicators(pd.DataFrame(candles[:90]))
    for col in ["ema9", "ema21", "ema50", "rsi14", "macd_line", "supertrend_dir", "atr14", "adx14", "confirmed_support"]:
        a = full_df.iloc[89][col]
        b = trunc_df.iloc[89][col]
        if pd.isna(a) and pd.isna(b):
            continue
        assert abs(float(a) - float(b)) < 1e-8, f"Lookahead mismatch on {col}: {a} != {b}"


def test_backtest_deterministic_and_csv() -> None:
    candles = make_synthetic_candles(240)
    res1 = run_backtest(candles, min_score=65, data_source="SYNTHETIC_FIXTURE")
    res2 = run_backtest(candles, min_score=65, data_source="SYNTHETIC_FIXTURE")
    assert res1["metrics"]["total_trades"] == res2["metrics"]["total_trades"]
    assert res1["metrics"]["net_profit"] == res2["metrics"]["net_profit"]
    assert "monthly_pnl" in res1["metrics"]
    assert "monthly_returns_pct" in res1["metrics"]
    assert res1["data_source"] == "SYNTHETIC_FIXTURE"


def test_walk_forward_validation() -> None:
    candles = make_synthetic_candles(270)
    wf = walk_forward_validate(candles, splits=3, min_score=65, data_source="SYNTHETIC_FIXTURE")
    assert len(wf["folds"]) == 3


def test_fastapi_endpoints() -> None:
    client = TestClient(app)
    r_health = client.get("/health")
    assert r_health.status_code == 200
    assert r_health.json()["status"] == "ok"

    candles = make_synthetic_candles(180)
    r_bt = client.post("/backtests/run", json={"candles": candles, "min_score": 65, "data_source": "SYNTHETIC_FIXTURE"})
    assert r_bt.status_code == 200
    body = r_bt.json()
    assert "metrics" in body and "trades" in body


# ============================================================================
# v1.1 REGRESSION TESTS FOR PHASE 1 DEFECTS
# ============================================================================

def test_regression_1_all_240_unconfirmed_candles_rejected() -> None:
    """Defect 1: All 240 candles marked unconfirmed must not produce confirmed trades."""
    client = TestClient(app)
    unconfirmed = make_synthetic_candles(240, is_confirmed=False)
    r = client.post("/backtests/run", json={"candles": unconfirmed, "min_score": 65})
    assert r.status_code == 400
    assert "confirmed" in r.json()["detail"].lower()


def test_regression_2_high_below_low_returns_422() -> None:
    """Defect 2: Candles with high below low must return HTTP 400 or 422."""
    client = TestClient(app)
    candles = make_synthetic_candles(80)
    candles[10]["high"] = candles[10]["low"] - 5.0
    r = client.post("/backtests/run", json={"candles": candles})
    assert r.status_code in (400, 422)


def test_regression_3_sixty_duplicate_candles_do_not_500() -> None:
    """Defect 3: Sixty duplicate candles must not cause HTTP 500."""
    client = TestClient(app)
    single = make_synthetic_candles(1)[0]
    dups = [dict(single) for _ in range(60)]
    r = client.post("/backtests/run", json={"candles": dups})
    assert r.status_code == 400
    assert r.status_code != 500


def test_regression_6_selected_timeframes_control_aggregation_and_validation() -> None:
    """Defect 6: Selected timeframes must control Python aggregation and reject invalid pairs."""
    client = TestClient(app)
    m15_candles = make_synthetic_candles(180, interval_ms=900_000)

    # Invalid pair M15 + M5 -> 422
    bad = client.post(
        "/backtests/run",
        json={"candles": m15_candles, "chart_timeframe": "M15", "higher_timeframe": "M5"},
    )
    assert bad.status_code in (400, 422)

    # Valid pair M15 + H1 -> 200 and preserves chart/higher timeframe
    ok = client.post(
        "/backtests/run",
        json={"candles": m15_candles, "chart_timeframe": "M15", "higher_timeframe": "H1", "min_score": 65},
    )
    assert ok.status_code == 200
    assert ok.json()["chart_timeframe"] == "M15"
    assert ok.json()["higher_timeframe"] == "H1"


def test_regression_18_non_shortable_instrument_never_shorts() -> None:
    """Defect 18: Non-shortable instruments must not generate executable short setups."""
    bearish = []
    ts = 1764493500000
    price = 2000.0
    for i in range(180):
        o = round(price, 2)
        c = round(o * 0.996, 2)
        bearish.append({"timestamp": fixture_timestamp(i), "open": o, "high": o * 1.001, "low": c * 0.999, "close": c, "volume": 150000, "isConfirmed": True})
        price = c

    res = run_backtest(bearish, min_score=60, allow_short=True, shortable=False, data_source="SYNTHETIC_FIXTURE")
    assert all(t["side"] != "SHORT" for t in res["trades"])


# ============================================================================
# v1.2 RELEASE VERIFICATION REGRESSION TESTS
# ============================================================================

def test_v12_small_price_tick_size_validation_and_400_on_incompatible_tick() -> None:
    """Section 1: Reject zero post-rounding prices, negative/zero targets, and incompatible tick sizes."""
    from app.engine import round_to_tick_strict
    import pytest

    with pytest.raises(ValueError):
        round_to_tick_strict(0.001, 0.05)
    with pytest.raises(ValueError):
        round_to_tick_strict(100.0, 0.0)

    client = TestClient(app)
    tiny_candles = []
    ts = 1764493500000
    for i in range(90):
        tiny_candles.append(
            {
                "timestamp": fixture_timestamp(i),
                "open": 0.01,
                "high": 0.012,
                "low": 0.009,
                "close": 0.01,
                "volume": 1000,
                "isConfirmed": True,
            }
        )
    # tick_size=0.05 is > 50% of 0.01 price -> must return HTTP 400/422, NEVER 500
    res = client.post(
        "/backtests/run",
        json={"candles": tiny_candles, "tick_size": 0.05, "data_source": "SYNTHETIC_FIXTURE"},
    )
    assert res.status_code in (400, 422)
    assert res.status_code != 500


def test_v12_missing_confirmation_metadata_and_timeframe_mismatch_rejected() -> None:
    """Section 4: Missing explicit isConfirmed must return 422, default data_source is UNSPECIFIED, and mismatched spacing fails 400."""
    client = TestClient(app)
    candles = make_synthetic_candles(80, interval_ms=300_000)
    missing_flag = [{k: v for k, v in c.items() if k != "isConfirmed"} for c in candles]
    r_missing = client.post("/backtests/run", json={"candles": missing_flag})
    assert r_missing.status_code == 422

    # M5 candles falsely declared as H1 -> 400 TIMEFRAME_MISMATCH
    r_mismatch = client.post("/backtests/run", json={"candles": candles, "chart_timeframe": "H1", "higher_timeframe": "H4"})
    assert r_mismatch.status_code == 400
    assert "timeframe" in r_mismatch.json()["detail"].lower()

    # Omitted data_source defaults to UNSPECIFIED (never VERIFIED_HISTORICAL)
    r_default_src = client.post("/backtests/run", json={"candles": candles, "min_score": 65})
    assert r_default_src.status_code == 200
    assert r_default_src.json()["data_source"] == "UNSPECIFIED"


def test_v12_htf_aggregation_rejects_missing_first_middle_final_component_candles() -> None:
    """Section 2: Missing first, middle, or final component bar must prevent incomplete M15 bucket confirmation."""
    import pandas as pd
    from app.engine import resample_confirmed_htf

    # 2026-11-30 09:15 IST = 03:45 UTC (NSE session open; aligned 15m buckets at 03:45, 04:00, 04:15, 04:30 UTC)
    base = 1796010300000  # exact UTC ms for 2026-11-30T03:45:00Z -> Monday 09:15 IST
    m5_ms = 300_000

    # Bucket 0 (03:45): complete (indices 0,1,2)
    # Bucket 1 (04:00): missing FIRST bar (index 3 omitted; 4,5 present)
    # Bucket 2 (04:15): missing MIDDLE bar (index 7 omitted; 6,8 present)
    # Bucket 3 (04:30): missing FINAL bar (index 11 omitted; 9,10 present)
    # Bucket 4 (04:45): complete (indices 12,13,14) — follows Bucket 3 so subsequent-bucket existence alone cannot fool it
    present_indices = [0, 1, 2, 4, 5, 6, 8, 9, 10, 12, 13, 14]
    rows = [
        {
            "timestamp": base + i * m5_ms,
            "open": 100.0 + i,
            "high": 102.0 + i,
            "low": 99.0 + i,
            "close": 101.0 + i,
            "volume": 1000.0,
            "isConfirmed": True,
        }
        for i in present_indices
    ]
    htf = resample_confirmed_htf(pd.DataFrame(rows), "M15", m5_ms)
    confirmed_ts = [int(x) for x in htf[htf["isConfirmed"]]["timestamp"].tolist()]
    assert confirmed_ts == [base, base + 12 * m5_ms]


def test_v12_metrics_no_fake_profit_factor_and_exact_sharpe_sortino_mtm_monthly() -> None:
    """Section 6: Never output fake 99.99 profit factor; distinguish trade vs annualized Sharpe/Sortino and MTM monthly returns."""
    from app.metrics import compute_backtest_metrics

    # Winning-only trades -> profit_factor must be None, profit_factor_defined == False (NOT 99.99)
    trades_win_only = [
        {"net_pnl": 1000.0, "gross_pnl": 1050.0, "costs": 50.0, "r_multiple": 2.0, "exit_reason": "TARGET_HIT"},
        {"net_pnl": 1500.0, "gross_pnl": 1550.0, "costs": 50.0, "r_multiple": 2.5, "exit_reason": "TARGET_HIT"},
    ]
    eq = [
        {"timestamp": 1761955200000, "equity": 100_000.0},  # 2025-11-01
        {"timestamp": 1762041600000, "equity": 101_000.0},  # 2025-11-02
        {"timestamp": 1764547200000, "equity": 102_500.0},  # 2025-12-01 (+1.4851% over Nov ending 101,000)
    ]
    m = compute_backtest_metrics(trades_win_only, eq, initial_capital=100_000.0, chart_timeframe="D1")
    assert m["profit_factor"] is None
    assert m["profit_factor_defined"] is False
    assert m["monthly_pnl"]["2025-11"] == 1000.0
    assert m["monthly_pnl"]["2025-12"] == 1500.0
    assert abs(m["monthly_returns_pct"]["2025-11"] - 1.0) < 1e-4
    assert abs(m["monthly_returns_pct"]["2025-12"] - round((1500.0 / 101_000.0) * 100.0, 4)) < 1e-4
    assert m["trade_sharpe_ratio"] == 5.0
    assert m["sharpe_ratio"] == m["annualized_sharpe_ratio"]
    assert m["annualized_sharpe_ratio"] != m["trade_sharpe_ratio"]


def test_v12_walk_forward_240_bars_and_warmup_evaluation_isolation() -> None:
    """Section 5 & 7: Walk-forward on 240 bars produces requested folds with no warmup bleed; evaluation window excludes warmup trades."""
    candles = make_synthetic_candles(240)
    wf = walk_forward_validate(candles, splits=3, min_score=65, data_source="SYNTHETIC_FIXTURE")
    assert len(wf["folds"]) == 3
    total_fold_eval = 0
    for fold in wf["folds"]:
        assert fold["in_sample_period"]["eval_bars"] >= 40
        assert fold["out_of_sample_period"]["eval_bars"] >= 15
        assert fold["out_of_sample_period"]["end_ms"] >= fold["out_of_sample_period"]["start_ms"]
        total_fold_eval += fold["in_sample_period"]["eval_bars"] + fold["out_of_sample_period"]["eval_bars"]
    assert total_fold_eval == wf["total_eval_bars"]

    # Explicit warmup vs evaluation split
    eval_start = candles[120]["timestamp"]
    eval_end = candles[-1]["timestamp"]
    res = run_backtest(
        candles,
        min_score=60,
        evaluation_start_ms=eval_start,
        evaluation_end_ms=eval_end,
        requested_start_ms=eval_start,
        requested_end_ms=eval_end,
        data_source="SYNTHETIC_FIXTURE",
    )
    assert res["coverage"]["warmup_candles"] == 120
    assert res["coverage"]["evaluation_candles"] == 120
    for tr in res["trades"]:
        assert tr["entry_time"] >= eval_start

    # Strategy parameters (adx_min=99) actually alter trade generation
    suppressed = run_backtest(candles, min_score=60, adx_min=99.0, data_source="SYNTHETIC_FIXTURE")
    assert suppressed["metrics"]["total_trades"] == 0
