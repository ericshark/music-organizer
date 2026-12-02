import { useEffect, useEffectEvent, useMemo, useState, type RefObject } from 'react';
import {
  ArrowDown, ArrowLeft, ArrowRightLeft, ArrowUp, ArrowUpRight, Check, ChevronLeft, ChevronRight, Clock3, Headphones, Heart, HeartOff,
  List, ListMusic, Pause, Play, Search, Square, Trash2, X,
} from 'lucide-react';
import type { Operation, Playlist, Review, Track } from '../model.ts';
import { api, Artwork, DestinationPicker, duration, ErrorNote, useAction, type Destination } from './ui.tsx';
import { PlaylistPlayer, spotifyTrack, type Playback } from './playback.tsx';
import { ProgressCard } from './operations.tsx';

type Liked = { read: string; tracks: Track[] };
type Source =
  | { kind: 'playlist'; review: Review }
  | { kind: 'liked'; liked: Liked };
type Opening = { liked: boolean; playlist?: Playlist; key: string };
type Props = {
  playlists: Playlist[]; initial: URLSearchParams; canPlay: boolean; canUnlike: boolean;
  onPreview: (operation: Operation) => void; go: (path: string) => void;
  playback: Playback; advance: RefObject<() => boolean>;
  active?: Operation; onViewActive: () => void; onDismissActive: () => void;
};
type Direction = 'asc' | 'desc';
type TrackSort = 'added' | 'order' | 'title' | 'artist' | 'album' | 'duration';
type View = 'list' | 'single';
/** A song in the open list. The URI finds it again after the list reloads and positions shift. */
type Pointer = { index: number; uri: string };

const librarySorts = { name: 'Name', tracks: 'Number of songs', spotify: 'Spotify order' } as const;
const trackSorts: Record<TrackSort, string> = {
  added: 'Date added', order: 'Playlist order', title: 'Title', artist: 'Artist', album: 'Album', duration: 'Length',
};
const plural = (count: number, word: string) => `${count.toLocaleString()} ${word}${count === 1 ? '' : 's'}`;
const dateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const shortDate = (iso?: string) => iso ? dateFormat.format(new Date(iso)) : '—';
const keyOf = (track?: Track) => track ? track.original ?? track.uri ?? `${track.title}|${track.artist}` : '';
function totalLength(tracks: Track[]) {
  const minutes = Math.round(tracks.reduce((sum, track) => sum + track.duration, 0) / 60_000);
  return minutes >= 60 ? `${Math.floor(minutes / 60)} hr ${minutes % 60} min` : `${minutes} min`;
}
function stored<T extends string>(key: string, fallback: T, allowed: readonly string[]): T {
  const value = localStorage.getItem(key);
  return value && allowed.includes(value) ? value as T : fallback;
}
function locate(tracks: Track[], pointer?: Pointer) {
  if (!pointer) return undefined;
  if (keyOf(tracks[pointer.index]) === pointer.uri) return pointer.index;
  const index = tracks.findIndex(track => keyOf(track) === pointer.uri);
  return index < 0 ? undefined : index;
}

