import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';

const mainEntry = path.resolve(process.cwd(), 'out', 'main', 'index.js');

async function launchIsolatedPos(): Promise<{
  app: ElectronApplication;
  page: Page;
  userDataDir: string;
}> {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-pos-e2e-'));
  const app = await electron.launch({
    args: [mainEntry, `--user-data-dir=${userDataDir}`],
    env: {
      ...process.env,
      ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
    },
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  return { app, page, userDataDir };
}

async function loginWithPin(page: Page, pin: string): Promise<void> {
  const pinInput = page.locator('#staff-pin-input');
  await expect(pinInput).toBeVisible({ timeout: 15_000 });
  await pinInput.fill(pin);
  await pinInput.press('Enter');
}

test('POS smoke: launch, login, cart/table, settings gst_enabled + 58mm, and checkout', async () => {
  const { app, page, userDataDir } = await launchIsolatedPos();
  const cspErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error' && /content security policy/i.test(msg.text())) {
      cspErrors.push(msg.text());
    }
  });

  try {
    // 1. Login as Owner (1234)
    await loginWithPin(page, '1234');
    await expect(page.getByRole('button', { name: /Open navigation menu/i })).toBeVisible({
      timeout: 15_000,
    });

    // 2. Select Dine-In table T1 and add Tea to cart
    await page.getByTestId('active-channel').click();
    const tableDialog = page.getByRole('dialog', { name: /Dine-In Tables T1 to T12/i });
    await expect(tableDialog).toBeVisible();
    await tableDialog.getByRole('button', { name: /^T1\b/i }).click();
    await expect(tableDialog).toBeHidden();

    // Add Tea via menu catalog
    await page.getByRole('button', { name: /\bTea\b/i }).first().click();
    await expect(page.getByRole('button', { name: /Confirm Order/i })).toBeEnabled();

    // 3. Verify GST is ON by default in CheckoutModal
    await page.getByRole('button', { name: /Confirm Order/i }).click();
    const checkoutInitial = page.getByRole('dialog', { name: /Checkout/i });
    await expect(checkoutInitial).toBeVisible();
    await expect(checkoutInitial.getByText('CGST (2.5%)')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(checkoutInitial).toBeHidden();

    // 4. Open Settings -> toggle GST Off & 58mm Printer Width -> Save Settings
    await page.getByRole('button', { name: /Open navigation menu/i }).click();
    await page.getByRole('button', { name: /^Settings$/i }).click();
    await page.locator('#set-gst-disabled').click();
    await page.getByRole('tab', { name: /Printer/i }).click();
    await page.locator('#set-printer-width-58').click();
    await page.getByRole('button', { name: /Save Settings/i }).click();

    // Owner PIN confirmation modal
    const ownerModal = page.getByRole('dialog');
    await expect(ownerModal).toBeVisible();
    const modalPin = ownerModal.locator('input[type="password"]');
    await modalPin.fill('1234');
    await modalPin.press('Enter');
    await expect(ownerModal).toBeHidden();

    // 5. Return to Billing and verify GST is now disabled in Checkout, then settle
    await page.getByRole('button', { name: /Open navigation menu/i }).click();
    await page.getByRole('button', { name: /^Billing$/i }).click();
    await page.getByRole('button', { name: /Confirm Order/i }).click();
    const checkoutNonGst = page.getByRole('dialog', { name: /Checkout/i });
    await expect(checkoutNonGst).toBeVisible();
    await expect(checkoutNonGst.getByText(/GST disabled \(Non-GST Bill\)/i)).toBeVisible();
    await expect(checkoutNonGst.getByText('CGST (2.5%)')).toHaveCount(0);

    await checkoutNonGst.getByRole('button', { name: /Confirm & Print/i }).click();
    await expect(checkoutNonGst).toBeHidden({ timeout: 15_000 });

    // Confirm zero CSP errors in built production renderer
    expect(cspErrors).toEqual([]);
  } finally {
    await app.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});
