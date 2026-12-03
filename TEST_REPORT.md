# TradePulse X v1.4.0 independent test report

Date: 2026-11-30. Source: user's v1.3 archive, continued in this workspace. Research release candidate; **not approved for live trading**.

## Actual results

| Check | Result |
|---|---|
| Python `python -m pytest -q` | 45 passed, 0 failed |
| Original plus v1.2/v1.3 independent regression suites | 35 passed, included in the 45 |
| New v1.4 Python boundary cases | 10 passed, included in the 45 |
| Isolated TypeScript compilation (`tsc -p ...`) | passed for market-data, indicators, risk-engine, strategy-engine and the shared constants/types used by those modules |
| Node core `node --test tests/v14-core.node.mjs` | 8 passed, 0 failed in isolated compiled environment |
| `npm ci --offline --no-audit --no-fund --ignore-scripts` | blocked: ENOTCACHED, Zustand 5.1.0 unavailable |
| Complete npm build, lint, Vitest, Prisma, Playwright | not executed; full dependencies unavailable |
| Docker / MySQL / Redis runtime | not verified |
| Pine compiler and bar replay | not verified |
| Angel One live login/market data, real NSE evaluation | not verified |

Python runtime used: 3.13.5; pandas 2.2.3, numpy 2.3.5, pydantic 2.13.5, FastAPI 0.128.2, pytest 9.0.2. The versions installed here differ from some pinned requirements; retest in the pinned environment before release.

The isolated TypeScript check copied the actual source modules to a temporary workspace and compiled them with the installed TypeScript compiler; the temporary shared barrel exposed only the real constants/types and excluded dependency-heavy configuration/crypto modules. No mocked trading implementations were used. This is not an end-to-end monorepo build. Run `npm ci`, `npm run build`, `npm run test:core`, `npm test`, `npm run lint`, `npm run typecheck`, `npm run test:security`, `npm run test:parity`, and `npm run test:e2e` in the actual project with full dependencies.

The older Python fixture generated Sunday/overnight NSE data. Its timestamp generator was changed to produce weekday session-aligned candles; the prior assertions and supplied independent tests were preserved. The TypeScript reference fixture's end boundary was advanced one interval to preserve the original last candle while demo generation now excludes unfinished bars.

All five previous v1.3 failures pass: early external HTF close, contradictory completeness metadata, leading missing candles, coerced boolean confirmation, and holiday candle rejection. Positive trade accounting and lifecycle tests remain included. New tests cover strict external types, leading/internal/trailing coverage, early chart close, fabricated aggregate counts, replay cutoff, M30 anchoring and shortened sessions. Core Node tests cover the same boundary behavior plus missing HTF gating and session-aligned demo generation.

No real market data or external trading service was used. No claims of profitability or deployment readiness are made.
