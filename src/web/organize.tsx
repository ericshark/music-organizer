import { useEffect, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import type { Operation, Playlist, Track } from '../model.ts';
import { api, DestinationPicker, duration, ErrorNote, PageTitle, TrackName, useAction, type Destination } from './ui.tsx';

type Liked = { read: string; tracks: Track[] };

export function OrganizePage({ playlists, onPreview }: { playlists: Playlist[]; onPreview: (operation: Operation) => void }) {
  const [liked, setLiked] = useState<Liked>();
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('recent');
  const [destination, setDestination] = useState<Destination>({ name: '' });
  const action = useAction();
  function load() {
    void action.run(async () => { setLiked(await api<Liked>('/liked')); setSelected(new Set()); });
  }
  useEffect(load, []);
  const rows = (liked?.tracks ?? []).map((track, index) => ({ track, index })).filter(({ track }) =>
    `${track.title} ${track.artist} ${track.album}`.toLowerCase().includes(query.toLowerCase()));
  if (sort !== 'recent') rows.sort((a, b) => (sort === 'title' ? a.track.title.localeCompare(b.track.title) : a.track.artist.localeCompare(b.track.artist)));
  function toggle(indices: number[], checked: boolean) {
    setSelected(previous => {
      const next = new Set(previous);
      for (const index of indices) checked ? next.add(index) : next.delete(index);
      return next;
    });
  }
  return <>
    <PageTitle title="Organize Liked Songs">Copy selected songs to a playlist. After the copy, you can choose whether to unlike those songs.</PageTitle>
    <ErrorNote error={action.error} />
    {action.error && !liked && <button className="secondary" onClick={load}>Reload Liked Songs</button>}
    <section className="panel">
      <div className="toolbar">
        <label>Search Liked Songs<input value={query} onChange={event => setQuery(event.target.value)} /></label>
        <label>Sort<select value={sort} onChange={event => setSort(event.target.value)}><option value="recent">Recently liked</option><option value="title">Title</option><option value="artist">Artist</option></select></label>
      </div>
      <div className="toolbar">
        <label className="check"><input type="checkbox" disabled={!rows.length} checked={Boolean(rows.length) && rows.every(row => selected.has(row.index))}
          onChange={event => toggle(rows.map(row => row.index), event.target.checked)} /> Select all results</label>
        <span aria-live="polite" className="muted">{selected.size} selected</span>
      </div>
      {action.busy && !liked && <p className="empty" role="status">Loading Liked Songs…</p>}
      {liked && !rows.length && <p className="empty">{liked.tracks.length ? 'No tracks match your search.' : 'Your Liked Songs collection is empty.'}</p>}
      {Boolean(rows.length) && <div className="table-wrap"><table>
        <thead><tr><th scope="col">Select</th><th scope="col">Track</th><th scope="col">Album</th><th scope="col">Duration</th></tr></thead>
        <tbody>{rows.map(({ track, index }) => <tr key={index}>
          <td><input type="checkbox" aria-label={`Select ${track.title}`} checked={selected.has(index)} onChange={event => toggle([index], event.target.checked)} /></td>
          <td><TrackName track={track} />{!track.available && <small>Unavailable for copying</small>}</td><td>{track.album}</td><td>{duration(track.duration)}</td>
        </tr>)}</tbody>
      </table></div>}
    </section>
    <section className="panel transfer-footer">
      <DestinationPicker playlists={playlists} value={destination} onChange={setDestination} />
      <button className="primary" disabled={action.busy || !selected.size || ('name' in destination && !destination.name.trim())}
        onClick={() => void action.run(async () => onPreview(await api('/copy/preview', 'POST', { read: liked?.read, indices: [...selected].sort((a, b) => a - b), destination })))}>
        Preview copy <ArrowRight size={17} />
      </button>
    </section>
  </>;
}
