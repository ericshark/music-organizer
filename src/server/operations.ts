import { randomUUID } from 'node:crypto';
import type { Operation, Playlist, PlaylistState, Review, Track } from '../model.ts';
import { Failure, aliases, spotifyUri, uriOf, type MusicService } from './spotify.ts';
import { Store } from './store.ts';

type Planned = { uri: string; label: string };
type PlaylistRecord = { playlist: Playlist; snapshot: string; uris: string[] };
type PlaylistStep = { list?: 'backup' | 'moveSource'; kind: 'add' | 'remove'; playlist: Playlist; before: string[]; after: string[]; snapshot: string; batch: Planned[] };
type Step = PlaylistStep | { kind: 'create'; name: string; backup: boolean; created?: Playlist } | { kind: 'unlike'; batch: Planned[] };
type Destination = { id: string } | { name: string };

export type Job = Operation & {
  destination?: Destination;
  current?: PlaylistRecord;
  backup?: PlaylistRecord;
  moveSource?: PlaylistRecord;
  moveRemovals?: Planned[];
  review?: { id: string; version: number };
  // Set for an unlike started from Liked Songs: back up the selection, then unlike it.
  direct?: boolean;
  source?: string[];
  todo: Planned[];
  added: Planned[];
  pending?: Step;
  expires: number;
};

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const same = (left: string[], right: string[]) => left.length === right.length && left.every((item, index) => item === right[index]);
const label = (track: Track) => track.artist ? `${track.title} — ${track.artist}` : track.title;
function ordered(state: PlaylistState) {
  return state.tracks.map(track => uriOf(track) ?? '');
}

export class Operations {
  busy = false;
  private runningId?: string;
  /** Spotify's reads can trail its writes by a few seconds, so verification reads again after these pauses (ms). */
  settleDelays = [0, 500, 1000, 1500, 2500, 4000];

  constructor(private store: Store, private spotify: MusicService) {}

  public(job: Job): Operation {
    return {
      id: job.id, kind: job.kind, status: job.status, target: job.target, sourceName: job.sourceName, reviewId: job.review?.id, requested: job.requested,
      outcomes: job.outcomes, reviewCounts: job.reviewCounts, done: job.done, targetUrl: job.targetUrl, backupUrl: job.backupUrl, error: job.error,
    };
  }

  get(id: string) {
    const job = this.store.get<Job>('operation:' + id);
    if (!job) throw new Failure('Operation not found.', 404);
    if (job.status === 'running' && this.runningId !== job.id) {
      job.status = 'paused';
      job.error = 'The app stopped before this operation finished.';
      this.save(job);
    }
    return job;
  }

  reviewRunning(id: string) {
    return this.runningId !== undefined && this.get(this.runningId).review?.id === id;
  }

  private save(job: Job) { this.store.put('operation:' + job.id, job); }

  private draft(kind: Job['kind'], target: string): Job {
    return { id: randomUUID(), kind, target, status: 'preview', requested: [], outcomes: [], done: 0, todo: [], added: [], expires: Date.now() + 30 * 60_000 };
  }

  async cleanup(review: Review, selected?: number[], destination?: Destination) {
    const live = await this.spotify.metadata(review.source.playlist.id);
    if (live.playlist.access !== 'owned') throw new Failure('Choose a playlist you own to review.', 403);
    if (live.snapshot !== review.source.snapshot) {
      // A new snapshot ID with the same songs in the same order is not a real change.
      const state = await this.spotify.state(review.source.playlist.id);
      if (!same(ordered(state), ordered(review.source))) throw new Failure('Spotify changed this playlist. Reload it to apply changes.', 409);
      live.snapshot = state.snapshot;
    }

    if (destination && selected) return this.move(review, selected, destination, live);
    const job = this.draft('cleanup', live.playlist.name);
    job.review = { id: review.id, version: review.version };
    job.source = ordered(review.source);
    const counts = { keep: 0, remove: 0, skip: 0, unreviewed: review.source.tracks.length };
    for (const decision of Object.values(review.decisions)) {
      counts[decision]++;
      counts.unreviewed--;
    }
    if (!selected) job.reviewCounts = counts;
    job.current = { ...live, uris: job.source };
    job.targetUrl = live.playlist.url;
    const eligible = this.selectedTracks(review, new Set(selected ?? Object.keys(review.decisions)
      .filter(index => review.decisions[Number(index)] === 'remove').map(Number)), job);
    job.todo = [...new Map(eligible.map(({ uri, track }) => [uri, { uri, label: label(track) }])).values()];
    job.requested = eligible.map(({ index, track }) => `${index + 1}. ${label(track)}`);
    this.noteBackupGaps(review, job);
    this.save(job);
    return this.public(job);
  }

