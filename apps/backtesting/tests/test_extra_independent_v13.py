"""Additional independent checks for TradePulse X v1.3. Copy into apps/backtesting/tests/."""
from fastapi.testclient import TestClient
from app.main import app
from app.engine import run_backtest, resample_confirmed_htf
from test_independent_v13 import _make_nse_sessions
import pandas as pd

client = TestClient(app, raise_server_exceptions=False)

def test_external_htf_cannot_claim_early_close():
    c = _make_nse_sessions(3)
    h = resample_confirmed_htf(pd.DataFrame(c), 'M15', 300000).to_dict('records')
    h = [dict(x, actualCloseTimestamp=x['timestamp']+1) for x in h]
    r = client.post('/backtests/run', json={'candles':c,'htf_candles':h})
    assert r.status_code in (400,422), r.status_code

def test_explicit_incomplete_external_htf_rejected():
    c = _make_nse_sessions(3)
    h = resample_confirmed_htf(pd.DataFrame(c), 'M15', 300000).to_dict('records')
    h = [dict(x, missingComponentCount=2, actualComponentCount=1) for x in h]
    r = client.post('/backtests/run', json={'candles':c,'htf_candles':h})
    assert r.status_code in (400,422), r.status_code

def test_requested_coverage_includes_missing_leading_bars():
    c = _make_nse_sessions(3)
    r = run_backtest(c[10:], evaluation_start_ms=c[0]['timestamp'], evaluation_end_ms=c[-1]['timestamp'], requested_start_ms=c[0]['timestamp'], requested_end_ms=c[-1]['timestamp'])
    assert r['coverage']['partial_coverage'] is True
    assert r['coverage']['missing_candles']==10, r['coverage']

def test_nonboolean_confirmation_rejected():
    c = [dict(x,isConfirmed='true') for x in _make_nse_sessions(3)]
    r = client.post('/backtests/run',json={'candles':c})
    assert r.status_code in (400,422), r.status_code

def test_declared_holiday_bars_rejected_or_excluded():
    c = _make_nse_sessions(3)
    r = client.post('/backtests/run',json={'candles':c,'holidays':['2026-11-16'],'evaluation_start_ms':c[0]['timestamp'],'evaluation_end_ms':c[-1]['timestamp']})
    assert r.status_code in (400,422) or (r.status_code==200 and r.json()['coverage']['evaluation_candles']==150), (r.status_code,r.json().get('coverage'))

def test_positive_trade_accounting_reconciles():
    c = _make_nse_sessions(3)
    r = run_backtest(c,min_score=60,min_score_gap=10,adx_min=10,rel_vol_min=0.8,data_source='SYNTHETIC_FIXTURE')
    assert len(r['trades'])>0
    assert abs(sum(t['net_pnl'] for t in r['trades'])-r['metrics']['net_profit'])<0.02
    assert abs(r['metrics']['equity_curve'][-1]['equity']-1_000_000-r['metrics']['net_profit'])<0.1
    for t in r['trades']:
        assert abs(t['gross_pnl']-t['costs']-t['net_pnl'])<0.02
