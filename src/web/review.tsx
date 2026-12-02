import { useEffect, useEffectEvent, useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, ArrowRightLeft, Headphones, ListMusic, Pause, Play, RotateCcw, Search, SkipForward, Trash2 } from 'lucide-react';
import type { Decision, Operation, Playlist, Review, Track } from '../model.ts';
import { api, Artwork, DestinationPicker, Dialog, duration, ErrorNote, PageTitle, SpotifyLink, TrackName, useAction, type Destination } from './ui.tsx';

import { PlaylistPlayer, spotifyTrack, usePlaylistPlayback } from './playback.tsx';

const choices = [
  { decision: 'keep', name: 'Keep', key: 'K', Icon: Check },
  { decision: 'remove', name: 'Remove', key: 'R', Icon: Trash2 },
  { decision: 'skip', name: 'Skip', key: 'S', Icon: SkipForward },
] as const;

function alternateKey(title: string, artist: string) {
  const base = title.toLowerCase().replace(/(?:\s+[-–—]\s+|\s*[(\[])(?:[^)\]]*\b(?:live|acoustic|remix|remaster(?:ed)?|radio edit|instrumental)\b).*$/u, '').trim();
  return base && artist ? base + '\n' + artist.toLowerCase().trim() : '';
}

type SavedReview = Omit<Review, 'undo'> & { undoCount: number };
type Patch = { cursor?: number; indices?: number[]; decision?: Decision; undo?: boolean };

