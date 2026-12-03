import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ImportDraft, ImportRow, Operation, Review } from '../src/model.ts';
import { createApp } from '../src/server/app.ts';
import { FakeSpotify, fakeTrack, testStore } from './fake.ts';

const origin = 'http://127.0.0.1:8787';
function fixture(service = new FakeSpotify(), file = ':memory:') {
  const app = createApp({ store: testStore(file), clientId: 'fixture', service, origin, settleDelays: [0, 5, 5] });
  const send = (url: string, method: 'GET' | 'POST' | 'PATCH' = 'GET', payload?: object) =>
    app.inject({ url: '/api' + url, method, headers: { origin, host: '127.0.0.1:8787' }, payload });
  async function api<T>(url: string, method: 'GET' | 'POST' | 'PATCH' = 'GET', payload?: object) {
    const response = await send(url, method, payload);
    assert.ok(response.statusCode < 400, response.body);
    return response.json<T>();
  }
  async function result(id: string) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const operation = await api<Operation>('/operations/' + id);
      if (operation.status !== 'running') return operation;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error('Operation did not settle.');
  }
  return { app, service, send, api, result };
}

test('405-track review resumes after restart, undoes edits, and preserves mixed duplicates and order', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'music-organizer-'));
  const service = new FakeSpotify();
  service.record('source').tracks[400] = fakeTrack(1);
  const file = join(dir, 'library.sqlite');
  let fixtureApp = fixture(service, file);
  try {
    const review = await fixtureApp.api<Review>('/reviews', 'POST', { playlist: 'source' });
    await fixtureApp.api('/reviews/' + review.id, 'PATCH', { version: 0, decision: 'remove', indices: [0, 1, 402], cursor: 403 });
    assert.equal((await fixtureApp.send('/reviews/' + review.id, 'PATCH', { version: 0, decision: 'skip', indices: [1] })).statusCode, 409);
    await fixtureApp.app.close();
    fixtureApp = fixture(service, file);
    const saved = await fixtureApp.api<Review>('/reviews/' + review.id);
    assert.equal(saved.cursor, 403);
    assert.equal(saved.source.tracks.length, 405);
    const undone = await fixtureApp.api<Review>('/reviews/' + review.id, 'PATCH', { version: 1, undo: true });
    assert.deepEqual(undone.decisions, {});
    await fixtureApp.api('/reviews/' + review.id, 'PATCH', { version: 2, decision: 'remove', indices: [0, 1, 402] });
    const preview = await fixtureApp.api<Operation>('/reviews/' + review.id + '/preview', 'POST');
    assert.equal(preview.requested.length, 2);
    assert.match(preview.outcomes[0].result, /Another copy is not selected/);
    assert.deepEqual(service.events, []);
    const before = service.record('source').tracks.map(track => track.uri);
    await fixtureApp.api('/operations/' + preview.id + '/confirm', 'POST');
    const result = await fixtureApp.result(preview.id);
    assert.equal(result.status, 'complete', result.error);
    assert.equal(result.done, 2);
    assert.equal(service.records.size, 2);
    assert.deepEqual(service.record('source').tracks.map(track => track.uri), before.filter((_, index) => index !== 1 && index !== 402));
    const refreshed = await fixtureApp.api<Review>('/reviews/' + review.id);
    assert.equal(refreshed.source.tracks.length, 403);
  
  } finally {
    await fixtureApp.app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a stale source leaves the playlist unchanged', async t => {
  const { app, api, service, result } = fixture();
  t.after(() => app.close());
  const review = await api<Review>('/reviews', 'POST', { playlist: 'source' });
  await api('/reviews/' + review.id, 'PATCH', { version: 0, decision: 'remove', indices: [2] });
  const preview = await api<Operation>('/reviews/' + review.id + '/preview', 'POST');
  service.record('source').tracks.push(fakeTrack(450));
  service.record('source').revision++;
  await api('/operations/' + preview.id + '/confirm', 'POST');
  assert.equal((await result(preview.id)).status, 'conflict');
  assert.equal(service.record('source').tracks.length, 406);
  assert.ok(!service.events.includes('remove:source'));
});

