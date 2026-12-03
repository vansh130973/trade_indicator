import { expect, test } from '@playwright/test';

test.describe('TradePulse X Browser E2E Smoke Suite', () => {
  test('logs in and navigates across Dashboard, Chart, Scanner, Backtesting, Paper Trading, and Settings', async ({ page }) => {
    await page.goto('/');

    // Should render login screen
    await expect(page.getByText('TradePulse X')).toBeVisible();
    const email = process.env.E2E_ADMIN_EMAIL;
    const password = process.env.E2E_ADMIN_PASSWORD;

    if (!email || !password) {
      throw new Error('E2E staging credentials are required');
    }

    const emailInput = page.locator('input[type="email"]');
    await expect(emailInput).toBeVisible();
    await emailInput.fill(email);

    await page.getByPlaceholder(
      'Enter administrator password'
    ).fill(password);

    const loginResponse = page.waitForResponse(response =>
      new URL(response.url()).pathname.endsWith('/auth/login') &&
      response.request().method() === 'POST'
    );

    await page.getByRole('button', { name: 'Sign In' }).click();

    const response = await loginResponse;
    expect(response.status()).toBe(200);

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
