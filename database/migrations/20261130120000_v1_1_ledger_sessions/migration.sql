-- AlterTable
ALTER TABLE `notifications` ADD COLUMN `cooldown_until` DATETIME(3) NULL,
    ADD COLUMN `strategy_slug` VARCHAR(191) NULL,
    ADD COLUMN `symbol_key` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `paper_orders` ADD COLUMN `idempotency_key` VARCHAR(191) NULL,
    ADD COLUMN `reserved_amount` DECIMAL(18, 2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE `paper_positions` ADD COLUMN `entry_cost` DECIMAL(18, 4) NOT NULL DEFAULT 0,
    ADD COLUMN `last_mark_price` DECIMAL(18, 6) NULL,
    ADD COLUMN `reserved_capital` DECIMAL(18, 2) NOT NULL DEFAULT 0,
    ADD COLUMN `used_margin` DECIMAL(18, 2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE `paper_trading_accounts` ADD COLUMN `consecutive_losses` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `daily_realized_pnl` DECIMAL(18, 2) NOT NULL DEFAULT 0,
    ADD COLUMN `daily_reset_date` VARCHAR(191) NULL,
    ADD COLUMN `reserved_capital` DECIMAL(18, 2) NOT NULL DEFAULT 0,
    ADD COLUMN `total_costs` DECIMAL(18, 2) NOT NULL DEFAULT 0,
    ADD COLUMN `trades_today` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `used_margin` DECIMAL(18, 2) NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE `user_sessions` (
    `id` VARCHAR(191) NOT NULL,
    `user_id` VARCHAR(191) NOT NULL,
    `jti` VARCHAR(191) NOT NULL,
    `expires_at` DATETIME(3) NOT NULL,
    `revoked_at` DATETIME(3) NULL,
    `ip_address` VARCHAR(191) NULL,
    `user_agent` VARCHAR(191) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `user_sessions_jti_key`(`jti`),
    INDEX `user_sessions_user_id_expires_at_idx`(`user_id`, `expires_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `notifications_user_id_symbol_key_strategy_slug_created_at_idx` ON `notifications`(`user_id`, `symbol_key`, `strategy_slug`, `created_at` DESC);

-- CreateIndex
CREATE UNIQUE INDEX `paper_orders_idempotency_key_key` ON `paper_orders`(`idempotency_key`);

-- CreateIndex
CREATE INDEX `paper_positions_account_id_instrument_id_status_idx` ON `paper_positions`(`account_id`, `instrument_id`, `status`);

-- AddForeignKey
ALTER TABLE `user_sessions` ADD CONSTRAINT `user_sessions_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

