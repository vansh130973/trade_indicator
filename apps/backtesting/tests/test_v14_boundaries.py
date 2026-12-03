"""Boundary regressions for v1.4. All market data is synthetic."""
from fastapi.testclient import TestClient
import pandas as pd
import pytest
from app.engine import run_backtest, resample_confirmed_htf
from app.main import app
from test_independent_v13 import _make_nse_sessions

client = TestClient(app, raise_server_exceptions=False)

@pytest.mark.parametrize('field,value', [('isConfirmed', 1), ('timestamp', '1796010300000'), ('actualComponentCount', '3'), ('open','1000')])
def test_reject_coerced_market_types(field, value):
    bars = _make_nse_sessions(3)
    bars[0][field] = value
    assert client.post('/backtests/run', json={'candles':bars}).status_code in (400,422)


def test_coverage_leading_internal_trailing():
    bars = _make_nse_sessions(3)
    sample = bars[10:100] + bars[104:-5]
    result = run_backtest(sample, evaluation_start_ms=bars[0]['timestamp'], evaluation_end_ms=bars[-1]['timestamp'], requested_start_ms=bars[0]['timestamp'], requested_end_ms=bars[-1]['timestamp'])['coverage']
    assert (result['expected_candles'], result['available_candles'], result['missing_candles']) == (225,206,19)
    assert (result['missing_leading_candles'],result['missing_internal_candles'],result['missing_trailing_candles']) == (10,4,5)


def test_reject_early_chart_close():
    bars = _make_nse_sessions(3)
    bars[0]['actualCloseTimestamp'] = bars[0]['timestamp'] + 1
    assert client.post('/backtests/run', json={'candles':bars}).status_code in (400,422)


def test_reject_falsely_complete_external_counts():
    bars = _make_nse_sessions(3)
    htf = resample_confirmed_htf(pd.DataFrame(bars), 'M15', 300000).to_dict('records')
    htf[0].update(expectedComponentCount=1, actualComponentCount=1, missingComponentCount=0)
    assert client.post('/backtests/run', json={'candles':bars,'htf_candles':htf}).status_code in (400,422)


def test_replay_cannot_confirm_future_bucket():
    bars = _make_nse_sessions(3)
    cutoff = bars[1]['timestamp'] + 300000
    result = resample_confirmed_htf(pd.DataFrame(bars), 'M15', 300000, current_time_ms=cutoff)
    assert result.empty


def test_nse_m30_session_anchor_and_short_last_bucket():
    bars = _make_nse_sessions(1)
    htf = resample_confirmed_htf(pd.DataFrame(bars), 'M30', 300000)
    assert len(htf)==13
    assert htf.iloc[0]['timestamp']==bars[0]['timestamp']
    assert htf.iloc[-1]['expectedComponentCount']==3
    assert htf.iloc[-1]['actualCloseTimestamp']==bars[-1]['timestamp']+300000


def test_shortened_session_bars_rejected():
    bars = _make_nse_sessions(3)
    assert client.post('/backtests/run',json={'candles':bars,'shortened_close_by_date':{'2026-11-16':'10:15'}}).status_code in (400,422)
