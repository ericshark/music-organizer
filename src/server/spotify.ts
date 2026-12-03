import type { Playlist, PlaylistState, Track } from '../model.ts';
import { Store } from './store.ts';

export class Failure extends Error {
  constructor(message: string, readonly status = 400, readonly ambiguous = false) {
    super(message);
  }
}

class MissingPlaybackDevice extends Error {}

async function waitForPlaybackDevice(request: () => Promise<unknown>) {
  for (const delay of [0, 300, 700, 1200]) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    try {
      await request();
      return;
    } catch (error) {
      if (!(error instanceof MissingPlaybackDevice)) throw error;
    }
  }
  throw new MissingPlaybackDevice();
}

export type Profile = { account_id: string; id: string; display_name?: string };
export const playbackScopes = ['streaming', 'user-read-email', 'user-read-private', 'user-modify-playback-state'];
export function hasPlayback(token?: Token) {
  const scopes = new Set(token?.scope.split(' '));
  return playbackScopes.every(scope => scopes.has(scope));
}
export type Token = { access_token: string; refresh_token: string; expires_at: number; scope: string };
type RawTrack = {
  uri?: string; name?: string; artists?: { name: string }[];
  album?: { name: string; images?: { url: string }[] };
  show?: { name: string }; images?: { url: string }[];
  duration_ms?: number; external_urls?: { spotify?: string };
  is_local?: boolean; is_playable?: boolean; restrictions?: { reason: string };
  linked_from?: { uri?: string };
};
type RawPlaylist = {
  id: string; name: string; owner: { id: string; display_name?: string };
  collaborative?: boolean; snapshot_id: string;
  items?: { total: number }; tracks?: { total: number };
  images?: { url: string }[]; external_urls?: { spotify?: string };
};
type Page<T> = { items: T[]; next: string | null; total: number };
export const spotifyUri = /^spotify:(track|episode):[A-Za-z0-9]+$/;
export const uriOf = (track: Track) => track.original ?? track.uri;
export const aliases = (track: Track) => [track.uri, track.original].filter((uri): uri is string => Boolean(uri));

function track(raw?: RawTrack | null, local = false, added?: string | null): Track {
  return {
    ...(added ? { added } : {}),
    uri: raw?.uri ?? null,
    original: raw?.linked_from?.uri,
    title: raw?.name ?? 'Unavailable item',
    artist: raw?.artists?.map(artist => artist.name).join(', ') ?? raw?.show?.name ?? '',
    album: raw?.album?.name ?? '',
    duration: raw?.duration_ms ?? 0,
    artwork: raw?.album?.images?.[0]?.url ?? raw?.images?.[0]?.url,
    url: raw?.external_urls?.spotify,
    available: Boolean(raw?.uri && spotifyUri.test(raw.uri) && !local && !raw.is_local && raw.is_playable !== false && !raw.restrictions),
  };
}

export interface MusicService {
  playlists(): Promise<Playlist[]>;
  metadata(id: string): Promise<{ playlist: Playlist; snapshot: string }>;
  state(id: string): Promise<PlaylistState>;
  liked(): Promise<Track[]>;
  likedCount(): Promise<number>;
  search(query: string): Promise<Track[]>;
  create(name: string): Promise<Playlist>;
  add(id: string, uris: string[]): Promise<string>;
  remove(id: string, uris: string[], snapshot: string): Promise<string>;
  contains(uris: string[]): Promise<boolean[]>;
  unlike(uris: string[]): Promise<void>;
}

export class Spotify implements MusicService {
  private refreshTask?: Promise<Token>;
  private blockedUntil = 0;
  private quotaPausedUntil = 0;

  constructor(private store: Store, readonly clientId: string, readonly callback: string) {}