  private selectedTracks(review: Review, selected: Set<number>, job: Job) {
    const groups = new Map<string, number[]>();
    for (const [index, track] of review.source.tracks.entries()) {
      const uri = uriOf(track) ?? '';
      const group = groups.get(uri);
      if (group) group.push(index);
      else groups.set(uri, [index]);
    }
    for (const [uri, group] of groups) {
      if (group.some(index => selected.has(index)) && group.some(index => !selected.has(index))) {
        job.outcomes.push({ label: label(review.source.tracks[group[0]]), result: 'Mixed decisions · left in place' });
        groups.delete(uri);
      }
    }
    return review.source.tracks.flatMap((track, index) => {
      const uri = uriOf(track) ?? '';
      if (!selected.has(index) || !groups.has(uri)) return [];
      if (!spotifyUri.test(uri)) {
        job.outcomes.push({ label: label(track), result: 'Spotify cannot change this item · left in place' });
        return [];
      }
      return [{ track, uri, index }];
    });
  }

  // Restricted or greyed-out tracks still have Spotify IDs and are backed up.
  // Only items without one (deleted items, local files) cannot be copied, and they are never removed.
  private noteBackupGaps(review: Review, job: Job) {
    const gaps = review.source.tracks.filter(track => !spotifyUri.test(uriOf(track) ?? '')).length;
    if (gaps && job.todo.length) {
      job.outcomes.push({ label: `${gaps} ${gaps === 1 ? 'item' : 'items'} without a Spotify ID`, result: 'Not copied to the backup · stays in the playlist' });
    }
  }

  private async move(review: Review, indices: number[], destination: Destination, live: Awaited<ReturnType<MusicService['metadata']>>) {
    if ('id' in destination && destination.id === live.playlist.id) throw new Failure('Choose a different destination playlist.');
    const state = 'id' in destination ? await this.spotify.state(destination.id) : undefined;
    const job = this.draft('move', state?.playlist.name ?? ('name' in destination ? destination.name : 'Playlist'));
    job.destination = destination;
    job.sourceName = live.playlist.name;
    job.review = { id: review.id, version: review.version };
    job.source = ordered(review.source);
    job.moveSource = { ...live, uris: job.source };
    if (state) {
      job.current = { playlist: state.playlist, snapshot: state.snapshot, uris: ordered(state) };
      job.targetUrl = state.playlist.url;
    }
    const present = new Set(state?.tracks.flatMap(aliases));
    const selected = this.selectedTracks(review, new Set(indices), job);
    const alreadyPresent = new Set(selected.filter(({ track }) => aliases(track).some(uri => present.has(uri))).map(({ uri }) => uri));
    const eligible = selected.filter(({ track, uri }) => {
      if (!alreadyPresent.has(uri)) return true;
      job.outcomes.push({ label: label(track), result: 'Already in destination · left in source' });
      return false;
    });
    job.todo = eligible.map(({ uri, track }) => ({ uri, label: label(track) }));
    job.moveRemovals = [...new Map(job.todo.map(item => [item.uri, item])).values()];
    job.requested = job.todo.map(item => item.label);
    this.noteBackupGaps(review, job);
    this.save(job);
    return this.public(job);
  }

