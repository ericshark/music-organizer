import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowRight, ArrowUpRight, AudioLines, Disc3, Heart, History, LayoutGrid, ListChecks, LogOut, Music2, Upload } from 'lucide-react';
import type { Operation, Playlist } from '../model.ts';
import { OrganizePage } from './organize.tsx';
import { ReviewPage } from './review.tsx';
import { TransferPage } from './transfer.tsx';
import { api, Artwork, Dialog, ErrorNote, PageTitle, SpotifyLink, useAction } from './ui.tsx';
import './style.css';

type Status = { configured: boolean; connected: boolean; canPlay: boolean; canUnlike: boolean; account?: string };
type LibraryHistory = {
  reviews: { id: string; playlist: Playlist; total: number; reviewed: number; closed: boolean }[];
  imports: { id: string; count: number }[];
  operations: Operation[];
};

const routes = [
  { path: '/', label: 'Overview', Icon: LayoutGrid },
  { path: '/review', label: 'Review', Icon: ListChecks },
  { path: '/organize', label: 'Organize', Icon: Heart },
  { path: '/transfer', label: 'Transfer', Icon: Upload },
  { path: '/history', label: 'History', Icon: History },
];
const operationNames = { cleanup: 'Playlist cleanup', move: 'Playlist move', copy: 'Liked Songs copy', transfer: 'YouTube Music transfer', unlike: 'Unlike tracks' };
const operationStatus = { preview: 'Preview', running: 'In progress', paused: 'Paused', conflict: 'Needs attention', complete: 'Complete' };