test('restricted tracks stay intact and items without a Spotify ID never block or get removed', async t => {
  const { app, api, service, result } = fixture(new FakeSpotify(3));
  t.after(() => app.close());
  service.record('source').tracks.push(
    { ...fakeTrack(400), title: 'Restricted track', available: false },
    { ...fakeTrack(500), title: 'Local file', uri: 'spotify:local:artist:album:title:100', available: false },
  );
  const review = await api<Review>('/reviews', 'POST', { playlist: 'source' });
  const preview = await api<Operation>('/reviews/' + review.id + '/preview', 'POST', { indices: [0, 4] });
  assert.deepEqual(preview.requested, ['Track 1 — Test Artist']);
  assert.ok(preview.outcomes.some(item => item.label.startsWith('Local file') && /left in place/.test(item.result)));
  await api('/operations/' + preview.id + '/confirm', 'POST');
  assert.equal((await result(preview.id)).status, 'complete');
  assert.equal(service.records.size, 2);
  assert.deepEqual(service.record('source').tracks.map(track => track.title), ['Track 2', 'Track 3', 'Restricted track', 'Local file']);
});

test('50 liked songs deduplicate, reconcile a lost write response, and unlike only verified additions', async t => {
  const { app, api, service, result } = fixture();
  t.after(() => app.close());
  const liked = await api<{ read: string }>('/liked');
  const preview = await api<Operation>('/copy/preview', 'POST', { read: liked.read, indices: Array.from({ length: 50 }, (_, index) => index), destination: { id: 'dest' } });
  assert.equal(preview.requested.length, 49);
  service.loseAddResponse = true;
  await api('/operations/' + preview.id + '/confirm', 'POST');
  assert.equal((await result(preview.id)).status, 'paused');
  await api('/operations/' + preview.id + '/retry', 'POST');
  assert.equal((await result(preview.id)).status, 'complete');
  assert.equal(service.record('dest').tracks.length, 50);
  assert.equal(service.events.filter(event => event === 'add:dest').length, 1);
  assert.equal(service.saved.size, 50);

  const unlike = await api<Operation>('/operations/' + preview.id + '/unlike-preview', 'POST');
  assert.equal(unlike.requested.length, 49);
  assert.equal(service.saved.size, 50);
  await api('/operations/' + unlike.id + '/confirm', 'POST');
  assert.equal((await result(unlike.id)).status, 'complete');
  assert.deepEqual([...service.saved], [fakeTrack(2).uri]);
});

test('ambiguous playlist creation cannot create a second playlist on retry', async t => {
  const { app, api, service, result } = fixture();
  t.after(() => app.close());
  const liked = await api<{ read: string }>('/liked');
  const preview = await api<Operation>('/copy/preview', 'POST', { read: liked.read, indices: [0], destination: { name: 'New list' } });
  service.lostCreateResponse = true;
  await api('/operations/' + preview.id + '/confirm', 'POST');
  assert.equal((await result(preview.id)).status, 'paused');
  await api('/operations/' + preview.id + '/retry', 'POST');
  assert.equal((await result(preview.id)).status, 'conflict');
  assert.equal(service.events.filter(event => event.startsWith('create:')).length, 1);
});

test('100 CSV tracks persist selection and matching, allow manual correction, and export unmatched rows', async t => {
  const { app, api, send, service, result } = fixture();
  t.after(() => app.close());
  const csv = ['title,artist,album,duration_ms', ...Array.from({ length: 98 }, (_, index) => `Track ${index + 1},Test Artist,Test Album,180000`),
    'Track 99,Other Artist,,', 'Mystery,Unknown,,', 'Broken,,,20'].join('\n');
  const draft = await api<ImportDraft>('/imports', 'POST', { csv });
  assert.equal(draft.rows.length, 100);
  assert.equal(draft.errors.length, 1);
  await api('/imports/' + draft.id + '/selection', 'PATCH', { indices: draft.selection.slice(1) });
  assert.equal((await api<ImportDraft>('/imports/' + draft.id)).selection.length, 99);
  for (const row of draft.rows.slice(1)) {
    const match = await api<ImportRow>('/imports/' + draft.id + '/match', 'POST', { row: row.id });
    assert.equal(match.status, row.id === 100 ? 'review' : row.id === 101 ? 'missing' : 'matched');
  }
  const corrected = await api<ImportRow>('/imports/' + draft.id + '/review', 'POST', { row: 100, action: 'select', uri: fakeTrack(99).uri });
  assert.equal(corrected.status, 'matched');
  const preview = await api<Operation>('/imports/' + draft.id + '/preview', 'POST', { indices: draft.selection.slice(1), destination: { id: 'dest' } });
  assert.equal(preview.requested.length, 97);
  assert.equal(service.record('dest').tracks.length, 1);
  await api('/operations/' + preview.id + '/confirm', 'POST');
  assert.equal((await result(preview.id)).status, 'complete');
  const exported = await send('/imports/' + draft.id + '/unmatched.csv');
  assert.match(exported.body, /"Mystery","Unknown"/);
  assert.doesNotMatch(exported.body, /Track 99/);
});