  async copy(kind: 'copy' | 'transfer', tracks: Track[], destination: Destination, outcomes: Job['outcomes'] = []) {
    const state = 'id' in destination ? await this.spotify.state(destination.id) : undefined;
    const job = this.draft(kind, state?.playlist.name ?? ('name' in destination ? destination.name : 'Playlist'));
    job.destination = destination;
    job.outcomes = outcomes;
    if (state) {
      job.current = { playlist: state.playlist, snapshot: state.snapshot, uris: ordered(state) };
      job.targetUrl = state.playlist.url;
    }
    const seen = new Set(state?.tracks.flatMap(aliases));
    for (const track of tracks) {
      const uri = uriOf(track);
      const name = label(track);
      if (!uri || !track.available || !/^spotify:track:[A-Za-z0-9]+$/.test(uri)) {
        job.outcomes.push({ label: name, result: 'Unavailable' });
        continue;
      }
      if (aliases(track).some(alias => seen.has(alias))) {
        job.outcomes.push({ label: name, result: 'Duplicate · skipped' });
        continue;
      }
      for (const alias of aliases(track)) seen.add(alias);
      job.todo.push({ uri, label: name });
      job.requested.push(name);
    }
    this.save(job);
    return this.public(job);
  }

  async unlikeLiked(tracks: Track[]) {
    const job = this.draft('unlike', 'Liked Songs');
    job.direct = true;
    const seen = new Set<string>();
    for (const track of tracks) {
      const uri = uriOf(track);
      const name = label(track);
      if (!uri || !spotifyUri.test(uri)) {
        job.outcomes.push({ label: name, result: 'Spotify cannot change this item · left in place' });
        continue;
      }
      if (seen.has(uri)) continue;
      seen.add(uri);
      job.todo.push({ uri, label: name });
    }
    job.source = job.todo.map(item => item.uri);
    job.requested = job.todo.map(item => item.label);
    this.save(job);
    return this.public(job);
  }

  async unlike(copy: Job) {
    if (copy.kind !== 'copy' || !copy.current || !copy.added.length || !['complete', 'conflict', 'paused'].includes(copy.status)) {
      throw new Failure('There are no verified additions to unlike.', 409);
    }
    const destination = await this.spotify.state(copy.current.playlist.id);
    const present = new Set(destination.tracks.flatMap(aliases));
    const job = this.draft('unlike', 'Liked Songs');
    job.destination = { id: destination.playlist.id };
    job.targetUrl = destination.playlist.url;
    const added = copy.added.filter(item => present.has(item.uri));
    for (let index = 0; index < added.length; index += 40) {
      const batch = added.slice(index, index + 40);
      const saved = await this.spotify.contains(batch.map(item => item.uri));
      job.todo.push(...batch.filter((_, position) => saved[position]));
    }
    job.requested = job.todo.map(item => item.label);
    this.save(job);
    return this.public(job);
  }

  start(id: string, retry: boolean) {
    if (this.busy) throw new Failure('Another Spotify operation is running.', 409);
    const job = this.get(id);
    // A retry continues approved work; every step re-verifies the playlists before it writes.
    if (retry ? !['paused', 'conflict'].includes(job.status) : job.status !== 'preview') throw new Failure('This operation cannot be started again.', 409);
    if (!retry && Date.now() > job.expires) throw new Failure('This preview expired. Create a fresh preview.', 409);
    if (!job.todo.length && !job.moveRemovals?.length && !job.pending) throw new Failure('There are no changes to apply.');
    if (job.review && !retry) {
      const draft = this.store.get<Review>('review:' + job.review.id);
      if (draft?.version !== job.review.version || draft.closed) throw new Failure('The review changed. Create a fresh preview.', 409);
    }
    job.status = 'running';
    job.error = undefined;
    this.save(job);
    this.busy = true;
    this.runningId = job.id;
    void this.run(job).catch(error => {
      job.status = error instanceof Failure && error.status === 409 ? 'conflict' : 'paused';
      job.error = error instanceof Error ? error.message : 'The operation stopped.';
      this.save(job);
    }).finally(() => {
      this.busy = false;
      this.runningId = undefined;
    });
    return this.public(job);
  }

  /** Reads the playlist until it shows the expected songs, allowing for Spotify's read delay. */
  private async settle(id: string, expected: string[]) {
    for (const delay of this.settleDelays) {
      if (delay) await wait(delay);
      try {
        const state = await this.spotify.state(id);
        if (same(ordered(state), expected)) return state;
      } catch (error) {
        // "Changed while loading" is Spotify catching up; anything else is a real failure.
        if (!(error instanceof Failure && error.status === 409)) throw error;
      }
    }
    return undefined;
  }