function App() {
  const [route, setRoute] = useState(location.pathname);
  const [initial, setInitial] = useState(new URLSearchParams(location.search));
  const [status, setStatus] = useState<Status>();
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [liked, setLiked] = useState<number>();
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
    const results = await Promise.allSettled([
      api<Playlist[]>('/playlists'), api<{ count: number }>('/liked/count'), api<LibraryHistory>('/history'),
    ]);
    if (results[0].status === 'fulfilled') setPlaylists(results[0].value);
    if (results[1].status === 'fulfilled') setLiked(results[1].value.count);
    if (results[2].status === 'fulfilled') setHistory(results[2].value);
    const failed = results.find(result => result.status === 'rejected');
    setLoadError(failed?.reason instanceof Error ? failed.reason.message : '');
  }

  useEffect(() => {
    void refreshStatus();
    const onExpired = () => void refreshStatus();
    const onBack = () => { setRoute(location.pathname); setInitial(new URLSearchParams(location.search)); };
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
          if (result.reviewId && result.status === 'complete') {
            window.dispatchEvent(new CustomEvent('spotify-review-complete', { detail: result.reviewId }));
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

  function navigate(event: React.MouseEvent<HTMLAnchorElement>) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const url = new URL(event.currentTarget.href);
    window.history.pushState(null, '', url.pathname + url.search);
    setRoute(url.pathname);
    setInitial(url.searchParams);
    window.scrollTo(0, 0);
  }

  const progress = operation?.status === 'running';
  const authError = initial.get('auth');
  const ownedPlaylists = playlists.filter(playlist => playlist.access === 'owned');
  return <div className="shell">
    <aside>
      <a className="brand" href="/" onClick={navigate}><span className="brand-icon"><AudioLines size={24} /></span><span>Music<br />Organizer</span></a>
      <nav aria-label="Main navigation">{routes.map(({ path, label, Icon }) =>
        <a key={path} href={path} onClick={navigate} aria-current={route === path ? 'page' : undefined}><Icon size={19} /><span>{label}</span></a>)}</nav>
      <button className="connection" onClick={() => setSettings(true)}>
        <span className={connected ? 'dot online' : 'dot'} /><span><strong>{connected ? status.account ?? 'Spotify' : 'Spotify account'}</strong>
          <small>{connected ? 'Connected' : 'Connect Spotify'}</small></span>
      </button>
    </aside>
    <main id="main-content">
      {authError && <ErrorNote error={authError === 'account' ? 'Connect the same Spotify account to resume, or disconnect the saved account first.' : 'Spotify connection was not completed. Try connecting again.'} />}
      <ErrorNote error={loadError} />
      {loadError && connected && <button className="secondary recovery" onClick={() => void refreshLibrary()}>Refresh Spotify data</button>}
      {route === '/' ? <>
        <section className="hero">
          <div className="hero-copy">
            <span className="hero-label"><Music2 size={16} /> Your music library</span>
            <h1>Make room for<br />what you play.</h1>
            <p>Review playlists, organize Liked Songs, and bring tracks over from YouTube Music.</p>
            {connected ? <a className="hero-cta" href="/review" onClick={navigate}>Review a playlist <ArrowRight size={18} /></a>
              : <button className="hero-cta" onClick={() => setSettings(true)}>Connect Spotify <ArrowRight size={18} /></button>}
          </div>
          <div className="hero-image" aria-hidden="true"><div className="record"><span><AudioLines size={40} strokeWidth={1.25} /></span></div></div>
        </section>
        <section aria-label="Quick actions" className="workflow-grid">
          {[
            { path: '/review', label: 'Review playlists', description: 'Keep, remove, or revisit tracks at your own pace.', Icon: ListChecks },
            { path: '/organize', label: 'Organize Liked Songs', description: 'Copy selected songs into a Spotify playlist.', Icon: Heart },
            { path: '/transfer', label: 'Transfer tracks', description: 'Match a YouTube Music track list to Spotify.', Icon: Upload },
          ].map(({ path, label, description, Icon }) =>
            <a className="workflow" key={path} href={path} onClick={navigate}><span><Icon size={21} /><ArrowUpRight size={18} /></span><strong>{label}</strong><small>{description}</small></a>)}
        </section>
        {connected && <div className="dashboard-grid">
          <section className="panel">
            <div className="section-head"><h2>Your playlists</h2><span className="muted">{ownedPlaylists.length} playlists · {liked ?? '—'} liked songs</span></div>
            {ownedPlaylists.length ? ownedPlaylists.slice(0, 6).map(playlist => <a className="library-row dashboard-playlist" key={playlist.id}
              href={'/review?playlist=' + playlist.id} onClick={navigate}>
              <Artwork src={playlist.artwork} /><div className="grow"><strong>{playlist.name}</strong><small>{playlist.total === undefined ? 'Spotify playlist' : `${playlist.total} tracks`}</small></div>
              <ArrowRight aria-hidden="true" size={18} />
            </a>) : <p className="empty">Your Spotify playlists will appear here.</p>}
            <div className="section-foot"><a className="external" href="/review" onClick={navigate}>Browse all playlists <ArrowRight size={16} /></a></div>
          </section>
          <section className="panel">
            <div className="section-head"><h2>Pick up where you left off</h2></div>
            {history.reviews.filter(review => !review.closed).slice(0, 3).map(review => <div className="library-row" key={review.id}>
              <div className="grow"><strong>{review.playlist.name}</strong><small>{review.reviewed} of {review.total} reviewed</small></div>
              <a className="secondary" href={'/review?draft=' + review.id} onClick={navigate}>Resume</a>
            </div>)}
            {history.operations.slice(0, 3).map(item => <div className="library-row" key={item.id}>
              <div className="grow"><strong>{item.target}</strong><small>{operationNames[item.kind]} · {operationStatus[item.status]}</small></div>
              <button className="secondary" onClick={() => setOperation(item)}>View</button>
            </div>)}
            {!history.reviews.some(review => !review.closed) && !history.operations.length && <p className="empty">Your reviews and transfers will appear here.</p>}
            <div className="section-foot"><a className="external" href="/history" onClick={navigate}>Open history <ArrowRight size={16} /></a></div>
          </section>
        </div>}
      </> : route === '/history' ? <>
        <PageTitle title="History & recovery">Find saved reviews, transfers, and backup playlists.</PageTitle>
        {history.operations.length === 0 && history.reviews.length === 0 && history.imports.length === 0 && <p className="notice">Your activity will appear here after your first review or transfer.</p>}
        {history.operations.length > 0 && <section className="panel"><div className="section-head"><h2>Spotify operations</h2></div>
          {history.operations.map(item => <div className="library-row" key={item.id}>
            <div className="grow"><strong>{item.target}</strong><small>{operationNames[item.kind]} · {operationStatus[item.status]}</small></div>
            <SpotifyLink url={item.backupUrl}>Backup playlist</SpotifyLink>
            <button className="secondary" onClick={() => setOperation(item)}>View results</button>
          </div>)}</section>}
        {history.reviews.length > 0 && <section className="panel"><div className="section-head"><h2>Playlist reviews</h2></div>
          {history.reviews.map(item => <div className="library-row" key={item.id}><div className="grow"><strong>{item.playlist.name}</strong>
            <small>{item.closed ? 'Cleanup complete' : `${item.reviewed} of ${item.total} reviewed`}</small></div>
            {connected && <a className="secondary" href={'/review?draft=' + item.id} onClick={navigate}>{item.closed ? 'View review' : 'Resume review'}</a>}
          </div>)}</section>}
        {history.imports.length > 0 && <section className="panel"><div className="section-head"><h2>Imported track lists</h2></div>
          {history.imports.map(item => <div className="library-row" key={item.id}><div className="grow"><strong>YouTube Music import</strong><small>{item.count} tracks</small></div>
            {connected && <a className="secondary" href={'/transfer?draft=' + item.id} onClick={navigate}>Open import</a>}
          </div>)}</section>}
      </> : !connected ? <section className="panel import-panel"><div className="import-icon"><Disc3 size={28} /></div>
        <h1>{status ? 'Connect Spotify to continue' : 'Checking Spotify connection…'}</h1>
        {status && <button className="primary" onClick={() => setSettings(true)}>Connect Spotify</button>}
      </section> : route === '/review' ? <ReviewPage key={route + initial.toString()} playlists={playlists} initial={initial} canPlay={status.canPlay} onPreview={setOperation} modal={Boolean(operation || settings)} />
        : route === '/organize' ? <OrganizePage playlists={playlists} onPreview={setOperation} />
          : <TransferPage key={route + initial.toString()} playlists={playlists} initial={initial} onPreview={setOperation} />}
    </main>
    {settings && <Dialog title="Spotify connection" onClose={() => setSettings(false)}>
      <ErrorNote error={action.error} />
      {connected ? <>
        <p>Connected as <strong>{status.account}</strong>.</p>
        <p className="muted">Disconnecting deletes local reviews, imports, and operation history. Playlists and backups in Spotify stay available.</p>
        <button className="danger" disabled={action.busy} onClick={() => void action.run(async () => {
          await api('/disconnect', 'POST');
          setPlaylists([]); setLiked(undefined); setHistory({ reviews: [], imports: [], operations: [] });
          await refreshStatus(); setSettings(false);
        })}><LogOut size={17} /> Disconnect and delete local data</button>
      </> : <>
        <p>Music Organizer reads your playlists and Liked Songs. Playlist write access lets it create backups and apply changes you confirm. Review progress and history are stored on this computer.</p>
        {status?.configured ? <a className="primary" href="/auth/spotify">Connect with Spotify <ArrowUpRight size={17} /></a>
          : <p className="notice">Set <code>SPOTIFY_CLIENT_ID</code> in <code>.env</code> and restart the app. See the setup instructions in the README.</p>}
        {status?.account && <button className="secondary" onClick={() => void action.run(async () => {
          await api('/disconnect', 'POST');
          setPlaylists([]); setLiked(undefined); setHistory({ reviews: [], imports: [], operations: [] });
          await refreshStatus(); setSettings(false);
        })}>Delete saved account and local data</button>}
      </>}
    </Dialog>}
    {operation && <Dialog title={operation.status === 'preview' ? 'Preview ' + operationNames[operation.kind].toLowerCase() : operationNames[operation.kind]} onClose={() => setOperation(undefined)}>
      <p><strong>{operation.sourceName ? operation.sourceName + ' → ' : ''}{operation.target}</strong> · {operationStatus[operation.status]}</p>
      {operation.kind === 'cleanup' && operation.status === 'preview' && <p className="muted">A private backup must be verified before removals begin.</p>}
      {operation.kind === 'move' && operation.status === 'preview' && <p className="muted">The source is backed up first. The app removes tracks from the source only after verifying the destination.</p>}
      <ErrorNote error={operation.error || action.error} />
      {progress && <p role="status">{operation.done} changes verified. You can check progress in History.</p>}
      {operation.status === 'preview' && <>
        {operation.reviewCounts && <p className="muted">{operation.reviewCounts.keep} keep · {operation.reviewCounts.remove} marked remove · {operation.reviewCounts.skip} skipped · {operation.reviewCounts.unreviewed} unreviewed</p>}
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
        {operation.status === 'paused' && connected && <button className="primary" disabled={action.busy} onClick={() => void action.run(async () =>
          setOperation(await api(`/operations/${operation.id}/retry`, 'POST')))}>Retry pending work</button>}
        {!connected && status?.configured && operation.status !== 'complete' && <a className="primary" href="/auth/spotify">Reconnect Spotify</a>}
        {operation.kind === 'copy' && operation.done > 0 && !progress && connected && (status.canUnlike
          ? <button className="secondary" disabled={action.busy} onClick={() => void action.run(async () =>
            setOperation(await api(`/operations/${operation.id}/unlike-preview`, 'POST')))}>Preview unlike</button>
          : <a className="secondary" href="/auth/spotify?unlike=1">Grant permission to unlike copied tracks</a>)}
      </div>
    </Dialog>}
  </div>;
}

createRoot(document.getElementById('root')!).render(<App />);
