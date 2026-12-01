import { useEffect, useEffectEvent, useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, ListMusic, RotateCcw, SkipForward, Trash2 } from 'lucide-react';
import type { Decision, Operation, Playlist, Review } from '../model.ts';
import { api, Artwork, duration, ErrorNote, PageTitle, SpotifyLink, TrackName, useAction } from './ui.tsx';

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

export function ReviewPage({ playlists, initial, onPreview, modal }: {
  playlists: Playlist[]; initial: URLSearchParams; onPreview: (operation: Operation) => void; modal: boolean;
}) {
  const [review, setReview] = useState<SavedReview>();
  const [table, setTable] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [sort, setSort] = useState('order');
  const action = useAction();

  function open(key: string, resume = false, fresh = false) {
    void action.run(async () => {
      const draft = resume ? await api<Review>('/reviews/' + key)
        : await api<Review>('/reviews', 'POST', { playlist: key, fresh });
      setReview({ ...draft, undoCount: draft.undo.length });
      setSelected(new Set());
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

  const reloadReview = useEffectEvent(() => { if (review) open(review.id, true); });
  useEffect(() => {
    const reload = () => reloadReview();
    window.addEventListener('spotify-cleanup-complete', reload);
    return () => window.removeEventListener('spotify-cleanup-complete', reload);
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
    if (!review || review.closed || modal || action.busy || event.repeat || event.altKey || event.metaKey || event.ctrlKey ||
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

  if (!review || !tracks) return <>
    <PageTitle title="Review playlists">Choose a playlist to review one track at a time.</PageTitle>
    <ErrorNote error={action.error} />
    {action.busy && <p role="status">Loading playlist…</p>}
    <section className="panel">
      {playlists.length ? playlists.map(playlist => <div className="library-row" key={playlist.id}>
        <Artwork src={playlist.artwork} href={playlist.url} /><div className="grow"><strong>{playlist.name}</strong><small>{playlist.owner}</small></div>
        {playlist.access === 'followed' ? <small>Contents restricted by Spotify</small>
          : <button className="secondary" disabled={action.busy} onClick={() => open(playlist.id)}>Review <ArrowRight size={16} /></button>}
      </div>) : <p className="muted">No playlists available.</p>}
    </section>
  </>;

  const current = tracks[review.cursor];
  const counts = { keep: 0, remove: 0, skip: 0 };
  for (const decision of Object.values(review.decisions)) counts[decision]++;
  const reviewed = counts.keep + counts.remove + counts.skip;
  const rows = table ? tracks.map((track, index) => ({ track, index })).filter(({ track, index }) =>
    (filter === 'all' || (review.decisions[index] ?? 'unreviewed') === filter) &&
    `${track.title} ${track.artist} ${track.album}`.toLowerCase().includes(query.toLowerCase())) : [];
  if (sort !== 'order') rows.sort((a, b) => (sort === 'title' ? a.track.title.localeCompare(b.track.title) : a.track.artist.localeCompare(b.track.artist)));
  return <>
    <a className="back" href="/review"><ArrowLeft size={16} /> Playlists</a>
    <PageTitle title={review.source.playlist.name}>{review.closed ? 'Cleanup complete' : 'Playlist review'} · {tracks.length} tracks</PageTitle>
    <ErrorNote error={action.error} />
    {action.error && <button className="secondary recovery" disabled={action.busy} onClick={() => open(review.source.playlist.id, false, true)}>Start fresh review</button>}
    <section className="panel review-progress">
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
    <div className="review-footer">
      <button className="secondary" onClick={() => setTable(!table)}><ListMusic size={18} /> {table ? 'Hide track table' : 'Show track table'}</button>
      <span className="muted">{counts.keep} keep · {counts.remove} remove · {counts.skip} skip</span>
      <button className="primary" disabled={action.busy || review.closed || !counts.remove}
        onClick={() => void action.run(async () => onPreview(await api('/reviews/' + review.id + '/preview', 'POST')))}>Preview cleanup <ArrowRight size={17} /></button>
    </div>
    {table && <section className="panel">
      <div className="toolbar"><label>Search tracks<input value={query} onChange={event => setQuery(event.target.value)} /></label>
        <label>Decision<select value={filter} onChange={event => setFilter(event.target.value)}>{['all', 'keep', 'remove', 'skip', 'unreviewed'].map(value =>
          <option key={value} value={value}>{value === 'all' ? 'All decisions' : value}</option>)}</select></label>
        <label>Sort<select value={sort} onChange={event => setSort(event.target.value)}><option value="order">Playlist order</option><option value="title">Title</option><option value="artist">Artist</option></select></label>
      </div>
      <div className="toolbar">
        <label className="check"><input type="checkbox" checked={Boolean(rows.length) && rows.every(row => selected.has(row.index))}
          onChange={event => setSelected(previous => {
            const next = new Set(previous);
            for (const row of rows) event.target.checked ? next.add(row.index) : next.delete(row.index);
            return next;
          })} /> Select all results</label>
        {choices.map(({ decision, name }) => <button className="secondary" key={decision} disabled={action.busy || review.closed || !selected.size}
          onClick={() => { change({ indices: [...selected], decision }); setSelected(new Set()); }}>{name} selected</button>)}
      </div>
      <div className="table-wrap"><table><thead><tr><th scope="col">Select</th><th scope="col">Track</th><th scope="col">Album</th><th scope="col">Decision</th><th scope="col">Review</th></tr></thead>
        <tbody>{rows.map(({ track, index }) => <tr key={index}><td><input type="checkbox" aria-label={`Select ${track.title} at ${index + 1}`} checked={selected.has(index)}
          onChange={event => setSelected(previous => {
            const next = new Set(previous);
            event.target.checked ? next.add(index) : next.delete(index);
            return next;
          })} /></td><td><TrackName track={track} /></td><td>{track.album}</td>
          <td>{review.decisions[index] ?? 'Unreviewed'}{duplicateCounts.get(track.original ?? track.uri ?? '')! > 1 && <small>Repeated track</small>}</td>
          <td><button className="secondary" disabled={action.busy || review.closed} onClick={() => change({ cursor: index })}>Go to {index + 1}</button></td></tr>)}</tbody></table></div>
      {!rows.length && <p className="empty">No tracks match these filters.</p>}
    </section>}
  </>;
}
