import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { createApp } from '../src/server/app.ts';
import { playbackScopes, type Token } from '../src/server/spotify.ts';
import { FakeSpotify, testStore } from './fake.ts';

const origin = 'http://127.0.0.1:8788';
const service = new FakeSpotify();
service.insert('followed', 'Followed playlist').access = 'followed';
service.insert('collaborative', 'Someone else’s playlist').access = 'collaborative';
const store = testStore();
const app = createApp({ store, clientId: 'fixture', origin, service, assets: 'dist' });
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
    const library = page.getByRole('heading', { name: 'Your playlists', exact: true });
    await expect(library).toBeVisible();
    await expect(page.getByText('Followed playlist')).toHaveCount(0);
    await expect(page.getByText('Someone else’s playlist')).toHaveCount(0);
    const card = page.getByRole('button', { name: /^Listening queue \d+ tracks$/ });
    await card.locator('.art').click();
    await expect(page.getByRole('table')).toBeVisible();
    await page.route('https://open.spotify.com/embed/**', route => route.fulfill({ body: 'Spotify embed fixture' }));
    await page.getByRole('button', { name: 'Play Track 1', exact: true }).click();
    await expect(page.locator('iframe[title="Spotify player for Track 1"]')).toHaveAttribute('src', 'https://open.spotify.com/embed/track/T1');
    await expect(page.getByRole('link', { name: 'Open Spotify desktop' })).toHaveAttribute('href', 'spotify:track:T1');
    await page.getByRole('button', { name: 'Close player' }).click();

    const previousToken = store.get<Token>('token')!;
    store.put('token', { ...previousToken, scope: [previousToken.scope, ...playbackScopes].join(' ') });
    await page.route('https://sdk.scdn.co/spotify-player.js', route => route.fulfill({
      contentType: 'application/javascript',
      body: `
        window.Spotify = { Player: class {
          listeners = {};
          addListener(event, callback) { this.listeners[event] = callback; }
          constructor(options) { this.options = options; }
          async connect() {
            this.options.getOAuthToken(token => {
              if (token === 'fixture') this.listeners.ready({ device_id: 'fixture-device' });
            });
            window.testSpotifyStart = uri => {
              this.uri = uri;
              this.notify(false);
            };
            return true;
          }
          notify(paused) { this.listeners.player_state_changed({ paused, track_window: { current_track: { uri: this.uri } } }); }
          disconnect() {}
          async activateElement() { document.documentElement.dataset.activated = 'true'; }
          async setVolume(volume) { document.documentElement.dataset.volume = String(volume); }
          async pause() { this.notify(true); }
          async resume() { this.notify(false); }
        } };
        window.onSpotifyWebPlaybackSDKReady();
      `,
    }));
    await page.route('**/api/playback/start', async route => {
      const payload = route.request().postDataJSON() as { uri: string; device: string };
      assert.deepEqual(payload, { uri: 'spotify:track:T1', device: 'fixture-device' });
      assert.equal(await page.locator('html').getAttribute('data-activated'), 'true');
      await route.fulfill({ json: { ok: true } });
      await page.evaluate(uri => (window as unknown as { testSpotifyStart: (uri: string) => void }).testSpotifyStart(uri), payload.uri);
    });
    await page.reload();
    await page.getByRole('button', { name: 'Play Track 1', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Pause playback' })).toBeEnabled();
    const volume = page.getByRole('slider', { name: 'Volume' });
    await volume.press('ArrowRight');
    await expect(page.locator('html')).toHaveAttribute('data-volume', '0.66');
    await page.getByRole('button', { name: 'Mute', exact: true }).click();
    await expect(volume).toHaveValue('0');
    await page.getByRole('button', { name: 'Unmute', exact: true }).click();
    await expect(volume).toHaveValue('66');
    await page.getByRole('button', { name: 'Pause playback' }).click();
    await expect(page.getByRole('button', { name: 'Resume playback' })).toBeEnabled();
    await page.getByRole('button', { name: 'Close player' }).click();
    await page.getByRole('button', { name: 'Track-by-track review' }).click();
    await page.locator('body').click({ position: { x: 1, y: 1 } });
    await expect(page.getByRole('heading', { name: 'Track 1', exact: true })).toBeVisible();
    await page.keyboard.press('k');
    await expect(page.getByRole('heading', { name: 'Track 2', exact: true })).toBeVisible();
    await page.keyboard.press('r');
    await expect(page.getByText('2 of 405 reviewed')).toBeVisible();
    await page.reload();
    await page.getByRole('button', { name: 'Track-by-track review' }).click();
    await page.locator('body').click({ position: { x: 1, y: 1 } });
    await expect(page.getByRole('heading', { name: 'Track 3', exact: true })).toBeVisible();
    await page.keyboard.press('u');
    await expect(page.getByText('1 of 405 reviewed')).toBeVisible();
    await page.getByRole('button', { name: 'Playlist view' }).click();
    await page.getByRole('checkbox', { name: 'Select Track 2 at 2', exact: true }).check();
    await page.getByRole('button', { name: 'Remove selected' }).click();
    await expect(page.getByRole('dialog').getByText('1 track to remove')).toBeVisible();
    assert.equal(service.record('source').tracks.length, 405);
    await page.getByRole('button', { name: 'Confirm removals' }).click();
    await expect(page.getByRole('link', { name: 'Open backup' })).toBeVisible();
    await expect(page.getByRole('dialog').getByText('Listening queue · Complete')).toBeVisible();
    await page.getByRole('button', { name: 'Close dialog' }).click();
    await expect(page.getByRole('heading', { name: 'Listening queue', exact: true })).toBeVisible();
    await page.getByRole('checkbox', { name: 'Select Track 4 at 3', exact: true }).check();
    await page.getByRole('button', { name: 'Move to playlist' }).click();
    await page.getByLabel('Destination playlist').selectOption('dest');
    await page.getByRole('button', { name: 'Preview move' }).click();
    await page.getByRole('button', { name: 'Confirm move' }).click();
    await expect(page.getByRole('dialog').getByText('Listening queue → Weekend mix · Complete')).toBeVisible();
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
    await expect(page.getByRole('link', { name: 'Backup playlist' }).first()).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open import' })).toBeVisible();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    await page.getByRole('link', { name: 'Open import' }).click();
    await expect(page.getByText('2 selected · 1 matched · 0 pending')).toBeVisible();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    await page.getByRole('link', { name: 'Review', exact: true }).click();
    await page.getByRole('button', { name: /^Listening queue \d+ tracks$/ }).click();
    await expect(page.getByRole('table')).toBeVisible();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    assert.deepEqual(errors, []);
    console.log('Verified playlist playback controls, bulk remove and move, copy, unlike, transfer, and mobile layout.');
  } finally {
    await browser.close();
  }
} finally {
  await app.close();
}
