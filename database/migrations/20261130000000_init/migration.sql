-- CreateTable
CREATE TABLE `users` (
    `id` VARCHAR(191) NOT NULL,
    `email` VARCHAR(191) NOT NULL,
    `password_hash` VARCHAR(191) NOT NULL,
    `display_name` VARCHAR(191) NOT NULL,
    `role` ENUM('ADMIN', 'USER') NOT NULL DEFAULT 'ADMIN',
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `last_login_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `users_email_key`(`email`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `user_settings` (
    `id` VARCHAR(191) NOT NULL,
    `user_id` VARCHAR(191) NOT NULL,
    `theme` VARCHAR(191) NOT NULL DEFAULT 'dark',
    `default_trading_mode` ENUM('SCALPING', 'INTRADAY', 'SWING', 'POSITIONAL') NOT NULL DEFAULT 'INTRADAY',
    `default_timeframe` ENUM('M1', 'M3', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1') NOT NULL DEFAULT 'M5',
    `higher_timeframe` ENUM('M1', 'M3', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1') NOT NULL DEFAULT 'M15',
    `timezone` VARCHAR(191) NOT NULL DEFAULT 'Asia/Kolkata',
    `demo_mode` BOOLEAN NOT NULL DEFAULT true,
    `commercial_disabled` BOOLEAN NOT NULL DEFAULT true,
    `preferences` JSON NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `user_settings_user_id_key`(`user_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `broker_accounts` (
    `id` VARCHAR(191) NOT NULL,
    `user_id` VARCHAR(191) NOT NULL,
    `provider` ENUM('ANGEL_ONE', 'ZERODHA', 'UPSTOX', 'DHAN', 'GROWW', 'BINANCE', 'TRADINGVIEW_WEBHOOK', 'DEMO_FEED') NOT NULL,
    `label` VARCHAR(191) NOT NULL,
    `client_code` VARCHAR(191) NULL,
    `encrypted_credentials` TEXT NOT NULL,
    `read_only` BOOLEAN NOT NULL DEFAULT true,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `capabilities` JSON NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `broker_accounts_user_id_provider_idx`(`user_id`, `provider`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `broker_sessions` (
    `id` VARCHAR(191) NOT NULL,
    `broker_account_id` VARCHAR(191) NOT NULL,
    `status` ENUM('CONNECTED', 'DISCONNECTED', 'EXPIRED', 'ERROR') NOT NULL DEFAULT 'DISCONNECTED',
    `encrypted_tokens` TEXT NULL,
    `expires_at` DATETIME(3) NULL,
    `last_heartbeat_at` DATETIME(3) NULL,
    `ws_connected` BOOLEAN NOT NULL DEFAULT false,
    `last_error` TEXT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `broker_sessions_broker_account_id_status_idx`(`broker_account_id`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `exchanges` (
    `id` VARCHAR(191) NOT NULL,
    `code` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `country` VARCHAR(191) NOT NULL,
    `timezone` VARCHAR(191) NOT NULL,
    `currency` VARCHAR(191) NOT NULL,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `exchanges_code_key`(`code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `instruments` (
    `id` VARCHAR(191) NOT NULL,
    `exchange_id` VARCHAR(191) NOT NULL,
    `symbol` VARCHAR(191) NOT NULL,
    `trading_symbol` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `segment` ENUM('EQUITY', 'INDEX', 'EQUITY_FUTURES', 'INDEX_FUTURES', 'STOCK_OPTIONS', 'INDEX_OPTIONS', 'CRYPTO', 'FOREX', 'COMMODITY') NOT NULL,
    `instrument_token` VARCHAR(191) NULL,
    `isin` VARCHAR(191) NULL,
    `tick_size` DECIMAL(18, 6) NOT NULL DEFAULT 0.05,
    `lot_size` INTEGER NOT NULL DEFAULT 1,
    `expiry_date` DATETIME(3) NULL,
    `strike_price` DECIMAL(18, 6) NULL,
    `option_type` VARCHAR(191) NULL,
    `underlying` VARCHAR(191) NULL,
    `shortable` BOOLEAN NOT NULL DEFAULT false,
    `has_volume` BOOLEAN NOT NULL DEFAULT true,
    `has_vwap` BOOLEAN NOT NULL DEFAULT true,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `metadata` JSON NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `instruments_symbol_idx`(`symbol`),
    INDEX `instruments_segment_is_active_idx`(`segment`, `is_active`),
    INDEX `instruments_instrument_token_idx`(`instrument_token`),
    UNIQUE INDEX `instruments_exchange_id_trading_symbol_key`(`exchange_id`, `trading_symbol`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `market_sessions` (
    `id` VARCHAR(191) NOT NULL,
    `exchange_id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `pre_open_start` VARCHAR(191) NULL,
    `market_open_time` VARCHAR(191) NOT NULL,
    `market_close_time` VARCHAR(191) NOT NULL,
    `days_of_week` VARCHAR(191) NOT NULL DEFAULT '1,2,3,4,5',
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `market_sessions_exchange_id_name_key`(`exchange_id`, `name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `market_holidays` (
    `id` VARCHAR(191) NOT NULL,
    `exchange_id` VARCHAR(191) NOT NULL,
    `holiday_date` DATE NOT NULL,
    `description` VARCHAR(191) NOT NULL,
    `is_full_day` BOOLEAN NOT NULL DEFAULT true,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `market_holidays_exchange_id_holiday_date_key`(`exchange_id`, `holiday_date`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `watchlists` (
    `id` VARCHAR(191) NOT NULL,
    `user_id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `description` VARCHAR(191) NULL,
    `is_default` BOOLEAN NOT NULL DEFAULT false,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `watchlists_user_id_name_key`(`user_id`, `name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `watchlist_items` (
    `id` VARCHAR(191) NOT NULL,
    `watchlist_id` VARCHAR(191) NOT NULL,
    `instrument_id` VARCHAR(191) NOT NULL,
    `sort_order` INTEGER NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `watchlist_items_watchlist_id_instrument_id_key`(`watchlist_id`, `instrument_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `candles` (
    `id` VARCHAR(191) NOT NULL,
    `instrument_id` VARCHAR(191) NOT NULL,
    `timeframe` ENUM('M1', 'M3', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1') NOT NULL,
    `timestamp` DATETIME(3) NOT NULL,
    `open` DECIMAL(18, 6) NOT NULL,
    `high` DECIMAL(18, 6) NOT NULL,
    `low` DECIMAL(18, 6) NOT NULL,
    `close` DECIMAL(18, 6) NOT NULL,
    `volume` DECIMAL(20, 4) NOT NULL,
    `open_interest` DECIMAL(20, 4) NULL,
    `is_confirmed` BOOLEAN NOT NULL DEFAULT true,
    `data_source` VARCHAR(191) NOT NULL DEFAULT 'DEMO',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `candles_instrument_id_timeframe_timestamp_idx`(`instrument_id`, `timeframe`, `timestamp` DESC),
    UNIQUE INDEX `candles_instrument_id_timeframe_timestamp_key`(`instrument_id`, `timeframe`, `timestamp`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `indicator_snapshots` (
    `id` VARCHAR(191) NOT NULL,
    `instrument_id` VARCHAR(191) NOT NULL,
    `timeframe` ENUM('M1', 'M3', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1') NOT NULL,
    `candle_timestamp` DATETIME(3) NOT NULL,
    `ema9` DECIMAL(18, 6) NULL,
    `ema21` DECIMAL(18, 6) NULL,
    `ema50` DECIMAL(18, 6) NULL,
    `ema200` DECIMAL(18, 6) NULL,
    `sma20` DECIMAL(18, 6) NULL,
    `sma50` DECIMAL(18, 6) NULL,
    `rsi14` DECIMAL(10, 4) NULL,
    `macd_line` DECIMAL(18, 6) NULL,
    `macd_signal` DECIMAL(18, 6) NULL,
    `macd_histogram` DECIMAL(18, 6) NULL,
    `supertrend_value` DECIMAL(18, 6) NULL,
    `supertrend_dir` INTEGER NULL,
    `vwap` DECIMAL(18, 6) NULL,
    `atr14` DECIMAL(18, 6) NULL,
    `adx14` DECIMAL(10, 4) NULL,
    `bb_upper` DECIMAL(18, 6) NULL,
    `bb_middle` DECIMAL(18, 6) NULL,
    `bb_lower` DECIMAL(18, 6) NULL,
    `stoch_rsi_k` DECIMAL(10, 4) NULL,
    `stoch_rsi_d` DECIMAL(10, 4) NULL,
    `rel_volume` DECIMAL(10, 4) NULL,
    `extra` JSON NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `indicator_snapshots_instrument_id_timeframe_candle_timestamp_idx`(`instrument_id`, `timeframe`, `candle_timestamp` DESC),
    UNIQUE INDEX `indicator_snapshots_instrument_id_timeframe_candle_timestamp_key`(`instrument_id`, `timeframe`, `candle_timestamp`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `strategies` (
    `id` VARCHAR(191) NOT NULL,
    `user_id` VARCHAR(191) NULL,
    `slug` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `description` TEXT NULL,
    `trading_mode` ENUM('SCALPING', 'INTRADAY', 'SWING', 'POSITIONAL') NOT NULL DEFAULT 'INTRADAY',
    `is_system` BOOLEAN NOT NULL DEFAULT false,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `strategies_slug_key`(`slug`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `strategy_versions` (
    `id` VARCHAR(191) NOT NULL,
    `strategy_id` VARCHAR(191) NOT NULL,
    `version` VARCHAR(191) NOT NULL,
    `weights_config` JSON NOT NULL,
    `indicator_config` JSON NOT NULL,
    `filter_config` JSON NOT NULL,
    `min_score` INTEGER NOT NULL DEFAULT 70,
    `min_score_gap` INTEGER NOT NULL DEFAULT 20,
    `min_risk_reward` DECIMAL(8, 2) NOT NULL DEFAULT 1.5,
    `is_validated` BOOLEAN NOT NULL DEFAULT false,
    `is_published` BOOLEAN NOT NULL DEFAULT false,
    `changelog` TEXT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `strategy_versions_strategy_id_version_key`(`strategy_id`, `version`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `strategy_settings` (
    `id` VARCHAR(191) NOT NULL,
    `strategy_version_id` VARCHAR(191) NOT NULL,
    `trading_mode` ENUM('SCALPING', 'INTRADAY', 'SWING', 'POSITIONAL') NOT NULL,
    `chart_timeframe` ENUM('M1', 'M3', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1') NOT NULL,
    `higher_timeframe` ENUM('M1', 'M3', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1') NOT NULL,
    `allow_short` BOOLEAN NOT NULL DEFAULT true,
    `require_htf_align` BOOLEAN NOT NULL DEFAULT true,
    `parameters` JSON NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `strategy_settings_strategy_version_id_trading_mode_key`(`strategy_version_id`, `trading_mode`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `signals` (
    `id` VARCHAR(191) NOT NULL,
    `instrument_id` VARCHAR(191) NOT NULL,
    `strategy_version_id` VARCHAR(191) NOT NULL,
    `timeframe` ENUM('M1', 'M3', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1') NOT NULL,
    `higher_timeframe` ENUM('M1', 'M3', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1') NOT NULL,
    `candle_timestamp` DATETIME(3) NOT NULL,
    `detected_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `expires_at` DATETIME(3) NULL,
    `signal_type` ENUM('LONG_ENTRY', 'SHORT_ENTRY', 'LONG_EXIT', 'SHORT_EXIT', 'HOLD', 'WAIT') NOT NULL,
    `display_label` ENUM('BUY', 'SELL', 'EXIT', 'HOLD', 'WAIT') NOT NULL,
    `bullish_score` INTEGER NOT NULL,
    `bearish_score` INTEGER NOT NULL,
    `selected_score` INTEGER NOT NULL,
    `score_classification` ENUM('WEAK', 'NEUTRAL', 'MODERATE', 'STRONG', 'VERY_STRONG') NOT NULL,
    `market_condition` ENUM('BULLISH_TREND', 'BEARISH_TREND', 'SIDEWAYS_MARKET', 'HIGH_VOLATILITY', 'LOW_VOLATILITY', 'BREAKOUT', 'CONSOLIDATION', 'INSUFFICIENT_LIQUIDITY', 'INSUFFICIENT_DATA', 'MARKET_CLOSED') NOT NULL,
    `entry_price` DECIMAL(18, 6) NOT NULL,
    `stop_loss` DECIMAL(18, 6) NULL,
    `target1` DECIMAL(18, 6) NULL,
    `target2` DECIMAL(18, 6) NULL,
    `target3` DECIMAL(18, 6) NULL,
    `risk_reward_ratio` DECIMAL(8, 2) NULL,
    `data_source` VARCHAR(191) NOT NULL DEFAULT 'DEMO',
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `explanation` TEXT NOT NULL,
    `metadata` JSON NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `signals_detected_at_idx`(`detected_at` DESC),
    INDEX `signals_instrument_id_timeframe_detected_at_idx`(`instrument_id`, `timeframe`, `detected_at` DESC),
    UNIQUE INDEX `signals_instrument_id_strategy_version_id_timeframe_candle_t_key`(`instrument_id`, `strategy_version_id`, `timeframe`, `candle_timestamp`, `signal_type`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `signal_confirmations` (
    `id` VARCHAR(191) NOT NULL,
    `signal_id` VARCHAR(191) NOT NULL,
    `component` VARCHAR(191) NOT NULL,
    `weight` INTEGER NOT NULL,
    `bullish_pts` INTEGER NOT NULL,
    `bearish_pts` INTEGER NOT NULL,
    `passed` BOOLEAN NOT NULL,
    `reason` TEXT NOT NULL,
    `values` JSON NULL,

    INDEX `signal_confirmations_signal_id_idx`(`signal_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `signal_events` (
    `id` VARCHAR(191) NOT NULL,
    `signal_id` VARCHAR(191) NOT NULL,
    `event_type` VARCHAR(191) NOT NULL,
    `price` DECIMAL(18, 6) NULL,
    `message` TEXT NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `signal_events_signal_id_created_at_idx`(`signal_id`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `risk_settings` (
    `id` VARCHAR(191) NOT NULL,
    `user_id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL DEFAULT 'Default Conservative',
    `max_risk_per_trade_pct` DECIMAL(6, 2) NOT NULL DEFAULT 1.0,
    `max_daily_loss_pct` DECIMAL(6, 2) NOT NULL DEFAULT 3.0,
    `max_portfolio_exposure_pct` DECIMAL(6, 2) NOT NULL DEFAULT 25.0,
    `max_concurrent_positions` INTEGER NOT NULL DEFAULT 5,
    `max_trades_per_session` INTEGER NOT NULL DEFAULT 8,
    `consecutive_loss_cooldown` INTEGER NOT NULL DEFAULT 3,
    `min_risk_reward` DECIMAL(6, 2) NOT NULL DEFAULT 1.5,
    `stop_loss_method` VARCHAR(191) NOT NULL DEFAULT 'ATR',
    `atr_multiplier` DECIMAL(6, 2) NOT NULL DEFAULT 1.5,
    `trailing_stop_enabled` BOOLEAN NOT NULL DEFAULT true,
    `break_even_at_1r` BOOLEAN NOT NULL DEFAULT true,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `paper_trading_accounts` (
    `id` VARCHAR(191) NOT NULL,
    `user_id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL DEFAULT 'Default Paper Account',
    `currency` VARCHAR(191) NOT NULL DEFAULT 'INR',
    `initial_capital` DECIMAL(18, 2) NOT NULL DEFAULT 1000000,
    `cash_balance` DECIMAL(18, 2) NOT NULL DEFAULT 1000000,
    `realized_pnl` DECIMAL(18, 2) NOT NULL DEFAULT 0,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `paper_orders` (
    `id` VARCHAR(191) NOT NULL,
    `account_id` VARCHAR(191) NOT NULL,
    `instrument_id` VARCHAR(191) NOT NULL,
    `signal_id` VARCHAR(191) NULL,
    `side` ENUM('BUY', 'SELL') NOT NULL,
    `quantity` INTEGER NOT NULL,
    `order_type` VARCHAR(191) NOT NULL DEFAULT 'MARKET',
    `requested_price` DECIMAL(18, 6) NOT NULL,
    `executed_price` DECIMAL(18, 6) NULL,
    `stop_loss` DECIMAL(18, 6) NULL,
    `target_price` DECIMAL(18, 6) NULL,
    `commission` DECIMAL(18, 4) NOT NULL DEFAULT 0,
    `slippage` DECIMAL(18, 4) NOT NULL DEFAULT 0,
    `status` ENUM('PENDING', 'FILLED', 'CANCELLED', 'REJECTED') NOT NULL DEFAULT 'PENDING',
    `notes` TEXT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `filled_at` DATETIME(3) NULL,

    INDEX `paper_orders_account_id_created_at_idx`(`account_id`, `created_at` DESC),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `paper_positions` (
    `id` VARCHAR(191) NOT NULL,
    `account_id` VARCHAR(191) NOT NULL,
    `instrument_id` VARCHAR(191) NOT NULL,
    `side` ENUM('BUY', 'SELL') NOT NULL,
    `quantity` INTEGER NOT NULL,
    `avg_entry_price` DECIMAL(18, 6) NOT NULL,
    `stop_loss` DECIMAL(18, 6) NULL,
    `target1` DECIMAL(18, 6) NULL,
    `target2` DECIMAL(18, 6) NULL,
    `target3` DECIMAL(18, 6) NULL,
    `unrealized_pnl` DECIMAL(18, 2) NOT NULL DEFAULT 0,
    `status` ENUM('OPEN', 'CLOSED') NOT NULL DEFAULT 'OPEN',
    `opened_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `closed_at` DATETIME(3) NULL,

    INDEX `paper_positions_account_id_status_idx`(`account_id`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `paper_trades` (
    `id` VARCHAR(191) NOT NULL,
    `account_id` VARCHAR(191) NOT NULL,
    `instrument_id` VARCHAR(191) NOT NULL,
    `side` ENUM('BUY', 'SELL') NOT NULL,
    `quantity` INTEGER NOT NULL,
    `entry_price` DECIMAL(18, 6) NOT NULL,
    `exit_price` DECIMAL(18, 6) NOT NULL,
    `gross_pnl` DECIMAL(18, 2) NOT NULL,
    `costs` DECIMAL(18, 2) NOT NULL,
    `net_pnl` DECIMAL(18, 2) NOT NULL,
    `exit_reason` VARCHAR(191) NOT NULL,
    `journal_notes` TEXT NULL,
    `opened_at` DATETIME(3) NOT NULL,
    `closed_at` DATETIME(3) NOT NULL,

    INDEX `paper_trades_account_id_closed_at_idx`(`account_id`, `closed_at` DESC),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `backtests` (
    `id` VARCHAR(191) NOT NULL,
    `user_id` VARCHAR(191) NOT NULL,
    `strategy_id` VARCHAR(191) NOT NULL,
    `strategy_version_id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `timeframe` ENUM('M1', 'M3', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1') NOT NULL,
    `higher_timeframe` ENUM('M1', 'M3', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1') NOT NULL,
    `start_date` DATETIME(3) NOT NULL,
    `end_date` DATETIME(3) NOT NULL,
    `initial_capital` DECIMAL(18, 2) NOT NULL,
    `commission_pct` DECIMAL(8, 4) NOT NULL DEFAULT 0.03,
    `slippage_pct` DECIMAL(8, 4) NOT NULL DEFAULT 0.05,
    `data_source` VARCHAR(191) NOT NULL DEFAULT 'VERIFIED_HISTORICAL',
    `status` ENUM('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED') NOT NULL DEFAULT 'QUEUED',
    `config` JSON NULL,
    `error_message` TEXT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `completed_at` DATETIME(3) NULL,

    INDEX `backtests_user_id_created_at_idx`(`user_id`, `created_at` DESC),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `backtest_trades` (
    `id` VARCHAR(191) NOT NULL,
    `backtest_id` VARCHAR(191) NOT NULL,
    `instrument_id` VARCHAR(191) NOT NULL,
    `side` ENUM('BUY', 'SELL') NOT NULL,
    `quantity` INTEGER NOT NULL,
    `entry_time` DATETIME(3) NOT NULL,
    `exit_time` DATETIME(3) NOT NULL,
    `entry_price` DECIMAL(18, 6) NOT NULL,
    `exit_price` DECIMAL(18, 6) NOT NULL,
    `stop_loss` DECIMAL(18, 6) NULL,
    `target_price` DECIMAL(18, 6) NULL,
    `gross_pnl` DECIMAL(18, 2) NOT NULL,
    `costs` DECIMAL(18, 2) NOT NULL,
    `net_pnl` DECIMAL(18, 2) NOT NULL,
    `r_multiple` DECIMAL(8, 3) NULL,
    `exit_reason` VARCHAR(191) NOT NULL,

    INDEX `backtest_trades_backtest_id_entry_time_idx`(`backtest_id`, `entry_time`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `backtest_metrics` (
    `id` VARCHAR(191) NOT NULL,
    `backtest_id` VARCHAR(191) NOT NULL,
    `total_trades` INTEGER NOT NULL,
    `winning_trades` INTEGER NOT NULL,
    `losing_trades` INTEGER NOT NULL,
    `win_rate_pct` DECIMAL(6, 2) NOT NULL,
    `gross_profit` DECIMAL(18, 2) NOT NULL,
    `gross_loss` DECIMAL(18, 2) NOT NULL,
    `net_profit` DECIMAL(18, 2) NOT NULL,
    `profit_factor` DECIMAL(10, 4) NOT NULL,
    `max_drawdown_pct` DECIMAL(8, 4) NOT NULL,
    `sharpe_ratio` DECIMAL(10, 4) NOT NULL,
    `sortino_ratio` DECIMAL(10, 4) NOT NULL,
    `expectancy` DECIMAL(18, 4) NOT NULL,
    `avg_risk_reward` DECIMAL(8, 3) NOT NULL,
    `max_consecutive_wins` INTEGER NOT NULL,
    `max_consecutive_loss` INTEGER NOT NULL,
    `total_costs` DECIMAL(18, 2) NOT NULL,
    `exposure_pct` DECIMAL(8, 2) NOT NULL,
    `benchmark_return_pct` DECIMAL(8, 2) NULL,
    `equity_curve` JSON NOT NULL,
    `monthly_returns` JSON NOT NULL,

    UNIQUE INDEX `backtest_metrics_backtest_id_key`(`backtest_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `option_chain_snapshots` (
    `id` VARCHAR(191) NOT NULL,
    `instrument_id` VARCHAR(191) NOT NULL,
    `underlying` VARCHAR(191) NOT NULL,
    `expiry_date` DATETIME(3) NOT NULL,
    `spot_price` DECIMAL(18, 6) NOT NULL,
    `pcr` DECIMAL(10, 4) NULL,
    `total_call_oi` DECIMAL(20, 2) NULL,
    `total_put_oi` DECIMAL(20, 2) NULL,
    `chain_data` JSON NOT NULL,
    `data_source` VARCHAR(191) NOT NULL DEFAULT 'DEMO',
    `captured_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `option_chain_snapshots_underlying_expiry_date_captured_at_idx`(`underlying`, `expiry_date`, `captured_at` DESC),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `notifications` (
    `id` VARCHAR(191) NOT NULL,
    `user_id` VARCHAR(191) NOT NULL,
    `signal_id` VARCHAR(191) NULL,
    `channel` ENUM('IN_APP', 'EMAIL', 'TELEGRAM', 'FCM', 'WEBHOOK') NOT NULL,
    `status` ENUM('PENDING', 'SENT', 'FAILED', 'SKIPPED_DUPLICATE') NOT NULL DEFAULT 'PENDING',
    `dedupe_key` VARCHAR(191) NOT NULL,
    `title` VARCHAR(191) NOT NULL,
    `body` TEXT NOT NULL,
    `payload` JSON NULL,
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `last_error` TEXT NULL,
    `sent_at` DATETIME(3) NULL,
    `read_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `notifications_dedupe_key_key`(`dedupe_key`),
    INDEX `notifications_user_id_created_at_idx`(`user_id`, `created_at` DESC),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `notification_settings` (
    `id` VARCHAR(191) NOT NULL,
    `user_id` VARCHAR(191) NOT NULL,
    `email_enabled` BOOLEAN NOT NULL DEFAULT false,
    `email_address` VARCHAR(191) NULL,
    `telegram_enabled` BOOLEAN NOT NULL DEFAULT false,
    `telegram_chat_id` VARCHAR(191) NULL,
    `fcm_enabled` BOOLEAN NOT NULL DEFAULT false,
    `fcm_token` TEXT NULL,
    `in_app_enabled` BOOLEAN NOT NULL DEFAULT true,
    `min_score` INTEGER NOT NULL DEFAULT 70,
    `cooldown_minutes` INTEGER NOT NULL DEFAULT 15,
    `enabled_events` JSON NULL,
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `notification_settings_user_id_key`(`user_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `webhook_events` (
    `id` VARCHAR(191) NOT NULL,
    `source` VARCHAR(191) NOT NULL,
    `idempotency_key` VARCHAR(191) NOT NULL,
    `event_timestamp` DATETIME(3) NOT NULL,
    `signature_valid` BOOLEAN NOT NULL,
    `payload` JSON NOT NULL,
    `processed` BOOLEAN NOT NULL DEFAULT false,
    `error` TEXT NULL,
    `received_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `webhook_events_idempotency_key_key`(`idempotency_key`),
    INDEX `webhook_events_received_at_idx`(`received_at` DESC),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `audit_logs` (
    `id` VARCHAR(191) NOT NULL,
    `user_id` VARCHAR(191) NULL,
    `action` VARCHAR(191) NOT NULL,
    `resource` VARCHAR(191) NOT NULL,
    `resource_id` VARCHAR(191) NULL,
    `ip_address` VARCHAR(191) NULL,
    `user_agent` VARCHAR(191) NULL,
    `details` JSON NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `audit_logs_created_at_idx`(`created_at` DESC),
    INDEX `audit_logs_user_id_action_idx`(`user_id`, `action`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `system_logs` (
    `id` VARCHAR(191) NOT NULL,
    `level` VARCHAR(191) NOT NULL,
    `service` VARCHAR(191) NOT NULL,
    `message` TEXT NOT NULL,
    `context` JSON NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `system_logs_level_created_at_idx`(`level`, `created_at` DESC),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `user_settings` ADD CONSTRAINT `user_settings_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `broker_accounts` ADD CONSTRAINT `broker_accounts_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `broker_sessions` ADD CONSTRAINT `broker_sessions_broker_account_id_fkey` FOREIGN KEY (`broker_account_id`) REFERENCES `broker_accounts`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `instruments` ADD CONSTRAINT `instruments_exchange_id_fkey` FOREIGN KEY (`exchange_id`) REFERENCES `exchanges`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `market_sessions` ADD CONSTRAINT `market_sessions_exchange_id_fkey` FOREIGN KEY (`exchange_id`) REFERENCES `exchanges`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `market_holidays` ADD CONSTRAINT `market_holidays_exchange_id_fkey` FOREIGN KEY (`exchange_id`) REFERENCES `exchanges`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `watchlists` ADD CONSTRAINT `watchlists_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `watchlist_items` ADD CONSTRAINT `watchlist_items_watchlist_id_fkey` FOREIGN KEY (`watchlist_id`) REFERENCES `watchlists`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `watchlist_items` ADD CONSTRAINT `watchlist_items_instrument_id_fkey` FOREIGN KEY (`instrument_id`) REFERENCES `instruments`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `candles` ADD CONSTRAINT `candles_instrument_id_fkey` FOREIGN KEY (`instrument_id`) REFERENCES `instruments`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `indicator_snapshots` ADD CONSTRAINT `indicator_snapshots_instrument_id_fkey` FOREIGN KEY (`instrument_id`) REFERENCES `instruments`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `strategies` ADD CONSTRAINT `strategies_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `strategy_versions` ADD CONSTRAINT `strategy_versions_strategy_id_fkey` FOREIGN KEY (`strategy_id`) REFERENCES `strategies`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `strategy_settings` ADD CONSTRAINT `strategy_settings_strategy_version_id_fkey` FOREIGN KEY (`strategy_version_id`) REFERENCES `strategy_versions`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `signals` ADD CONSTRAINT `signals_instrument_id_fkey` FOREIGN KEY (`instrument_id`) REFERENCES `instruments`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `signals` ADD CONSTRAINT `signals_strategy_version_id_fkey` FOREIGN KEY (`strategy_version_id`) REFERENCES `strategy_versions`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `signal_confirmations` ADD CONSTRAINT `signal_confirmations_signal_id_fkey` FOREIGN KEY (`signal_id`) REFERENCES `signals`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `signal_events` ADD CONSTRAINT `signal_events_signal_id_fkey` FOREIGN KEY (`signal_id`) REFERENCES `signals`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `risk_settings` ADD CONSTRAINT `risk_settings_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `paper_trading_accounts` ADD CONSTRAINT `paper_trading_accounts_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `paper_orders` ADD CONSTRAINT `paper_orders_account_id_fkey` FOREIGN KEY (`account_id`) REFERENCES `paper_trading_accounts`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `paper_orders` ADD CONSTRAINT `paper_orders_instrument_id_fkey` FOREIGN KEY (`instrument_id`) REFERENCES `instruments`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `paper_orders` ADD CONSTRAINT `paper_orders_signal_id_fkey` FOREIGN KEY (`signal_id`) REFERENCES `signals`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `paper_positions` ADD CONSTRAINT `paper_positions_account_id_fkey` FOREIGN KEY (`account_id`) REFERENCES `paper_trading_accounts`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `paper_positions` ADD CONSTRAINT `paper_positions_instrument_id_fkey` FOREIGN KEY (`instrument_id`) REFERENCES `instruments`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `paper_trades` ADD CONSTRAINT `paper_trades_account_id_fkey` FOREIGN KEY (`account_id`) REFERENCES `paper_trading_accounts`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `paper_trades` ADD CONSTRAINT `paper_trades_instrument_id_fkey` FOREIGN KEY (`instrument_id`) REFERENCES `instruments`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `backtests` ADD CONSTRAINT `backtests_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `backtests` ADD CONSTRAINT `backtests_strategy_id_fkey` FOREIGN KEY (`strategy_id`) REFERENCES `strategies`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `backtests` ADD CONSTRAINT `backtests_strategy_version_id_fkey` FOREIGN KEY (`strategy_version_id`) REFERENCES `strategy_versions`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `backtest_trades` ADD CONSTRAINT `backtest_trades_backtest_id_fkey` FOREIGN KEY (`backtest_id`) REFERENCES `backtests`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `backtest_trades` ADD CONSTRAINT `backtest_trades_instrument_id_fkey` FOREIGN KEY (`instrument_id`) REFERENCES `instruments`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `backtest_metrics` ADD CONSTRAINT `backtest_metrics_backtest_id_fkey` FOREIGN KEY (`backtest_id`) REFERENCES `backtests`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `option_chain_snapshots` ADD CONSTRAINT `option_chain_snapshots_instrument_id_fkey` FOREIGN KEY (`instrument_id`) REFERENCES `instruments`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `notifications` ADD CONSTRAINT `notifications_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `notifications` ADD CONSTRAINT `notifications_signal_id_fkey` FOREIGN KEY (`signal_id`) REFERENCES `signals`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `notification_settings` ADD CONSTRAINT `notification_settings_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `audit_logs` ADD CONSTRAINT `audit_logs_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

