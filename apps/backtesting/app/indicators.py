"""Deterministic indicator calculations matching TradePulse X TypeScript & Pine Script v6."""

from __future__ import annotations

from datetime import datetime, timezone
from zoneinfo import ZoneInfo
import numpy as np
import pandas as pd


def ema(series: pd.Series, period: int) -> pd.Series:
    vals = series.to_numpy(dtype=float)
    out = np.full(len(vals), np.nan, dtype=float)
    if len(vals) < period:
        return pd.Series(out, index=series.index)
    k = 2.0 / (period + 1)
    out[period - 1] = float(np.mean(vals[:period]))
    for i in range(period, len(vals)):
        out[i] = (vals[i] - out[i - 1]) * k + out[i - 1]
    return pd.Series(out, index=series.index)


def rma(series: pd.Series, period: int) -> pd.Series:
    vals = series.to_numpy(dtype=float)
    out = np.full(len(vals), np.nan, dtype=float)
    if len(vals) < period:
        return pd.Series(out, index=series.index)
    out[period - 1] = float(np.mean(vals[:period]))
    for i in range(period, len(vals)):
        out[i] = (out[i - 1] * (period - 1) + vals[i]) / period
    return pd.Series(out, index=series.index)


def compute_indicators(
    df: pd.DataFrame,
    tz_name: str = "Asia/Kolkata",
    *,
    ema_fast: int = 9,
    ema_mid: int = 21,
    ema_slow: int = 50,
    ema_trend: int = 200,
    rsi_length: int = 14,
    macd_fast: int = 12,
    macd_slow: int = 26,
    macd_signal_len: int = 9,
    st_atr_length: int = 10,
    st_multiplier: float = 3.0,
    adx_length: int = 14,
    atr_length: int = 14,
    rel_vol_length: int = 20,
    pivot_left: int = 5,
    pivot_right: int = 5,
) -> pd.DataFrame:
    """Compute all core TradePulse X indicators without any future look-ahead."""
    out = df.copy()
    close = out["close"].astype(float)
    high = out["high"].astype(float)
    low = out["low"].astype(float)
    volume = out["volume"].astype(float)

    out["ema9"] = ema(close, ema_fast)
    out["ema21"] = ema(close, ema_mid)
    out["ema50"] = ema(close, ema_slow)
    out["ema200"] = ema(close, ema_trend)
    out["sma20"] = close.rolling(20).mean()
    out["sma50"] = close.rolling(50).mean()

    # Wilder RSI
    delta = close.diff()
    gain = delta.clip(lower=0.0).iloc[1:]
    loss = (-delta.clip(upper=0.0)).iloc[1:]
    avg_gain = rma(gain, rsi_length).reindex(close.index)
    avg_loss = rma(loss, rsi_length).reindex(close.index)
    rs = avg_gain / avg_loss.replace(0.0, np.nan)
    rsi = 100.0 - (100.0 / (1.0 + rs))
    rsi = rsi.where(avg_loss != 0, 100.0)
    rsi = rsi.where(avg_gain.notna(), np.nan)
    out["rsi14"] = rsi

    # MACD
    ema_mf = ema(close, macd_fast)
    ema_ms = ema(close, macd_slow)
    macd_line = ema_mf - ema_ms
    valid_macd = macd_line.dropna()
    macd_sig_series = ema(valid_macd, macd_signal_len).reindex(close.index)
    out["macd_line"] = macd_line
    out["macd_signal"] = macd_sig_series
    out["macd_hist"] = macd_line - macd_sig_series

    # True Range & ATR
    prev_close = close.shift(1)
    tr = pd.concat(
        [
            high - low,
            (high - prev_close).abs(),
            (low - prev_close).abs(),
        ],
        axis=1,
    ).max(axis=1)
    out["atr14"] = rma(tr, atr_length)

    # Supertrend
    atr_st = rma(tr, st_atr_length).to_numpy(dtype=float)
    hl2 = ((high + low) / 2.0).to_numpy(dtype=float)
    c_arr = close.to_numpy(dtype=float)
    st_val = np.full(len(out), np.nan, dtype=float)
    st_dir = np.full(len(out), np.nan, dtype=float)
    prev_fu = np.nan
    prev_fl = np.nan
    prev_d = np.nan
    for i in range(len(out)):
        if np.isnan(atr_st[i]):
            continue
        bu = hl2[i] + st_multiplier * atr_st[i]
        bl = hl2[i] - st_multiplier * atr_st[i]
        fu = bu if np.isnan(prev_fu) or bu < prev_fu or c_arr[i - 1] > prev_fu else prev_fu
        fl = bl if np.isnan(prev_fl) or bl > prev_fl or c_arr[i - 1] < prev_fl else prev_fl
        if np.isnan(prev_d):
            d = 1.0 if c_arr[i] <= fu else -1.0
        elif prev_d == 1.0:
            d = -1.0 if c_arr[i] > fu else 1.0
        else:
            d = 1.0 if c_arr[i] < fl else -1.0
        st_dir[i] = d
        st_val[i] = fl if d == -1.0 else fu
        prev_fu, prev_fl, prev_d = fu, fl, d
    out["supertrend_val"] = st_val
    out["supertrend_dir"] = st_dir

    # ADX
    up_move = high.diff()
    down_move = -low.diff()
    plus_dm = np.where((up_move > down_move) & (up_move > 0), up_move, 0.0)
    minus_dm = np.where((down_move > up_move) & (down_move > 0), down_move, 0.0)
    tr_s = rma(tr.iloc[1:], adx_length).reindex(close.index)
    p_s = rma(pd.Series(plus_dm[1:], index=close.index[1:]), adx_length).reindex(close.index)
    m_s = rma(pd.Series(minus_dm[1:], index=close.index[1:]), adx_length).reindex(close.index)
    plus_di = 100.0 * p_s / tr_s.replace(0.0, np.nan)
    minus_di = 100.0 * m_s / tr_s.replace(0.0, np.nan)
    dx = 100.0 * (plus_di - minus_di).abs() / (plus_di + minus_di).replace(0.0, np.nan)
    out["adx14"] = rma(dx.dropna(), adx_length).reindex(close.index)

    # Session VWAP
    tz = ZoneInfo(tz_name)
    ts_list = out["timestamp"].to_numpy(dtype=np.int64)
    vwap_arr = np.full(len(out), np.nan, dtype=float)
    cur_day = None
    cum_pv = 0.0
    cum_vol = 0.0
    h_arr = high.to_numpy(dtype=float)
    l_arr = low.to_numpy(dtype=float)
    v_arr = volume.to_numpy(dtype=float)
    for i in range(len(out)):
        day_str = datetime.fromtimestamp(ts_list[i] / 1000.0, tz=timezone.utc).astimezone(tz).strftime("%Y-%m-%d")
        if day_str != cur_day:
            cur_day = day_str
            cum_pv = 0.0
            cum_vol = 0.0
        if v_arr[i] > 0:
            tp = (h_arr[i] + l_arr[i] + c_arr[i]) / 3.0
            cum_pv += tp * v_arr[i]
            cum_vol += v_arr[i]
        vwap_arr[i] = cum_pv / cum_vol if cum_vol > 0 else np.nan
    out["vwap"] = vwap_arr

    # Volume MA & Relative Volume
    vol_ma = volume.where(volume > 0, np.nan).rolling(rel_vol_length).mean()
    out["rel_volume"] = np.where((volume > 0) & (vol_ma > 0), volume / vol_ma, np.nan)

    # Non-repainting confirmed Support / Resistance (visible only at i >= left + right)
    sup_arr = np.full(len(out), np.nan, dtype=float)
    res_arr = np.full(len(out), np.nan, dtype=float)
    last_sup = np.nan
    last_res = np.nan
    for i in range(pivot_left + pivot_right, len(out)):
        p = i - pivot_right
        win_h = h_arr[p - pivot_left : i + 1]
        win_l = l_arr[p - pivot_left : i + 1]
        if h_arr[p] == np.max(win_h) and np.sum(win_h == h_arr[p]) == 1:
            last_res = h_arr[p]
        if l_arr[p] == np.min(win_l) and np.sum(win_l == l_arr[p]) == 1:
            last_sup = l_arr[p]
        res_arr[i] = last_res
        sup_arr[i] = last_sup
    out["confirmed_support"] = sup_arr
    out["confirmed_resistance"] = res_arr

    return out
