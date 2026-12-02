import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowUpRight, AudioLines, LogOut } from 'lucide-react';
import type { Operation, Playlist } from '../model.ts';
import { LibraryPage } from './library.tsx';
import { TransferPage } from './transfer.tsx';
import { api, Dialog, ErrorNote, PageTitle, SpotifyLink, useAction } from './ui.tsx';
import { changedCount, ConfirmContent, operationNames, place, StatusDot, tone, toneLabel } from './operations.tsx';
import { usePlaylistPlayback } from './playback.tsx';
import './style.css';

type Status = { configured: boolean; connected: boolean; canPlay: boolean; canUnlike: boolean; account?: string };

const routes = [
  { path: '/review', label: 'Library' },
  { path: '/transfer', label: 'Transfer' },
  { path: '/history', label: 'History' },
];
// The library is the home screen; older links to the overview and Organize land there.
const normalize = (path: string) => path === '/' || path === '/organize' ? '/review' : path;
const historyDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function App() {
  const [route, setRoute] = useState(normalize(location.pathname));
  const [initial, setInitial] = useState(new URLSearchParams(location.search));
  const [status, setStatus] = useState<Status>();
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [history, setHistory] = useState<Operation[]>([]);
  // A preview waiting for confirmation, or a finished operation opened to view its results.
  const [operation, setOperation] = useState<Operation>();
  // The operation shown in the progress card.
  const [active, setActive] = useState<Operation>();
  const [settings, setSettings] = useState(false);
  const [loadError, setLoadError] = useState('');
  const action = useAction();
  // The browser player lives here so it stays connected while playlists open and change.
  const advance = useRef<() => boolean>(() => false);
  const playback = usePlaylistPlayback(Boolean(status?.connected && status.canPlay), () => advance.current());

  async function refreshStatus() {
    try { setStatus(await api('/status')); }
    catch (error) { setLoadError(String(error)); }
  }
  async function refreshHistory() {
    setHistory((await api<{ operations: Operation[] }>('/history')).operations);
  }
  async function refreshLibrary() {
    const results = await Promise.allSettled([api<Playlist[]>('/playlists'), refreshHistory()]);
    if (results[0].status === 'fulfilled') setPlaylists(results[0].value);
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
    if (route === '/history') void refreshHistory().catch(error => setLoadError(error.message));
  }, [route]);

  // A move out of Liked Songs copies first, then unlikes the copied songs.
  const unlikeAfter = useRef<string | undefined>(undefined);
  function start(preview: Operation, retry = false) {
    setOperation(undefined);
    if (!retry && preview.kind === 'copy' && status?.canUnlike) unlikeAfter.current = preview.id;
    setActive({ ...preview, status: 'running', error: undefined });
    void api<Operation>(`/operations/${preview.id}/${retry ? 'retry' : 'confirm'}`, 'POST')
      .then(setActive)
      .catch((error: Error) => setActive({ ...preview, status: 'paused', error: error.message }));
  }

  const runningId = active?.status === 'running' ? active.id : undefined;
  useEffect(() => {
    if (!runningId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const result = await api<Operation>('/operations/' + runningId);
        if (stopped) return;
        setActive(current => current?.id === runningId ? result : current);
        if (result.status === 'running') { timer = setTimeout(poll, 350); return; }
        void refreshLibrary();
        if (result.status !== 'complete') return;
        window.dispatchEvent(new CustomEvent('spotify-operation-complete', { detail: { reviewId: result.reviewId, kind: result.kind } }));
        if (unlikeAfter.current === result.id && result.done > 0) {
          unlikeAfter.current = undefined;
          start(await api<Operation>(`/operations/${result.id}/unlike-preview`, 'POST'));
          return;
        }
        // The card shows "Done" briefly, then goes away.
        timer = setTimeout(() => setActive(current => current?.id === runningId ? undefined : current), 2500);
      } catch (error) {
        if (!stopped) {
          setLoadError(error instanceof Error ? error.message : 'Unable to check progress.');
          timer = setTimeout(poll, 2000);
        }
      }
    }
    timer = setTimeout(poll, 250);
    return () => { stopped = true; clearTimeout(timer); };
    // start() is stable enough here: it only reads the latest status when a copy finishes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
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

  const authError = initial.get('auth');
  const failed = operation && tone(operation) === 'failed';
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
        <PageTitle title="History">Every change made in Spotify, newest first.</PageTitle>
        {history.length === 0 ? <p className="notice">Changes you make in Spotify will appear here.</p>
          : <section className="panel history-list" aria-label="Spotify operations">
            {history.map(item => <div className="history-row" key={item.id}>
              <StatusDot operation={item} />
              <div className="grow"><strong>{place(item)}</strong>
                <small>{operationNames[item.kind]} · {changedCount(item)}{item.created ? ` · ${historyDate.format(new Date(item.created))}` : ''}</small></div>
              <button className="secondary" onClick={() => setOperation(item)}>View results</button>
            </div>)}
          </section>}
      </> : !connected ? <section className="panel import-panel">
        <h1>{status ? 'Connect Spotify to continue' : 'Checking Spotify connection…'}</h1>
        {status && <button className="primary" onClick={() => setSettings(true)}>Connect Spotify</button>}
      </section> : route === '/review' ? <LibraryPage key={route + initial.toString()} playlists={playlists} initial={initial} canPlay={status.canPlay}
        canUnlike={status.canUnlike} onPreview={setOperation} go={go} playback={playback} advance={advance}
        active={active} onViewActive={() => setOperation(active)} onDismissActive={() => setActive(undefined)} />
        : <TransferPage key={route + initial.toString()} playlists={playlists} initial={initial} onPreview={setOperation}
          active={active} onViewActive={() => setOperation(active)} onDismissActive={() => setActive(undefined)} />}
    </main>
    {settings && <Dialog title="Spotify connection" onClose={() => setSettings(false)}>
      <ErrorNote error={action.error} />
      {connected ? <>
        <p>Connected as <strong>{status.account}</strong>.</p>
        <p className="muted">Disconnecting deletes local reviews, imports, and operation history. Your playlists in Spotify are not changed.</p>
        <div className="actions"><button className="danger" disabled={action.busy} onClick={() => void action.run(async () => {
          await api('/disconnect', 'POST');
          setPlaylists([]); setHistory([]);
          await refreshStatus(); setSettings(false);
        })}><LogOut size={16} /> Disconnect and delete local data</button></div>
      </> : <>
        <p>Music Organizer reads your playlists and Liked Songs. Playlist write access lets it apply the changes you confirm. History is stored on this computer.</p>
        {status?.configured ? <div className="actions"><a className="primary" href="/auth/spotify">Connect with Spotify <ArrowUpRight size={16} /></a></div>
          : <p className="notice">Set <code>SPOTIFY_CLIENT_ID</code> in <code>.env</code> and restart the app. See the setup instructions in the README.</p>}
        {status?.account && <button className="secondary" onClick={() => void action.run(async () => {
          await api('/disconnect', 'POST');
          setPlaylists([]); setHistory([]);
          await refreshStatus(); setSettings(false);
        })}>Delete saved account and local data</button>}
      </>}
    </Dialog>}
    {operation && (operation.status === 'preview'
      ? <Dialog title={{ cleanup: 'Remove songs', unlike: 'Unlike songs', move: 'Move songs', copy: status?.canUnlike ? 'Move songs' : 'Copy songs', transfer: 'Add songs' }[operation.kind]}
        onClose={() => setOperation(undefined)}>
        <ConfirmContent operation={operation} moveFromLiked={Boolean(status?.canUnlike)} onCancel={() => setOperation(undefined)} onConfirm={() => start(operation)} />
      </Dialog>
      : <Dialog title={operationNames[operation.kind]} onClose={() => setOperation(undefined)}>
        <p className="result-summary"><StatusDot operation={operation} /> <span><strong>{place(operation)}</strong>
          <small>{toneLabel[tone(operation)]} · {changedCount(operation)}</small></span></p>
        <ErrorNote error={operation.error || action.error} />
        {operation.outcomes.length > 0 ? <ul className="result-list">{operation.outcomes.map((item, index) =>
          <li key={index}><span>{item.label}</span><small>{item.result}</small></li>)}</ul>
          : <p className="muted">No songs were changed.</p>}
        <div className="actions">
          <SpotifyLink url={operation.targetUrl} />
          {failed && connected && <button className="primary" disabled={active?.status === 'running'} onClick={() => start(operation, true)}>Retry</button>}
          {failed && !connected && status?.configured && <a className="primary" href="/auth/spotify">Reconnect Spotify</a>}
          {operation.kind === 'copy' && operation.status === 'complete' && operation.done > 0 && connected && (status.canUnlike
            ? <button className="secondary" disabled={action.busy} onClick={() => void action.run(async () =>
              setOperation(await api(`/operations/${operation.id}/unlike-preview`, 'POST')))}>Unlike these songs</button>
            : <a className="secondary" href="/auth/spotify?unlike=1&liked=1">Allow unliking to finish the move</a>)}
        </div>
      </Dialog>)}
  </div>;
}

createRoot(document.getElementById('root')!).render(<App />);
