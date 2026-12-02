import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import {
  ArrowDown, ArrowLeft, ArrowRightLeft, ArrowUp, ArrowUpRight, Clock3, Headphones, Heart, HeartOff, ListMusic, Pause, Play, Search, Trash2, X,
} from 'lucide-react';
import type { Operation, Playlist, Review, Track } from '../model.ts';
import { api, Artwork, DestinationPicker, duration, ErrorNote, useAction, type Destination } from './ui.tsx';
import { PlaylistPlayer, spotifyTrack, usePlaylistPlayback } from './playback.tsx';

type Liked = { read: string; tracks: Track[] };
type Source =
  | { kind: 'playlist'; review: Review }
  | { kind: 'liked'; liked: Liked };
type Props = {
  playlists: Playlist[]; initial: URLSearchParams; canPlay: boolean; canUnlike: boolean;
  onPreview: (operation: Operation) => void; go: (path: string) => void;
};
type Direction = 'asc' | 'desc';
type TrackSort = 'added' | 'order' | 'title' | 'artist' | 'album' | 'duration';

const librarySorts = { name: 'Name', tracks: 'Number of songs', spotify: 'Spotify order' } as const;
const trackSorts: Record<TrackSort, string> = {
  added: 'Date added', order: 'Playlist order', title: 'Title', artist: 'Artist', album: 'Album', duration: 'Length',
};
const plural = (count: number, word: string) => `${count.toLocaleString()} ${word}${count === 1 ? '' : 's'}`;
const dateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const shortDate = (iso?: string) => iso ? dateFormat.format(new Date(iso)) : '—';
function totalLength(tracks: Track[]) {
  const minutes = Math.round(tracks.reduce((sum, track) => sum + track.duration, 0) / 60_000);
  return minutes >= 60 ? `${Math.floor(minutes / 60)} hr ${minutes % 60} min` : `${minutes} min`;
}
function stored<T extends string>(key: string, fallback: T, allowed: readonly string[]): T {
  const value = localStorage.getItem(key);
  return value && allowed.includes(value) ? value as T : fallback;
}

