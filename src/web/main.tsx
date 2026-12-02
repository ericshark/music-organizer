import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowUpRight, AudioLines, LogOut } from 'lucide-react';
import type { Operation, Playlist } from '../model.ts';
import { LibraryPage } from './library.tsx';
import { TransferPage } from './transfer.tsx';
import { api, Dialog, ErrorNote, PageTitle, SpotifyLink, useAction } from './ui.tsx';
import './style.css';

type Status = { configured: boolean; connected: boolean; canPlay: boolean; canUnlike: boolean; account?: string };
type LibraryHistory = {
  reviews: { id: string; playlist: Playlist; total: number; reviewed: number; closed: boolean }[];
  imports: { id: string; count: number }[];
  operations: Operation[];
};

const routes = [
  { path: '/review', label: 'Library' },
  { path: '/transfer', label: 'Transfer' },
  { path: '/history', label: 'History' },
];
// The library is the home screen; older links to the overview and Organize land there.
const normalize = (path: string) => path === '/' || path === '/organize' ? '/review' : path;
const operationNames = { cleanup: 'Playlist cleanup', move: 'Playlist move', copy: 'Liked Songs copy', transfer: 'YouTube Music transfer', unlike: 'Unlike tracks' };
const operationStatus = { preview: 'Preview', running: 'In progress', paused: 'Paused', conflict: 'Needs attention', complete: 'Complete' };

