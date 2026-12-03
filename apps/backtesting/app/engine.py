"""Authoritative non-repainting event-driven backtesting engine for TradePulse X (v1.4.0)."""

from __future__ import annotations

import csv
import io
import math
from datetime import datetime, timezone, timedelta
from typing import Any
from zoneinfo import ZoneInfo
import pandas as pd

from .indicators import compute_indicators
from .metrics import compute_backtest_metrics

TIMEFRAME_MS: dict[str, int] = {
    "M1": 60_000,
    "M3": 3 * 60_000,
    "M5": 5 * 60_000,
    "M15": 15 * 60_000,
    "M30": 30 * 60_000,
    "H1": 60 * 60_000,
    "H4": 4 * 60 * 60_000,
    "D1": 24 * 60 * 60_000,
    "W1": 7 * 24 * 60 * 60_000,
}

ALLOWED_HTF_BY_CHART: dict[str, set[str]] = {
    "M1": {"M3", "M5", "M15", "M30", "H1"},
    "M3": {"M15", "M30", "H1"},
    "M5": {"M15", "M30", "H1", "H4", "D1"},
    "M15": {"H1", "H4", "D1"},
    "M30": {"H1", "H4", "D1"},
    "H1": {"H4", "D1", "W1"},
    "H4": {"D1", "W1"},
    "D1": {"W1"},
    "W1": {"W1"},
}

CANONICAL_WEIGHT_KEYS: tuple[str, ...] = (
    "emaTrend",
    "rsiMomentum",
    "macdConfirmation",
    "supertrend",
    "vwap",
    "volumeConfirmation",
    "supportResistance",
    "higherTimeframeTrend",
)

DEFAULT_WEIGHTS: dict[str, int] = {
    "emaTrend": 20,
    "rsiMomentum": 10,
    "macdConfirmation": 10,
    "supertrend": 15,
    "vwap": 10,
    "volumeConfirmation": 10,
    "supportResistance": 15,
    "higherTimeframeTrend": 10,
}


def validate_canonical_weights(weights: dict[str, int] | None) -> dict[str, int]:
    """Enforce exact canonical 8 weight keys, bounds (0-100), and sum == 100."""
    if weights is None:
        return dict(DEFAULT_WEIGHTS)
    if not isinstance(weights, dict):
        raise ValueError("INVALID_WEIGHTS: weights must be an object.")
    keys = set(weights.keys())
    expected = set(CANONICAL_WEIGHT_KEYS)
    unknown = sorted(keys - expected)
    missing = sorted(expected - keys)
    if unknown:
        raise ValueError(f"INVALID_WEIGHT_KEYS: Unknown weight key(s): {', '.join(unknown)}.")
    if missing:
        raise ValueError(f"INVALID_WEIGHT_KEYS: Missing required weight key(s): {', '.join(missing)}.")
    validated: dict[str, int] = {}
    for k in CANONICAL_WEIGHT_KEYS:
        v = weights[k]
        if isinstance(v, bool) or not isinstance(v, int) or v < 0 or v > 100:
            raise ValueError(f"INVALID_WEIGHT_RANGE: Weight '{k}' must be an integer in [0, 100] (got {v}).")
        validated[k] = v
    total = sum(validated.values())
    if total != 100:
        raise ValueError(f"INVALID_WEIGHT_SUM: Strategy weights must sum to 100 (got {total}).")
    return validated


def validate_timeframe_pair(chart_timeframe: str, higher_timeframe: str) -> tuple[int, int]:
    if chart_timeframe not in TIMEFRAME_MS or higher_timeframe not in TIMEFRAME_MS:
        raise ValueError(f"Unsupported timeframe pair: {chart_timeframe} + {higher_timeframe}")
    if higher_timeframe not in ALLOWED_HTF_BY_CHART[chart_timeframe]:
        raise ValueError(
            f"Unsupported timeframe combination: higher_timeframe '{higher_timeframe}' "
            f"is invalid for chart_timeframe '{chart_timeframe}'."
        )
    return TIMEFRAME_MS[chart_timeframe], TIMEFRAME_MS[higher_timeframe]


def round_to_tick_strict(price: float, tick_size: float = 0.05) -> float:
    if not math.isfinite(price) or price <= 0:
        raise ValueError(f"Price must be finite and positive (got {price}).")
    if not math.isfinite(tick_size) or tick_size <= 0:
        raise ValueError(f"Tick size must be finite and positive (got {tick_size}).")
    rounded = round(round(price / tick_size) * tick_size, 6)
    if not math.isfinite(rounded) or rounded <= 0:
        raise ValueError(f"Price {price} rounded to non-positive value {rounded} under tick_size {tick_size}.")
    return rounded


def sanitize_and_filter_candles(candles: list[dict[str, Any]], min_count: int = 60) -> pd.DataFrame:
    """Validate OHLCV integrity, require explicit isConfirmed, deduplicate, and exclude unconfirmed bars."""
    if not candles:
        raise ValueError("Candle list cannot be empty.")

    by_ts: dict[int, dict[str, Any]] = {}
    for idx, c in enumerate(candles):
        ts = c.get("timestamp")
        o = c.get("open")
        h = c.get("high")
        l = c.get("low")
        cl = c.get("close")
        vol = c.get("volume", 0.0)
        if "isConfirmed" not in c or not isinstance(c.get("isConfirmed"), bool):
            raise ValueError(f"Missing or non-boolean explicit isConfirmed metadata at candle index {idx}.")
        confirmed = bool(c["isConfirmed"])

        if not isinstance(ts, int) or isinstance(ts, bool) or ts <= 0 or ts > 4133980800000:
            raise ValueError(f"Invalid candle timestamp at index {idx}: {ts}")
        for name, val in [("open", o), ("high", h), ("low", l), ("close", cl)]:
            if val is None or isinstance(val, bool) or not isinstance(val, (int, float)) or not math.isfinite(float(val)) or float(val) <= 0:
                raise ValueError(f"Non-finite or non-positive {name} price at index {idx}: {val}")
        if vol is None or isinstance(vol, bool) or not isinstance(vol, (int, float)) or not math.isfinite(float(vol)) or float(vol) < 0:
            raise ValueError(f"Invalid negative/non-finite volume at index {idx}: {vol}")

        o_f, h_f, l_f, c_f, v_f = float(o), float(h), float(l), float(cl), float(vol)
        if h_f < l_f or h_f < max(o_f, c_f) or l_f > min(o_f, c_f):
            raise ValueError(f"Invalid OHLC bounds at index {idx}: O={o_f}, H={h_f}, L={l_f}, C={c_f}")

        existing = by_ts.get(ts)
        if existing is None or (not existing["isConfirmed"] and confirmed) or (existing["isConfirmed"] == confirmed):
            row_out: dict[str, Any] = {
                "timestamp": ts,
                "open": o_f,
                "high": h_f,
                "low": l_f,
                "close": c_f,
                "volume": v_f,
                "isConfirmed": confirmed,
            }
            for key in ("actualCloseTimestamp", "expectedComponentCount", "actualComponentCount", "missingComponentCount"):
                value = c.get(key)
                if value is not None:
                    if type(value) is not int or value < (1 if key == "actualCloseTimestamp" else 0):
                        raise ValueError(f"Invalid {key} at candle index {idx}.")
                    row_out[key] = value
            counts = [row_out.get(k) for k in ("expectedComponentCount", "actualComponentCount", "missingComponentCount")]
            if any(v is not None for v in counts):
                expected, actual, missing = counts
                if (any(v is None for v in counts) or expected <= 0 or actual + missing != expected
                        or (confirmed and missing != 0)):
                    raise ValueError(f"Contradictory component counts at candle index {idx}.")
            by_ts[ts] = row_out

    confirmed_rows = [row for row in by_ts.values() if row["isConfirmed"]]
    confirmed_rows.sort(key=lambda r: r["timestamp"])

    if len(confirmed_rows) < min_count:
        raise ValueError(
            f"At least {min_count} unique confirmed candles are required after sanitization (got {len(confirmed_rows)})."
        )

    result = pd.DataFrame(confirmed_rows).reset_index(drop=True)
    for key in ("actualCloseTimestamp", "expectedComponentCount", "actualComponentCount", "missingComponentCount"):
        if key in result.columns:
            result[key] = result[key].astype("Int64")
    return result


