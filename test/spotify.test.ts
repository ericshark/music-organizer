import { createApp } from '../src/server/app.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Spotify, playbackScopes, type Token } from '../src/server/spotify.ts';
import { testStore } from './fake.ts';

test('Spotify adapter reads Development Mode playlist pages and writes URI batches to /items', async t => {
  const store = testStore();
  t.after(() => store.db.close());
  const spotify = new Spotify(store, 'fixture', 'http://127.0.0.1:8787/auth/spotify/callback');
  const playlist = { id: 'id', name: 'Test playlist', owner: { id: 'fixture' }, snapshot_id: 'snapshot1', items: { total: 2 } };
  const track = { uri: 'spotify:track:ABC', name: 'First', artists: [{ name: 'Artist' }], linked_from: { uri: 'spotify:track:ORIGINAL' } };
  t.mock.method(globalThis, 'fetch', async (url: URL, init?: RequestInit) => {
    assert.equal(url.origin, 'https://api.spotify.com');
    assert.equal((init?.headers as Record<string, string>).Authorization, 'Bearer fixture');
    if (url.pathname === '/v1/playlists/id') return Response.json(playlist);
    assert.equal(url.pathname, '/v1/playlists/id/items');
    if (init?.method === 'DELETE') {
      assert.deepEqual(JSON.parse(String(init.body)), { items: [{ uri: 'spotify:track:ORIGINAL' }], snapshot_id: 'snapshot1' });
      return Response.json({ snapshot_id: 'snapshot2' });
    }
    const next = 'https://api.spotify.com/v1/playlists/id/items?offset=1';
    if (url.searchParams.has('offset')) {
      assert.equal(url.searchParams.get('offset'), '1');
      return Response.json({ items: [{ item: null }], next: null, total: 2 });
    }
    return Response.json({ items: [{ item: track, added_at: '2024-05-01T10:00:00Z' }], next, total: 2 });
  });

  const state = await spotify.state('id');
  assert.equal(state.playlist.access, 'owned');
  assert.deepEqual(state.tracks.map(item => [item.title, item.available]), [['First', true], ['Unavailable item', false]]);
  assert.equal(state.tracks[0].original, 'spotify:track:ORIGINAL');
  assert.equal(state.tracks[0].added, '2024-05-01T10:00:00Z');
  assert.equal(state.tracks[1].added, undefined);
  assert.equal(await spotify.remove('id', ['spotify:track:ORIGINAL'], state.snapshot), 'snapshot2');
});

test('opt-in browser playback exposes only the access token and starts the chosen track on the requested device', async t => {
  const origin = 'http://127.0.0.1:8787';
  const store = testStore();
  const app = createApp({ store, clientId: 'fixture', origin });
  t.after(() => app.close());
  const headers = { host: '127.0.0.1:8787', origin };
  const request = { method: 'POST' as const, url: '/api/playback/token', headers };
  assert.equal((await app.inject(request)).statusCode, 403);
  const scopes = await app.inject({ url: '/auth/spotify?playback=1', headers });
  const authorize = new URL(scopes.headers.location!);
  assert.ok(playbackScopes.every(scope => authorize.searchParams.get('scope')?.split(' ').includes(scope)));

  const token = store.get<Token>('token')!;
  store.put('token', { ...token, scope: playbackScopes.join(' '), refresh_token: 'never-send-to-browser' });
  assert.equal((await app.inject({ ...request, headers: { ...headers, origin: 'https://elsewhere.invalid' } })).statusCode, 403);
  assert.deepEqual((await app.inject(request)).json(), { token: 'fixture' });
  t.mock.method(globalThis, 'fetch', async (url: URL, options: RequestInit) => {
    assert.equal(url.href, 'https://api.spotify.com/v1/me/player/play?device_id=browser-device');
    assert.equal(options.method, 'PUT');
    assert.deepEqual(JSON.parse(String(options.body)), { uris: ['spotify:track:ABC'] });
    return new Response(null, { status: 204 });
  });
  const result = await app.inject({
    method: 'POST', url: '/api/playback/start', headers, payload: { device: 'browser-device', uri: 'spotify:track:ABC' },
  });
  assert.equal(result.statusCode, 200, result.body);
});

test('playback activates the browser device and retries when Spotify reports no active device', async t => {
  const store = testStore();
  t.after(() => store.db.close());
  const token = store.get<Token>('token')!;
  store.put('token', { ...token, scope: playbackScopes.join(' ') });
  const player = new Spotify(store, 'fixture', 'http://127.0.0.1:8787/auth/spotify/callback');
  const requests: { path: string; body: unknown }[] = [];
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    requests.push({ path: url.pathname + url.search, body: JSON.parse(String(init.body)) });
    if (requests.length === 1) return Response.json({
      error: { status: 404, message: 'Player command failed: No active device found', reason: 'NO_ACTIVE_DEVICE' },
    }, { status: 404 });
    return new Response(null, { status: 204 });
  });
  await player.startPlayback('browser-device', 'spotify:track:ABC');
  assert.deepEqual(requests, [
    { path: '/v1/me/player/play?device_id=browser-device', body: { uris: ['spotify:track:ABC'] } },
    { path: '/v1/me/player', body: { device_ids: ['browser-device'], play: false } },
    { path: '/v1/me/player/play?device_id=browser-device', body: { uris: ['spotify:track:ABC'] } },
  ]);
});

test('an unavailable track does not transfer Spotify playback devices', async t => {
  const store = testStore();
  t.after(() => store.db.close());
  const token = store.get<Token>('token')!;
  store.put('token', { ...token, scope: playbackScopes.join(' ') });
  const player = new Spotify(store, 'fixture', 'http://127.0.0.1:8787/auth/spotify/callback');
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => Response.json({
    error: { status: 404, message: 'Track not found' },
  }, { status: 404 }));
  await assert.rejects(player.startPlayback('browser-device', 'spotify:track:ABC'), /could not find this track/);
  assert.equal(fetchMock.mock.callCount(), 1);
});
