import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUpRight, Disc3, X } from 'lucide-react';
import type { Playlist, Track } from '../model.ts';

export async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch('/api' + path, {
    method, ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 401) window.dispatchEvent(new Event('spotify-expired'));
    throw new Error(result.error ?? 'The request failed.');
  }
  return result;
}

export function useAction() {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const run = async (work: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try { await work(); }
    catch (error) { setError(error instanceof Error ? error.message : 'Try again.'); }
    finally { lock.current = false; setBusy(false); }
  };
  return { error, busy, run };
}

export function ErrorNote({ error }: { error?: string }) {
  return error ? <p className="notice error" role="alert">{error}</p> : null;
}

export function Dialog({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} onCancel={event => { event.preventDefault(); onClose(); }} aria-label={title}>
    <header className="dialog-head"><h2>{title}</h2><button className="icon" aria-label="Close dialog" onClick={onClose}><X /></button></header>
    {children}
  </dialog>;
}

export function Artwork({ src, href, size = 'small' }: { src?: string; href?: string; size?: 'small' | 'large' }) {
  const [failed, setFailed] = useState('');
  const content = src && src !== failed
    ? <img src={src} alt="" loading={size === 'small' ? 'lazy' : 'eager'} onError={() => setFailed(src)} />
    : <Disc3 aria-hidden="true" />;
  const className = 'art ' + size;
  return href ? <a className={className} href={href} target="_blank" rel="noreferrer" aria-label="Open artwork’s item in Spotify">{content}</a>
    : <span className={className}>{content}</span>;
}

export function SpotifyLink({ url, children = 'Open in Spotify' }: { url?: string; children?: ReactNode }) {
  return url ? <a className="external" href={url} target="_blank" rel="noreferrer">{children} <ArrowUpRight size={15} /></a> : null;
}

export function TrackName({ track }: { track: Track }) {
  return <div className="track-name"><Artwork src={track.artwork} href={track.url} />
    <span>{track.url ? <a href={track.url} target="_blank" rel="noreferrer">{track.title}</a> : <strong>{track.title}</strong>}
      <small>{track.artist || '—'}</small></span></div>;
}

export function duration(ms: number) {
  return ms ? `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}` : '—';
}

export type Destination = { id: string } | { name: string };
export function DestinationPicker({ playlists, value, onChange }: {
  playlists: Playlist[]; value: Destination; onChange: (value: Destination) => void;
}) {
  return <div className="destination">
    <label>Destination playlist<select value={'id' in value ? value.id : 'new'} onChange={event =>
      onChange(event.target.value === 'new' ? { name: '' } : { id: event.target.value })}>
      <option value="new">Create a private playlist</option>
      {playlists.filter(playlist => playlist.access !== 'followed').map(playlist =>
        <option key={playlist.id} value={playlist.id}>{playlist.name}{playlist.access === 'collaborative' ? ' (collaborative)' : ''}</option>)}
    </select></label>
    {'name' in value && <label>New playlist name<input value={value.name} onChange={event => onChange({ name: event.target.value })}
      maxLength={100} placeholder="Name your playlist" /></label>}
  </div>;
}

export function PageTitle({ title, children }: { title: string; children: ReactNode }) {
  return <header className="page-title"><h1>{title}</h1><p>{children}</p></header>;
}

export function downloadCsv() {
  const link = document.createElement('a');
  const url = URL.createObjectURL(new Blob(['title,artist,album,duration_ms\r\n'], { type: 'text/csv' }));
  link.href = url;
  link.download = 'music-organizer-template.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