function App() {
  const [route, setRoute] = useState(normalize(location.pathname));
  const [initial, setInitial] = useState(new URLSearchParams(location.search));
  const [status, setStatus] = useState<Status>();
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [history, setHistory] = useState<LibraryHistory>({ reviews: [], imports: [], operations: [] });
  const [operation, setOperation] = useState<Operation>();
  const [settings, setSettings] = useState(false);
  const [loadError, setLoadError] = useState('');
  const action = useAction();

  async function refreshStatus() {
    try { setStatus(await api('/status')); }
    catch (error) { setLoadError(String(error)); }
  }
  async function refreshLibrary() {
    const results = await Promise.allSettled([api<Playlist[]>('/playlists'), api<LibraryHistory>('/history')]);
    if (results[0].status === 'fulfilled') setPlaylists(results[0].value);
    if (results[1].status === 'fulfilled') setHistory(results[1].value);
    const failed = results.find(result => result.status === 'rejected');
    setLoadError(failed?.reason instanceof Error ? failed.reason.message : '');
  }

  useEffect(() => {
    void refreshStatus();
    const onExpired = () => void refreshStatus();
    if (location.pathname === '/' || location.pathname === '/organize') window.history.replaceState(null, '', '/review' + (location.pathname === '/organize' ? '?liked=1' : location.search));
    const onBack = () => { setRoute(normalize(location.pathname)); setInitial(new URLSearchParams(location.search)); };
    window.addEventListener('spotify-expired', onExpired);
    window.addEventListener('popstate', onBack);
    return () => {
      window.removeEventListener('spotify-expired', onExpired);
      window.removeEventListener('popstate', onBack);
    };
  }, []);
  const connected = status?.connected;
  useEffect(() => { if (connected) void refreshLibrary(); }, [connected]);
  useEffect(() => {
    if (route === '/history') void api<LibraryHistory>('/history').then(setHistory).catch(error => setLoadError(error.message));
  }, [route]);

  const runningId = operation?.status === 'running' ? operation.id : undefined;
  useEffect(() => {
    if (!runningId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const result = await api<Operation>('/operations/' + runningId);
        if (stopped) return;
        setOperation(current => current?.id === runningId ? result : current);
        if (result.status === 'running') timer = setTimeout(poll, 350);
        else {
          void refreshLibrary();
          if (result.status === 'complete') {
            window.dispatchEvent(new CustomEvent('spotify-operation-complete', { detail: { reviewId: result.reviewId, kind: result.kind } }));
          }
        }
      } catch (error) {
        if (!stopped) {
          setLoadError(error instanceof Error ? error.message : 'Unable to check progress.');
          timer = setTimeout(poll, 2000);
        }
      }
    }
    timer = setTimeout(poll, 250);
    return () => { stopped = true; clearTimeout(timer); };
  }, [runningId]);

  function go(path: string) {
    const url = new URL(path, location.origin);
    window.history.pushState(null, '', url.pathname + url.search);
    setRoute(normalize(url.pathname));
    setInitial(url.searchParams);
    window.scrollTo(0, 0);
  }
  function navigate(event: React.MouseEvent<HTMLAnchorElement>) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    go(event.currentTarget.href);
  }

  const progress = operation?.status === 'running';
  const authError = initial.get('auth');
  return <div className="shell">
    <header className="topbar">
      <div className="topbar-inner">
        <a className="brand" href="/review" onClick={navigate}><AudioLines size={18} aria-hidden="true" /> Music Organizer</a>
        <nav aria-label="Main navigation">{routes.map(({ path, label }) =>
          <a key={path} href={path} onClick={navigate} aria-current={route === path ? 'page' : undefined}>{label}</a>)}</nav>
        <button className="connection" onClick={() => setSettings(true)}>
          <span className={connected ? 'dot online' : 'dot'} aria-hidden="true" />
          <span className="connection-name">{connected ? status.account ?? 'Spotify' : 'Connect Spotify'}</span>
        </button>
      </div>
    </header>
    <main id="main-content">
      {authError && <ErrorNote error={authError === 'account' ? 'Connect the same Spotify account to resume, or disconnect the saved account first.' : 'Spotify connection was not completed. Try connecting again.'} />}
      <ErrorNote error={loadError} />
      {loadError && connected && <button className="secondary recovery" onClick={() => void refreshLibrary()}>Refresh Spotify data</button>}
      {route === '/history' ? <>
        <PageTitle title="History">Find saved reviews, transfers, and backup playlists.</PageTitle>
        {history.operations.length === 0 && history.reviews.length === 0 && history.imports.length === 0 && <p className="notice">Your activity will appear here after your first review or transfer.</p>}
        {history.operations.length > 0 && <section className="panel"><div className="section-head"><h2>Spotify operations</h2></div>
          {history.operations.map(item => <div className="library-row" key={item.id}>
            <div className="grow"><strong>{item.target}</strong><small>{operationNames[item.kind]} · {operationStatus[item.status]}</small></div>
            <SpotifyLink url={item.backupUrl}>Backup playlist</SpotifyLink>
            <button className="secondary" onClick={() => setOperation(item)}>View results</button>
          </div>)}</section>}
        {history.reviews.length > 0 && <section className="panel"><div className="section-head"><h2>Playlist reviews</h2></div>
          {history.reviews.map(item => <div className="library-row" key={item.id}><div className="grow"><strong>{item.playlist.name}</strong>
            <small>{item.total} {item.total === 1 ? 'song' : 'songs'}{item.closed ? ' · Changes applied' : ''}</small></div>
            {connected && <a className="secondary" href={'/review?draft=' + item.id} onClick={navigate}>Open playlist</a>}
          </div>)}</section>}
        {history.imports.length > 0 && <section className="panel"><div className="section-head"><h2>Imported track lists</h2></div>
          {history.imports.map(item => <div className="library-row" key={item.id}><div className="grow"><strong>YouTube Music import</strong><small>{item.count} tracks</small></div>
            {connected && <a className="secondary" href={'/transfer?draft=' + item.id} onClick={navigate}>Open import</a>}
          </div>)}</section>}
      </> : !connected ? <section className="panel import-panel">
        <h1>{status ? 'Connect Spotify to continue' : 'Checking Spotify connection…'}</h1>
        {status && <button className="primary" onClick={() => setSettings(true)}>Connect Spotify</button>}
      </section> : route === '/review' ? <LibraryPage key={route + initial.toString()} playlists={playlists} initial={initial} canPlay={status.canPlay}
        canUnlike={status.canUnlike} onPreview={setOperation} go={go} />
        : <TransferPage key={route + initial.toString()} playlists={playlists} initial={initial} onPreview={setOperation} />}
    </main>
    {settings && <Dialog title="Spotify connection" onClose={() => setSettings(false)}>
      <ErrorNote error={action.error} />
      {connected ? <>
        <p>Connected as <strong>{status.account}</strong>.</p>
        <p className="muted">Disconnecting deletes local reviews, imports, and operation history. Playlists and backups in Spotify stay available.</p>
        <div className="actions"><button className="danger" disabled={action.busy} onClick={() => void action.run(async () => {
          await api('/disconnect', 'POST');
          setPlaylists([]); setHistory({ reviews: [], imports: [], operations: [] });
          await refreshStatus(); setSettings(false);
        })}><LogOut size={16} /> Disconnect and delete local data</button></div>
      </> : <>
        <p>Music Organizer reads your playlists and Liked Songs. Playlist write access lets it create backups and apply changes you confirm. Review progress and history are stored on this computer.</p>
        {status?.configured ? <div className="actions"><a className="primary" href="/auth/spotify">Connect with Spotify <ArrowUpRight size={16} /></a></div>
          : <p className="notice">Set <code>SPOTIFY_CLIENT_ID</code> in <code>.env</code> and restart the app. See the setup instructions in the README.</p>}
        {status?.account && <button className="secondary" onClick={() => void action.run(async () => {
          await api('/disconnect', 'POST');
          setPlaylists([]); setHistory({ reviews: [], imports: [], operations: [] });
          await refreshStatus(); setSettings(false);
        })}>Delete saved account and local data</button>}
      </>}
    </Dialog>}
    {operation && <Dialog title={operation.status === 'preview' ? 'Preview ' + operationNames[operation.kind].toLowerCase() : operationNames[operation.kind]} onClose={() => setOperation(undefined)}>
      <p><strong>{operation.sourceName ? operation.sourceName + ' → ' : ''}{operation.target}</strong> · {operationStatus[operation.status]}</p>
      {operation.kind === 'cleanup' && operation.status === 'preview' && <p className="muted">A private backup must be verified before removals begin.</p>}
      {operation.kind === 'unlike' && operation.status === 'preview' && <p className="muted">These songs are saved in a backup or destination playlist before they are unliked.</p>}
      {operation.kind === 'move' && operation.status === 'preview' && <p className="muted">The source is backed up first. The app removes tracks from the source only after verifying the destination.</p>}
      <ErrorNote error={operation.error || action.error} />
      {progress && <p role="status">{operation.done} changes verified. You can check progress in History.</p>}
      {operation.status === 'preview' && <>
        <p>{operation.requested.length} {operation.requested.length === 1 ? 'track' : 'tracks'} to {operation.kind === 'cleanup' || operation.kind === 'unlike' ? 'remove' : operation.kind === 'move' ? 'move' : 'add'}</p>
        <ul className="result-list compact">{operation.requested.map((label, index) => <li key={index}>{label}</li>)}</ul>
      </>}
      {operation.status === 'complete' && <p role="status">{operation.done} {operation.done === 1 ? 'change' : 'changes'} verified in Spotify.</p>}
      {operation.outcomes.length > 0 && <ul className="result-list compact">{operation.outcomes.map((item, index) =>
        <li key={index}><span>{item.label}</span><small>{item.result}</small></li>)}</ul>}
      <div className="actions"><SpotifyLink url={operation.targetUrl} /><SpotifyLink url={operation.backupUrl}>Open backup</SpotifyLink></div>
      <div className="actions">
        {operation.status === 'preview' && <button className={operation.kind === 'cleanup' || operation.kind === 'unlike' ? 'danger' : 'primary'}
          disabled={action.busy || !operation.requested.length} onClick={() => void action.run(async () =>
            setOperation(await api(`/operations/${operation.id}/confirm`, 'POST')))}>
          {operation.kind === 'cleanup' ? 'Confirm removals' : operation.kind === 'unlike' ? 'Confirm unlike' : operation.kind === 'copy' ? 'Confirm copy' : operation.kind === 'move' ? 'Confirm move' : 'Confirm transfer'}</button>}
        {(operation.status === 'paused' || operation.status === 'conflict') && connected && <button className="primary" disabled={action.busy} onClick={() => void action.run(async () =>
          setOperation(await api(`/operations/${operation.id}/retry`, 'POST')))}>Retry pending work</button>}
        {!connected && status?.configured && operation.status !== 'complete' && <a className="primary" href="/auth/spotify">Reconnect Spotify</a>}
        {operation.kind === 'copy' && operation.done > 0 && !progress && connected && (status.canUnlike
          ? <button className="secondary" disabled={action.busy} onClick={() => void action.run(async () =>
            setOperation(await api(`/operations/${operation.id}/unlike-preview`, 'POST')))}>Unlike these songs</button>
          : <a className="secondary" href="/auth/spotify?unlike=1&liked=1">Allow unliking to finish the move</a>)}
      </div>
    </Dialog>}
  </div>;
}

createRoot(document.getElementById('root')!).render(<App />);
