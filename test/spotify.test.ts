import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Spotify } from '../src/server/spotify.ts';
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
    const next = 'https://api.spotify.com/v1/playlists/id/items?offset=50';
    return url.searchParams.has('offset') ? Response.json({ items: [{ item: null }], next: null }) :
      Response.json({ items: [{ item: track }], next });
  });

  const state = await spotify.state('id');
  assert.equal(state.playlist.access, 'owned');
  assert.deepEqual(state.tracks.map(item => [item.title, item.available]), [['First', true], ['Unavailable item', false]]);
  assert.equal(state.tracks[0].original, 'spotify:track:ORIGINAL');
  assert.equal(await spotify.remove('id', ['spotify:track:ORIGINAL'], state.snapshot), 'snapshot2');
});
