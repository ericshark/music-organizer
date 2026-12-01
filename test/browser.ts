import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { createApp } from '../src/server/app.ts';
import { FakeSpotify, testStore } from './fake.ts';

const origin = 'http://127.0.0.1:8788';
const service = new FakeSpotify();
const app = createApp({ store: testStore(), clientId: 'fixture', origin, service, assets: 'dist' });
await app.listen({ host: '127.0.0.1', port: 8788 });
try {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors: Error[] = [];
    page.on('pageerror', error => errors.push(error));
    await page.goto(origin);
    await expect(page.getByRole('heading', { name: 'Make room for what you play.' })).toBeVisible();
    await page.getByRole('link', { name: 'Review a playlist', exact: true }).click();
    await page.locator('.library-row').filter({ hasText: 'Listening queue' }).getByRole('button', { name: 'Review' }).click();
    await expect(page.getByRole('heading', { name: 'Track 1', exact: true })).toBeVisible();
    await page.keyboard.press('k');
    await expect(page.getByRole('heading', { name: 'Track 2', exact: true })).toBeVisible();
    await page.keyboard.press('r');
    await expect(page.getByText('2 of 405 reviewed')).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Track 3', exact: true })).toBeVisible();
    await page.keyboard.press('u');
    await expect(page.getByText('1 of 405 reviewed')).toBeVisible();
    await page.keyboard.press('r');
    await page.getByRole('button', { name: 'Preview cleanup' }).click();
    await expect(page.getByRole('dialog').getByText('1 track to remove')).toBeVisible();
    assert.equal(service.record('source').tracks.length, 405);
    await page.getByRole('button', { name: 'Confirm removals' }).click();
    await expect(page.getByRole('link', { name: 'Open backup' })).toBeVisible();
    await expect(page.getByRole('dialog').getByText('Listening queue · Complete')).toBeVisible();
    await page.getByRole('button', { name: 'Close dialog' }).click();
    await page.getByRole('link', { name: 'Organize', exact: true }).click();
    await page.getByRole('checkbox', { name: 'Select Track 1', exact: true }).check();
    await page.getByLabel('Destination playlist').selectOption('dest');
    await page.getByRole('button', { name: 'Preview copy' }).click();
    await page.getByRole('button', { name: 'Confirm copy' }).click();
    await page.getByRole('button', { name: 'Preview unlike' }).click();
    assert.equal(service.saved.size, 50);
    await page.getByRole('button', { name: 'Confirm unlike' }).click();
    await expect(page.getByRole('dialog').getByText('Liked Songs · Complete')).toBeVisible();
    await page.getByRole('button', { name: 'Close dialog' }).click();
    await page.getByRole('link', { name: 'Transfer', exact: true }).click();
    await page.getByLabel('Track list CSV').setInputFiles({
      name: 'source.csv', mimeType: 'text/csv', buffer: Buffer.from('title,artist\nTrack 3,Test Artist\nMystery,Unknown\n'),
    });
    await page.getByRole('button', { name: 'Load track list' }).click();
    await page.getByRole('button', { name: 'Match selected tracks' }).click();
    await expect(page.getByText('2 selected · 1 matched · 0 pending')).toBeVisible();
    await page.getByLabel('Destination playlist').selectOption('dest');
    await page.getByRole('button', { name: 'Preview transfer' }).click();
    await page.getByRole('button', { name: 'Confirm transfer' }).click();
    await expect(page.getByRole('dialog').getByText('Weekend mix · Complete')).toBeVisible();
    await page.getByRole('button', { name: 'Close dialog' }).click();

    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('link', { name: 'History', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'History & recovery' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Backup playlist' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open import' })).toBeVisible();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    await page.getByRole('link', { name: 'Open import' }).click();
    await expect(page.getByText('2 selected · 1 matched · 0 pending')).toBeVisible();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    assert.deepEqual(errors, []);
    console.log('Verified desktop review, backup, copy, unlike, transfer, and mobile history and import resume.');
  } finally {
    await browser.close();
  }
} finally {
  await app.close();
}