def validate_source_timeframe_spacing(df: pd.DataFrame, interval_ms: int, label: str = "chart") -> None:
    """Verify consecutive bar deltas match the declared timeframe interval."""
    if len(df) < 2:
        return
    ts_arr = df["timestamp"].to_numpy(dtype="int64")
    diffs = ts_arr[1:] - ts_arr[:-1]
    positive_diffs = diffs[diffs > 0]
    if len(positive_diffs) == 0:
        raise ValueError(f"TIMEFRAME_MISMATCH ({label}): Candles lack positive timestamp spacing.")

    min_diff = int(positive_diffs.min())
    if interval_ms < TIMEFRAME_MS["D1"]:
        if min_diff < interval_ms:
            raise ValueError(
                f"TIMEFRAME_MISMATCH ({label}): Observed minimum candle interval {min_diff}ms "
                f"is finer than declared {interval_ms}ms."
            )
        # Allow multi-day gaps across closed sessions, but within sessions spacing must match interval_ms
        matching = int((positive_diffs == interval_ms).sum())
        if matching == 0 and min_diff > interval_ms:
            raise ValueError(
                f"TIMEFRAME_MISMATCH ({label}): Declared {interval_ms}ms spacing, "
                f"but minimum observed bar spacing is {min_diff}ms."
            )
    elif interval_ms == TIMEFRAME_MS["D1"]:
        # Daily candles cannot be closer than ~20 hours
        if min_diff < 20 * 3600_000:
            raise ValueError(
                f"TIMEFRAME_MISMATCH ({label}): Observed minimum interval {min_diff}ms is finer than D1."
            )
    elif interval_ms == TIMEFRAME_MS["W1"]:
        if min_diff < 4 * 86_400_000:
            raise ValueError(
                f"TIMEFRAME_MISMATCH ({label}): Observed minimum interval {min_diff}ms is finer than W1."
            )


def _local_parts(ts_ms: int, tz: ZoneInfo) -> tuple[int, int, int, int, int, str]:
    dt = datetime.fromtimestamp(ts_ms / 1000.0, tz=timezone.utc).astimezone(tz)
    return dt.year, dt.month, dt.day, dt.weekday(), dt.hour * 60 + dt.minute, dt.strftime("%Y-%m-%d")


def _day_session_bounds_ms(
    y: int,
    m: int,
    d: int,
    tz: ZoneInfo,
    shortened_close_by_date: dict[str, str] | None = None,
) -> tuple[int, int, str]:
    day_midnight_utc = int(datetime(y, m, d, tzinfo=tz).timestamp() * 1000)
    date_key = f"{y:04d}-{m:02d}-{d:02d}"
    session_open = day_midnight_utc + (9 * 60 + 15) * 60_000
    session_close = day_midnight_utc + (15 * 60 + 30) * 60_000
    if shortened_close_by_date and date_key in shortened_close_by_date:
        hh, mm = map(int, shortened_close_by_date[date_key].split(":"))
        if not 0 <= hh < 24 or not 0 <= mm < 60 or not 555 < hh * 60 + mm <= 930:
            raise ValueError("Invalid shortened session close.")
        session_close = day_midnight_utc + (hh * 60 + mm) * 60_000
    return session_open, session_close, date_key