  async exchange(fields: Record<string, string>): Promise<Token> {
    const response = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      body: new URLSearchParams({ ...fields, client_id: this.clientId }),
      signal: AbortSignal.timeout(15_000),
    });
    if (response.status === 400 || response.status === 401) throw new Failure('Spotify authorization expired or was denied. Connect again.', 401);
    if (!response.ok) throw new Failure('Spotify authorization is temporarily unavailable.', 503);
    const data = await response.json();
    return {
      access_token: data.access_token,
      expires_at: Date.now() + data.expires_in * 1000,
      refresh_token: data.refresh_token ?? fields.refresh_token,
      scope: data.scope ?? '',
    };
  }

  private async token(force = false) {
    const token = this.store.get<Token>('token');
    if (!token) throw new Failure('Connect Spotify to continue.', 401);
    if (!force && token.expires_at > Date.now() + 30_000) return token;

    this.refreshTask ??= this.exchange({ grant_type: 'refresh_token', refresh_token: token.refresh_token })
      .then(next => {
        next.scope ||= token.scope;
        this.store.put('token', next);
        return next;
      }).catch(error => {
        if (error instanceof Failure && error.status === 401) this.store.remove('token');
        throw error;
      }).finally(() => { this.refreshTask = undefined; });
    return this.refreshTask;
  }

  private async request<T>(path: string, method = 'GET', body?: unknown, supplied?: Token): Promise<T> {
    const url = new URL(path, 'https://api.spotify.com/v1/');
    if (url.origin !== 'https://api.spotify.com' || !url.pathname.startsWith('/v1/')) {
      throw new Failure('Spotify returned an invalid page link.', 502);
    }
    const initial = supplied ?? await this.token();
    const write = method !== 'GET';
    for (let attempt = 0; attempt < 3; attempt++) {
      if (this.quotaPausedUntil > Date.now()) throw new Failure('Spotify’s developer quota is exhausted. Try again later.', 429);
      const wait = this.blockedUntil - Date.now();
      if (wait > 5_000) throw new Failure(`Spotify is rate limiting requests. Try again in ${Math.ceil(wait / 1000)} seconds.`, 429);
      if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
      const token = attempt > 0 && !supplied ? await this.token() : initial;
      let response: Response;
      try {
        response = await fetch(url, {
          method, signal: AbortSignal.timeout(15_000), redirect: 'error',
          headers: { Authorization: `Bearer ${token.access_token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
          body: body ? JSON.stringify(body) : undefined,
        });
      } catch {
        throw new Failure('Spotify did not respond. Check your connection.', 503, write);
      }
      if (response.status === 401 && !supplied && attempt === 0) {
        await this.token(true);
        continue;
      }
      if (response.status === 429) {
        const data = await response.json().catch(() => null);
        const seconds = Number(response.headers.get('retry-after') ?? 0);
        if (data?.error?.reason === 'QUOTA_EXCEEDED') {
          const waitSeconds = Math.max(60, Number.isFinite(seconds) && seconds > 0 ? seconds : 0);
          this.quotaPausedUntil = Date.now() + waitSeconds * 1000;
          const hint = Number.isFinite(seconds) && seconds > 0
            ? seconds >= 120 ? `Try again in about ${Math.ceil(seconds / 60)} minutes.` : `Try again in ${Math.ceil(seconds)} seconds.`
            : 'Try again later.';
          throw new Failure(`Spotify’s developer quota is exhausted. ${hint}`, 429);
        }
        this.blockedUntil = Date.now() + Math.max(1, Number.isFinite(seconds) && seconds > 0 ? seconds : 1) * 1000;
        if (attempt < 2) continue;
        throw new Failure('Spotify is rate limiting requests. Try again later.', 429);
      }
      if (response.status === 404 && (url.pathname === '/v1/me/player' || url.pathname === '/v1/me/player/play')) {
        const data = await response.json().catch(() => null);
        const reason = data?.error?.reason;
        const message = data?.error?.message;
        const missingDevice = (typeof reason === 'string' && ['NO_ACTIVE_DEVICE', 'DEVICE_NOT_FOUND', 'UNKNOWN_DEVICE'].includes(reason))
          || (typeof message === 'string' && /no active device|device not found|device (?:is )?unavailable/i.test(message));
        if (missingDevice) throw new MissingPlaybackDevice();
        throw new Failure('Spotify could not find this track for browser playback. Try opening it in Spotify.', 404);
      }
      if (response.status === 403) {
        const data = await response.json().catch(() => null);
        const reason = data?.error?.reason;
        if (url.pathname.startsWith('/v1/me/player') && reason === 'PREMIUM_REQUIRED') {
          throw new Failure('Browser playback requires a Spotify Premium account.', 403);
        }
        if (url.pathname.startsWith('/v1/me/player') && typeof data?.error?.message === 'string') {
          throw new Failure(`Spotify blocked playback (${data.error.message}). Try again or open the track in Spotify.`, 403);
        }
        throw new Failure('Spotify denied access. Check playlist access, app permissions, or the Developer Dashboard allowlist.', 403);
      }
      if (!response.ok) throw new Failure(`Spotify returned HTTP ${response.status}.`, response.status, write && response.status >= 500);
      try {
        const body = await response.text();
        return (body ? JSON.parse(body) : undefined) as T;
      } catch {
        throw new Failure('Spotify returned an unreadable response.', 502, write);
      }
    }
    throw new Failure('Spotify could not complete the request.', 503);
  }

  async profile(token: Token): Promise<Profile> {
    const { account_id, id, display_name } = await this.request<Profile>('me', 'GET', undefined, token);
    return { account_id, id, display_name };
  }

  /** Reads every page. When Spotify reports a total, the remaining pages load in parallel by offset. */
  private async pages<T>(path: string) {
    const first: Page<T> = await this.request<Page<T>>(path);
    const all: T[] = [...first.items];
    const limit = Number(new URL(path, 'https://api.spotify.com/v1/').searchParams.get('limit')) || first.items.length;
    if (first.next && typeof first.total === 'number' && limit > 0) {
      const offsets: number[] = [];
      for (let offset = first.items.length; offset < first.total; offset += limit) offsets.push(offset);
      const results: T[][] = new Array(offsets.length);
      let cursor = 0;
      const worker = async () => {
        while (cursor < offsets.length) {
          const index = cursor++;
          const url = new URL(path, 'https://api.spotify.com/v1/');
          url.searchParams.set('offset', String(offsets[index]));
          results[index] = (await this.request<Page<T>>(url.href)).items;
        }
      };
      await Promise.all(Array.from({ length: Math.min(4, offsets.length) }, worker));
      for (const items of results) all.push(...items);
      return all;
    }
    const seen = new Set<string>([path]);
    let next = first.next;
    while (next) {
      if (seen.has(next)) throw new Failure('Spotify returned a repeated page.', 502);
      seen.add(next);
      const page: Page<T> = await this.request<Page<T>>(next);
      all.push(...page.items);
      next = page.next;
    }
    return all;
  }

  private summary(raw: RawPlaylist): Playlist {
    const owned = this.store.get<Profile>('profile')?.id === raw.owner.id;
    return {
      id: raw.id, name: raw.name, owner: raw.owner.display_name ?? raw.owner.id,
      access: owned ? 'owned' : raw.collaborative ? 'collaborative' : 'followed',
      total: (raw.items ?? raw.tracks)?.total, artwork: raw.images?.[0]?.url,
      url: raw.external_urls?.spotify ?? `https://open.spotify.com/playlist/${raw.id}`,
    };
  }

  async playlists() {
    return (await this.pages<RawPlaylist>('me/playlists?limit=50')).map(raw => this.summary(raw));
  }

  async metadata(id: string) {
    const raw = await this.request<RawPlaylist>(`playlists/${encodeURIComponent(id)}`);
    return { playlist: this.summary(raw), snapshot: raw.snapshot_id };
  }

  async state(id: string): Promise<PlaylistState> {
    // The playlist details and the first pages load together; the second details read catches edits made meanwhile.
    const [before, items] = await Promise.all([
      this.metadata(id),
      this.pages<{ item?: RawTrack; track?: RawTrack; is_local?: boolean; added_at?: string | null } | null>(
        `playlists/${encodeURIComponent(id)}/items?limit=50&additional_types=track,episode`,
      ).catch((error: unknown) => error instanceof Error ? error : new Error(String(error))),
    ]);
    if (before.playlist.access === 'followed') throw new Failure('Spotify limits playlist contents to owners and collaborators.', 403);
    if (items instanceof Error) throw items;
    const after = await this.metadata(id);
    if (before.snapshot !== after.snapshot) throw new Failure('The playlist changed while loading. Try again.', 409);
    return { ...after, tracks: items.map(item => track(item?.item ?? item?.track, item?.is_local, item?.added_at)) };
  }

  async liked() {
    return (await this.pages<{ track?: RawTrack; added_at?: string }>('me/tracks?limit=50')).map(item => track(item.track, false, item.added_at));
  }

  async likedCount() {
    return (await this.request<Page<unknown>>('me/tracks?limit=1')).total;
  }

  async playbackToken() {
    const token = await this.token();
    if (!hasPlayback(token)) throw new Failure('Enable browser playback to continue.', 403);
    return token.access_token;
  }

  async startPlayback(device: string, uri: string) {
    const token = await this.token();
    if (!hasPlayback(token)) throw new Failure('Enable browser playback to continue.', 403);
    const play = () => this.request(`me/player/play?${new URLSearchParams({ device_id: device })}`, 'PUT', { uris: [uri] });
    try {
      await play();
    } catch (error) {
      if (!(error instanceof MissingPlaybackDevice)) throw error;
      try {
        await waitForPlaybackDevice(() => this.request('me/player', 'PUT', { device_ids: [device], play: false }));
        await waitForPlaybackDevice(play);
      } catch (retryError) {
        if (!(retryError instanceof MissingPlaybackDevice)) throw retryError;
        throw new Failure('Spotify could not reach this browser player. Reload the playlist to reconnect or open the track in Spotify.', 409);
      }
    }
  }

  async search(query: string) {
    const params = new URLSearchParams({ q: query, type: 'track', limit: '10' });
    return (await this.request<{ tracks: Page<RawTrack> }>(`search?${params}`)).tracks.items.map(item => track(item));
  }

  async create(name: string) {
    return this.summary(await this.request<RawPlaylist>('me/playlists', 'POST', { name, public: false }));
  }

  async add(id: string, uris: string[]) {
    return (await this.request<{ snapshot_id: string }>(`playlists/${encodeURIComponent(id)}/items`, 'POST', { uris })).snapshot_id;
  }

  async remove(id: string, uris: string[], snapshot: string) {
    return (await this.request<{ snapshot_id: string }>(`playlists/${encodeURIComponent(id)}/items`, 'DELETE', {
      items: uris.map(uri => ({ uri })), snapshot_id: snapshot,
    })).snapshot_id;
  }

  async contains(uris: string[]) {
    return this.request<boolean[]>(`me/library/contains?${new URLSearchParams({ uris: uris.join(',') })}`);
  }

  async unlike(uris: string[]) {
    await this.request(`me/library?${new URLSearchParams({ uris: uris.join(',') })}`, 'DELETE');
  }
}
