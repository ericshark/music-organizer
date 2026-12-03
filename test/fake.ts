import type { Playlist, Track } from '../src/model.ts';
import { Failure, type MusicService } from '../src/server/spotify.ts';
import { Store } from '../src/server/store.ts';

export function fakeTrack(index: number, title = 'Track ' + index): Track {
  return {
    uri: 'spotify:track:T' + index, title, artist: 'Test Artist', album: 'Test Album',
    duration: 180_000, available: true, url: 'https://open.spotify.com/track/T' + index,
  };
}

export function testStore(file = ':memory:') {
  const store = new Store(file);
  if (!store.get('token')) {
    store.put('token', { access_token: 'fixture', refresh_token: 'fixture', scope: 'user-library-modify', expires_at: Date.now() + 3600_000 });
    store.put('profile', { account_id: 'fixture', id: 'fixture', display_name: 'Test Listener' });
  }
  return store;
}

export class FakeSpotify implements MusicService {
  readonly saved = new Set(Array.from({ length: 50 }, (_, index) => fakeTrack(index + 1).uri!));
  readonly events: string[] = [];
  private readonly catalog = new Map(Array.from({ length: 510 }, (_, index) => [fakeTrack(index + 1).uri!, fakeTrack(index + 1)]));
  readonly records = new Map<string, { playlist: Playlist; revision: number; tracks: Track[] }>();
  loseAddResponse = false;
  loseAddResponseFor?: string;
  loseRemoveResponse = false;
  lostCreateResponse = false;
  /** Number of reads after each write that still return the old contents, like Spotify's read delay. */
  readLag = 0;
  private stale = new Map<string, { left: number; tracks: Track[]; revision: number }>();
  ambiguous = false;
  searchResults?: Track[];

  constructor(total = 405) {
    this.insert('source', 'Listening queue', Array.from({ length: total }, (_, index) => fakeTrack(index + 1)));
    this.insert('dest', 'Weekend mix', [fakeTrack(2)]);
  }

  insert(id: string, name: string, tracks: Track[] = []) {
    const playlist: Playlist = { id, name, owner: 'Test Listener', access: 'owned', url: 'https://open.spotify.com/playlist/' + id };
    this.records.set(id, { playlist, revision: 0, tracks });
    return playlist;
  }

  record(id: string) {
    const record = this.records.get(id);
    if (!record) throw new Failure('Playlist missing.', 404);
    return record;
  }

  async playlists() {
    return [...this.records.values()].map(record => ({ ...record.playlist, total: record.tracks.length }));
  }

  async metadata(id: string) {
    const record = this.record(id);
    const stale = this.stale.get(id);
    return { playlist: record.playlist, snapshot: id + '-' + (stale?.left ? stale.revision : record.revision) };
  }

  async state(id: string) {
    const stale = this.stale.get(id);
    if (stale?.left) {
      stale.left--;
      return { playlist: this.record(id).playlist, snapshot: id + '-' + stale.revision, tracks: structuredClone(stale.tracks) };
    }
    return { ...await this.metadata(id), tracks: structuredClone(this.record(id).tracks) };
  }

  /** Ends any read delay, as Spotify eventually shows every write. */
  catchUp() { this.readLag = 0; this.stale.clear(); }

  private lag(id: string) {
    const record = this.record(id);
    if (this.readLag) this.stale.set(id, { left: this.readLag, tracks: structuredClone(record.tracks), revision: record.revision });
  }

  async liked() { return [...this.saved].map(uri => this.catalog.get(uri)!); }
  async likedCount() { return this.saved.size; }
  async search(query: string) {
    if (this.searchResults) return this.searchResults;
    const index = Number(query.match(/track\s+(\d+)/i)?.[1]);
    return index ? [fakeTrack(index), fakeTrack(500, 'Track ' + index + ' - Live')] : [];
  }

  async create(name: string) {
    const id = 'playlist' + this.records.size;
    this.events.push('create:' + id);
    const playlist = this.insert(id, name);
    if (this.lostCreateResponse) throw new Failure('Creation timed out.', 503, true);
    return playlist;
  }

  async add(id: string, uris: string[]) {
    this.events.push('add:' + id);
    const record = this.record(id);
    this.lag(id);
    record.tracks.push(...uris.map(uri => this.catalog.get(uri)!));
    record.revision++;
    if (this.loseAddResponse || this.loseAddResponseFor === id) {
      this.loseAddResponse = false;
      this.loseAddResponseFor = undefined;
      throw new Failure('Response vanished.', 503, true);
    }
    return id + '-' + record.revision;
  }

  async remove(id: string, uris: string[], snapshot: string) {
    const record = this.record(id);
    if (id + '-' + record.revision !== snapshot) throw new Failure('Snapshot conflict.', 409);
    this.events.push('remove:' + id);
    this.lag(id);
    record.tracks = record.tracks.filter(track => !uris.includes(track.uri!));
    record.revision++;
    if (this.loseRemoveResponse) {
      this.loseRemoveResponse = false;
      throw new Failure('Response vanished.', 503, true);
    }
    return id + '-' + record.revision;
  }

  async contains(uris: string[]) { return uris.map(uri => this.saved.has(uri)); }
  async unlike(uris: string[]) {
    this.events.push('unlike');
    for (const uri of uris) this.saved.delete(uri);
  }
}