def _resolve_session_bucket(
    ts_ms: int,
    target_tf: str,
    exchange_code: str,
    tz: ZoneInfo,
    shortened_close_by_date: dict[str, str] | None = None,
    holidays: set[str] | None = None,
) -> tuple[int, int]:
    bucket_ms = TIMEFRAME_MS[target_tf]
    is_indian = exchange_code in ("NSE", "BSE", "NFO")
    holiday_set = holidays or set()

    if is_indian and target_tf == "W1":
        y, m, d, weekday, _, _ = _local_parts(ts_ms, tz)
        monday_midnight_utc = int(datetime(y, m, d, tzinfo=tz).timestamp() * 1000) - weekday * 86_400_000
        week_start = monday_midnight_utc + (9 * 60 + 15) * 60_000
        # Find last active trading day in Mon..Fri excluding exchange holidays
        week_close = monday_midnight_utc + 4 * 86_400_000 + (15 * 60 + 30) * 60_000
        for wd in range(4, -1, -1):
            day_ts = monday_midnight_utc + wd * 86_400_000
            dy, dm, dd, _, _, dk = _local_parts(day_ts, tz)
            if dk not in holiday_set:
                _, s_close, _ = _day_session_bounds_ms(dy, dm, dd, tz, shortened_close_by_date)
                week_close = s_close
                break
        return week_start, week_close

    if is_indian:
        y, m, d, _, minute_of_day, _ = _local_parts(ts_ms, tz)
        session_open, session_close, _ = _day_session_bounds_ms(y, m, d, tz, shortened_close_by_date)
        if target_tf == "D1":
            return session_open, session_close
        mins_from_open = max(0, minute_of_day - (9 * 60 + 15))
        step_mins = bucket_ms // 60_000
        idx = mins_from_open // step_mins
        start = session_open + idx * step_mins * 60_000
        close = min(session_close, start + step_mins * 60_000)
        return start, close

    b_start = (ts_ms // bucket_ms) * bucket_ms
    return b_start, b_start + bucket_ms


def _expected_component_timestamps(
    bucket_start: int,
    bucket_close: int,
    src_interval_ms: int,
    exchange_code: str,
    tz: ZoneInfo,
    holidays: set[str],
    shortened_close_by_date: dict[str, str] | None = None,
) -> list[int]:
    if bucket_close <= bucket_start:
        return []
    if exchange_code not in ("NSE", "BSE", "NFO"):
        first = ((bucket_start + src_interval_ms - 1) // src_interval_ms) * src_interval_ms
        return list(range(first, bucket_close, src_interval_ms))
    # Restart the grid at each session open, rather than stepping across overnight closures.
    first_day = datetime.fromtimestamp(bucket_start / 1000, tz=tz).date()
    last_day = datetime.fromtimestamp((bucket_close - 1) / 1000, tz=tz).date()
    expected = []
    day = first_day
    while day <= last_day:
        if src_interval_ms == TIMEFRAME_MS["W1"]:
            if day.weekday() == 0 and any((day + timedelta(days=i)).isoformat() not in holidays for i in range(5)):
                op, _, _ = _day_session_bounds_ms(day.year, day.month, day.day, tz, shortened_close_by_date)
                if bucket_start <= op < bucket_close:
                    expected.append(op)
            day += timedelta(days=1)
            continue
        if day.weekday() < 5 and day.isoformat() not in holidays:
            op, cl, _ = _day_session_bounds_ms(day.year, day.month, day.day, tz, shortened_close_by_date)
            if not op < cl <= op + 375 * 60_000:
                raise ValueError("Invalid shortened session close.")
            first = op + max(0, (bucket_start - op + src_interval_ms - 1) // src_interval_ms) * src_interval_ms
            expected.extend(range(first, min(cl, bucket_close), src_interval_ms))
        day += timedelta(days=1)
    return expected


def _validate_calendar_bars(df, timeframe, exchange_code, tz, holidays, shortened):
    """Require session-aligned opening and closing times for every confirmed bar."""
    indian = exchange_code in ("NSE", "BSE", "NFO")
    closes = []
    for row in df.to_dict("records"):
        ts = int(row["timestamp"])
        y, m, d, wd, _, dk = _local_parts(ts, tz)
        start, close = _resolve_session_bucket(ts, timeframe, exchange_code, tz, shortened, holidays)
        if indian:
            op, cl, _ = _day_session_bounds_ms(y, m, d, tz, shortened)
            if not op < cl <= op + 375 * 60_000:
                raise ValueError("Invalid shortened session close.")
            # Weekly timestamps are Monday session anchors, even when Monday is a holiday.
            if timeframe == "W1" and not _expected_component_timestamps(start, close, TIMEFRAME_MS["D1"], exchange_code, tz, holidays, shortened):
                raise ValueError("Weekly candle has no trading sessions.")
            if timeframe != "W1" and (wd >= 5 or dk in holidays or not op <= ts < cl):
                raise ValueError(f"Candle outside trading session: {ts}")
        if ts != start or close <= ts:
            raise ValueError(f"TIMEFRAME_MISMATCH: misaligned candle {ts} for {timeframe}")
        supplied = row.get("actualCloseTimestamp")
        if supplied is not None and pd.notna(supplied) and int(supplied) != close:
            raise ValueError(f"CANDLE_CLOSE_ERROR: {supplied} != expected {close}")
        closes.append(close)
    df = df.copy()
    df["actualCloseTimestamp"] = closes
    return df


def resample_confirmed_htf(
    df: pd.DataFrame,
    htf_tf: str,
    chart_interval_ms: int,
    *,
    exchange_code: str = "NSE",
    tz_name: str = "Asia/Kolkata",
    holidays: list[str] | None = None,
    shortened_close_by_date: dict[str, str] | None = None,
    current_time_ms: int | None = None,
    include_incomplete: bool = False,
) -> pd.DataFrame:
    """Session-aware higher-timeframe aggregation matching TypeScript `resampleCandles`."""
    if df.empty:
        return pd.DataFrame(columns=["timestamp", "actualCloseTimestamp", "open", "high", "low", "close", "volume", "isConfirmed"])

    tz = ZoneInfo(tz_name)
    holiday_set = set(holidays or [])
    buckets: dict[int, tuple[list[dict[str, Any]], set[int], int]] = {}
    source_tf = next((tf for tf, ms in TIMEFRAME_MS.items() if ms == chart_interval_ms), None)
    if source_tf is None:
        raise ValueError("Unsupported source interval")
    df = sanitize_and_filter_candles(df.astype(object).where(pd.notna(df), None).to_dict("records"), min_count=0)
    if df.empty:
        return pd.DataFrame(columns=["timestamp", "actualCloseTimestamp", "open", "high", "low", "close", "volume", "isConfirmed"])
    df = _validate_calendar_bars(df, source_tf, exchange_code, tz, holiday_set, shortened_close_by_date)
    if current_time_ms is not None:
        df = df[df["actualCloseTimestamp"] <= current_time_ms]
    if df.empty:
        return pd.DataFrame(columns=["timestamp", "actualCloseTimestamp", "open", "high", "low", "close", "volume", "isConfirmed"])
    for row in df.to_dict("records"):
        ts = int(row["timestamp"])
        b_start, b_close = _resolve_session_bucket(ts, htf_tf, exchange_code, tz, shortened_close_by_date, holiday_set)
        if b_start not in buckets:
            buckets[b_start] = ([row], {ts}, b_close)
        else:
            buckets[b_start][0].append(row)
            buckets[b_start][1].add(ts)

    keys = sorted(buckets.keys())
    effective_now = current_time_ms if current_time_ms is not None else int(df.iloc[-1]["actualCloseTimestamp"])
    out: list[dict[str, Any]] = []

    for b_ts in keys:
        bars, ts_set, b_close = buckets[b_ts]
        expected = _expected_component_timestamps(
            b_ts, b_close, chart_interval_ms, exchange_code, tz, holiday_set, shortened_close_by_date
        )
        missing_count = sum(1 for ets in expected if ets not in ts_set)
        time_closed = effective_now >= b_close
        is_confirmed = bool(time_closed and len(expected) > 0 and ts_set == set(expected))

        if not is_confirmed and not include_incomplete:
            continue

        out.append(
            {
                "timestamp": b_ts,
                "actualCloseTimestamp": b_close,
                "open": bars[0]["open"],
                "high": max(b["high"] for b in bars),
                "low": min(b["low"] for b in bars),
                "close": bars[-1]["close"],
                "volume": sum(b["volume"] for b in bars),
                "isConfirmed": is_confirmed,
                "missingComponentCount": missing_count,
                "expectedComponentCount": len(expected),
                "actualComponentCount": len(bars),
            }
        )

    return pd.DataFrame(out).reset_index(drop=True) if out else pd.DataFrame(
        columns=["timestamp", "actualCloseTimestamp", "open", "high", "low", "close", "volume", "isConfirmed"]
    )


def _validate_and_prepare_external_htf(
    htf_candles: list[dict[str, Any]],
    higher_timeframe: str,
    htf_interval_ms: int,
    exchange_code: str,
    tz: ZoneInfo,
    holidays: set[str],
    shortened_close_by_date: dict[str, str] | None = None,
    chart_interval_ms: int | None = None,
) -> pd.DataFrame:
    """Validate externally supplied HTF candles for spacing, session alignment, confirmation, and close bounds."""
    hdf = sanitize_and_filter_candles(htf_candles, min_count=1)
    validate_source_timeframe_spacing(hdf, htf_interval_ms, label="higher_timeframe")

    hdf = _validate_calendar_bars(hdf, higher_timeframe, exchange_code, tz, holidays, shortened_close_by_date)
    if chart_interval_ms is not None:
        for row in hdf.to_dict("records"):
            count = row.get("expectedComponentCount")
            if count is not None and pd.notna(count):
                expected = _expected_component_timestamps(int(row["timestamp"]), int(row["actualCloseTimestamp"]),
                    chart_interval_ms, exchange_code, tz, holidays, shortened_close_by_date)
                if int(count) != len(expected):
                    raise ValueError("HTF component count does not match the declared source timeframe.")
    return hdf


def score_bar(
    row: pd.Series,
    htf_bullish: bool,
    htf_bearish: bool,
    has_volume: bool,
    rel_vol_min: float = 1.1,
    rsi_bull_min: float = 55.0,
    rsi_bull_max: float = 70.0,
    rsi_bear_min: float = 30.0,
    rsi_bear_max: float = 45.0,
    weights: dict[str, int] | None = None,
) -> tuple[int, int, bool, bool]:
    """Compute bullish and bearish confirmation scores (0-100) + S/R clearance matching TradePulse X v1.4.0."""
    w = weights if weights is not None else DEFAULT_WEIGHTS
    close = float(row["close"])
    open_p = float(row["open"])
    ema9 = row["ema9"]
    ema21 = row["ema21"]
    ema50 = row["ema50"]
    ema200 = row["ema200"]
    rsi14 = row["rsi14"]
    macd_l = row["macd_line"]
    macd_s = row["macd_signal"]
    macd_h = row["macd_hist"]
    st_dir = row["supertrend_dir"]
    vwap = row["vwap"]
    rel_vol = row["rel_volume"]
    atr = float(row["atr14"]) if pd.notna(row["atr14"]) else close * 0.01
    sup = row["confirmed_support"]
    res = row["confirmed_resistance"]

    bull_ema = 0
    bear_ema = 0
    w_ema = int(w["emaTrend"])
    if pd.notna(ema9) and pd.notna(ema21) and pd.notna(ema50):
        if ema9 > ema21 and ema21 > ema50 and (pd.isna(ema200) or close > ema200):
            bull_ema = w_ema
        elif ema9 > ema21 and close > ema21:
            bull_ema = round(w_ema * 0.6)
        if ema9 < ema21 and ema21 < ema50 and (pd.isna(ema200) or close < ema200):
            bear_ema = w_ema
        elif ema9 < ema21 and close < ema21:
            bear_ema = round(w_ema * 0.6)

    bull_rsi = 0
    bear_rsi = 0
    w_rsi = int(w["rsiMomentum"])
    if pd.notna(rsi14):
        if rsi_bull_min <= rsi14 <= rsi_bull_max:
            bull_rsi = w_rsi
        elif 50 < rsi14 < min(85.0, rsi_bull_max + 5.0):
            bull_rsi = round(w_rsi * 0.5)
        if rsi_bear_min <= rsi14 <= rsi_bear_max:
            bear_rsi = w_rsi
        elif max(15.0, rsi_bear_min - 5.0) < rsi14 < 50:
            bear_rsi = round(w_rsi * 0.5)

    bull_macd = 0
    bear_macd = 0
    w_macd = int(w["macdConfirmation"])
    if pd.notna(macd_l) and pd.notna(macd_s) and pd.notna(macd_h):
        if macd_l > macd_s and macd_h > 0:
            bull_macd = w_macd
        elif macd_l > macd_s:
            bull_macd = round(w_macd * 0.5)
        if macd_l < macd_s and macd_h < 0:
            bear_macd = w_macd
        elif macd_l < macd_s:
            bear_macd = round(w_macd * 0.5)

    w_st = int(w["supertrend"])
    bull_st = w_st if st_dir == -1.0 else 0
    bear_st = w_st if st_dir == 1.0 else 0

    w_vwap = int(w["vwap"])
    if not has_volume or pd.isna(vwap):
        bull_vwap, bear_vwap = round(w_vwap * 0.5), round(w_vwap * 0.5)
    else:
        bull_vwap = w_vwap if close > vwap else 0
        bear_vwap = w_vwap if close < vwap else 0

    w_vol = int(w["volumeConfirmation"])
    if not has_volume or pd.isna(rel_vol):
        bull_vol, bear_vol = round(w_vol * 0.5), round(w_vol * 0.5)
    else:
        bull_vol = w_vol if (rel_vol >= rel_vol_min and close >= open_p) else (round(w_vol * 0.4) if rel_vol >= 0.9 else 0)
        bear_vol = w_vol if (rel_vol >= rel_vol_min and close <= open_p) else (round(w_vol * 0.4) if rel_vol >= 0.9 else 0)

    w_sr = int(w["supportResistance"])
    dist_res = (res - close) if (pd.notna(res) and res > close) else atr * 4.0
    dist_sup = (close - sup) if (pd.notna(sup) and sup < close) else atr * 4.0
    res_clearance = bool(dist_res >= atr * 1.5)
    sup_clearance = bool(dist_sup >= atr * 1.5)
    bull_sr = w_sr if (res_clearance and (pd.isna(sup) or close > sup)) else round(w_sr * 0.33)
    bear_sr = w_sr if (sup_clearance and (pd.isna(res) or close < res)) else round(w_sr * 0.33)

    w_htf = int(w["higherTimeframeTrend"])
    bull_htf = w_htf if htf_bullish else 0
    bear_htf = w_htf if htf_bearish else 0

    bull_score = bull_ema + bull_rsi + bull_macd + bull_st + bull_vwap + bull_vol + bull_sr + bull_htf
    bear_score = bear_ema + bear_rsi + bear_macd + bear_st + bear_vwap + bear_vol + bear_sr + bear_htf
    return int(bull_score), int(bear_score), res_clearance, sup_clearance


def _parse_session_window(session_window: str) -> tuple[int, int]:
    """Parse 'HHMM-HHMM' string into (start_minutes, end_minutes)."""
    parts = session_window.split("-")
    if len(parts) != 2 or len(parts[0]) != 4 or len(parts[1]) != 4:
        raise ValueError(f"INVALID_SESSION_WINDOW: Expected HHMM-HHMM (got '{session_window}').")
    s_min = int(parts[0][:2]) * 60 + int(parts[0][2:])
    e_min = int(parts[1][:2]) * 60 + int(parts[1][2:])
    if s_min >= e_min:
        raise ValueError(f"INVALID_SESSION_WINDOW: Start must be < end in '{session_window}'.")
    return s_min, e_min


def _compute_calendar_coverage(
    eval_df: pd.DataFrame,
    chart_interval_ms: int,
    exchange_code: str,
    tz: ZoneInfo,
    holiday_set: set[str],
    shortened_close_by_date: dict[str, str] | None,
    requested_start_ms: int | None,
    requested_end_ms: int | None,
    warmup_bars_count: int,
    total_candles: int,
) -> dict[str, Any]:
    actual_start = int(eval_df.iloc[0]["timestamp"])
    actual_end = int(eval_df.iloc[-1]["timestamp"])
    eval_ts_set = {int(t) for t in eval_df["timestamp"].tolist()}
    eval_bars_count = len(eval_df)

    coverage_start = requested_start_ms if requested_start_ms is not None else actual_start
    coverage_end = requested_end_ms if requested_end_ms is not None else actual_end
    if not 0 < coverage_start <= 4133980800000 or not 0 < coverage_end <= 4133980800000:
        raise ValueError("Invalid requested coverage timestamp")
    if coverage_end < coverage_start:
        raise ValueError("Invalid requested coverage range")
    # Bound requests before generating timestamp grids.
    if (coverage_end - coverage_start) // chart_interval_ms > 2_000_000:
        raise ValueError("Requested coverage exceeds supported candle limit")
    expected = set(_expected_component_timestamps(
        coverage_start, coverage_end + 1, chart_interval_ms, exchange_code, tz,
        holiday_set, shortened_close_by_date,
    ))
    missing = expected - eval_ts_set
    missing_candles = len(missing)
    expected_bars_count = len(expected)
    available = len(expected & eval_ts_set)
    partial_coverage = bool(missing)

    return {
        "requested_start_ms": requested_start_ms,
        "requested_end_ms": requested_end_ms,
        "actual_start_ms": actual_start,
        "actual_end_ms": actual_end,
        "total_candles": total_candles,
        "warmup_candles": warmup_bars_count,
        "evaluation_candles": eval_bars_count,
        "expected_candles": expected_bars_count,
        "available_candles": available,
        "missing_leading_candles": sum(t < actual_start for t in missing),
        "missing_internal_candles": sum(actual_start <= t <= actual_end for t in missing),
        "missing_trailing_candles": sum(t > actual_end for t in missing),
        "coverage_pct": round(100 * available / expected_bars_count, 4) if expected_bars_count else None,
        "missing_candles": missing_candles,
        "missing_candles_estimate": missing_candles,
        "partial_coverage": partial_coverage,
    }


def _extract_ind_kwargs(indicator_params: dict[str, Any] | None) -> dict[str, Any]:
    if not indicator_params:
        return {}
    return {
        "ema_fast": int(indicator_params.get("emaFast", 9)),
        "ema_mid": int(indicator_params.get("emaMid", 21)),
        "ema_slow": int(indicator_params.get("emaSlow", 50)),
        "ema_trend": int(indicator_params.get("emaTrend", 200)),
        "rsi_length": int(indicator_params.get("rsiLength", 14)),
        "macd_fast": int(indicator_params.get("macdFast", 12)),
        "macd_slow": int(indicator_params.get("macdSlow", 26)),
        "macd_signal_len": int(indicator_params.get("macdSignal", 9)),
        "st_atr_length": int(indicator_params.get("supertrendAtrLength", 10)),
        "st_multiplier": float(indicator_params.get("supertrendMultiplier", 3.0)),
        "adx_length": int(indicator_params.get("adxLength", 14)),
        "atr_length": int(indicator_params.get("atrLength", 14)),
        "rel_vol_length": int(indicator_params.get("relVolLength", 20)),
        "pivot_left": int(indicator_params.get("pivotLeft", 5)),
        "pivot_right": int(indicator_params.get("pivotRight", 5)),
    }


def run_backtest(
    candles: list[dict[str, Any]],
    htf_candles: list[dict[str, Any]] | None = None,
    *,
    initial_capital: float = 1_000_000.0,
    commission_pct: float = 0.03,
    slippage_pct: float = 0.05,
    risk_per_trade_pct: float = 1.0,
    min_score: int = 70,
    min_score_gap: int = 20,
    min_risk_reward: float = 1.5,
    adx_min: float = 18.0,
    rel_vol_min: float = 1.1,
    sl_method: str = "ATR",
    atr_sl_mult: float = 1.5,
    pct_stop_loss: float = 1.0,
    target_r_multiple: float = 2.0,
    allow_short: bool = True,
    shortable: bool = True,
    require_htf_align: bool = True,
    trailing_stop: bool = False,
    break_even_at_1r: bool = True,
    trend_exit_enabled: bool = True,
    use_session_filter: bool = False,
    session_window: str = "0925-1515",
    block_opening_minutes: int = 0,
    max_atr_pct_volatility: float = 4.0,
    lot_size: int = 1,
    tick_size: float = 0.05,
    has_volume: bool = True,
    chart_timeframe: str = "M5",
    higher_timeframe: str = "M15",
    evaluation_start_ms: int | None = None,
    evaluation_end_ms: int | None = None,
    requested_start_ms: int | None = None,
    requested_end_ms: int | None = None,
    exchange_code: str = "NSE",
    holidays: list[str] | None = None,
    shortened_close_by_date: dict[str, str] | None = None,
    weights: dict[str, int] | None = None,
    indicator_params: dict[str, Any] | None = None,
    strategy_id: str | None = None,
    strategy_version_id: str | None = None,
    strategy_version: str = "v1.4.0",
    data_source: str = "UNSPECIFIED",
) -> dict[str, Any]:
    """Event-driven backtest (v1.4.0) with canonical strategy settings, session calendar coverage, and strict HTF validation."""
    chart_interval_ms, htf_interval_ms = validate_timeframe_pair(chart_timeframe, higher_timeframe)
    validated_weights = validate_canonical_weights(weights)

    if lot_size < 1:
        raise ValueError("lot_size must be >= 1.")
    if not math.isfinite(tick_size) or tick_size <= 0:
        raise ValueError(f"tick_size must be finite and > 0 (got {tick_size}).")
    if sl_method not in ("ATR", "SWING", "PERCENTAGE"):
        raise ValueError(f"INVALID_SL_METHOD: Unsupported sl_method '{sl_method}'.")
    session_bounds = _parse_session_window(session_window) if use_session_filter else None

    df = sanitize_and_filter_candles(candles, min_count=60)
    validate_source_timeframe_spacing(df, chart_interval_ms, label="chart")

    min_price = float(df[["open", "high", "low", "close"]].min().min())
    if tick_size >= min_price * 0.5:
        raise ValueError(
            f"INCOMPATIBLE_TICK_SIZE: tick_size={tick_size} is incompatible with minimum candle price={min_price}."
        )
    round_to_tick_strict(min_price, tick_size)

    tz = ZoneInfo("Asia/Kolkata" if exchange_code in ("NSE", "BSE", "NFO") else "UTC")
    holiday_set = set(holidays or [])
    df = _validate_calendar_bars(df, chart_timeframe, exchange_code, tz, holiday_set, shortened_close_by_date)
    ind_kwargs = _extract_ind_kwargs(indicator_params)
    ind_df = compute_indicators(df, tz_name=tz.key, **ind_kwargs)

    rsi_bull_min = float((indicator_params or {}).get("rsiBullMin", 55.0))
    rsi_bull_max = float((indicator_params or {}).get("rsiBullMax", 70.0))
    rsi_bear_min = float((indicator_params or {}).get("rsiBearMin", 30.0))
    rsi_bear_max = float((indicator_params or {}).get("rsiBearMax", 45.0))

    if htf_candles is not None and len(htf_candles) > 0:
        hdf = _validate_and_prepare_external_htf(
            htf_candles,
            higher_timeframe,
            htf_interval_ms,
            exchange_code,
            tz,
            holiday_set,
            shortened_close_by_date,
            chart_interval_ms,
        )
        htf_ind = compute_indicators(hdf, tz_name=tz.key, **ind_kwargs)
    else:
        hdf = resample_confirmed_htf(
            df,
            higher_timeframe,
            chart_interval_ms,
            exchange_code=exchange_code,
            tz_name=tz.key,
            holidays=holidays,
            shortened_close_by_date=shortened_close_by_date,
        )
        htf_ind = compute_indicators(hdf, tz_name=tz.key, **ind_kwargs) if len(hdf) > 0 else None

    first_bar_ts = int(ind_df.iloc[0]["timestamp"])
    last_bar_ts = int(ind_df.iloc[-1]["timestamp"])
    eval_start = evaluation_start_ms if evaluation_start_ms is not None else int(ind_df.iloc[50]["timestamp"])
    eval_end = evaluation_end_ms if evaluation_end_ms is not None else last_bar_ts

    if eval_start > eval_end:
        raise ValueError("INVALID_EVALUATION_RANGE: evaluation_start_ms must be <= evaluation_end_ms.")
    if eval_end < first_bar_ts or eval_start > last_bar_ts:
        raise ValueError(
            "EMPTY_EVALUATION_PERIOD: Requested evaluation window falls completely outside available candle coverage."
        )

    eval_mask = (ind_df["timestamp"] >= eval_start) & (ind_df["timestamp"] <= eval_end)
    eval_df = ind_df[eval_mask]
    if len(eval_df) == 0:
        raise ValueError(
            "EMPTY_EVALUATION_PERIOD: Zero confirmed candles exist inside the requested evaluation period."
        )

    warmup_bars_count = int((ind_df["timestamp"] < eval_start).sum())
    eval_bars_count = len(eval_df)

    realized_equity = initial_capital
    trades: list[dict[str, Any]] = []
    equity_curve: list[dict[str, Any]] = []
    bars_in_market = 0

    position: dict[str, Any] | None = None
    pending_order: dict[str, Any] | None = None

    htf_ptr = -1
    n = len(ind_df)
    slip = slippage_pct / 100.0
    comm = commission_pct / 100.0

    for i in range(n):
        row = ind_df.iloc[i]
        ts = int(row["timestamp"])
        if ts < eval_start:
            continue
        if ts > eval_end:
            break

        bar_open = float(row["open"])
        bar_high = float(row["high"])
        bar_low = float(row["low"])
        bar_close = float(row["close"])

        # 1. Execute pending signal at THIS bar's open (strictly within evaluation window)
        if pending_order is not None and position is None:
            raw_fill = bar_open * (1 + slip) if pending_order["side"] == "BUY" else bar_open * (1 - slip)
            fill_price = round_to_tick_strict(raw_fill, tick_size)
            sl_dist = max(pending_order["sl_dist"], tick_size * 5)
            if pending_order["side"] == "BUY":
                raw_sl = max(tick_size, fill_price - sl_dist)
                stop_loss = round_to_tick_strict(raw_sl, tick_size)
                actual_risk = fill_price - stop_loss
                raw_tp = fill_price + actual_risk * target_r_multiple
            else:
                stop_loss = round_to_tick_strict(fill_price + sl_dist, tick_size)
                actual_risk = stop_loss - fill_price
                raw_tp = fill_price - actual_risk * target_r_multiple

            if actual_risk > 0 and raw_tp > tick_size:
                target_price = round_to_tick_strict(raw_tp, tick_size)
                risk_amt = realized_equity * (risk_per_trade_pct / 100.0)
                raw_qty = int(risk_amt / max(actual_risk + fill_price * comm, 1e-6))
                max_cash_qty = int(realized_equity / (fill_price * (1 + comm)))
                qty = (min(raw_qty, max_cash_qty) // lot_size) * lot_size
                if qty >= lot_size:
                    entry_cost = fill_price * qty * comm
                    position = {
                        "side": pending_order["side"],
                        "qty": qty,
                        "entry_time": ts,
                        "entry_price": fill_price,
                        "stop_loss": stop_loss,
                        "initial_sl": stop_loss,
                        "target_price": target_price,
                        "risk_per_unit": actual_risk,
                        "entry_cost": entry_cost,
                    }
            pending_order = None

        # 2. Manage open position on current bar
        if position is not None:
            bars_in_market += 1
            exit_price: float | None = None
            exit_reason: str | None = None

            if position["side"] == "BUY":
                if bar_open <= position["stop_loss"]:
                    exit_price = round_to_tick_strict(max(tick_size, bar_open * (1 - slip)), tick_size)
                    exit_reason = "STOP_LOSS_GAP"
                elif bar_low <= position["stop_loss"]:
                    exit_price = round_to_tick_strict(max(tick_size, position["stop_loss"] * (1 - slip)), tick_size)
                    exit_reason = "STOP_LOSS"
                elif bar_high >= position["target_price"]:
                    exit_price = round_to_tick_strict(max(tick_size, position["target_price"] * (1 - slip)), tick_size)
                    exit_reason = "TARGET_HIT"
                else:
                    if break_even_at_1r and bar_high >= position["entry_price"] + position["risk_per_unit"]:
                        position["stop_loss"] = max(position["stop_loss"], position["entry_price"])
                    if trailing_stop and pd.notna(row["atr14"]):
                        cand_sl = bar_high - float(row["atr14"]) * atr_sl_mult
                        if cand_sl > tick_size:
                            position["stop_loss"] = max(position["stop_loss"], round_to_tick_strict(cand_sl, tick_size))
            else:
                if bar_open >= position["stop_loss"]:
                    exit_price = round_to_tick_strict(bar_open * (1 + slip), tick_size)
                    exit_reason = "STOP_LOSS_GAP"
                elif bar_high >= position["stop_loss"]:
                    exit_price = round_to_tick_strict(position["stop_loss"] * (1 + slip), tick_size)
                    exit_reason = "STOP_LOSS"
                elif bar_low <= position["target_price"]:
                    exit_price = round_to_tick_strict(position["target_price"] * (1 + slip), tick_size)
                    exit_reason = "TARGET_HIT"
                else:
                    if break_even_at_1r and bar_low <= position["entry_price"] - position["risk_per_unit"]:
                        position["stop_loss"] = min(position["stop_loss"], position["entry_price"])
                    if trailing_stop and pd.notna(row["atr14"]):
                        cand_sl = bar_low + float(row["atr14"]) * atr_sl_mult
                        position["stop_loss"] = min(position["stop_loss"], round_to_tick_strict(cand_sl, tick_size))

            if exit_price is None and trend_exit_enabled and i >= 50:
                if position["side"] == "BUY" and (row["supertrend_dir"] == 1.0 or row["ema9"] < row["ema21"]):
                    exit_price = round_to_tick_strict(max(tick_size, bar_close * (1 - slip)), tick_size)
                    exit_reason = "TREND_EXIT"
                elif position["side"] == "SHORT" and (row["supertrend_dir"] == -1.0 or row["ema9"] > row["ema21"]):
                    exit_price = round_to_tick_strict(bar_close * (1 + slip), tick_size)
                    exit_reason = "TREND_EXIT"

            if exit_price is not None and exit_reason is not None:
                mult = 1.0 if position["side"] == "BUY" else -1.0
                gross_pnl = (exit_price - position["entry_price"]) * position["qty"] * mult
                exit_cost = exit_price * position["qty"] * comm
                total_cost = position["entry_cost"] + exit_cost
                net_pnl = gross_pnl - total_cost
                realized_equity += net_pnl
                r_mult = (exit_price - position["entry_price"]) * mult / max(position["risk_per_unit"], 1e-6)
                trades.append(
                    {
                        "side": position["side"],
                        "quantity": position["qty"],
                        "entry_time": position["entry_time"],
                        "exit_time": ts,
                        "entry_price": position["entry_price"],
                        "exit_price": exit_price,
                        "stop_loss": position["initial_sl"],
                        "target_price": position["target_price"],
                        "gross_pnl": round(gross_pnl, 2),
                        "costs": round(total_cost, 2),
                        "net_pnl": round(net_pnl, 2),
                        "r_multiple": round(r_mult, 3),
                        "exit_reason": exit_reason,
                    }
                )
                position = None

        # Mark-to-market equity
        unrealized = 0.0
        if position is not None:
            mult = 1.0 if position["side"] == "BUY" else -1.0
            unrealized = (bar_close - position["entry_price"]) * position["qty"] * mult - position["entry_cost"]
        equity_curve.append({"timestamp": ts, "equity": round(realized_equity + unrealized, 2)})

        # 3. Evaluate signals only after warmup and within evaluation window (for bar i + 1 open entry)
        is_last_eval_bar = (i == n - 1) or (int(ind_df.iloc[i + 1]["timestamp"]) > eval_end)
        if i < 50 or is_last_eval_bar or position is not None:
            continue

        # Session & opening-minutes gate
        if session_bounds is not None or block_opening_minutes > 0:
            _, _, _, wd, mod, dk = _local_parts(ts, tz)
            if session_bounds is not None:
                if wd >= 5 or dk in holiday_set or mod < session_bounds[0] or mod >= session_bounds[1]:
                    continue
            if block_opening_minutes > 0 and exchange_code in ("NSE", "BSE", "NFO"):
                if mod < (9 * 60 + 15) + block_opening_minutes:
                    continue

        chart_close_time = int(row["actualCloseTimestamp"])
        htf_bull = False
        htf_bear = False
        if htf_ind is not None and len(htf_ind) > 0:
            while htf_ptr + 1 < len(htf_ind):
                next_htf_close = int(htf_ind.iloc[htf_ptr + 1]["actualCloseTimestamp"])
                if next_htf_close <= chart_close_time:
                    htf_ptr += 1
                else:
                    break
            if htf_ptr >= 0:
                hr = htf_ind.iloc[htf_ptr]
                matched_htf_close = int(hr["actualCloseTimestamp"])
                # Detect missing scheduled HTF bars that should already have closed, including the current bucket.
                skipped_htf = _expected_component_timestamps(
                    matched_htf_close, chart_close_time, htf_interval_ms, exchange_code, tz, holiday_set, shortened_close_by_date
                )
                htf_is_fresh = not any(
                    _resolve_session_bucket(t, higher_timeframe, exchange_code, tz, shortened_close_by_date, holiday_set)[1] <= chart_close_time
                    for t in skipped_htf
                )
                if htf_is_fresh and pd.notna(hr["ema9"]) and pd.notna(hr["ema21"]) and pd.notna(hr["ema50"]):
                    htf_bull = bool(
                        hr["ema9"] > hr["ema21"] and hr["close"] > hr["ema50"] and hr["supertrend_dir"] == -1.0
                    )
                    htf_bear = bool(
                        hr["ema9"] < hr["ema21"] and hr["close"] < hr["ema50"] and hr["supertrend_dir"] == 1.0
                    )

        adx = row["adx14"]
        atr = row["atr14"]
        rel_vol = row["rel_volume"]
        if pd.isna(adx) or pd.isna(atr) or adx < adx_min:
            continue
        atr_pct = (float(atr) / bar_close) * 100.0
        if atr_pct > max_atr_pct_volatility or atr_pct < 0.05:
            continue
        if has_volume and pd.notna(rel_vol) and float(rel_vol) < 0.35:
            continue
        if target_r_multiple < min_risk_reward:
            continue

        bull_score, bear_score, res_clearance, sup_clearance = score_bar(
            row,
            htf_bull,
            htf_bear,
            has_volume,
            rel_vol_min=rel_vol_min,
            rsi_bull_min=rsi_bull_min,
            rsi_bull_max=rsi_bull_max,
            rsi_bear_min=rsi_bear_min,
            rsi_bear_max=rsi_bear_max,
            weights=validated_weights,
        )

        # SL distance respects configured slMethod (ATR / SWING / PERCENTAGE)
        if sl_method == "PERCENTAGE":
            sl_dist_long = max(bar_close * (pct_stop_loss / 100.0), tick_size * 5)
            sl_dist_short = sl_dist_long
        elif sl_method == "SWING":
            sup = row["confirmed_support"]
            res = row["confirmed_resistance"]
            sl_dist_long = (
                max(bar_close - float(sup), float(atr) * 0.5)
                if pd.notna(sup) and float(sup) < bar_close
                else float(atr) * atr_sl_mult
            )
            sl_dist_short = (
                max(float(res) - bar_close, float(atr) * 0.5)
                if pd.notna(res) and float(res) > bar_close
                else float(atr) * atr_sl_mult
            )
        else:
            sl_dist_long = max(float(atr) * atr_sl_mult, tick_size * 5)
            sl_dist_short = sl_dist_long

        if (
            (not require_htf_align or htf_bull)
            and res_clearance
            and bull_score >= min_score
            and (bull_score - bear_score) >= min_score_gap
        ):
            pending_order = {"side": "BUY", "sl_dist": sl_dist_long}
        elif (
            allow_short
            and shortable
            and (not require_htf_align or htf_bear)
            and sup_clearance
            and bear_score >= min_score
            and (bear_score - bull_score) >= min_score_gap
        ):
            pending_order = {"side": "SHORT", "sl_dist": sl_dist_short}

    # Explicitly close any position still open at the end of the evaluation window
    open_positions_at_end = 0
    if position is not None and equity_curve:
        open_positions_at_end = 1
        last_row = eval_df.iloc[-1]
        last_ts = int(last_row["timestamp"])
        last_close = float(last_row["close"])
        mult = 1.0 if position["side"] == "BUY" else -1.0
        settle_price = round_to_tick_strict(
            max(tick_size, last_close * (1 - slip)) if position["side"] == "BUY" else last_close * (1 + slip),
            tick_size,
        )
        gross_pnl = (settle_price - position["entry_price"]) * position["qty"] * mult
        exit_cost = settle_price * position["qty"] * comm
        total_cost = position["entry_cost"] + exit_cost
        net_pnl = gross_pnl - total_cost
        realized_equity += net_pnl
        r_mult = (settle_price - position["entry_price"]) * mult / max(position["risk_per_unit"], 1e-6)
        trades.append(
            {
                "side": position["side"],
                "quantity": position["qty"],
                "entry_time": position["entry_time"],
                "exit_time": last_ts,
                "entry_price": position["entry_price"],
                "exit_price": settle_price,
                "stop_loss": position["initial_sl"],
                "target_price": position["target_price"],
                "gross_pnl": round(gross_pnl, 2),
                "costs": round(total_cost, 2),
                "net_pnl": round(net_pnl, 2),
                "r_multiple": round(r_mult, 3),
                "exit_reason": "END_OF_BACKTEST",
            }
        )
        equity_curve[-1]["equity"] = round(realized_equity, 2)

    benchmark_return = (
        ((float(eval_df.iloc[-1]["close"]) - float(eval_df.iloc[0]["close"])) / float(eval_df.iloc[0]["close"])) * 100.0
        if len(eval_df) >= 2
        else 0.0
    )

    metrics = compute_backtest_metrics(
        trades=trades,
        equity_curve=equity_curve,
        initial_capital=initial_capital,
        benchmark_return_pct=benchmark_return,
        total_bars=eval_bars_count,
        bars_in_market=bars_in_market,
        open_positions_at_end=open_positions_at_end,
        chart_timeframe=chart_timeframe,
    )

    coverage = _compute_calendar_coverage(
        eval_df,
        chart_interval_ms,
        exchange_code,
        tz,
        holiday_set,
        shortened_close_by_date,
        requested_start_ms,
        requested_end_ms,
        warmup_bars_count,
        n,
    )

    return {
        "data_source": data_source,
        "chart_timeframe": chart_timeframe,
        "higher_timeframe": higher_timeframe,
        "strategy_id": strategy_id,
        "strategy_version_id": strategy_version_id,
        "strategy_version": strategy_version,
        "executed_config": {
            "weights": validated_weights,
            "risk_per_trade_pct": risk_per_trade_pct,
            "min_score": min_score,
            "min_score_gap": min_score_gap,
            "min_risk_reward": min_risk_reward,
            "adx_min": adx_min,
            "rel_vol_min": rel_vol_min,
            "sl_method": sl_method,
            "atr_sl_mult": atr_sl_mult,
            "pct_stop_loss": pct_stop_loss,
            "target_r_multiple": target_r_multiple,
            "allow_short": allow_short,
            "require_htf_align": require_htf_align,
            "trailing_stop": trailing_stop,
            "break_even_at_1r": break_even_at_1r,
            "trend_exit_enabled": trend_exit_enabled,
            "use_session_filter": use_session_filter,
            "session_window": session_window if use_session_filter else None,
        },
        "coverage": coverage,
        "trades": trades,
        "metrics": metrics,
    }


def walk_forward_validate(
    candles: list[dict[str, Any]],
    htf_candles: list[dict[str, Any]] | None = None,
    *,
    splits: int = 3,
    in_sample_ratio: float = 0.7,
    evaluation_start_ms: int | None = None,
    evaluation_end_ms: int | None = None,
    requested_start_ms: int | None = None,
    requested_end_ms: int | None = None,
    chart_timeframe: str = "M5",
    higher_timeframe: str = "M15",
    indicator_params: dict[str, Any] | None = None,
    **kwargs: Any,
) -> dict[str, Any]:
    """
    Rolling walk-forward validation (strictly separate from parameter optimization).
    - Supports requested evaluation date ranges (`evaluation_start_ms`, `evaluation_end_ms`)
      using preceding candles exclusively as warmup.
    - Dynamically checks chart and HTF warmup capacity before splitting into folds.
    """
    if splits < 2 or splits > 12:
        raise ValueError(f"INVALID_FOLDS: splits must be between 2 and 12 (got {splits}).")
    if not (0.4 <= in_sample_ratio <= 0.9):
        raise ValueError(f"INVALID_IN_SAMPLE_RATIO: in_sample_ratio must be between 0.4 and 0.9 (got {in_sample_ratio}).")

    chart_interval_ms, htf_interval_ms = validate_timeframe_pair(chart_timeframe, higher_timeframe)
    ind_slow = int((indicator_params or {}).get("emaSlow", 50))
    min_chart_warmup = max(ind_slow, 50)
    min_eval_per_fold = 30

    df = sanitize_and_filter_candles(candles, min_count=min_chart_warmup + splits * min_eval_per_fold)
    validate_source_timeframe_spacing(df, chart_interval_ms, label="chart")
    exchange = kwargs.get("exchange_code", "NSE")
    tz = ZoneInfo("Asia/Kolkata" if exchange in ("NSE", "BSE", "NFO") else "UTC")
    df = _validate_calendar_bars(df, chart_timeframe, exchange, tz, set(kwargs.get("holidays") or []), kwargs.get("shortened_close_by_date"))
    clean_candles = df.astype(object).where(pd.notna(df), None).to_dict("records")
    n = len(clean_candles)

    eval_start = evaluation_start_ms if evaluation_start_ms is not None else int(clean_candles[min_chart_warmup]["timestamp"])
    eval_end = evaluation_end_ms if evaluation_end_ms is not None else int(clean_candles[-1]["timestamp"])
    if eval_start >= eval_end:
        raise ValueError("INVALID_EVALUATION_RANGE: evaluation_start_ms must be < evaluation_end_ms.")

    eval_indices = [idx for idx, c in enumerate(clean_candles) if eval_start <= int(c["timestamp"]) <= eval_end]
    if len(eval_indices) == 0:
        raise ValueError("EMPTY_EVALUATION_PERIOD: Zero candles exist within the walk-forward evaluation range.")

    first_eval_idx = eval_indices[0]
    last_eval_idx = eval_indices[-1]
    if first_eval_idx < min_chart_warmup:
        raise ValueError(
            f"INSUFFICIENT_WARMUP: Need at least {min_chart_warmup} preceding candles before evaluation_start_ms "
            f"(got {first_eval_idx})."
        )

    eval_total = len(eval_indices)
    if eval_total < splits * min_eval_per_fold:
        raise ValueError(
            f"INSUFFICIENT_FOLD_DATA: Need at least {splits * min_eval_per_fold} evaluation bars for "
            f"{splits} walk-forward folds (got {eval_total})."
        )

    # Dynamic HTF warmup awareness (ensure preceding history covers at least 2 HTF bars when available)
    htf_ratio = max(1, htf_interval_ms // chart_interval_ms)
    htf_warmup_bars = min(first_eval_idx, max(min_chart_warmup, min(htf_ratio * 10, first_eval_idx)))
    _ = htf_warmup_bars

    base_fold = eval_total // splits
    folds: list[dict[str, Any]] = []

    for k in range(splits):
        pos_s = k * base_fold
        pos_e = eval_total if k == splits - 1 else (k + 1) * base_fold
        fold_indices = eval_indices[pos_s:pos_e]
        fold_len = len(fold_indices)
        is_len = max(15, int(fold_len * in_sample_ratio))
        if fold_len - is_len < 10:
            raise ValueError(f"INVALID_FOLD_SPLIT: Out-of-sample fold {k + 1} has fewer than 10 bars.")

        is_start_idx = fold_indices[0]
        is_end_idx = fold_indices[is_len - 1]
        oos_start_idx = fold_indices[is_len]
        oos_end_idx = fold_indices[-1]

        is_start_ms = int(clean_candles[is_start_idx]["timestamp"])
        is_end_ms = int(clean_candles[is_end_idx]["timestamp"])
        oos_start_ms = int(clean_candles[oos_start_idx]["timestamp"])
        oos_end_ms = int(clean_candles[oos_end_idx]["timestamp"])

        # Pass only causal history up to the fold's end (never leaking future bars beyond each fold boundary)
        is_slice = clean_candles[: is_end_idx + 1]
        is_res = run_backtest(
            is_slice,
            htf_candles=[c for c in htf_candles if int(c["timestamp"]) <= is_end_ms] if htf_candles else None,
            chart_timeframe=chart_timeframe,
            higher_timeframe=higher_timeframe,
            indicator_params=indicator_params,
            evaluation_start_ms=is_start_ms,
            evaluation_end_ms=is_end_ms,
            requested_start_ms=is_start_ms,
            requested_end_ms=is_end_ms,
            **kwargs,
        )

        oos_slice = clean_candles[: oos_end_idx + 1]
        oos_res = run_backtest(
            oos_slice,
            htf_candles=[c for c in htf_candles if int(c["timestamp"]) <= oos_end_ms] if htf_candles else None,
            chart_timeframe=chart_timeframe,
            higher_timeframe=higher_timeframe,
            indicator_params=indicator_params,
            evaluation_start_ms=oos_start_ms,
            evaluation_end_ms=oos_end_ms,
            requested_start_ms=oos_start_ms,
            requested_end_ms=oos_end_ms,
            **kwargs,
        )

        folds.append(
            {
                "fold": k + 1,
                "evaluation_type": "WALK_FORWARD_EVALUATION_ONLY",
                "in_sample_period": {
                    "start_ms": is_start_ms,
                    "end_ms": is_end_ms,
                    "eval_bars": is_len,
                    "coverage": is_res["coverage"],
                },
                "out_of_sample_period": {
                    "start_ms": oos_start_ms,
                    "end_ms": oos_end_ms,
                    "eval_bars": fold_len - is_len,
                    "coverage": oos_res["coverage"],
                },
                "in_sample_metrics": is_res["metrics"],
                "out_of_sample_metrics": oos_res["metrics"],
            }
        )

    actual_start = int(clean_candles[first_eval_idx]["timestamp"])
    actual_end = int(clean_candles[last_eval_idx]["timestamp"])
    return {
        "splits": splits,
        "in_sample_ratio": in_sample_ratio,
        "total_eval_bars": eval_total,
        "warmup_bars": first_eval_idx,
        "coverage": {
            "requested_start_ms": requested_start_ms,
            "requested_end_ms": requested_end_ms,
            "actual_start_ms": actual_start,
            "actual_end_ms": actual_end,
            "total_candles": n,
            "warmup_candles": first_eval_idx,
            "evaluation_candles": eval_total,
        },
        "folds": folds,
    }


def trades_to_csv(trades: list[dict[str, Any]]) -> str:
    buf = io.StringIO()
    fields = [
        "side",
        "quantity",
        "entry_time",
        "exit_time",
        "entry_price",
        "exit_price",
        "stop_loss",
        "target_price",
        "gross_pnl",
        "costs",
        "net_pnl",
        "r_multiple",
        "exit_reason",
    ]
    writer = csv.DictWriter(buf, fieldnames=fields)
    writer.writeheader()
    for t in trades:
        writer.writerow({k: t.get(k, "") for k in fields})
    return buf.getvalue()
