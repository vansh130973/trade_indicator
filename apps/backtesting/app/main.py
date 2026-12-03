"""FastAPI server for TradePulse X historical backtesting & research (v1.4.0)."""

from __future__ import annotations

import math
from typing import Any, Literal
from fastapi import FastAPI, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field, StrictBool, model_validator

from .engine import (
    CANONICAL_WEIGHT_KEYS,
    run_backtest,
    trades_to_csv,
    validate_canonical_weights,
    validate_timeframe_pair,
    walk_forward_validate,
)
from .optimizer import grid_search_parameters

app = FastAPI(title="TradePulse X Backtesting Service", version="1.4.0")


class StrategyWeightsModel(BaseModel):
    model_config = ConfigDict(extra="forbid")

    emaTrend: int = Field(ge=0, le=100)
    rsiMomentum: int = Field(ge=0, le=100)
    macdConfirmation: int = Field(ge=0, le=100)
    supertrend: int = Field(ge=0, le=100)
    vwap: int = Field(ge=0, le=100)
    volumeConfirmation: int = Field(ge=0, le=100)
    supportResistance: int = Field(ge=0, le=100)
    higherTimeframeTrend: int = Field(ge=0, le=100)

    @model_validator(mode="after")
    def validate_sum(self) -> "StrategyWeightsModel":
        validate_canonical_weights({k: getattr(self, k) for k in CANONICAL_WEIGHT_KEYS})
        return self


class IndicatorParamsModel(BaseModel):
    model_config = ConfigDict(extra="forbid")

    emaFast: int = Field(default=9, ge=2, le=100)
    emaMid: int = Field(default=21, ge=3, le=200)
    emaSlow: int = Field(default=50, ge=5, le=300)
    emaTrend: int = Field(default=200, ge=20, le=500)
    rsiLength: int = Field(default=14, ge=2, le=50)
    rsiBullMin: float = Field(default=55.0, ge=40.0, le=80.0)
    rsiBullMax: float = Field(default=70.0, ge=50.0, le=90.0)
    rsiBearMin: float = Field(default=30.0, ge=10.0, le=50.0)
    rsiBearMax: float = Field(default=45.0, ge=20.0, le=60.0)
    macdFast: int = Field(default=12, ge=2, le=50)
    macdSlow: int = Field(default=26, ge=5, le=100)
    macdSignal: int = Field(default=9, ge=2, le=50)
    supertrendAtrLength: int = Field(default=10, ge=2, le=50)
    supertrendMultiplier: float = Field(default=3.0, ge=0.5, le=10.0)
    adxLength: int = Field(default=14, ge=2, le=50)
    adxMinTrend: float = Field(default=18.0, ge=0.0, le=60.0)
    atrLength: int = Field(default=14, ge=2, le=50)
    bbLength: int = Field(default=20, ge=5, le=100)
    bbStdDev: float = Field(default=2.0, ge=0.5, le=5.0)
    relVolLength: int = Field(default=20, ge=2, le=100)
    relVolMin: float = Field(default=1.1, ge=0.1, le=10.0)
    pivotLeft: int = Field(default=5, ge=1, le=25)
    pivotRight: int = Field(default=5, ge=1, le=25)


class CandleInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    timestamp: int = Field(gt=0, strict=True, le=4133980800000)
    open: float = Field(gt=0, strict=True)
    high: float = Field(gt=0, strict=True)
    low: float = Field(gt=0, strict=True)
    close: float = Field(gt=0, strict=True)
    volume: float = Field(default=0.0, ge=0, strict=True)
    openInterest: float | None = Field(default=None, ge=0, strict=True)
    # Require explicit confirmation flag (never silently default external bars to True)
    isConfirmed: StrictBool
    actualCloseTimestamp: int | None = Field(default=None, gt=0, strict=True)
    dataSource: str | None = None
    missingComponentCount: int | None = Field(default=None, ge=0, strict=True)
    expectedComponentCount: int | None = Field(default=None, ge=0, strict=True)
    actualComponentCount: int | None = Field(default=None, ge=0, strict=True)

    @model_validator(mode="after")
    def validate_ohlc(self) -> "CandleInput":
        for name, v in [
            ("open", self.open),
            ("high", self.high),
            ("low", self.low),
            ("close", self.close),
            ("volume", self.volume),
            ("openInterest", self.openInterest if self.openInterest is not None else 0.0),
        ]:
            if not math.isfinite(v):
                raise ValueError(f"{name} must be finite")
        if self.high < self.low or self.high < max(self.open, self.close) or self.low > min(self.open, self.close):
            raise ValueError("Invalid OHLC bounds: high must be >= max(open, close) and low <= min(open, close)")
        return self


class BacktestPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    candles: list[CandleInput]
    htf_candles: list[CandleInput] | None = None
    chart_timeframe: str = "M5"
    higher_timeframe: str = "M15"
    initial_capital: float = Field(default=1_000_000.0, gt=0)
    commission_pct: float = Field(default=0.03, ge=0, le=2)
    slippage_pct: float = Field(default=0.05, ge=0, le=2)
    risk_per_trade_pct: float = Field(default=1.0, gt=0, le=10)
    min_score: int = Field(default=70, ge=40, le=95)
    min_score_gap: int = Field(default=20, ge=0, le=60)
    min_risk_reward: float = Field(default=1.5, ge=1.0, le=10.0)
    adx_min: float = Field(default=18.0, ge=0.0, le=60.0)
    rel_vol_min: float = Field(default=1.1, ge=0.1, le=10.0)
    sl_method: Literal["ATR", "SWING", "PERCENTAGE"] = "ATR"
    atr_sl_mult: float = Field(default=1.5, ge=0.5, le=5.0)
    pct_stop_loss: float = Field(default=1.0, ge=0.1, le=15.0)
    target_r_multiple: float = Field(default=2.0, ge=1.0, le=5.0)
    allow_short: bool = True
    shortable: bool = True
    require_htf_align: bool = True
    trailing_stop: bool = False
    break_even_at_1r: bool = True
    trend_exit_enabled: bool = True
    use_session_filter: bool = False
    session_window: str = "0925-1515"
    block_opening_minutes: int = Field(default=0, ge=0, le=120)
    max_atr_pct_volatility: float = Field(default=4.0, ge=0.1, le=25.0)
    lot_size: int = Field(default=1, ge=1)
    tick_size: float = Field(default=0.05, gt=0)
    has_volume: bool = True
    exchange_code: str = "NSE"
    holidays: list[str] | None = None
    shortened_close_by_date: dict[str, str] | None = None
    evaluation_start_ms: int | None = Field(default=None, gt=0, strict=True, le=4133980800000)
    evaluation_end_ms: int | None = Field(default=None, gt=0, strict=True, le=4133980800000)
    requested_start_ms: int | None = Field(default=None, gt=0, strict=True, le=4133980800000)
    requested_end_ms: int | None = Field(default=None, gt=0, strict=True, le=4133980800000)
    splits: int = Field(default=3, ge=2, le=12)
    in_sample_ratio: float = Field(default=0.7, ge=0.4, le=0.9)
    weights: StrategyWeightsModel | None = None
    indicator_params: IndicatorParamsModel | None = None
    strategy_id: str | None = None
    strategy_version_id: str | None = None
    strategy_version: str = "v1.4.0"
    data_source: str = "UNSPECIFIED"

    @model_validator(mode="after")
    def check_payload(self) -> "BacktestPayload":
        if not math.isfinite(self.tick_size) or self.tick_size <= 0:
            raise ValueError("tick_size must be finite and > 0")
        if not math.isfinite(self.initial_capital) or self.initial_capital <= 0:
            raise ValueError("initial_capital must be finite and > 0")
        validate_timeframe_pair(self.chart_timeframe, self.higher_timeframe)
        if (
            self.evaluation_start_ms is not None
            and self.evaluation_end_ms is not None
            and self.evaluation_start_ms >= self.evaluation_end_ms
        ):
            raise ValueError("evaluation_start_ms must be < evaluation_end_ms")
        return self


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok", "service": "tradepulse-backtesting", "version": "1.4.0"}