export function LibraryPage(props: Props) {
  const { initial } = props;
  const [source, setSource] = useState<Source>();
  const action = useAction();

  function openPlaylist(key: string, resume = false) {
    void action.run(async () => {
      // Opening from the library always reads Spotify again so dates and order are current.
      const review = resume ? await api<Review>('/reviews/' + key) : await api<Review>('/reviews', 'POST', { playlist: key, fresh: true });
      setSource({ kind: 'playlist', review });
      window.history.replaceState(null, '', '/review?draft=' + review.id);
    });
  }
  function openLiked() {
    void action.run(async () => {
      setSource({ kind: 'liked', liked: await api<Liked>('/liked') });
      window.history.replaceState(null, '', '/review?liked=1');
    });
  }

  useEffect(() => {
    if (initial.get('liked')) openLiked();
    else if (initial.get('draft')) openPlaylist(initial.get('draft')!, true);
    else if (initial.get('playlist')) openPlaylist(initial.get('playlist')!);
    // The URL is read once when the page opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Reload the open list after an operation changes it in Spotify.
  const reload = useEffectEvent((event: Event) => {
    const detail = (event as CustomEvent<{ reviewId?: string; kind: Operation['kind'] }>).detail;
    if (source?.kind === 'playlist' && detail.reviewId === source.review.id) openPlaylist(source.review.source.playlist.id);
    if (source?.kind === 'liked' && detail.kind === 'unlike') openLiked();
  });
  useEffect(() => {
    const handler = (event: Event) => reload(event);
    window.addEventListener('spotify-operation-complete', handler);
    return () => window.removeEventListener('spotify-operation-complete', handler);
  }, []);

  if (source) return <TrackView {...props} key={source.kind === 'liked' ? 'liked:' + source.liked.read : source.review.id + source.review.version}
    source={source} error={action.error} busy={action.busy}
    refresh={() => source.kind === 'liked' ? openLiked() : openPlaylist(source.review.source.playlist.id)} />;
  return <Shelf playlists={props.playlists} error={action.error} busy={action.busy} openLiked={openLiked} openPlaylist={id => openPlaylist(id)} />;
}

function DirectionButton({ value, onChange, label }: { value: Direction; onChange: (value: Direction) => void; label: string }) {
  return <button className="direction" aria-label={`${label}: ${value === 'asc' ? 'ascending' : 'descending'}`}
    title={value === 'asc' ? 'Ascending' : 'Descending'} onClick={() => onChange(value === 'asc' ? 'desc' : 'asc')}>
    {value === 'asc' ? <ArrowUp size={16} /> : <ArrowDown size={16} />}
  </button>;
}

function Shelf({ playlists, error, busy, openLiked, openPlaylist }: {
  playlists: Playlist[]; error: string; busy: boolean; openLiked: () => void; openPlaylist: (id: string) => void;
}) {
  const [sort, setSort] = useState(() => stored<keyof typeof librarySorts>('library-sort', 'name', Object.keys(librarySorts)));
  const [direction, setDirection] = useState(() => stored<Direction>('library-direction', 'asc', ['asc', 'desc']));
  const [query, setQuery] = useState('');
  const [likedCount, setLikedCount] = useState<number>();
  useEffect(() => { void api<{ count: number }>('/liked/count').then(result => setLikedCount(result.count)).catch(() => {}); }, []);
  useEffect(() => { localStorage.setItem('library-sort', sort); localStorage.setItem('library-direction', direction); }, [sort, direction]);

  const all = playlists.filter(playlist => playlist.access === 'owned');
  const owned = all.map((playlist, index) => ({ playlist, index })).filter(({ playlist }) => playlist.name.toLowerCase().includes(query.toLowerCase()));
  const sign = direction === 'asc' ? 1 : -1;
  owned.sort((a, b) => sign * (sort === 'tracks' ? (a.playlist.total ?? 0) - (b.playlist.total ?? 0)
    : sort === 'name' ? a.playlist.name.localeCompare(b.playlist.name, undefined, { sensitivity: 'base', numeric: true }) : a.index - b.index));
  const showLiked = 'liked songs'.includes(query.toLowerCase().trim());

  return <div className="library">
    <header className="page-head">
      <div>
        <h1>Library</h1>
        <p>{plural(all.length + 1, 'playlist')}{likedCount === undefined ? '' : ` · ${plural(likedCount, 'liked song')}`}</p>
      </div>
    </header>
    <div className="toolbar-card">
      <label className="search"><span className="sr-only">Search playlists</span><Search size={16} aria-hidden="true" />
        <input value={query} placeholder="Search playlists" onChange={event => setQuery(event.target.value)} /></label>
      <div className="sort-group">
        <label className="inline-label" htmlFor="library-sort">Sort by</label>
        <select id="library-sort" aria-label="Sort playlists" value={sort} onChange={event => setSort(event.target.value as keyof typeof librarySorts)}>
          {Object.entries(librarySorts).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
        </select>
        <DirectionButton value={direction} onChange={setDirection} label="Playlist sort direction" />
      </div>
    </div>
    <ErrorNote error={error} />
    {busy && <p className="status" role="status">Opening…</p>}
    <div className="shelf" aria-label="Your playlists">
      {showLiked && <button className="cover-card" disabled={busy} onClick={openLiked}>
        <span className="art large liked-art"><Heart aria-hidden="true" /></span>
        <span className="cover-label"><strong>Liked Songs</strong><small>{likedCount === undefined ? 'Your saved songs' : plural(likedCount, 'song')}</small></span>
      </button>}
      {owned.map(({ playlist }) => <button className="cover-card" key={playlist.id} disabled={busy} onClick={() => openPlaylist(playlist.id)}>
        <Artwork src={playlist.artwork} size="large" />
        <span className="cover-label"><strong>{playlist.name}</strong>
          <small>{playlist.total === undefined ? 'Playlist' : plural(playlist.total, 'song')}</small></span>
      </button>)}
    </div>
    {!owned.length && !showLiked && <p className="status">No playlists match “{query}”.</p>}
  </div>;
}

function TrackView({ source, playlists, canPlay, canUnlike, onPreview, go, error, busy, refresh }: Props & {
  source: Source; error: string; busy: boolean; refresh: () => void;
}) {
  const liked = source.kind === 'liked';
  const tracks = liked ? source.liked.tracks : source.review.source.tracks;
  const playlist = liked ? undefined : source.review.source.playlist;
  const closed = !liked && source.review.closed;
  const sortKey = liked ? 'liked' : 'playlist';
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState(() => stored<TrackSort>(`${sortKey}-sort`, liked ? 'added' : 'order', Object.keys(trackSorts)));
  const [direction, setDirection] = useState(() => stored<Direction>(`${sortKey}-direction`, liked ? 'desc' : 'asc', ['asc', 'desc']));
  const [playing, setPlaying] = useState<number>();
  const [moving, setMoving] = useState(false);
  const [destination, setDestination] = useState<Destination>({ name: '' });
  const action = useAction();
  // When a song ends, the player continues with the next song in the list as shown.
  const advance = useRef<() => boolean>(() => false);
  const playback = usePlaylistPlayback(canPlay, () => advance.current());
  const enableUrl = '/auth/spotify?playback=1' + (liked ? '&liked=1' : '&review=' + source.review.id);
  useEffect(() => { localStorage.setItem(`${sortKey}-sort`, sort); localStorage.setItem(`${sortKey}-direction`, direction); }, [sortKey, sort, direction]);

  const repeated = useMemo(() => {
    const counts = new Map<string, number>();
    for (const track of tracks) {
      const uri = track.original ?? track.uri;
      if (uri) counts.set(uri, (counts.get(uri) ?? 0) + 1);
    }
    return counts;
  }, [tracks]);
  // Liked Songs arrive newest first; playlists arrive oldest first.
  const addedRank = (track: Track, index: number) => track.added ? Date.parse(track.added) : liked ? -index : index;
  const lastAdded = useMemo(() => tracks.reduce<string | undefined>((latest, track) => track.added && (!latest || track.added > latest) ? track.added : latest, undefined), [tracks]);

  const needle = query.toLowerCase();
  const rows = tracks.map((track, index) => ({ track, index }))
    .filter(({ track }) => `${track.title} ${track.artist} ${track.album}`.toLowerCase().includes(needle));
  const sign = direction === 'asc' ? 1 : -1;
  rows.sort((a, b) => sign * (
    sort === 'order' ? a.index - b.index
      : sort === 'added' ? addedRank(a.track, a.index) - addedRank(b.track, b.index) || a.index - b.index
        : sort === 'duration' ? a.track.duration - b.track.duration
          : a.track[sort].localeCompare(b.track[sort], undefined, { sensitivity: 'base', numeric: true })));
  function sortBy(next: TrackSort) {
    if (next === sort) setDirection(direction === 'asc' ? 'desc' : 'asc');
    else { setSort(next); setDirection(next === 'added' ? 'desc' : 'asc'); }
  }
  const header = (key: TrackSort, label: string, className: string) => <span className={className}>
    <button onClick={() => sortBy(key)} data-active={sort === key} aria-label={`Sort by ${label === '#' ? 'playlist order' : label.toLowerCase()}`}>{label}
      {sort === key && (direction === 'asc' ? <ArrowUp size={13} aria-hidden="true" /> : <ArrowDown size={13} aria-hidden="true" />)}</button>
  </span>;

  function select(indices: number[], checked: boolean) {
    setSelected(previous => {
      const next = new Set(previous);
      for (const index of indices) checked ? next.add(index) : next.delete(index);
      return next;
    });
  }
  const playable = (track: Track) => track.available && Boolean(spotifyTrack(track));
  function play(index: number) {
    const uri = spotifyTrack(tracks[index])?.[0];
    if (!uri) return;
    setPlaying(index);
    if (canPlay) playback.play(uri);
  }
  // Previous and next follow the list as it is currently searched and sorted.
  const visible = rows.filter(row => playable(row.track)).map(row => row.index);
  const queue = playing !== undefined && visible.includes(playing) ? visible : tracks.flatMap((track, index) => playable(track) ? [index] : []);
  const at = playing === undefined ? -1 : queue.indexOf(playing);
  const previousTrack = at > 0 ? queue[at - 1] : undefined;
  const nextTrack = at >= 0 && at < queue.length - 1 ? queue[at + 1] : undefined;
  advance.current = () => {
    if (nextTrack === undefined) return false;
    play(nextTrack);
    return true;
  };
  const waiting = canPlay && !playback.ready && !playback.fallback;

  const chosen = [...selected].sort((a, b) => a - b);
  const allVisible = rows.length > 0 && rows.every(row => selected.has(row.index));
  function preview(kind: 'remove' | 'move') {
    void action.run(async () => {
      const target = kind === 'move' ? destination : undefined;
      const operation = liked
        ? await api<Operation>(kind === 'move' ? '/copy/preview' : '/liked/unlike-preview', 'POST',
          { read: source.liked.read, indices: chosen, ...(target ? { destination: target } : {}) })
        : await api<Operation>('/reviews/' + source.review.id + '/preview', 'POST', { indices: chosen, destination: target });
      setMoving(false);
      onPreview(operation);
    });
  }

  const title = liked ? 'Liked Songs' : playlist!.name;
  const shownError = action.error || error;
  return <div className={'workspace' + (playing !== undefined ? ' with-player' : '')}>
    <aside className="pane source-pane" aria-label="Playlist">
      <div className="pane-head">
        <a className="back" href="/review" onClick={event => { event.preventDefault(); go('/review'); }}><ArrowLeft size={16} /> Library</a>
      </div>
      <div className="source-body">
        {liked ? <span className="art large liked-art"><Heart aria-hidden="true" /></span>
          : <Artwork src={playlist!.artwork} href={playlist!.url} size="large" />}
        <h1>{title}</h1>
        {closed && <p className="badge">Changes applied</p>}
        <dl className="facts">
          <div><dt>Songs</dt><dd>{tracks.length.toLocaleString()}</dd></div>
          <div><dt>Length</dt><dd>{totalLength(tracks)}</dd></div>
          <div><dt>{liked ? 'Last liked' : 'Last added'}</dt><dd>{shortDate(lastAdded)}</dd></div>
        </dl>
        <div className="source-links">
          {playlist && <a className="secondary" href={playlist.url} target="_blank" rel="noreferrer">Open in Spotify <ArrowUpRight size={15} /></a>}
          {!canPlay && <a className="text-link" href={enableUrl}><Headphones size={14} /> Enable browser playback</a>}
        </div>
      </div>
    </aside>

    <section className="pane tracks-pane" aria-label={title + ' songs'}>
      <div className="tracks-sticky">
        <div className="track-tools">
          <label className="search"><span className="sr-only">Search songs</span><Search size={16} aria-hidden="true" />
            <input value={query} placeholder={`Search ${plural(tracks.length, 'song')}`} onChange={event => setQuery(event.target.value)} /></label>
          <div className="sort-group">
            <label className="inline-label" htmlFor="track-sort">Sort by</label>
            <select id="track-sort" aria-label="Sort songs" value={sort} onChange={event => sortBy(event.target.value as TrackSort)}>
              {Object.entries(trackSorts).map(([value, name]) => <option key={value} value={value}>
                {liked && value === 'added' ? 'Date liked' : liked && value === 'order' ? 'Spotify order' : name}</option>)}
            </select>
            <DirectionButton value={direction} onChange={setDirection} label="Song sort direction" />
          </div>
        </div>
        <div className="track-head">
          <span><input type="checkbox" aria-label="Select all songs" disabled={!rows.length || closed} checked={allVisible}
            onChange={event => select(rows.map(row => row.index), event.target.checked)} /></span>
          {header('order', '#', 'col-index')}
          <span aria-hidden="true" />
          {header('title', 'Title', 'col-title')}
          {header('album', 'Album', 'col-album')}
          {header('added', liked ? 'Date liked' : 'Date added', 'col-added')}
          <span className="col-time">
            <button onClick={() => sortBy('duration')} data-active={sort === 'duration'} aria-label="Sort by length"><Clock3 size={14} />
              {sort === 'duration' && (direction === 'asc' ? <ArrowUp size={13} aria-hidden="true" /> : <ArrowDown size={13} aria-hidden="true" />)}</button>
          </span>
        </div>
      </div>
      <ErrorNote error={shownError} />
      {shownError && <button className="ghost" onClick={refresh}>Reload {title}</button>}
      {waiting && <p className="status" role="status">Connecting Spotify player…</p>}
      <ol className="track-list">
        {rows.map(({ track, index }) => {
          const isPlaying = playing === index;
          const isSelected = selected.has(index);
          const sounding = isPlaying && canPlay && !playback.paused;
          return <li key={index} className="track-row" data-selected={isSelected} data-playing={isPlaying} data-unavailable={!track.available}
            onClick={event => {
              if (closed || (event.target as HTMLElement).closest('button, a, input, label')) return;
              select([index], !isSelected);
            }}>
            <input type="checkbox" aria-label={`Select ${track.title} at ${index + 1}`} disabled={closed} checked={isSelected}
              onChange={event => select([index], event.target.checked)} />
            <span className="col-index">{index + 1}</span>
            <button className="play" disabled={!playable(track) || waiting} aria-pressed={isPlaying}
              title={playable(track) ? undefined : 'Unavailable for playback'} aria-label={`${sounding ? 'Pause' : 'Play'} ${track.title}`}
              onClick={() => isPlaying && canPlay && playback.loaded === spotifyTrack(track)?.[0] ? playback.toggle() : play(index)}>
              <Artwork src={track.artwork} />
              <span className="play-icon">{sounding ? <Pause size={16} /> : <Play size={16} />}</span>
            </button>
            <span className="track-text col-title">
              <strong>{track.title}</strong>
              <small>{track.artist || '—'}
                {(repeated.get(track.original ?? track.uri ?? '') ?? 0) > 1 && <em className="flag">Repeated</em>}
                {!track.available && <em className="flag">Unavailable</em>}</small>
            </span>
            <span className="col-album">{track.album}</span>
            <span className="col-added">{shortDate(track.added)}</span>
            <span className="col-time">{duration(track.duration)}</span>
          </li>;
        })}
      </ol>
      {!rows.length && <p className="status">{tracks.length ? 'No songs match your search.' : `${title} is empty.`}</p>}
    </section>

    <aside className="pane selection-pane" aria-label="Selected songs">
      <header className="pane-head selection-head">
        <h2>Selected <span className="count">{selected.size}</span></h2>
        {selected.size > 0 && <button className="ghost small" onClick={() => setSelected(new Set())}>Clear</button>}
      </header>
      {selected.size ? <ul className="selection-list">
        {chosen.map(index => <li key={index}>
          <Artwork src={tracks[index].artwork} />
          <span className="track-text"><strong>{tracks[index].title}</strong><small>{tracks[index].artist}</small></span>
          <button className="icon small" aria-label={`Unselect ${tracks[index].title}`} onClick={() => select([index], false)}><X size={14} /></button>
        </li>)}
      </ul> : <div className="selection-empty">
        <ListMusic size={28} aria-hidden="true" />
        <p>{closed ? 'Changes to this playlist are applied. Reload it to keep editing.' : 'Check songs in the list to collect them here.'}</p>
      </div>}
      <div className="selection-actions">
        <ErrorNote error={action.error} />
        {moving ? <div className="move-form">
          <DestinationPicker playlists={playlists.filter(item => item.id !== playlist?.id)} value={destination} onChange={setDestination} />
          <div className="row">
            <button className="ghost" onClick={() => setMoving(false)}>Cancel</button>
            <button className="primary" disabled={action.busy || !selected.size || ('name' in destination && !destination.name.trim())}
              onClick={() => preview('move')}>{liked ? 'Preview copy' : 'Preview move'}</button>
          </div>
        </div> : <>
          <button className="primary" disabled={busy || action.busy || closed || !selected.size}
            onClick={() => { setDestination({ name: '' }); setMoving(true); }}><ArrowRightLeft size={16} /> Move to playlist</button>
          {liked && !canUnlike
            ? <a className="secondary" href="/auth/spotify?unlike=1&liked=1"><HeartOff size={16} /> Allow unliking songs</a>
            : <button className="danger-outline" disabled={busy || action.busy || closed || !selected.size} onClick={() => preview('remove')}>
              {liked ? <><HeartOff size={16} /> Unlike selected</> : <><Trash2 size={16} /> Remove selected</>}</button>}
          <p className="fine-print">{liked
            ? 'Move copies songs to a playlist, then lets you unlike them. Unlike saves a backup playlist first.'
            : 'A private backup of this playlist is saved before anything is removed.'}</p>
        </>}
      </div>
    </aside>

    {playing !== undefined && tracks[playing] && <PlaylistPlayer track={tracks[playing]} enabled={canPlay} enableUrl={enableUrl}
      playback={playback} close={() => { playback.close(); setPlaying(undefined); }}
      onPrevious={previousTrack === undefined ? undefined : () => play(previousTrack)}
      onNext={nextTrack === undefined ? undefined : () => play(nextTrack)} onRetry={() => play(playing)}
      selected={selected.has(playing)} onSelect={closed ? undefined : checked => select([playing], checked)} />}
  </div>;
}
