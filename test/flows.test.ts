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
  const app = createApp({ store: testStore(file), clientId: 'fixture', service, origin });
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
    assert.match(preview.outcomes[0].result, /Mixed decisions/);
    assert.deepEqual(service.events, []);
    const before = service.record('source').tracks.map(track => track.uri);
    await fixtureApp.api('/operations/' + preview.id + '/confirm', 'POST');
    const result = await fixtureApp.result(preview.id);
    assert.equal(result.status, 'complete', result.error);
    assert.equal(result.done, 2);
    assert.deepEqual(service.record('playlist2').tracks.map(track => track.uri), before);
    assert.deepEqual(service.record('source').tracks.map(track => track.uri), before.filter((_, index) => index !== 1 && index !== 402));
    assert.match(result.backupUrl!, /playlist2$/);
  } finally {
    await fixtureApp.app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a failed backup and then a stale source leave the playlist unchanged', async t => {
  const { app, api, service, result } = fixture();
  t.after(() => app.close());
  const review = await api<Review>('/reviews', 'POST', { playlist: 'source' });
  await api('/reviews/' + review.id, 'PATCH', { version: 0, decision: 'remove', indices: [2] });
  const preview = await api<Operation>('/reviews/' + review.id + '/preview', 'POST');
  service.failBackup = true;
  await api('/operations/' + preview.id + '/confirm', 'POST');
  assert.equal((await result(preview.id)).status, 'paused');
  assert.equal(service.record('source').tracks.length, 405);
  service.failBackup = false;
  service.record('source').revision++;
  await api('/operations/' + preview.id + '/retry', 'POST');
  assert.equal((await result(preview.id)).status, 'conflict');
  assert.ok(!service.events.includes('remove:source'));
});

test('unbackupable source entries block cleanup before Spotify receives a write', async t => {
  const { app, api, send, service } = fixture();
  t.after(() => app.close());
  service.record('source').tracks.push({ ...fakeTrack(500), title: 'Local file', uri: 'spotify:local:artist:album:title:100', available: false });
  const review = await api<Review>('/reviews', 'POST', { playlist: 'source' });
  await api('/reviews/' + review.id, 'PATCH', { version: 0, decision: 'remove', indices: [0] });
  const response = await send('/reviews/' + review.id + '/preview', 'POST');
  assert.equal(response.statusCode, 409);
  assert.match(response.body, /Local file/);
  assert.deepEqual(service.events, []);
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