export function LibraryPage(props: Props) {
  const { initial, playlists } = props;
  const [source, setSource] = useState<Source>();
  const [opening, setOpening] = useState<Opening>();
  const action = useAction();

  function openPlaylist(key: string, resume = false) {
    // The view opens at once with what the library already knows; songs fill in when Spotify answers.
    setOpening({ liked: false, key, playlist: playlists.find(playlist => playlist.id === key) });
    setSource(undefined);
    void action.run(async () => {
      const review = resume ? await api<Review>('/reviews/' + key) : await api<Review>('/reviews', 'POST', { playlist: key, fresh: true });
      setSource({ kind: 'playlist', review });
      setOpening(undefined);
      window.history.replaceState(null, '', '/review?draft=' + review.id);
    });
  }
  function openLiked() {
    setOpening({ liked: true, key: 'liked' });
    setSource(undefined);
    void action.run(async () => {
      setSource({ kind: 'liked', liked: await api<Liked>('/liked') });
      setOpening(undefined);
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

  // After a change in Spotify, the open list updates in place. The server already holds the new playlist contents.
  const reload = useEffectEvent((event: Event) => {
    const detail = (event as CustomEvent<{ reviewId?: string; kind: Operation['kind'] }>).detail;
    if (source?.kind === 'playlist' && detail.reviewId === source.review.id) {
      void api<Review>('/reviews/' + source.review.id).then(review => setSource({ kind: 'playlist', review })).catch(() => {});
    }
    if (source?.kind === 'liked' && detail.kind === 'unlike') {
      void api<Liked>('/liked').then(liked => setSource({ kind: 'liked', liked })).catch(() => {});
    }
  });
  useEffect(() => {
    const handler = (event: Event) => reload(event);
    window.addEventListener('spotify-operation-complete', handler);
    return () => window.removeEventListener('spotify-operation-complete', handler);
  }, []);

  const progress = props.active && <ProgressCard operation={props.active} onView={props.onViewActive} onDismiss={props.onDismissActive} />;
  const back = () => { setOpening(undefined); setSource(undefined); props.go('/review'); };
  if (opening) return <Loading opening={opening} error={action.error} progress={progress} back={back}
    retry={() => opening.liked ? openLiked() : openPlaylist(opening.key)} />;
  if (source) return <TrackView {...props} key={source.kind === 'liked' ? 'liked' : source.review.source.playlist.id}
    source={source} progress={progress} back={back} />;
  return <Shelf playlists={playlists} error={action.error} openLiked={openLiked} openPlaylist={id => openPlaylist(id)} progress={progress} />;
}

function DirectionButton({ value, onChange, label }: { value: Direction; onChange: (value: Direction) => void; label: string }) {
  return <button className="direction" aria-label={`${label}: ${value === 'asc' ? 'ascending' : 'descending'}`}
    title={value === 'asc' ? 'Ascending' : 'Descending'} onClick={() => onChange(value === 'asc' ? 'desc' : 'asc')}>
    {value === 'asc' ? <ArrowUp size={16} /> : <ArrowDown size={16} />}
  </button>;
}

function Shelf({ playlists, error, openLiked, openPlaylist, progress }: {
  playlists: Playlist[]; error: string; openLiked: () => void; openPlaylist: (id: string) => void; progress: React.ReactNode;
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
      {progress && <div className="shelf-progress">{progress}</div>}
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
    <div className="shelf" aria-label="Your playlists">
      {showLiked && <button className="cover-card" onClick={openLiked}>
        <span className="art large liked-art"><Heart aria-hidden="true" /></span>
        <span className="cover-label"><strong>Liked Songs</strong><small>{likedCount === undefined ? 'Your saved songs' : plural(likedCount, 'song')}</small></span>
      </button>}
      {owned.map(({ playlist }) => <button className="cover-card" key={playlist.id} onClick={() => openPlaylist(playlist.id)}>
        <Artwork src={playlist.artwork} size="large" />
        <span className="cover-label"><strong>{playlist.name}</strong>
          <small>{playlist.total === undefined ? 'Playlist' : plural(playlist.total, 'song')}</small></span>
      </button>)}
    </div>
    {!owned.length && !showLiked && <p className="status">No playlists match “{query}”.</p>}
  </div>;
}

function BackLink({ back }: { back: () => void }) {
  return <div className="pane-head">
    <a className="back" href="/review" onClick={event => { event.preventDefault(); back(); }}><ArrowLeft size={16} /> Library</a>
  </div>;
}

/** The playlist layout while its songs load, so opening feels immediate. */
function Loading({ opening, error, progress, back, retry }: {
  opening: Opening; error: string; progress: React.ReactNode; back: () => void; retry: () => void;
}) {
  const title = opening.liked ? 'Liked Songs' : opening.playlist?.name ?? 'Playlist';
  return <div className="workspace" aria-busy={!error}>
    <aside className="pane source-pane" aria-label="Playlist">
      <BackLink back={back} />
      <div className="source-body">
        {opening.liked ? <span className="art large liked-art"><Heart aria-hidden="true" /></span> : <Artwork src={opening.playlist?.artwork} size="large" />}
        <h1>{title}</h1>
        {opening.playlist?.total !== undefined && <dl className="facts"><div><dt>Songs</dt><dd>{opening.playlist.total.toLocaleString()}</dd></div></dl>}
      </div>
      {progress}
    </aside>
    <section className="pane tracks-pane" aria-label={title + ' songs'}>
      {error ? <div className="load-error"><ErrorNote error={error} /><button className="secondary" onClick={retry}>Try again</button></div>
        : <><p className="status" role="status">Loading songs…</p>
          <ol className="track-list skeleton" aria-hidden="true">{Array.from({ length: 12 }, (_, index) => <li key={index} className="track-row">
            <span /><span className="bar short" /><span className="bar dot" /><span className="art small" /><span className="bar" /><span className="bar" /><span className="bar short" /><span className="bar short" />
          </li>)}</ol></>}
    </section>
    <aside className="pane selection-pane" aria-label="Selected songs">
      <header className="pane-head selection-head"><h2>Selected <span className="count">0</span></h2></header>
      <div className="selection-empty"><ListMusic size={28} aria-hidden="true" /><p>Check songs in the list to collect them here.</p></div>
    </aside>
  </div>;
}

function TrackView({ source, playlists, canPlay, canUnlike, onPreview, playback, advance, active, progress, back }: Props & {
  source: Source; progress: React.ReactNode; back: () => void;
}) {
  const liked = source.kind === 'liked';
  const tracks = liked ? source.liked.tracks : source.review.source.tracks;
  const playlist = liked ? undefined : source.review.source.playlist;
  const sortKey = liked ? 'liked' : 'playlist';
  // Selection belongs to one copy of the list; a reloaded list starts with nothing selected.
  const [selection, setSelection] = useState({ tracks, set: new Set<number>() });
  const selected = selection.tracks === tracks ? selection.set : new Set<number>();
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState(() => stored<TrackSort>(`${sortKey}-sort`, liked ? 'added' : 'order', Object.keys(trackSorts)));
  const [direction, setDirection] = useState(() => stored<Direction>(`${sortKey}-direction`, liked ? 'desc' : 'asc', ['asc', 'desc']));
  const [view, setView] = useState(() => stored<View>('song-view', 'list', ['list', 'single']));
  const [playingAt, setPlayingAt] = useState<Pointer>();
  const [focusAt, setFocusAt] = useState<Pointer>();
  // What the Move form applies to: the selection, or the one song in single view.
  const [moving, setMoving] = useState<'selection' | 'focus'>();
  const [destination, setDestination] = useState<Destination>({ name: '' });
  const action = useAction();
  const enableUrl = '/auth/spotify?playback=1' + (liked ? '&liked=1' : '&review=' + source.review.id);
  const working = active?.status === 'running';
  useEffect(() => { localStorage.setItem(`${sortKey}-sort`, sort); localStorage.setItem(`${sortKey}-direction`, direction); }, [sortKey, sort, direction]);
  useEffect(() => { localStorage.setItem('song-view', view); }, [view]);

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
    const next = new Set(selected);
    for (const index of indices) checked ? next.add(index) : next.delete(index);
    setSelection({ tracks, set: next });
  }
  const playable = (track: Track) => track.available && Boolean(spotifyTrack(track));
  const playing = locate(tracks, playingAt);
  const pointer = (index: number): Pointer => ({ index, uri: keyOf(tracks[index]) });

  // Single view shows one song at a time, in the order of the list.
  const order = rows.map(row => row.index);
  const focusIndex = locate(tracks, focusAt);
  const focus = focusIndex !== undefined && order.includes(focusIndex) ? focusIndex : order[0];
  const focusAtRow = focus === undefined ? -1 : order.indexOf(focus);

  function play(index: number) {
    const uri = spotifyTrack(tracks[index])?.[0];
    if (!uri) return;
    setPlayingAt(pointer(index));
    if (view === 'single') setFocusAt(pointer(index));
    if (canPlay) playback.play(uri);
  }
  function togglePlay(index: number) {
    const track = tracks[index];
    if (playing === index && canPlay && playback.loaded === spotifyTrack(track)?.[0]) playback.toggle();
    else play(index);
  }
  function closePlayer() {
    playback.close();
    setPlayingAt(undefined);
  }
  // Leaving the playlist stops the song.
  useEffect(() => () => playback.close(), []); // eslint-disable-line react-hooks/exhaustive-deps
  // A song removed from the list closes the player.
  useEffect(() => {
    if (playingAt && playing === undefined) closePlayer();
  }); // eslint-disable-line react-hooks/exhaustive-deps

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
  const sounding = (index: number) => playing === index && canPlay && !playback.paused;

  function step(offset: number) {
    const next = order[focusAtRow + offset];
    if (next === undefined) return;
    setFocusAt(pointer(next));
    setMoving(current => current === 'focus' ? undefined : current);
    // Keep listening while stepping through songs.
    if (playing !== undefined && !playback.paused && playable(tracks[next])) play(next);
  }
  const keys = useEffectEvent((event: KeyboardEvent) => {
    if (view !== 'single' || focus === undefined || (event.target as HTMLElement).closest('input, select, textarea, dialog')) return;
    if (event.key === 'ArrowRight') step(1);
    else if (event.key === 'ArrowLeft') step(-1);
    else if (event.key.toLowerCase() === 's') select([focus], !selected.has(focus));
    else if (event.key === ' ' && playable(tracks[focus])) togglePlay(focus);
    else return;
    event.preventDefault();
  });
  useEffect(() => {
    const handler = (event: KeyboardEvent) => keys(event);
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  const chosen = [...selected].sort((a, b) => a - b);
  const allVisible = rows.length > 0 && rows.every(row => selected.has(row.index));
  function preview(kind: 'remove' | 'move', indices: number[]) {
    void action.run(async () => {
      const target = kind === 'move' ? destination : undefined;
      const operation = liked
        ? await api<Operation>(kind === 'move' ? '/copy/preview' : '/liked/unlike-preview', 'POST',
          { read: source.liked.read, indices, ...(target ? { destination: target } : {}) })
        : await api<Operation>('/reviews/' + source.review.id + '/preview', 'POST', { indices, destination: target });
      setMoving(undefined);
      onPreview(operation);
    });
  }
  const moveForm = (indices: number[]) => <div className="move-form">
    <DestinationPicker playlists={playlists.filter(item => item.id !== playlist?.id)} value={destination} onChange={setDestination} />
    <div className="row">
      <button className="ghost" onClick={() => setMoving(undefined)}>Cancel</button>
      <button className="primary" disabled={action.busy || working || !indices.length || ('name' in destination && !destination.name.trim())}
        onClick={() => preview('move', indices)}>Continue</button>
    </div>
  </div>;
  const startMove = (target: 'selection' | 'focus') => { setDestination({ name: '' }); setMoving(target); };
  const removeLabel = liked ? 'Unlike' : 'Remove';

  const title = liked ? 'Liked Songs' : playlist!.name;
  const focusTrack = focus === undefined ? undefined : tracks[focus];
  const upNext = order[focusAtRow + 1] === undefined ? undefined : tracks[order[focusAtRow + 1]];
  return <div className={'workspace' + (playing !== undefined ? ' with-player' : '')}>
    <aside className="pane source-pane" aria-label="Playlist">
      <BackLink back={back} />
      <div className="source-body">
        {liked ? <span className="art large liked-art"><Heart aria-hidden="true" /></span>
          : <Artwork src={playlist!.artwork} href={playlist!.url} size="large" />}
        <h1>{title}</h1>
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
      {progress}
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
          <div className="view-toggle" role="group" aria-label="Song view">
            <button aria-pressed={view === 'list'} onClick={() => setView('list')}><List size={15} /> List</button>
            <button aria-pressed={view === 'single'} onClick={() => { setView('single'); if (playing !== undefined) setFocusAt(pointer(playing)); }}>
              <Square size={14} /> One song</button>
          </div>
        </div>
        {view === 'list' && <div className="track-head">
          <span><input type="checkbox" aria-label="Select all songs" disabled={!rows.length} checked={allVisible}
            onChange={event => select(rows.map(row => row.index), event.target.checked)} /></span>
          {header('order', '#', 'col-index')}
          <span aria-hidden="true" />
          <span aria-hidden="true" />
          {header('title', 'Title', 'col-title')}
          {header('album', 'Album', 'col-album')}
          {header('added', liked ? 'Date liked' : 'Date added', 'col-added')}
          <span className="col-time">
            <button onClick={() => sortBy('duration')} data-active={sort === 'duration'} aria-label="Sort by length"><Clock3 size={14} />
              {sort === 'duration' && (direction === 'asc' ? <ArrowUp size={13} aria-hidden="true" /> : <ArrowDown size={13} aria-hidden="true" />)}</button>
          </span>
        </div>}
      </div>
      {waiting && <p className="status" role="status">Connecting Spotify player…</p>}
      {view === 'list' ? <ol className="track-list">
        {rows.map(({ track, index }) => {
          const isSelected = selected.has(index);
          return <li key={index} className="track-row" data-selected={isSelected} data-playing={playing === index} data-unavailable={!track.available}
            onClick={event => {
              if ((event.target as HTMLElement).closest('button, a, input, label')) return;
              select([index], !isSelected);
            }}>
            <input type="checkbox" aria-label={`Select ${track.title} at ${index + 1}`} checked={isSelected}
              onChange={event => select([index], event.target.checked)} />
            <span className="col-index">{index + 1}</span>
            <button className="play" disabled={!playable(track) || waiting} aria-pressed={playing === index}
              title={playable(track) ? undefined : 'Unavailable for playback'} aria-label={`${sounding(index) ? 'Pause' : 'Play'} ${track.title}`}
              onClick={() => togglePlay(index)}>{sounding(index) ? <Pause size={15} /> : <Play size={15} />}</button>
            <Artwork src={track.artwork} />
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
      </ol> : focusTrack && focus !== undefined && <div className="single" aria-label="One song">
        <div className="single-nav">
          <button className="icon" aria-label="Previous song" disabled={focusAtRow <= 0} onClick={() => step(-1)}><ChevronLeft size={18} /></button>
          <span>Song <strong>{(focusAtRow + 1).toLocaleString()}</strong> of {order.length.toLocaleString()}</span>
          <button className="icon" aria-label="Next song" disabled={focusAtRow >= order.length - 1} onClick={() => step(1)}><ChevronRight size={18} /></button>
        </div>
        <div className="single-card" data-selected={selected.has(focus)}>
          <Artwork src={focusTrack.artwork} size="large" />
          <div className="single-info">
            <h2>{focusTrack.title}</h2>
            <p>{focusTrack.artist || '—'}</p>
            <dl className="facts">
              <div><dt>Album</dt><dd>{focusTrack.album || '—'}</dd></div>
              <div><dt>{liked ? 'Liked' : 'Added'}</dt><dd>{shortDate(focusTrack.added)}</dd></div>
              <div><dt>Length</dt><dd>{duration(focusTrack.duration)}</dd></div>
              <div><dt>Position</dt><dd>{(focus + 1).toLocaleString()}</dd></div>
            </dl>
            {((repeated.get(focusTrack.original ?? focusTrack.uri ?? '') ?? 0) > 1 || !focusTrack.available) && <p>
              {(repeated.get(focusTrack.original ?? focusTrack.uri ?? '') ?? 0) > 1 && <em className="flag">Repeated</em>}
              {!focusTrack.available && <em className="flag">Unavailable</em>}</p>}
          </div>
        </div>
        <div className="single-actions">
          <button className="play-large" disabled={!playable(focusTrack) || waiting} aria-label={`${sounding(focus) ? 'Pause' : 'Play'} ${focusTrack.title}`}
            onClick={() => togglePlay(focus)}>{sounding(focus) ? <Pause size={22} /> : <Play size={22} />}</button>
          <button className={selected.has(focus) ? 'secondary is-on' : 'secondary'} aria-pressed={selected.has(focus)}
            onClick={() => select([focus], !selected.has(focus))}><Check size={16} /> {selected.has(focus) ? 'Selected' : 'Select'}</button>
          <button className="primary" disabled={focusAtRow >= order.length - 1 && selected.has(focus)} onClick={() => { select([focus], true); step(1); }}>
            Select and next <ChevronRight size={16} /></button>
          <button className="secondary" disabled={focusAtRow >= order.length - 1} onClick={() => step(1)}>Skip <ChevronRight size={16} /></button>
        </div>
        <div className="single-actions minor">
          <button className="secondary" disabled={working || action.busy} onClick={() => startMove('focus')}><ArrowRightLeft size={16} /> Move this song</button>
          {liked && !canUnlike ? <a className="secondary" href="/auth/spotify?unlike=1&liked=1"><HeartOff size={16} /> Allow unliking</a>
            : <button className="danger-outline" disabled={working || action.busy} onClick={() => preview('remove', [focus])}>
              {liked ? <HeartOff size={16} /> : <Trash2 size={16} />} {removeLabel} this song</button>}
        </div>
        {moving === 'focus' && moveForm([focus])}
        <ErrorNote error={moving === 'focus' ? action.error : ''} />
        {upNext && <p className="up-next">Up next: <strong>{upNext.title}</strong> · {upNext.artist}</p>}
        <p className="fine-print">Keys: ← → to step, S to select, Space to play or pause.</p>
      </div>}
      {!rows.length && <p className="status">{tracks.length ? 'No songs match your search.' : `${title} is empty.`}</p>}
    </section>

    <aside className="pane selection-pane" aria-label="Selected songs">
      <header className="pane-head selection-head">
        <h2>Selected <span className="count">{selected.size}</span></h2>
        {selected.size > 0 && <button className="ghost small" onClick={() => setSelection({ tracks, set: new Set() })}>Clear</button>}
      </header>
      {selected.size ? <ul className="selection-list">
        {chosen.map(index => <li key={index}>
          <Artwork src={tracks[index].artwork} />
          <span className="track-text"><strong>{tracks[index].title}</strong><small>{tracks[index].artist}</small></span>
          <button className="icon small" aria-label={`Unselect ${tracks[index].title}`} onClick={() => select([index], false)}><X size={14} /></button>
        </li>)}
      </ul> : <div className="selection-empty">
        <ListMusic size={28} aria-hidden="true" />
        <p>Check songs in the list to collect them here.</p>
      </div>}
      <div className="selection-actions">
        <ErrorNote error={moving === 'focus' ? '' : action.error} />
        {moving === 'selection' ? moveForm(chosen) : <>
          <button className="primary" disabled={working || action.busy || !selected.size}
            onClick={() => startMove('selection')}><ArrowRightLeft size={16} /> Move to playlist</button>
          {liked && !canUnlike
            ? <a className="secondary" href="/auth/spotify?unlike=1&liked=1"><HeartOff size={16} /> Allow unliking songs</a>
            : <button className="danger-outline" disabled={working || action.busy || !selected.size} onClick={() => preview('remove', chosen)}>
              {liked ? <><HeartOff size={16} /> Unlike selected</> : <><Trash2 size={16} /> Remove selected</>}</button>}
          {working && <p className="fine-print">Wait for the current change to finish.</p>}
        </>}
      </div>
    </aside>

    {playing !== undefined && tracks[playing] && <PlaylistPlayer track={tracks[playing]} enabled={canPlay} enableUrl={enableUrl}
      playback={playback} close={closePlayer}
      onPrevious={previousTrack === undefined ? undefined : () => play(previousTrack)}
      onNext={nextTrack === undefined ? undefined : () => play(nextTrack)} onRetry={() => play(playing)}
      selected={selected.has(playing)} onSelect={checked => select([playing], checked)} />}
  </div>;
}