def _build_engine_kwargs(payload: BacktestPayload) -> dict[str, Any]:
    return {
        "initial_capital": payload.initial_capital,
        "commission_pct": payload.commission_pct,
        "slippage_pct": payload.slippage_pct,
        "risk_per_trade_pct": payload.risk_per_trade_pct,
        "min_score": payload.min_score,
        "min_score_gap": payload.min_score_gap,
        "min_risk_reward": payload.min_risk_reward,
        "adx_min": payload.adx_min,
        "rel_vol_min": payload.rel_vol_min,
        "sl_method": payload.sl_method,
        "atr_sl_mult": payload.atr_sl_mult,
        "pct_stop_loss": payload.pct_stop_loss,
        "target_r_multiple": payload.target_r_multiple,
        "allow_short": payload.allow_short,
        "shortable": payload.shortable,
        "require_htf_align": payload.require_htf_align,
        "trailing_stop": payload.trailing_stop,
        "break_even_at_1r": payload.break_even_at_1r,
        "trend_exit_enabled": payload.trend_exit_enabled,
        "use_session_filter": payload.use_session_filter,
        "session_window": payload.session_window,
        "block_opening_minutes": payload.block_opening_minutes,
        "max_atr_pct_volatility": payload.max_atr_pct_volatility,
        "lot_size": payload.lot_size,
        "tick_size": payload.tick_size,
        "has_volume": payload.has_volume,
        "chart_timeframe": payload.chart_timeframe,
        "higher_timeframe": payload.higher_timeframe,
        "exchange_code": payload.exchange_code,
        "holidays": payload.holidays,
        "shortened_close_by_date": payload.shortened_close_by_date,
        "evaluation_start_ms": payload.evaluation_start_ms,
        "evaluation_end_ms": payload.evaluation_end_ms,
        "requested_start_ms": payload.requested_start_ms,
        "requested_end_ms": payload.requested_end_ms,
        "weights": payload.weights.model_dump() if payload.weights else None,
        "indicator_params": payload.indicator_params.model_dump() if payload.indicator_params else None,
        "strategy_id": payload.strategy_id,
        "strategy_version_id": payload.strategy_version_id,
        "strategy_version": payload.strategy_version,
        "data_source": payload.data_source,
    }


@app.post("/backtests/run")
def run_backtest_endpoint(payload: BacktestPayload) -> dict[str, Any]:
    try:
        return run_backtest(
            [c.model_dump() for c in payload.candles],
            [c.model_dump() for c in payload.htf_candles] if payload.htf_candles else None,
            **_build_engine_kwargs(payload),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/backtests/walk-forward")
def walk_forward_endpoint(payload: BacktestPayload) -> dict[str, Any]:
    try:
        return walk_forward_validate(
            [c.model_dump() for c in payload.candles],
            [c.model_dump() for c in payload.htf_candles] if payload.htf_candles else None,
            splits=payload.splits,
            in_sample_ratio=payload.in_sample_ratio,
            **_build_engine_kwargs(payload),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/backtests/optimize")
def optimize_endpoint(payload: BacktestPayload) -> dict[str, Any]:
    try:
        kwargs = _build_engine_kwargs(payload)
        kwargs.pop("min_score", None)
        kwargs.pop("atr_sl_mult", None)
        kwargs.pop("target_r_multiple", None)
        rows = grid_search_parameters(
            [c.model_dump() for c in payload.candles],
            **kwargs,
        )
        return {
            "research_only": True,
            "note": "Parameter optimization is strictly offline research and separate from walk-forward evaluation.",
            "candidates": rows,
        }
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/backtests/csv")
def export_csv_endpoint(payload: BacktestPayload) -> Response:
    res = run_backtest_endpoint(payload)
    csv_text = trades_to_csv(res["trades"])
    return Response(
        content=csv_text,
        media_type="text/csv",
        headers={"Content-Disposition": "attachment; filename=tradepulse-backtest-trades.csv"},
    )