export function ReviewPage({ playlists, initial, canPlay, onPreview, modal }: {
  playlists: Playlist[]; initial: URLSearchParams; canPlay: boolean; onPreview: (operation: Operation) => void; modal: boolean;
}) {
  const [review, setReview] = useState<SavedReview>();
  const [focused, setFocused] = useState(false);
  const [playing, setPlaying] = useState<number>();
  const [choosingDestination, setChoosingDestination] = useState(false);
  const [destination, setDestination] = useState<Destination>({ name: '' });
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [sort, setSort] = useState('order');
  const action = useAction();
  const playback = usePlaylistPlayback(Boolean(review) && canPlay);
  const enableUrl = '/auth/spotify?playback=1' + (review ? '&review=' + review.id : '');

  function playTrack(track: Track, index: number) {
    const uri = spotifyTrack(track)?.[0];
    if (!uri) return;
    setPlaying(index);
    if (canPlay) playback.play(uri);
  }

  function open(key: string, resume = false, fresh = false) {
    void action.run(async () => {
      const draft = resume ? await api<Review>('/reviews/' + key)
        : await api<Review>('/reviews', 'POST', { playlist: key, fresh });
      setReview({ ...draft, undoCount: draft.undo.length });
      setSelected(new Set());
      setPlaying(undefined);
      playback.close();
      window.history.replaceState(null, '', '/review?draft=' + draft.id);
    });
  }

  useEffect(() => {
    const draft = initial.get('draft');
    const playlist = initial.get('playlist');
    if (draft) open(draft, true);
    else if (playlist) open(playlist);
    // This URL is read once when entering the workflow.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const reloadReview = useEffectEvent((event: Event) => {
    if (review && (event as CustomEvent<string>).detail === review.id) open(review.source.playlist.id, false, true);
  });
  useEffect(() => {
    const reload = (event: Event) => reloadReview(event);
    window.addEventListener('spotify-review-complete', reload);
    return () => window.removeEventListener('spotify-review-complete', reload);
  }, []);

  const tracks = review?.source.tracks;
  const duplicateCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const track of tracks ?? []) {
      const uri = track.original ?? track.uri;
      if (uri) counts.set(uri, (counts.get(uri) ?? 0) + 1);
    }
    return counts;
  }, [tracks]);

  const alternateCounts = useMemo(() => {
    const groups = new Map<string, Set<string>>();
    for (const track of tracks ?? []) {
      const key = alternateKey(track.title, track.artist);
      if (!key || !track.uri) continue;
      const group = groups.get(key) ?? new Set<string>();
      group.add(track.original ?? track.uri);
      groups.set(key, group);
    }
    return groups;
  }, [tracks]);

  const change = (patch: Patch) => {
    if (!review || review.closed) return;
    void action.run(async () => {
      const saved = await api<Pick<SavedReview, 'version' | 'cursor' | 'decisions' | 'undoCount'>>(
        '/reviews/' + review.id, 'PATCH', { ...patch, version: review.version },
      );
      setReview({ ...review, ...saved });
    });
  };
  function decide(decision: Decision) {
    if (!review || !tracks?.length) return;
    const next = tracks.findIndex((_, index) => index > review.cursor && !review.decisions[index]);
    const wrap = tracks.findIndex((_, index) => index < review.cursor && !review.decisions[index]);
    change({ indices: [review.cursor], decision, cursor: next >= 0 ? next : wrap >= 0 ? wrap : review.cursor });
  }

  const shortcuts = useEffectEvent((event: KeyboardEvent) => {
    if (!focused || !review || review.closed || modal || choosingDestination || action.busy || event.repeat || event.altKey || event.metaKey || event.ctrlKey ||
      (event.target instanceof HTMLElement && (event.target.closest('input, select, textarea, button, a, dialog') || event.target.isContentEditable))) return;
    const key = event.key.toLowerCase();
    const choice = choices.find(item => item.key.toLowerCase() === key);
    if (choice) decide(choice.decision);
    else if (key === 'u' && review.undoCount) change({ undo: true });
    else if (key === 'arrowleft') change({ cursor: Math.max(0, review.cursor - 1) });
    else if (key === 'arrowright') change({ cursor: review.cursor + 1 });
    else return;
    event.preventDefault();
  });
  useEffect(() => {
    const handler = (event: KeyboardEvent) => shortcuts(event);
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  if (!review || !tracks) {
    const owned = playlists.filter(playlist => playlist.access === 'owned');
    return <>
      <PageTitle title="Your playlists">Choose a playlist to listen, sort, and make changes.</PageTitle>
      <ErrorNote error={action.error} />
      {action.busy && <p role="status">Opening playlist…</p>}
      <div className="playlist-shelf" aria-label="Your Spotify playlists">
        {owned.map(playlist => <button className="playlist-cover-card" key={playlist.id} disabled={action.busy} onClick={() => open(playlist.id)}>
          <Artwork src={playlist.artwork} size="large" />
          <span className="playlist-card-label"><strong>{playlist.name}</strong>
            <small>{playlist.total === undefined ? 'Spotify playlist' : `${playlist.total} ${playlist.total === 1 ? 'track' : 'tracks'}`}</small></span>
        </button>)}
      </div>
      {!owned.length && !action.busy && <p className="notice">Playlists you create in Spotify will appear here.</p>}
    </>;
  }

  const current = tracks[review.cursor];
  const counts = { keep: 0, remove: 0, skip: 0 };
  for (const decision of Object.values(review.decisions)) counts[decision]++;
  const reviewed = counts.keep + counts.remove + counts.skip;
  const rows = tracks.map((track, index) => ({ track, index })).filter(({ track, index }) =>
    (filter === 'all' || (review.decisions[index] ?? 'unreviewed') === filter) &&
    `${track.title} ${track.artist} ${track.album}`.toLowerCase().includes(query.toLowerCase()));
  if (sort !== 'order') rows.sort((a, b) => (sort === 'title' ? a.track.title.localeCompare(b.track.title) : a.track.artist.localeCompare(b.track.artist)));
  function select(indices: number[], checked: boolean) {
    setSelected(previous => {
      const next = new Set(previous);
      for (const index of indices) checked ? next.add(index) : next.delete(index);
      return next;
    });
  }
  function previewSelection(target?: Destination) {
    void action.run(async () => {
      const operation = await api<Operation>('/reviews/' + review!.id + '/preview', 'POST', { indices: [...selected], destination: target });
      setChoosingDestination(false);
      onPreview(operation);
    });
  }
  const trackWaiting = canPlay && !playback.ready && !playback.fallback;
  // Previous and next follow the list as it is currently searched, filtered, and sorted.
  const playable = (track: Track) => track.available && Boolean(spotifyTrack(track));
  const visible = rows.filter(row => playable(row.track)).map(row => row.index);
  const queue = playing !== undefined && visible.includes(playing) ? visible : tracks.flatMap((track, index) => playable(track) ? [index] : []);
  const position = playing === undefined ? -1 : queue.indexOf(playing);
  const previousTrack = position > 0 ? queue[position - 1] : undefined;
  const nextTrack = position >= 0 && position < queue.length - 1 ? queue[position + 1] : undefined;
  return <div className="playlist-detail">
    <a className="back" href="/review"><ArrowLeft size={16} /> Your playlists</a>
    <ErrorNote error={action.error} />
    {action.error && <button className="secondary recovery" disabled={action.busy} onClick={() => open(review.source.playlist.id, false, true)}>Start fresh review</button>}
    <div className="playlist-board">
      <header className="playlist-context">
        <Artwork src={review.source.playlist.artwork} href={review.source.playlist.url} size="large" />
        <div className="playlist-context-detail">
          <h1>{review.source.playlist.name}</h1>
          <p>{tracks.length} {tracks.length === 1 ? 'track' : 'tracks'}{review.closed ? ' · Reviewed' : ''}{reviewed > 0 && !review.closed ? ` · ${reviewed} reviewed` : ''}</p>
          <div className="playlist-view-options">
            <button className="secondary" onClick={() => setFocused(!focused)}><ListMusic size={16} /> {focused ? 'Playlist view' : 'Track-by-track review'}</button>
            {counts.remove > 0 && <button className="secondary" disabled={action.busy || review.closed}
              onClick={() => void action.run(async () => onPreview(await api('/reviews/' + review.id + '/preview', 'POST')))}>Preview marked removals <ArrowRight size={16} /></button>}
          </div>
        </div>
      </header>
      <div className="playlist-work">
        {focused && <><section className="panel review-progress">
          <div><strong>{reviewed} of {tracks.length} reviewed</strong><small>{tracks.length - reviewed} remaining · {counts.skip} to revisit</small></div>
          <progress aria-label="Review progress" max={tracks.length || 1} value={reviewed} />
        </section>
        {current ? <section className="panel listening">
          <Artwork src={current.artwork} href={current.url} size="large" />
          <div className="now">
            <div className="position">Track {review.cursor + 1} of {tracks.length}{review.decisions[review.cursor] ? ` · ${review.decisions[review.cursor]}` : ''}</div>
            <h2>{current.title}</h2>
            <p className="artist">{current.artist || 'Artist unavailable'}</p>
            <p className="muted">{[current.album, duration(current.duration)].filter(Boolean).join(' · ')}</p>
            {duplicateCounts.get(current.original ?? current.uri ?? '')! > 1 && <p className="tag">Repeated track</p>}
            {(alternateCounts.get(alternateKey(current.title, current.artist))?.size ?? 0) > 1 && <p className="tag">Possible alternate version</p>}
            <SpotifyLink url={current.url} />
            <div className="decisions">{choices.map(({ decision, name, key, Icon }) =>
              <button className={'decision ' + decision} disabled={action.busy || review.closed} key={key} onClick={() => decide(decision)}>
                <Icon size={19} /> {name} <kbd>{key}</kbd>
              </button>)}</div>
            <div className="review-nav">
              <button className="icon" disabled={action.busy || review.closed || review.cursor === 0} aria-label="Previous track" onClick={() => change({ cursor: review.cursor - 1 })}><ArrowLeft /></button>
              <button className="icon" disabled={action.busy || review.closed || review.cursor >= tracks.length - 1} aria-label="Next track" onClick={() => change({ cursor: review.cursor + 1 })}><ArrowRight /></button>
              <button className="secondary" disabled={action.busy || review.closed || !review.undoCount} onClick={() => change({ undo: true })}><RotateCcw size={16} /> Undo <kbd>U</kbd></button>
            </div>
          </div>
        </section> : <p className="notice">This playlist is empty.</p>}
        </>}
        <section className="panel playlist-tracks" aria-label="Playlist tracks">
          <div className="playlist-list-heading">
            <h2>Tracks</h2>
            {trackWaiting && <small role="status">Connecting Spotify player…</small>}
            {!canPlay && playing === undefined && <a className="external playback-setup" href={enableUrl}><Headphones size={17} /> Enable browser playback</a>}
          </div>
          <div className="toolbar playlist-tools"><label className="track-search">Search tracks
            <span><Search size={17} aria-hidden="true" /><input value={query} placeholder="Title, artist, or album" onChange={event => setQuery(event.target.value)} /></span></label>
            <label>Decision<select value={filter} onChange={event => setFilter(event.target.value)}>{['all', 'keep', 'remove', 'skip', 'unreviewed'].map(value =>
              <option key={value} value={value}>{value === 'all' ? 'All decisions' : value}</option>)}</select></label>
            <label>Sort<select value={sort} onChange={event => setSort(event.target.value)}><option value="order">Playlist order</option><option value="title">Title</option><option value="artist">Artist</option></select></label>
          </div>
          <div className="toolbar bulk-toolbar">
            <label className="check"><input type="checkbox" disabled={!rows.length || review.closed}
              checked={Boolean(rows.length) && rows.every(row => selected.has(row.index))}
              onChange={event => select(rows.map(row => row.index), event.target.checked)} /> Select all results</label>
            <span className="muted" aria-live="polite">{selected.size} selected</span>
            {selected.size > 0 && <button className="secondary" onClick={() => setSelected(new Set())}>Clear selection</button>}
            <div className="bulk-actions">
              <button className="secondary" disabled={action.busy || review.closed || !selected.size}
                onClick={() => { setDestination({ name: '' }); setChoosingDestination(true); }}><ArrowRightLeft size={16} /> Move to playlist</button>
              <button className="danger" disabled={action.busy || review.closed || !selected.size}
                onClick={() => previewSelection()}><Trash2 size={16} /> Remove selected</button>
            </div>
          </div>
          <div className="table-wrap"><table><thead><tr>
            <th scope="col">Select</th><th scope="col">Play</th><th scope="col">Track</th><th scope="col">Album</th><th scope="col">Time</th><th scope="col">Decision</th>
          </tr></thead><tbody>{rows.map(({ track, index }) => <tr key={index} data-selected={selected.has(index)} data-playing={playing === index}>
            <td><input type="checkbox" aria-label={`Select ${track.title} at ${index + 1}`} disabled={review.closed} checked={selected.has(index)}
              onChange={event => select([index], event.target.checked)} /></td>
            <td><button className="icon track-play" disabled={!track.available || !spotifyTrack(track) || trackWaiting}
              title={!track.available || !spotifyTrack(track) ? 'Unavailable for browser playback' : undefined}
              aria-label={`${playing === index && canPlay && !playback.paused ? 'Pause' : 'Play'} ${track.title}`} aria-pressed={playing === index} onClick={() => playing === index && canPlay && playback.ready ? playback.toggle() : playTrack(track, index)}>
              {playing === index && canPlay && !playback.paused ? <Pause size={15} /> : <Play size={15} />}</button></td>
            <td><TrackName track={track} /></td><td>{track.album}</td><td>{duration(track.duration)}</td>
            <td>{review.decisions[index] ?? '—'}{(duplicateCounts.get(track.original ?? track.uri ?? '') ?? 0) > 1 && <small>Repeated track</small>}</td>
          </tr>)}</tbody></table></div>
          {!rows.length && <p className="empty">{tracks.length ? 'No tracks match these filters.' : 'This playlist is empty.'}</p>}
        </section>
      </div>
    </div>
    {playing !== undefined && tracks[playing] && <PlaylistPlayer track={tracks[playing]} enabled={canPlay} enableUrl={enableUrl}
      playback={playback} close={() => { playback.close(); setPlaying(undefined); }}
      onPrevious={previousTrack === undefined ? undefined : () => playTrack(tracks[previousTrack], previousTrack)}
      onNext={nextTrack === undefined ? undefined : () => playTrack(tracks[nextTrack], nextTrack)}
      selected={selected.has(playing)} onSelect={review.closed ? undefined : checked => select([playing], checked)} />}
    {choosingDestination && <Dialog title={`Move ${selected.size} ${selected.size === 1 ? 'track' : 'tracks'}`} onClose={() => setChoosingDestination(false)}>
      <p>Choose where to add the selected tracks. Music Organizer verifies the destination before removing anything from this playlist.</p>
      <ErrorNote error={action.error} />
      <DestinationPicker playlists={playlists.filter(playlist => playlist.id !== review.source.playlist.id)} value={destination} onChange={setDestination} />
      <div className="actions"><button className="primary" disabled={action.busy || ('name' in destination && !destination.name.trim())}
        onClick={() => previewSelection(destination)}>Preview move</button></div>
    </Dialog>}
  </div>;
}