  private async checked(current: NonNullable<Job['current']>) {
    const live = await this.spotify.metadata(current.playlist.id);
    if (live.snapshot === current.snapshot) return;
    const state = await this.settle(current.playlist.id, current.uris);
    if (!state) throw new Failure(`“${current.playlist.name}” changed in Spotify. Open it and create a fresh preview.`, 409);
    current.snapshot = state.snapshot;
  }

  private async send<T>(job: Job, step: Step, request: () => Promise<T>) {
    job.pending = step;
    this.save(job);
    try {
      return await request();
    } catch (error) {
      if (error instanceof Failure && !error.ambiguous) {
        delete job.pending;
        this.save(job);
      }
      throw error;
    }
  }

  private finish(job: Job, step: PlaylistStep, state: PlaylistState) {
    const record = { playlist: state.playlist, snapshot: state.snapshot, uris: step.after };
    if (step.list === 'backup' || (job.kind === 'cleanup' && step.kind === 'add')) {
      job.backup = record;
    } else {
      if (step.list === 'moveSource') job.moveSource = record;
      else job.current = record;
      const completed = new Set(step.batch.map(item => item.uri));
      if (step.list === 'moveSource') {
        job.moveRemovals = job.moveRemovals?.filter(item => !completed.has(item.uri));
      } else if (step.kind === 'add') {
        job.todo = job.todo.slice(step.batch.length);
        if (job.kind === 'copy') job.added.push(...step.batch);
      } else {
        job.todo = job.todo.filter(item => !completed.has(item.uri));
      }
      if (job.kind !== 'move' || step.kind === 'remove') {
        job.done += step.kind === 'remove' ? step.before.length - step.after.length : step.batch.length;
      }
      const outcomes = step.kind === 'remove'
        ? step.before.flatMap(uri => {
          const item = step.batch.find(candidate => candidate.uri === uri);
          return item ? [{ label: item.label, result: job.kind === 'move' ? 'Moved · removed from source' : 'Removed from playlist' }] : [];
        })
        : step.batch.map(item => ({ label: item.label, result: 'Added' }));
      job.outcomes.push(...outcomes);
    }
    delete job.pending;
    this.save(job);
  }

  private finishUnlike(job: Job, batch: Planned[]) {
    const completed = new Set(batch.map(item => item.uri));
    job.todo = job.todo.filter(item => !completed.has(item.uri));
    job.done += batch.length;
    job.outcomes.push(...batch.map(item => ({ label: item.label, result: 'Removed from Liked Songs' })));
    delete job.pending;
    this.save(job);
  }

  private async reconcile(job: Job) {
    const step = job.pending;
    if (!step) return;
    if (step.kind === 'create') {
      if (!step.created) throw new Failure('Spotify may have created the playlist. Check your playlists before creating a fresh preview.', 409);
      const state = await this.spotify.state(step.created.id);
      if (state.tracks.length) throw new Failure('The new playlist already contains items. Check it in Spotify.', 409);
      job[step.backup ? 'backup' : 'current'] = { playlist: step.created, snapshot: state.snapshot, uris: [] };
      delete job.pending;
      this.save(job);
      return;
    }
    if (step.kind === 'unlike') {
      for (const delay of this.settleDelays) {
        if (delay) await wait(delay);
        const saved = await this.spotify.contains(step.batch.map(item => item.uri));
        if (saved.every(value => !value)) return this.finishUnlike(job, step.batch);
      }
      throw new Failure('Spotify has not confirmed the unlike request yet. Retry in a minute, or check Liked Songs.', 409);
    }
    const state = await this.settle(step.playlist.id, step.after);
    if (!state) {
      throw new Failure(`Spotify has not confirmed the last change to “${step.playlist.name}” yet. Retry in a minute, or check the playlist in Spotify.`, 409);
    }
    this.finish(job, step, state);
  }

  private async create(job: Job, name: string, backup = false) {
    const step: Extract<Step, { kind: 'create' }> = { kind: 'create', name, backup };
    step.created = await this.send(job, step, () => this.spotify.create(name));
    if (!backup) job.targetUrl = step.created.url;
    this.save(job);
    await this.reconcile(job);
  }