test('bulk move reconciles a lost destination response and preserves order and repeated occurrences without backups', async t => {
  const { app, api, service, result } = fixture(new FakeSpotify(5));
  t.after(() => app.close());
  service.record('source').tracks = [fakeTrack(1), fakeTrack(2), fakeTrack(3), fakeTrack(1), fakeTrack(4)];
  const review = await api<Review>('/reviews', 'POST', { playlist: 'source' });
  const preview = await api<Operation>('/reviews/' + review.id + '/preview', 'POST', {
    indices: [4, 3, 2, 1, 0],
    destination: { id: 'dest' },
  });
  assert.equal(preview.kind, 'move');
  assert.equal(preview.requested.length, 4);
  assert.match(preview.outcomes[0].result, /left in source/);
  service.loseAddResponseFor = 'dest';
  await api('/operations/' + preview.id + '/confirm', 'POST');
  assert.equal((await result(preview.id)).status, 'paused');
  assert.equal(service.record('source').tracks.length, 5);
  await api('/operations/' + preview.id + '/retry', 'POST');
  const applied = await result(preview.id);
  assert.equal(applied.status, 'complete', applied.error);
  assert.equal(applied.done, 4);
  assert.deepEqual(service.record('source').tracks.map(track => track.uri), [fakeTrack(2).uri]);
  assert.deepEqual(service.record('dest').tracks.map(track => track.uri), [2, 1, 3, 1, 4].map(number => fakeTrack(number).uri));
  assert.deepEqual(service.events, ['add:dest', 'remove:source']);
});

test('Takeout library titles and video-only playlist rows can be matched and unavailable videos remain selectable for manual review', async t => {
  const { app, api } = fixture();
  t.after(() => app.close());
  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    assert.equal(url.origin + url.pathname, 'https://www.youtube.com/oembed');
    const video = new URL(url.searchParams.get('url')!).searchParams.get('v');
    if (video === 'track000001') return Response.json({ title: 'Track 1', author_name: 'Test Artist - Topic' });
    if (video === 'track000003') return Response.json({ title: 'Track 3', author_name: 'Test Artist' });
    return new Response(null, { status: 404 });
  });
  const library = await api<ImportDraft>('/imports', 'POST', { csv: 'Video ID,Song Title,Album Title,Artist Name\ntrack000002,Track 2,Test Album,Test Artist' });
  const known = await api<ImportRow>('/imports/' + library.id + '/match', 'POST', { row: 2 });
  assert.equal(known.status, 'matched');

  const playlist = await api<ImportDraft>('/imports', 'POST', {
    csv: 'Video ID,Playlist Video Creation Timestamp\ntrack000001,2026-11-30\ntrack000003,2026-11-30\ntrack000004,2026-11-30',
  });
  assert.equal(playlist.rows.length, 3);
  const resolved = await api<ImportRow>('/imports/' + playlist.id + '/match', 'POST', { row: 2 });
  assert.equal(resolved.status, 'matched');
  const ambiguous = await api<ImportRow>('/imports/' + playlist.id + '/match', 'POST', { row: 3 });
  assert.equal(ambiguous.status, 'review');
  assert.equal(ambiguous.selected, undefined);
  const missing = await api<ImportRow>('/imports/' + playlist.id + '/match', 'POST', { row: 4 });
  assert.equal(missing.status, 'missing');
  assert.equal(missing.videoId, 'track000004');
});

test('review rejects an unowned source even when the playlist can be read', async t => {
  const { app, send, service } = fixture();
  t.after(() => app.close());
  service.insert('shared', 'Shared playlist').access = 'collaborative';
  const response = await send('/reviews', 'POST', { playlist: 'shared' });
  assert.equal(response.statusCode, 403);
  assert.match(response.body, /playlist you own/);
});

test('unliking selected Liked Songs removes them without creating a backup playlist', async t => {
  const { app, api, service, result } = fixture();
  t.after(() => app.close());
  const liked = await api<{ read: string }>('/liked');
  const preview = await api<Operation>('/liked/unlike-preview', 'POST', { read: liked.read, indices: [0, 1] });
  assert.deepEqual(preview.requested, ['Track 1 — Test Artist', 'Track 2 — Test Artist']);
  assert.equal(service.saved.size, 50);
  await api('/operations/' + preview.id + '/confirm', 'POST');
  const done = await result(preview.id);
  assert.equal(done.status, 'complete');
  assert.equal(service.saved.size, 48);
  assert.equal(service.records.size, 2);
  assert.deepEqual(service.events, ['unlike']);
});

