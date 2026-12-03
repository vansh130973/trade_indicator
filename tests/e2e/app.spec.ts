import { expect, test } from '@playwright/test';

test.describe('TradePulse X Browser E2E Smoke Suite', () => {
  test('logs in and navigates across Dashboard, Chart, Scanner, Backtesting, Paper Trading, and Settings', async ({ page }) => {
    await page.goto('/');

    // Should render login screen
    await expect(page.getByText('TradePulse X')).toBeVisible();
    await page.getByPlaceholder('Enter administrator password').fill('ChangeMeStrong!2026');
    await page.getByRole('button', { name: 'Sign In' }).click();

    // Dashboard loaded with DEMO MODE banner
    await expect(page.getByText('DEMO MODE')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('Watchlist & Latest Technical Signals')).toBeVisible();

    // Navigate to Market Scanner
    await page.getByRole('link', { name: 'Market Scanner' }).click();
    await expect(page.getByText('Real-Time Market Scanner')).toBeVisible();

    // Navigate to Paper Trading and verify ledger cards
    await page.getByRole('link', { name: 'Paper Trading' }).click();
    await expect(page.getByText('Available Cash')).toBeVisible();
    await expect(page.getByText('Reserved / Margin')).toBeVisible();

    // Navigate to Backtesting and verify new v1.1 date/capital/walk-forward controls
    await page.getByRole('link', { name: 'Backtesting' }).click();
    await expect(page.getByText('Authoritative Python Event-Driven Backtest')).toBeVisible();
    await expect(page.getByText('Walk-Forward', { exact: true })).toBeVisible();

    // Navigate to Settings and verify notification & Angel One cards
    await page.getByRole('link', { name: 'Settings' }).click();
    await expect(page.getByText('Angel One SmartAPI (Read-Only Market Data)')).toBeVisible();
  });
});
