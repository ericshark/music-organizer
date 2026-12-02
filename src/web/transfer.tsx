import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Download } from 'lucide-react';
import type { ImportDraft, ImportRow, Operation, Playlist } from '../model.ts';
import { api, DestinationPicker, Dialog, downloadCsv, duration, ErrorNote, PageTitle, TrackName, useAction, type Destination } from './ui.tsx';
import { ProgressCard } from './operations.tsx';

const labels = { pending: 'Pending', matched: 'Matched', review: 'Needs review', missing: 'Not found', skipped: 'Skipped' };

export function TransferPage({ playlists, initial, onPreview, active: running, onViewActive, onDismissActive }: {
  playlists: Playlist[]; initial: URLSearchParams; onPreview: (operation: Operation) => void;
  active?: Operation; onViewActive: () => void; onDismissActive: () => void;
}) {
  const [draft, setDraft] = useState<ImportDraft>();
  const [destination, setDestination] = useState<Destination>({ name: '' });
  const [filter, setFilter] = useState('all');
  const [active, setActive] = useState<number>();
  const [query, setQuery] = useState('');
  const [file, setFile] = useState<File>();
  const [saved, setSaved] = useState<{ id: string; count: number }[]>([]);
  const action = useAction();
  const stop = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    const key = initial.get('draft');
    if (key) void action.run(async () => setDraft(await api('/imports/' + key)));
    else void api<{ id: string; count: number }[]>('/imports').then(setSaved).catch(() => {});
    return () => { mounted.current = false; stop.current = true; };
  }, []);

  const selected = new Set(draft?.selection ?? []);
  const focused = draft?.rows.find(row => row.id === active);
  const rows = draft?.rows.filter(row => filter === 'all' || row.status === filter) ?? [];
  const pending = draft?.rows.filter(row => selected.has(row.id) && row.status === 'pending') ?? [];
  const matched = draft?.rows.filter(row => selected.has(row.id) && row.selected).length ?? 0;

  function updateRow(row: ImportRow) {
    setDraft(previous => previous && ({ ...previous, rows: previous.rows.map(item => item.id === row.id ? row : item) }));
  }
  function importFile() {
    if (!file) return;
    void action.run(async () => {
      if (file.size > 1_500_000) throw new Error('Choose a CSV smaller than 1.5 MB.');
      const result = await api<ImportDraft>('/imports', 'POST', { csv: new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()) });
      setDraft(result);
      window.history.replaceState(null, '', '/transfer?draft=' + result.id);
    });
  }
  function choose(ids: number[], checked: boolean) {
    if (!draft) return;
    for (const id of ids) checked ? selected.add(id) : selected.delete(id);
    void action.run(async () => {
      const result = await api<{ selection: number[] }>('/imports/' + draft.id + '/selection', 'PATCH', { indices: [...selected] });
      setDraft(previous => previous && ({ ...previous, selection: result.selection }));
    });
  }
  function match() {
    if (!draft) return;
    stop.current = false;
    void action.run(async () => {
      for (const row of pending) {
        if (stop.current || !mounted.current) break;
        updateRow(await api('/imports/' + draft.id + '/match', 'POST', { row: row.id }));
        await new Promise(resolve => setTimeout(resolve, 175));
      }
    });
  }
  function review(choice: 'search' | 'select' | 'skip' | 'reset', uri?: string) {
    if (!draft || !focused) return;
    void action.run(async () => {
      updateRow(await api('/imports/' + draft.id + '/review', 'POST', { row: focused.id, action: choice, query: choice === 'search' ? query : undefined, uri }));
      if (choice !== 'search') setActive(undefined);
    });
  }

  return <>
    <PageTitle title="Transfer from YouTube Music">Import a track list, check the matches, and add the approved songs to Spotify.</PageTitle>
    {running && <ProgressCard operation={running} onView={onViewActive} onDismiss={onDismissActive} />}
    {!focused && <ErrorNote error={action.error} />}
    {!draft ? <section className="panel import-panel">
      <h2>Import a track list</h2>
      <p>Unzip your Google Takeout download and choose the CSV for the playlist or music library. You can also use a CSV with title and artist columns.</p>
      <label>Track list CSV<input type="file" accept=".csv,text/csv" onChange={event => setFile(event.target.files?.[0])} /></label>
      <div className="actions"><button className="primary" disabled={!file || action.busy} onClick={importFile}>Load track list</button>
        <button className="secondary" onClick={downloadCsv}><Download size={17} /> Download CSV template</button></div>
      {saved.length > 0 && <div className="saved-imports"><h2>Recent imports</h2>
        {saved.map(item => <div className="library-row" key={item.id}><div className="grow"><strong>YouTube Music import</strong><small>{item.count} tracks</small></div>
          <a className="secondary" href={'/transfer?draft=' + item.id}>Open import</a></div>)}</div>}
    </section> : <>
      {draft.errors.length > 0 && <details className="notice"><summary>{draft.errors.length} invalid rows excluded</summary><ul>{draft.errors.map(error => <li key={error}>{error}</li>)}</ul></details>}
      <section className="panel">
        <div className="toolbar">
          <label>Status<select value={filter} onChange={event => setFilter(event.target.value)}><option value="all">All statuses</option>
            {Object.entries(labels).map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></label>
          <span role="status" className="muted">{selected.size} selected · {matched} matched · {pending.length} pending</span>
          <button className="secondary" disabled={action.busy || !pending.length} onClick={match}>Match selected tracks</button>
          {action.busy && pending.length > 0 && <button className="secondary" onClick={() => { stop.current = true; }}>Pause matching</button>}
          <a className="secondary" href={`/api/imports/${draft.id}/unmatched.csv`}><Download size={16} /> Export unmatched</a>
        </div>
        <div className="toolbar"><label className="check"><input type="checkbox" disabled={action.busy || !rows.length}
          checked={Boolean(rows.length) && rows.every(row => selected.has(row.id))} onChange={event => choose(rows.map(row => row.id), event.target.checked)} /> Select all results</label></div>
        {rows.length ? <div className="table-wrap"><table>
          <thead><tr><th scope="col">Select</th><th scope="col">Source track</th><th scope="col">Spotify match</th><th scope="col">Status</th><th scope="col">Action</th></tr></thead>
          <tbody>{rows.map(row => <tr key={row.id}>
            <td><input type="checkbox" aria-label={`Select row ${row.id}`} disabled={action.busy} checked={selected.has(row.id)} onChange={event => choose([row.id], event.target.checked)} /></td>
            <td><strong>{row.title || 'YouTube video ' + row.videoId}</strong><small>{row.artist}{row.album ? ` · ${row.album}` : ''}{row.duration ? ` · ${duration(row.duration)}` : ''}</small>{row.videoId && <a className="external" href={`https://music.youtube.com/watch?v=${row.videoId}`} target="_blank" rel="noreferrer">Open source</a>}</td>
            <td>{row.selected ? <TrackName track={row.selected} /> : '—'}</td><td>{labels[row.status]}</td>
            <td><button className="secondary" disabled={action.busy} onClick={() => { setActive(row.id); setQuery(`${row.title} ${row.artist}`.trim()); }}>Review match</button></td>
          </tr>)}</tbody></table></div> : <p className="empty">No tracks in this view.</p>}
      </section>
      <section className="panel transfer-footer"><DestinationPicker playlists={playlists} value={destination} onChange={setDestination} />
        <button className="primary" disabled={action.busy || !matched || ('name' in destination && !destination.name.trim())}
          onClick={() => void action.run(async () => onPreview(await api(`/imports/${draft.id}/preview`, 'POST', { indices: [...selected], destination })))}>
          Preview transfer <ArrowRight size={17} />
        </button>
      </section>
      <a className="back" href="/transfer">Import another list</a>
    </>}
    {focused && <Dialog title={focused.title || 'Find a Spotify match'} onClose={() => setActive(undefined)}>
      <p className="muted">{focused.artist}{focused.album ? ' · ' + focused.album : ''}</p>
      <ErrorNote error={action.error} />
      <form className="toolbar" onSubmit={event => { event.preventDefault(); review('search'); }}>
        <label>Search Spotify<input value={query} onChange={event => setQuery(event.target.value)} /></label>
        <button className="primary" disabled={action.busy || !query.trim()}>Search</button>
      </form>
      {!focused.candidates.length && <p className="muted">No candidate tracks to show.</p>}
      <ul className="result-list">{focused.candidates.map(track => <li key={track.uri}>
        <div><TrackName track={track} /><small>{track.album} · {duration(track.duration)}</small></div>
        <button className="secondary" disabled={action.busy || focused.selected?.uri === track.uri} onClick={() => review('select', track.uri ?? undefined)}>
          {focused.selected?.uri === track.uri ? 'Selected' : 'Use this track'}</button>
      </li>)}</ul>
      <div className="actions"><button className="secondary" disabled={action.busy} onClick={() => review('skip')}>Skip track</button>
        {focused.status !== 'pending' && <button className="secondary" disabled={action.busy} onClick={() => review('reset')}>Reset match</button>}</div>
    </Dialog>}
  </>;
}