test('removing and moving tolerate Spotify reads that lag behind writes', async t => {
  const { app, api, service, result } = fixture(new FakeSpotify(250));
  t.after(() => app.close());
  service.readLag = 2;
  const review = await api<Review>('/reviews', 'POST', { playlist: 'source' });
  const removal = await api<Operation>('/reviews/' + review.id + '/preview', 'POST', { indices: [0, 199] });
  await api('/operations/' + removal.id + '/confirm', 'POST');
  assert.equal((await result(removal.id)).status, 'complete');
  assert.equal(service.record('source').tracks.length, 248);

  const move = await api<Operation>('/reviews/' + review.id + '/preview', 'POST', { indices: [5], destination: { id: 'dest' } });
  await api('/operations/' + move.id + '/confirm', 'POST');
  assert.equal((await result(move.id)).status, 'complete');
  assert.equal(service.record('source').tracks.length, 247);
  assert.deepEqual(service.record('dest').tracks.map(track => track.title), ['Track 2', 'Track 7']);
});

test('an operation with a lost response while Spotify catches up can be retried and finishes', async t => {
  const { app, api, service, result } = fixture(new FakeSpotify(120));
  t.after(() => app.close());
  service.readLag = 10;
  service.loseRemoveResponse = true;
  const review = await api<Review>('/reviews', 'POST', { playlist: 'source' });
  const removal = await api<Operation>('/reviews/' + review.id + '/preview', 'POST', { indices: [3] });
  await api('/operations/' + removal.id + '/confirm', 'POST');
  assert.equal((await result(removal.id)).status, 'paused');
  await api('/operations/' + removal.id + '/retry', 'POST');
  const stopped = await result(removal.id);
  assert.equal(stopped.status, 'conflict');
  assert.match(stopped.error!, /has not confirmed/);
  assert.equal(service.record('source').tracks.length, 119);
  service.catchUp();
  await api('/operations/' + removal.id + '/retry', 'POST');
  assert.equal((await result(removal.id)).status, 'complete');
  assert.equal(service.record('source').tracks.length, 119);
  assert.deepEqual(service.events, ['remove:source']);
  assert.equal(service.records.size, 2);
});

test('multi-batch moves skip full playlist re-reads and cache the destination across moves', async t => {
  const { app, api, service, result } = fixture(new FakeSpotify(200));
  t.after(() => app.close());
  const review = await api<Review>('/reviews', 'POST', { playlist: 'source' });
  const stateSpy = t.mock.method(service, 'state');

  const first = await api<Operation>('/reviews/' + review.id + '/preview', 'POST', {
    indices: Array.from({ length: 120 }, (_, i) => i + 2),
    destination: { id: 'dest' },
  });
  assert.equal(stateSpy.mock.callCount(), 1);
  await api('/operations/' + first.id + '/confirm', 'POST');
  assert.equal((await result(first.id)).status, 'complete');
  // Confirmed writes use the returned snapshot ID without re-reading every page of either playlist.
  assert.equal(stateSpy.mock.callCount(), 1);

  const second = await api<Operation>('/reviews/' + review.id + '/preview', 'POST', {
    indices: [0, 2, 3],
    destination: { id: 'dest' },
  });
  await api('/operations/' + second.id + '/confirm', 'POST');
  assert.equal((await result(second.id)).status, 'complete');
  assert.equal(stateSpy.mock.callCount(), 1);
  assert.equal(service.record('dest').tracks.length, 124);
  assert.equal(service.record('source').tracks.length, 77);
});

test('history returns only Spotify operations newest first and unchanged playlists reuse the saved copy', async t => {
  const { app, api, service, result } = fixture(new FakeSpotify(5));
  t.after(() => app.close());
  const first = await api<Review>('/reviews', 'POST', { playlist: 'source', fresh: true });
  const stateSpy = t.mock.method(service, 'state');
  const reopened = await api<Review>('/reviews', 'POST', { playlist: 'source', fresh: true });
  assert.equal(reopened.id, first.id);
  assert.equal(stateSpy.mock.callCount(), 0);

  const removal = await api<Operation>('/reviews/' + first.id + '/preview', 'POST', { indices: [0] });
  await api('/operations/' + removal.id + '/confirm', 'POST');
  assert.equal((await result(removal.id)).status, 'complete');

  const history = await api<{ operations: Operation[] }>('/history');
  assert.deepEqual(Object.keys(history), ['operations']);
  assert.equal(history.operations.length, 1);
  assert.equal(history.operations[0].id, removal.id);
  assert.equal(history.operations[0].status, 'complete');
});
