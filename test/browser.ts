import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { createApp } from '../src/server/app.ts';
import { playbackScopes, type Token } from '../src/server/spotify.ts';
import { FakeSpotify, testStore } from './fake.ts';

const origin = 'http://127.0.0.1:8788';
const service = new FakeSpotify();
service.insert('followed', 'Followed playlist').access = 'followed';
service.insert('collaborative', 'Someone else’s playlist').access = 'collaborative';
// Songs were added one day apart, except Track 3, which was added most recently.
for (const [index, track] of service.record('source').tracks.entries()) track.added = new Date(Date.UTC(2024, 0, 1 + index)).toISOString();
service.record('source').tracks[2].added = '2026-01-01T00:00:00Z';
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
    await expect(page).toHaveURL(origin + '/review');
    await expect(page.getByRole('heading', { name: 'Library', exact: true })).toBeVisible();
    await expect(page.getByText('Followed playlist')).toHaveCount(0);
    await expect(page.getByText('Someone else’s playlist')).toHaveCount(0);
    const cards = page.locator('.shelf .cover-card strong');
    await expect(cards).toHaveText(['Liked Songs', 'Listening queue', 'Weekend mix']);
    await page.getByRole('button', { name: 'Playlist sort direction: ascending' }).click();
    await expect(cards).toHaveText(['Liked Songs', 'Weekend mix', 'Listening queue']);
    await page.getByRole('button', { name: 'Playlist sort direction: descending' }).click();
    const card = page.getByRole('button', { name: /^Listening queue \d+ songs$/ });
    await card.locator('.art').click();
    const songs = page.locator('.track-list');
    await expect(songs).toBeVisible();
    const titles = page.locator('.track-row .track-text strong');
    await page.getByLabel('Sort songs').selectOption('added');
    await expect(titles.nth(0)).toHaveText('Track 3');
    await expect(titles.nth(1)).toHaveText('Track 405');
    await page.getByRole('button', { name: 'Song sort direction: descending' }).click();
    await expect(titles.nth(0)).toHaveText('Track 1');
    await page.getByRole('button', { name: 'Sort by title' }).click();
    await expect(titles.nth(1)).toHaveText('Track 2');
    await page.getByRole('button', { name: 'Sort by title' }).click();
    await expect(titles.nth(0)).toHaveText('Track 405');
    await page.getByRole('button', { name: 'Sort by playlist order' }).click();
    await expect(titles.nth(0)).toHaveText('Track 1');
    await expect(titles.nth(1)).toHaveText('Track 2');
    await page.locator('.track-row', { hasText: 'Track 5' }).first().locator('.track-text').click();
    await expect(page.getByRole('checkbox', { name: 'Select Track 5 at 5', exact: true })).toBeChecked();
    await expect(page.getByRole('complementary', { name: 'Selected songs' }).getByText('Track 5')).toBeVisible();
    await page.getByRole('button', { name: 'Unselect Track 5' }).click();
    await expect(page.getByRole('checkbox', { name: 'Select Track 5 at 5', exact: true })).not.toBeChecked();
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
              const old = this.uri ? this.current() : undefined;
              // Simulate a stale SDK event from the previous song arriving before the new song loads.
              if (old) this.listeners.player_state_changed({ paused: false, position: 2000, duration: 180000, track_window: { current_track: old, previous_tracks: [] } });
              this.previous = this.uri;
              this.uri = uri;
              this.position = 0;
              // Spotify reports a paused 0:00 state while loading before it starts the song.
              this.notify(true);
              this.notify(false);
            };
            window.testSpotifyGlitch = () => {
              // Simulate stale/buffering events early in a track that must NOT skip to the next song.
              this.position = 2000;
              this.notify(false);
              this.listeners.player_state_changed({ paused: true, position: 0, duration: 180000,
                track_window: { current_track: this.current(), previous_tracks: [this.current()] } });
              this.listeners.player_state_changed({ paused: false, position: 1000, duration: 180000,
                track_window: { current_track: { uri: 'spotify:track:STALE' }, previous_tracks: [this.current()] } });
              this.notify(false);
            };
            window.testSpotifyEnd = () => {
              // Advance near the end of the track before reporting completion.
              this.position = 178000;
              this.notify(false);
              this.position = 0;
              this.listeners.player_state_changed({ paused: true, position: 0, duration: 180000,
                track_window: { current_track: this.current(), previous_tracks: [this.current()] } });
            };
            return true;
          }
          position = 0;
          // Track 2 plays as a regional copy with a different ID, as Spotify's relinking does.
          current() { return this.uri === 'spotify:track:T2' ? { uri: 'spotify:track:REGIONAL', linked_from: { uri: this.uri } } : { uri: this.uri }; }
          notify(paused) { this.listeners.player_state_changed({ paused, position: this.position, duration: 180000, track_window: { current_track: this.current(), previous_tracks: [] } }); }
          async seek(position) { this.position = position; document.documentElement.dataset.seek = String(position); this.notify(false); }
          disconnect() {}
          async activateElement() { document.documentElement.dataset.activated = 'true'; }
          async setVolume(volume) { document.documentElement.dataset.volume = String(volume); }
          async pause() { this.notify(true); }
          async resume() { this.notify(false); }
        } };
        window.onSpotifyWebPlaybackSDKReady();
      `,
    }));
    const started: string[] = [];
    await page.route('**/api/playback/start', async route => {
      const payload = route.request().postDataJSON() as { uri: string; device: string };
      assert.equal(payload.device, 'fixture-device');
      started.push(payload.uri);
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
    await expect(page.getByLabel('Spotify player').getByText('3:00', { exact: true })).toBeVisible();
    const seek = page.getByRole('slider', { name: 'Seek' });
    await seek.focus();
    await seek.press('End');
    await expect(page.locator('html')).toHaveAttribute('data-seek', '180000');
    await page.getByRole('button', { name: 'Replay track' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-seek', '0');
    await expect(page.getByRole('button', { name: 'Previous track' })).toBeDisabled();
    await page.getByRole('button', { name: 'Next track' }).click();
    await expect(page.getByRole('button', { name: 'Pause playback' })).toBeEnabled();
    await page.getByRole('button', { name: 'Next track' }).click();
    await expect(page.getByRole('button', { name: 'Pause playback' })).toBeEnabled();
    await page.getByRole('button', { name: 'Previous track' }).click();
    await expect(page.getByRole('button', { name: 'Pause playback' })).toBeEnabled();
    assert.deepEqual(started, ['spotify:track:T1', 'spotify:track:T2', 'spotify:track:T3', 'spotify:track:T2']);
    await page.getByRole('button', { name: 'Select Track 2', exact: true }).click();
    await expect(page.getByRole('checkbox', { name: 'Select Track 2 at 2', exact: true })).toBeChecked();
    await page.getByRole('button', { name: 'Select Track 2', exact: true }).click();
    await page.evaluate(() => (window as unknown as { testSpotifyGlitch: () => void }).testSpotifyGlitch());
    await expect(page.getByRole('button', { name: 'Pause Track 2', exact: true })).toBeVisible();
    assert.equal(started.length, 4);
    await page.evaluate(() => (window as unknown as { testSpotifyEnd: () => void }).testSpotifyEnd());
    await expect(page.getByRole('button', { name: 'Pause Track 3', exact: true })).toBeVisible();
    assert.equal(started.at(-1), 'spotify:track:T3');
    await page.getByRole('button', { name: 'Pause Track 3', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Resume playback' })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Play Track 3', exact: true })).toBeVisible();
    assert.equal(started.length, 5);
    await page.getByRole('button', { name: 'Resume playback' }).click();
    await page.getByRole('button', { name: 'Pause playback' }).click();
    await expect(page.getByRole('button', { name: 'Resume playback' })).toBeEnabled();
    await page.getByRole('button', { name: 'Close player' }).click();
    await page.getByRole('checkbox', { name: 'Select Track 2 at 2', exact: true }).check();
    await page.getByRole('button', { name: 'Remove selected' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('Remove 1 song from Listening queue?')).toBeVisible();
    await dialog.getByText('Show the song').click();
    await expect(dialog.getByText('Track 2 — Test Artist')).toBeVisible();
    assert.equal(service.record('source').tracks.length, 405);
    await dialog.getByRole('button', { name: 'Confirm' }).click();
    await expect(dialog).toHaveCount(0);
    const progress = page.getByRole('region', { name: 'Spotify operation progress' });
    await expect(progress.getByText('1 song removed')).toBeVisible();
    await expect(page.getByRole('checkbox', { name: /^Select Track 2 at / })).toHaveCount(0);
    assert.equal(service.record('source').tracks.length, 404);
    assert.equal(service.records.size, 4);

    // One-song view: play/select/select-and-next/skip/remove while Selected stays on the right.
    await page.getByRole('button', { name: 'One song' }).click();
    await expect(page.getByRole('heading', { name: 'Track 1', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Select and next' }).click();
    await expect(page.getByRole('complementary', { name: 'Selected songs' }).getByText('Track 1')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Track 3', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Skip' }).click();
    await expect(page.getByRole('heading', { name: 'Track 4', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Remove this song' }).click();
    await expect(dialog.getByText('Remove 1 song from Listening queue?')).toBeVisible();
    await dialog.getByRole('button', { name: 'Confirm' }).click();
    await expect(progress.getByText('1 song removed')).toBeVisible();
    assert.equal(service.record('source').tracks.length, 403);
    await page.getByRole('button', { name: 'List', exact: true }).click();
    await expect(songs).toBeVisible();

    await page.getByRole('checkbox', { name: 'Select Track 5 at 3', exact: true }).check();
    await page.getByRole('button', { name: 'Move to playlist' }).click();
    await page.getByLabel('Destination playlist').selectOption('dest');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(dialog.getByText('Move 1 song from Listening queue to Weekend mix?')).toBeVisible();
    await dialog.getByRole('button', { name: 'Confirm' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(progress.getByText('1 song moved')).toBeVisible();
    assert.equal(service.record('source').tracks.length, 402);

    await page.getByRole('link', { name: 'Library', exact: true }).first().click();
    await page.getByRole('button', { name: /^Liked Songs 50 songs$/ }).click();
    await expect(page.getByRole('heading', { name: 'Liked Songs', exact: true })).toBeVisible();
    await page.getByRole('checkbox', { name: 'Select Track 1 at 1', exact: true }).check();
    await page.getByRole('button', { name: 'Move to playlist' }).click();
    await page.getByLabel('Destination playlist').selectOption('dest');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(dialog.getByText('Move 1 song from Liked Songs to Weekend mix?')).toBeVisible();
    await dialog.getByRole('button', { name: 'Confirm' }).click();
    await expect(progress.getByText('1 song unliked')).toBeVisible();
    await expect(page.getByRole('checkbox', { name: /^Select Track 1 at / })).toHaveCount(0);
    assert.equal(service.saved.size, 49);

    await page.getByRole('checkbox', { name: 'Select Track 3 at 2', exact: true }).check();
    await page.getByRole('button', { name: 'Unlike selected' }).click();
    await expect(dialog.getByText('Unlike 1 song from Liked Songs?')).toBeVisible();
    await dialog.getByRole('button', { name: 'Confirm' }).click();
    await expect(progress.getByText('1 song unliked')).toBeVisible();
    await expect(page.getByRole('checkbox', { name: /^Select Track 3 at / })).toHaveCount(0);
    assert.equal(service.saved.size, 48);
    assert.equal(service.records.size, 4);

    await page.getByRole('link', { name: 'Transfer', exact: true }).click();
    await page.getByLabel('Track list CSV').setInputFiles({
      name: 'source.csv', mimeType: 'text/csv', buffer: Buffer.from('title,artist\nTrack 3,Test Artist\nMystery,Unknown\n'),
    });
    await page.getByRole('button', { name: 'Load track list' }).click();
    await page.getByRole('button', { name: 'Match selected tracks' }).click();
    await expect(page.getByText('2 selected · 1 matched · 0 pending')).toBeVisible();
    await page.getByLabel('Destination playlist').selectOption('dest');
    await page.getByRole('button', { name: 'Preview transfer' }).click();
    await dialog.getByRole('button', { name: 'Confirm' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(progress.getByText('1 song added')).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('link', { name: 'History', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'History', exact: true })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Spotify operations' })).toBeVisible();
    await expect(page.getByRole('link', { name: /Backup/i })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Open import' })).toHaveCount(0);
    await page.getByRole('button', { name: 'View results' }).first().click();
    await expect(dialog.getByText(/Complete/)).toBeVisible();
    await expect(dialog.getByRole('link', { name: /Backup/i })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Close dialog' }).click();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);

    await page.getByRole('link', { name: 'Transfer', exact: true }).click();
    await expect(page.getByRole('link', { name: 'Open import' })).toBeVisible();
    await page.getByRole('link', { name: 'Open import' }).click();
    await expect(page.getByText('2 selected · 1 matched · 0 pending')).toBeVisible();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    await page.getByRole('link', { name: 'Library', exact: true }).click();
    await page.getByRole('button', { name: /^Listening queue \d+ songs$/ }).click();
    await expect(songs).toBeVisible();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    await page.getByRole('button', { name: 'One song' }).click();
    await expect(page.locator('.single')).toBeVisible();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    assert.deepEqual(errors, []);
    console.log('Verified playlist playback controls, one-song view, bulk remove and move, live progress, history, transfer, and mobile layout.');
  } finally {
    await browser.close();
  }
} finally {
  await app.close();
}
