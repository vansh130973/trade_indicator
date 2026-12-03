# Known limitations — v1.4.0

- Full JavaScript workspace tests, UI browser tests, production security checks, Prisma migrations, MySQL transactional concurrency, Redis/BullMQ, notification delivery, and Docker deployment require local dependencies/infrastructure and are not independently verified for this release.
- Pine v6 compilation and Pine/TypeScript/Python execution lifecycle parity are not verified. The Pine files are preserved from v1.3 with updated release identifiers; no compiler is available here.
- Angel One read-only integration is present but authorized live connectivity, timestamp conventions, historical range retrieval, and actual market data quality need verification. No other broker is certified. MT4/MT5 remain placeholders.
- NSE/BSE/NFO regular-session calendar logic requires an accurate holiday list and special session configuration; other exchanges currently use continuous time grids in the backtester and require separate calendar work. Broker-native HTF data is validated structurally, not verified against the underlying trades.
- Exact paper order execution, gap/slippage behavior, portfolio margin and risk in a running database require independent integration tests. Do not expose to production or enable real-money trading based on unit tests.
- No authorized historical NSE dataset was available. Synthetic trades are functional fixtures, not evidence of returns. Perform out-of-sample and paper-trading research first.
- An older archive contained real environment settings. Rotate any previously exposed credentials. The clean archive excludes environment files and common key/log/cache files by path; it is not a content-based secret-scanner certification.
