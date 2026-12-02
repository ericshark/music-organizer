import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import Fastify from 'fastify';
import staticFiles from '@fastify/static';
import { z } from 'zod';
import type { ImportDraft, Review } from '../model.ts';
import { classify, readCsv, unmatchedCsv, youtubeMetadata } from './import.ts';
import { Operations, type Job } from './operations.ts';
import { Failure, Spotify, hasPlayback, playbackScopes, type MusicService, type Profile, type Token } from './spotify.ts';
import { Store } from './store.ts';

const id = z.string().regex(/^[a-zA-Z0-9-]{1,100}$/);
const selection = z.array(z.number().int().nonnegative()).max(20_000);
const destination = z.union([z.object({ id }), z.object({ name: z.string().trim().min(1).max(100) })]);
const browserPaths = ['/', '/review', '/organize', '/transfer', '/history'];

export function createApp({ store, clientId, origin, service, assets, settleDelays }: {
  store: Store; clientId: string; origin: string; service?: MusicService; assets?: string; settleDelays?: number[];
}) {
  const app = Fastify({ bodyLimit: 2 * 1024 * 1024 });
  const spotify = new Spotify(store, clientId, origin + '/auth/spotify/callback');
  const music = service ?? spotify;
  const operations = new Operations(store, music);
  if (settleDelays) operations.settleDelays = settleDelays;
  const attempts = new Map<string, { verifier: string; expires: number; write: boolean; playback: boolean; review?: string; liked?: boolean }>();
  const matching = new Set<string>();
  let likedCache: Awaited<ReturnType<MusicService['liked']>> = [];
  let likedRead = '';
  const inFlight = new Set<string>();
  const owned = new URL(origin).host;

  app.addHook('onRequest', async (request, reply) => {
    const apiOrAuth = request.url.startsWith('/api/') || request.url.startsWith('/auth/');
    reply.header('X-Content-Type-Options', 'nosniff')
      .header('Referrer-Policy', apiOrAuth ? 'no-referrer' : 'strict-origin-when-cross-origin')
      .header('X-Frame-Options', 'DENY');
    if (apiOrAuth) reply.header('Cache-Control', 'no-store');
    if (request.headers.host !== owned) throw new Failure('Open the app using its loopback address.', 403);
    if (!['GET', 'HEAD'].includes(request.method) && request.headers.origin !== origin) {
      throw new Failure('The request must come from the local app.', 403);
    }
  });
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof z.ZodError) return reply.code(400).send({ error: 'Check the values and try again.' });
    if (error instanceof Failure) return reply.code(error.status).send({ error: error.message });
    if (error && typeof error === 'object' && 'statusCode' in error && typeof error.statusCode === 'number' && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ error: 'The request could not be read.' });
    }
    return reply.code(500).send({ error: 'The app could not complete the request.' });
  });

  app.get('/auth/spotify', async (request, reply) => {
    if (!clientId) throw new Failure('Set SPOTIFY_CLIENT_ID in .env, then restart the app.');
    const { unlike, playback: enablePlayback, review, liked } = z.object({
      unlike: z.literal('1').optional(), playback: z.literal('1').optional(), review: z.uuid().optional(), liked: z.literal('1').optional(),
    }).parse(request.query);
    const write = unlike === '1';
    const playback = enablePlayback === '1';
    for (const [key, attempt] of attempts) if (attempt.expires < Date.now()) attempts.delete(key);
    const state = randomBytes(32).toString('base64url');
    const verifier = randomBytes(48).toString('base64url');
    attempts.set(state, { verifier, expires: Date.now() + 10 * 60_000, write, playback, review, liked: liked === '1' });
    const scope = ['playlist-read-private', 'playlist-read-collaborative', 'playlist-modify-public', 'playlist-modify-private', 'user-library-read'];
    if (write || store.get<Token>('token')?.scope.split(' ').includes('user-library-modify')) scope.push('user-library-modify');
    if (playback || hasPlayback(store.get<Token>('token'))) scope.push(...playbackScopes);
    const params = new URLSearchParams({
      response_type: 'code', client_id: clientId, state, redirect_uri: spotify.callback, scope: scope.join(' '),
      code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    });
    return reply.header('Set-Cookie', `spotify_state=${state}; HttpOnly; SameSite=Lax; Path=/auth/spotify/callback; Max-Age=600`)
      .redirect(`https://accounts.spotify.com/authorize?${params}`);
  });

  app.get('/auth/spotify/callback', async (request, reply) => {
    const query = z.object({ state: z.string().optional(), code: z.string().optional() }).parse(request.query);
    const cookie = request.headers.cookie?.split(';').map(part => part.trim()).find(part => part.startsWith('spotify_state='))?.slice(14);
    const attempt = query.state && cookie === query.state ? attempts.get(query.state) : undefined;
    reply.header('Set-Cookie', 'spotify_state=; HttpOnly; SameSite=Lax; Path=/auth/spotify/callback; Max-Age=0');
    inFlight.add(request.id);
    const back = new URL(attempt?.playback || attempt?.liked ? '/review' : attempt?.write ? '/history' : '/', origin);
    if (attempt?.liked) back.searchParams.set('liked', '1');
    else if (attempt?.playback && attempt.review) back.searchParams.set('draft', attempt.review);
    const redirect = (error?: string) => {
      if (error) back.searchParams.set('auth', error);
      return reply.redirect(back.pathname + back.search);
    };
    if (query.state && attempt) attempts.delete(query.state);
    if (!attempt || attempt.expires < Date.now() || !query.code) return redirect('denied');
    try {
      if (operations.busy) throw new Failure('Wait for the current operation before reconnecting.', 409);
      const token = await spotify.exchange({
        grant_type: 'authorization_code', code: query.code, redirect_uri: spotify.callback, code_verifier: attempt.verifier,
      });
      const profile = await spotify.profile(token);
      const existing = store.get<Profile>('profile');
      if (!profile.account_id || (existing && existing.account_id !== profile.account_id)) return redirect('account');
      store.put('profile', profile);
      store.put('token', token);
      return redirect();
    } catch {
      return redirect('failed');
    }
  });

  app.get('/api/status', () => {
    const token = store.get<Token>('token');
    const profile = store.get<Profile>('profile');
    return { configured: Boolean(clientId || service), connected: Boolean(token && profile), account: profile?.display_name ?? profile?.id,
      canPlay: hasPlayback(token), canUnlike: Boolean(service || token?.scope.split(' ').includes('user-library-modify')) };
  });
  app.addHook('preHandler', async request => {
    if (request.url.startsWith('/api/') && !['/api/status', '/api/disconnect', '/api/history'].includes(request.url)) inFlight.add(request.id);
    if (request.url.startsWith('/api/') && request.url !== '/api/status' && !store.get<Token>('token') &&
      !['/api/disconnect', '/api/history'].includes(request.url)) throw new Failure('Connect Spotify to continue.', 401);
  });
  app.addHook('onResponse', async request => { inFlight.delete(request.id); });
  app.post('/api/disconnect', async () => {
    if (operations.busy || inFlight.size) throw new Failure('Wait for the current operation to finish before disconnecting.', 409);
    store.clear();
    attempts.clear();
    likedCache = [];
    likedRead = '';
    return { ok: true };
  });
  app.post('/api/playback/token', async () => ({ token: await spotify.playbackToken() }));
  app.post('/api/playback/start', async request => {
    const { device, uri } = z.object({
      device: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/),
      uri: z.string().regex(/^spotify:(track|episode):[A-Za-z0-9]{1,100}$/),
    }).parse(request.body);
    await spotify.startPlayback(device, uri);
    return { ok: true };
  });
  app.get('/api/playlists', () => music.playlists());
  app.get('/api/liked/count', async () => ({ count: await music.likedCount() }));
  app.get('/api/liked', async () => {
    likedCache = await music.liked();
    likedRead = randomUUID();
    return { tracks: likedCache, read: likedRead };
  });
  // History lists only Spotify operations, newest first.
  app.get('/api/history', () => ({
    operations: store.list<Job>('operation').filter(job => job.status !== 'preview')
      .map(job => operations.public(operations.get(job.id)))
      .sort((a, b) => (b.created ?? '').localeCompare(a.created ?? '')),
  }));
  app.get('/api/imports', () => store.list<ImportDraft>('import').map(({ id, rows }) => ({ id, count: rows.length })));

  const getReview = (key: string) => {
    const draft = store.get<Review>('review:' + key);
    if (!draft || draft.source.playlist.access !== 'owned') throw new Failure('Review not found.', 404);
    return draft;
  };
  app.post('/api/reviews', async request => {
    const body = z.object({ playlist: id, fresh: z.boolean().optional() }).parse(request.body);
    const existing = store.list<Review>('review').find(review => review.source.playlist.id === body.playlist && review.source.playlist.access === 'owned' && !review.closed);
    if (existing && !body.fresh) return existing;
    // Reopening an unchanged playlist reuses the saved copy, which skips reading every page again.
    if (existing && (await music.metadata(body.playlist)).snapshot === existing.source.snapshot) return existing;
    const source = await music.state(body.playlist);
    if (source.playlist.access !== 'owned') throw new Failure('Choose a playlist you own to review.', 403);
    const draft: Review = { id: randomUUID(), version: 0, source, decisions: {}, undo: [], cursor: 0, closed: false };
    // A fresh load replaces older open copies of the same playlist so History lists it once.
    if (existing && !operations.reviewRunning(existing.id)) store.remove('review:' + existing.id);
    store.put('review:' + draft.id, draft);
    return draft;
  });
  app.get('/api/reviews/:id', request => getReview(id.parse((request.params as { id: string }).id)));
  app.patch('/api/reviews/:id', request => {
    const draft = getReview(id.parse((request.params as { id: string }).id));
    const body = z.object({
      version: z.number().int(), cursor: z.number().int().nonnegative().optional(), indices: selection.optional(),
      decision: z.enum(['keep', 'remove', 'skip']).optional(), undo: z.boolean().optional(),
    }).parse(request.body);
    if (operations.reviewRunning(draft.id)) throw new Failure('Wait for cleanup to finish before editing this review.', 409);
    if (draft.closed || draft.version !== body.version) throw new Failure('This review changed. Reopen it before editing.', 409);
    if (body.undo) {
      const action = draft.undo.pop();
      if (action) {
        draft.cursor = action.cursor;
        for (const [index, decision] of action.previous) {
          if (decision) draft.decisions[index] = decision;
          else delete draft.decisions[index];
        }
      }
    } else {
      if (body.indices && body.decision) {
        const indices = [...new Set(body.indices)].filter(index => index < draft.source.tracks.length);
        draft.undo.push({ cursor: draft.cursor, previous: indices.map(index => [index, draft.decisions[index] ?? null]) });
        for (const index of indices) draft.decisions[index] = body.decision;
      }
      if (body.cursor !== undefined) draft.cursor = Math.min(body.cursor, Math.max(0, draft.source.tracks.length - 1));
    }
    draft.version++;
    store.put('review:' + draft.id, draft);
    return { version: draft.version, cursor: draft.cursor, decisions: draft.decisions, undoCount: draft.undo.length };
  });
  app.post('/api/reviews/:id/preview', request => {
    const draft = getReview(id.parse((request.params as { id: string }).id));
    if (draft.closed) throw new Failure('This review is complete.', 409);
    const input = z.object({ indices: selection.optional(), destination: destination.optional() }).parse(request.body ?? {});
    if (input.destination && !input.indices?.length) throw new Failure('Select tracks to move.');
    return operations.cleanup(draft, input.indices, input.destination);
  });

  app.post('/api/liked/unlike-preview', request => {
    const input = z.object({ read: z.string(), indices: selection }).parse(request.body);
    if (!likedRead || input.read !== likedRead) throw new Failure('Reload Liked Songs and reselect the tracks.', 409);
    return operations.unlikeLiked([...new Set(input.indices)].map(index => likedCache[index]).filter(Boolean));
  });
  app.post('/api/copy/preview', request => {
    const input = z.object({ read: z.string(), indices: selection, destination }).parse(request.body);
    if (!likedRead || input.read !== likedRead) throw new Failure('Reload Liked Songs and reselect the tracks.', 409);
    return operations.copy('copy', [...new Set(input.indices)].map(index => likedCache[index]).filter(Boolean), input.destination);
  });

  const getImport = (key: string) => {
    const draft = store.get<ImportDraft>('import:' + key);
    if (!draft) throw new Failure('Import not found.', 404);
    return draft;
  };
  const keyFor = (request: { params: unknown }) => id.parse((request.params as { id: string }).id);
  app.post('/api/imports', request => {
    const csv = z.object({ csv: z.string().max(1_500_000) }).parse(request.body).csv;
    const parsed = readCsv(csv);
    const draft: ImportDraft = { id: randomUUID(), ...parsed, selection: parsed.rows.map(row => row.id) };
    store.put('import:' + draft.id, draft);
    return draft;
  });
  app.get('/api/imports/:id', request => getImport(keyFor(request)));
  app.patch('/api/imports/:id/selection', request => {
    const draft = getImport(keyFor(request));
    const indices = new Set(z.object({ indices: selection }).parse(request.body).indices);
    draft.selection = draft.rows.filter(row => indices.has(row.id)).map(row => row.id);
    store.put('import:' + draft.id, draft);
    return { selection: draft.selection };
  });
  app.post('/api/imports/:id/match', async request => {
    const draft = getImport(keyFor(request));
    const { row: number } = z.object({ row: z.number().int() }).parse(request.body);
    const row = draft.rows.find(track => track.id === number);
    if (!row) throw new Failure('Row not found.', 404);
    if (row.status !== 'pending') return row;
    if (!draft.selection.includes(number)) throw new Failure('Select the row before matching it.');
    const key = draft.id + ':' + number;
    if (matching.has(key)) throw new Failure('Already matching this row.', 409);
    matching.add(key);
    try {
      const needsMetadata = row.videoId && (!row.title || !row.artist);
      const metadata = needsMetadata ? await youtubeMetadata(row.videoId!) : undefined;
      const title = row.title || metadata?.title || '';
      const artist = row.artist || metadata?.artist || '';
      const clean = (value: string) => value.replaceAll('"', '').slice(0, 200);
      let tracks = title && artist ? await music.search(`track:"${clean(title)}" artist:"${clean(artist)}"`) : [];
      if (!tracks.length && title) tracks = await music.search(`${clean(title)} ${clean(artist)}`.trim());
      const match = classify({ ...row, title, artist }, tracks);
      if (metadata && !metadata.topic) {
        const candidates = tracks.filter(track => track.available && track.uri);
        Object.assign(match, { selected: undefined, candidates, status: candidates.length ? 'review' : 'missing' });
      }
      const result = getImport(draft.id);
      const current = result.rows.find(item => item.id === number)!;
      if (current.status === 'pending') Object.assign(current, match, { title, artist, fromVideo: Boolean(needsMetadata) });
      store.put('import:' + draft.id, result);
      return current;
    } finally {
      matching.delete(key);
    }
  });
  app.post('/api/imports/:id/review', async request => {
    const { row: number, action, query, uri } = z.object({
      row: z.number().int(), action: z.enum(['search', 'select', 'skip', 'reset']),
      query: z.string().trim().min(1).max(500).optional(), uri: z.string().optional(),
    }).parse(request.body);
    const key = keyFor(request);
    const candidates = action === 'search' && query ? (await music.search(query)).filter(track => track.available) : undefined;
    const draft = getImport(key);
    const row = draft.rows.find(track => track.id === number);
    if (!row) throw new Failure('Row not found.', 404);
    if (candidates) row.candidates = candidates;
    if (action === 'select') {
      const selected = row.candidates.find(track => track.uri === uri && track.available);
      if (!selected) throw new Failure('Choose a result from Spotify search.');
      row.status = 'matched';
      row.selected = selected;
    }
    if (action === 'skip' || action === 'reset') {
      row.status = action === 'skip' ? 'skipped' : 'pending';
      delete row.selected;
      if (action === 'reset' && row.videoId && row.fromVideo) { row.title = ''; row.artist = ''; }
    }
    store.put('import:' + key, draft);
    return row;
  });
  app.post('/api/imports/:id/preview', request => {
    const input = z.object({ indices: selection, destination }).parse(request.body);
    const draft = getImport(keyFor(request));
    const chosen = new Set(input.indices);
    const rows = draft.rows.filter(row => chosen.has(row.id));
    const outcomes = rows.filter(row => !row.selected).map(row => ({
      label: [row.title || row.videoId, row.artist].filter(Boolean).join(' — '), result: row.status === 'skipped' ? 'Skipped' : row.status === 'missing' ? 'Not found' : 'Unresolved',
    }));
    return operations.copy('transfer', rows.flatMap(row => row.selected ? [row.selected] : []), input.destination, outcomes);
  });
  app.get('/api/imports/:id/unmatched.csv', (request, reply) => reply.type('text/csv; charset=utf-8')
    .header('Content-Disposition', 'attachment; filename="unmatched-tracks.csv"').send(unmatchedCsv(getImport(keyFor(request)).rows)));

  app.get('/api/operations/:id', request => operations.public(operations.get(keyFor(request))));
  app.post('/api/operations/:id/confirm', request => {
    const key = keyFor(request);
    if (operations.get(key).kind === 'unlike' && !service && !store.get<Token>('token')?.scope.split(' ').includes('user-library-modify')) {
      throw new Failure('Grant permission to manage Liked Songs before confirming.', 403);
    }
    return operations.start(key, false);
  });
  app.post('/api/operations/:id/retry', request => operations.start(keyFor(request), true));
  app.post('/api/operations/:id/unlike-preview', request => operations.unlike(operations.get(keyFor(request))));

  if (assets) {
    app.register(staticFiles, { root: resolve(assets), wildcard: false, index: false });
    for (const path of browserPaths) app.get(path, (_request, reply) => reply.sendFile('index.html'));
  }
  app.addHook('onClose', async () => {
    while (operations.busy) await new Promise(resolve => setTimeout(resolve, 50));
    store.db.close();
  });
  return app;
}