  private async playlistBatch(job: Job, current: NonNullable<Job['current']>, batch: Planned[], kind: PlaylistStep['kind'], list?: PlaylistStep['list']) {
    if (kind === 'remove' && job.backup) await this.checked(job.backup);
    if (list === 'moveSource' && job.current) await this.checked(job.current);
    await this.checked(current);
    const uris = batch.map(item => item.uri);
    const removals = new Set(uris);
    const after = kind === 'add' ? [...current.uris, ...uris] : current.uris.filter(uri => !removals.has(uri));
    const step: PlaylistStep = { kind, list, playlist: current.playlist, snapshot: current.snapshot, before: current.uris, after, batch };
    await this.send(job, step, () => kind === 'add'
      ? this.spotify.add(current.playlist.id, uris)
      : this.spotify.remove(current.playlist.id, uris, current.snapshot));
    // The pending step stays saved until Spotify shows the result, so a retry can pick up from here.
    const state = await this.settle(current.playlist.id, after);
    if (!state) {
      throw new Failure(`Spotify has not confirmed the change to “${current.playlist.name}” yet. Retry in a minute, or check the playlist in Spotify.`, 409);
    }
    this.finish(job, step, state);
  }

  private async backupSource(job: Job, source: string[], name: string) {
    if (!job.backup) {
      const suffix = ` · backup ${job.id.slice(0, 8)}`;
      await this.create(job, name.slice(0, 100 - suffix.length) + suffix, true);
    }
    while (job.backup!.uris.length < source.length) {
      const start = job.backup!.uris.length;
      await this.playlistBatch(job, job.backup!, source.slice(start, start + 100).map(uri => ({ uri, label: uri })), 'add', 'backup');
    }
    await this.checked(job.backup!);
    job.backupUrl = job.backup!.playlist.url;
    this.save(job);
  }

  private async run(job: Job) {
    await this.reconcile(job);
    if ((job.kind === 'cleanup' || job.kind === 'move') && job.source) {
      const source = job.moveSource ?? job.current!;
      await this.checked(source);
      if (job.kind === 'move' && job.current) await this.checked(job.current);
      await this.backupSource(job, job.source.filter(uri => spotifyUri.test(uri)), source.playlist.name);
      if (job.kind === 'move') {
        if (!job.current && job.destination && 'name' in job.destination) await this.create(job, job.destination.name);
        while (job.todo.length) {
          await this.checked(source);
          await this.playlistBatch(job, job.current!, job.todo.slice(0, 100), 'add');
        }
        while (job.moveRemovals?.length) {
          await this.playlistBatch(job, job.moveSource!, job.moveRemovals.slice(0, 100), 'remove', 'moveSource');
        }
      } else {
        while (job.todo.length) await this.playlistBatch(job, job.current!, job.todo.slice(0, 100), 'remove');
      }
      const review = this.store.get<Review>('review:' + job.review!.id);
      if (review && review.version === job.review!.version) this.store.put('review:' + review.id, { ...review, closed: true });
    } else if (job.kind === 'unlike' && job.direct && job.source) {
      await this.backupSource(job, job.source, 'Liked Songs');
      while (job.todo.length) {
        const batch = job.todo.slice(0, 40);
        const uris = batch.map(item => item.uri);
        await this.send(job, { kind: 'unlike', batch }, () => this.spotify.unlike(uris));
        await this.reconcile(job);
      }
    } else if (job.kind === 'unlike' && job.destination && 'id' in job.destination) {
      while (job.todo.length) {
        const state = await this.spotify.state(job.destination.id);
        const present = new Set(state.tracks.flatMap(aliases));
        const batch = job.todo.slice(0, 40);
        if (batch.some(item => !present.has(item.uri))) throw new Failure('A track is no longer in the destination. Preview the unlike operation again.', 409);
        const uris = batch.map(item => item.uri);
        await this.send(job, { kind: 'unlike', batch }, () => this.spotify.unlike(uris));
        await this.reconcile(job);
      }
    } else {
      if (!job.current && job.destination && 'name' in job.destination) await this.create(job, job.destination.name);
      while (job.todo.length && job.current) await this.playlistBatch(job, job.current, job.todo.slice(0, 100), 'add');
    }
    job.status = 'complete';
    this.save(job);
  }
}
