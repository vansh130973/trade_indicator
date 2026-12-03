"""Copy into apps/backtesting/tests/ and run with python -m pytest -q."""
from datetime import datetime, timezone
from fastapi.testclient import TestClient
from app.main import app
from app.engine import run_backtest
from app.metrics import compute_backtest_metrics
from test_backtesting import make_synthetic_candles

client = TestClient(app, raise_server_exceptions=False)

def test_empty_evaluation_rejected():
    c = make_synthetic_candles(240)
    r = client.post('/backtests/run', json={'candles':c,'evaluation_start_ms':c[-1]['timestamp']+300000,'evaluation_end_ms':c[-1]['timestamp']+600000})
    assert r.status_code in (400,422), r.json().get('coverage')

def test_walk_forward_respects_requested_evaluation_start():
    c = make_synthetic_candles(240)
    start = c[120]['timestamp']
    r = client.post('/backtests/walk-forward', json={'candles':c,'evaluation_start_ms':start,'evaluation_end_ms':c[-1]['timestamp']})
    assert r.status_code == 200
    assert all(f['in_sample_period']['start_ms'] >= start for f in r.json()['folds'])

def test_wrong_external_htf_cadence_rejected():
    c = make_synthetic_candles(240)
    r = client.post('/backtests/run', json={'candles':c,'htf_candles':c,'chart_timeframe':'M5','higher_timeframe':'M15'})
    assert r.status_code in (400,422)

def test_complete_nse_sessions_no_missing_candles():
    base = int(datetime(2026,11,26,3,45,tzinfo=timezone.utc).timestamp()*1000)
    c = [dict(x,timestamp=base+(i//75)*86400000+(i%75)*300000) for i,x in enumerate(make_synthetic_candles(150))]
    r = client.post('/backtests/run', json={'candles':c,'evaluation_start_ms':c[0]['timestamp'],'evaluation_end_ms':c[-1]['timestamp']})
    assert r.status_code == 200
    assert r.json()['coverage']['missing_candles_estimate']==0

def test_api_weight_key_mismatch():
    c=make_synthetic_candles(240)
    # The Node API currently constructs weights using these abbreviated names.
    w=dict.fromkeys(['ema','rsi','macd','supertrend','vwap','volume','sr','htf'],0)
    # Either reject invalid weight keys or honor zero weights; never silently apply default nonzero weights.
    r=client.post('/backtests/run',json={'candles':c,'min_score':65,'require_htf_align':False,'weights':w})
    assert r.status_code in (400,422) or (r.status_code==200 and r.json()['metrics']['total_trades']==0)

def test_drawdown_includes_initial_capital():
    trades=[{'net_pnl':-5000,'gross_pnl':-5000,'costs':0,'r_multiple':-1,'exit_reason':'STOP_LOSS'}]
    eq=[{'timestamp':1795664700000,'equity':90000},{'timestamp':1795665000000,'equity':95000}]
    m=compute_backtest_metrics(trades,eq,100000)
    assert m['max_drawdown_pct']==10.0

def test_extreme_timestamp_rejected():
    c=[dict(x,timestamp=x['timestamp']+10**17) for x in make_synthetic_candles(240)]
    assert client.post('/backtests/run',json={'candles':c}).status_code in (400,422)

def test_misaligned_bar_rejected():
    c=make_synthetic_candles(240)
    c[30]['timestamp']+=1000
    assert client.post('/backtests/run',json={'candles':c}).status_code in (400,422)
