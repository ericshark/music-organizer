import { Check, ChevronDown, X } from 'lucide-react';
import type { Operation } from '../model.ts';

const plural = (count: number, word = 'song') => `${count.toLocaleString()} ${word}${count === 1 ? '' : 's'}`;

export const operationNames: Record<Operation['kind'], string> = {
  cleanup: 'Removed songs', move: 'Moved songs', copy: 'Copied songs', transfer: 'YouTube Music transfer', unlike: 'Unliked songs',
};
const pastTense: Record<Operation['kind'], string> = { cleanup: 'removed', move: 'moved', copy: 'copied', transfer: 'added', unlike: 'unliked' };
const presentTense: Record<Operation['kind'], string> = { cleanup: 'Removing', move: 'Moving', copy: 'Copying', transfer: 'Adding', unlike: 'Unliking' };

export type Tone = 'done' | 'failed' | 'running';
export function tone(operation: Operation): Tone {
  return operation.status === 'complete' ? 'done' : operation.status === 'running' || operation.status === 'preview' ? 'running' : 'failed';
}
export const toneLabel: Record<Tone, string> = { done: 'Complete', failed: 'Failed', running: 'In progress' };

/** Where the songs came from or went, for one line of text. */
export function place(operation: Operation) {
  if (operation.kind === 'move') return `${operation.sourceName ?? 'Playlist'} → ${operation.target}`;
  if (operation.kind === 'copy') return `Liked Songs → ${operation.target}`;
  return operation.target;
}

export function changedCount(operation: Operation) {
  const total = operation.total ?? operation.requested.length;
  const done = Math.min(operation.done, total || operation.done);
  return operation.status === 'complete' || !total ? `${plural(done)} ${pastTense[operation.kind]}` : `${done.toLocaleString()} of ${plural(total)} ${pastTense[operation.kind]}`;
}

export function StatusDot({ operation }: { operation: Operation }) {
  const value = tone(operation);
  return <span className="status-dot" data-tone={value} role="img" aria-label={toneLabel[value]}>
    {value === 'done' ? <Check size={12} strokeWidth={3} /> : value === 'failed' ? <X size={12} strokeWidth={3} /> : null}
  </span>;
}

/** The question asked before a Spotify change starts. */
export function ConfirmContent({ operation, moveFromLiked, onCancel, onConfirm }: {
  operation: Operation; moveFromLiked: boolean; onCancel: () => void; onConfirm: () => void;
}) {
  const count = operation.requested.length;
  const songs = <strong>{plural(count)}</strong>;
  const lead = operation.kind === 'cleanup' ? <>Remove {songs} from <strong>{operation.target}</strong>?</>
    : operation.kind === 'unlike' ? <>Unlike {songs} from <strong>Liked Songs</strong>?</>
      : operation.kind === 'move' ? <>Move {songs} from <strong>{operation.sourceName}</strong> to <strong>{operation.target}</strong>?</>
        : operation.kind === 'copy' ? <>{moveFromLiked ? 'Move' : 'Copy'} {songs} from <strong>Liked Songs</strong> to <strong>{operation.target}</strong>?</>
          : <>Add {songs} to <strong>{operation.target}</strong>?</>;
  const destructive = operation.kind === 'cleanup' || operation.kind === 'unlike';
  return <>
    <p className="confirm-lead">{lead}</p>
    {operation.kind === 'copy' && moveFromLiked && <p className="muted">The songs are added to the playlist first, then unliked.</p>}
    {count > 0 && <details className="confirm-list">
      <summary><ChevronDown size={16} aria-hidden="true" /> Show {count === 1 ? 'the song' : `all ${plural(count)}`}</summary>
      <ol>{operation.requested.map((label, index) => <li key={index}>{label}</li>)}</ol>
    </details>}
    {operation.outcomes.length > 0 && <details className="confirm-list skipped">
      <summary><ChevronDown size={16} aria-hidden="true" /> {plural(operation.outcomes.length)} not included</summary>
      <ul>{operation.outcomes.map((item, index) => <li key={index}><span>{item.label}</span><small>{item.result}</small></li>)}</ul>
    </details>}
    {count === 0 && <p className="notice">None of the selected songs can be changed.</p>}
    <div className="actions">
      <button className="ghost" onClick={onCancel}>Cancel</button>
      <button className={destructive ? 'danger' : 'primary'} disabled={!count} onClick={onConfirm}>Confirm</button>
    </div>
  </>;
}

/** Live progress for the operation that is running, shown under the playlist card. */
export function ProgressCard({ operation, onView, onDismiss }: { operation: Operation; onView: () => void; onDismiss: () => void }) {
  const value = tone(operation);
  const total = operation.total ?? operation.requested.length;
  const done = Math.min(operation.done, total);
  const percent = value === 'done' ? 100 : total ? Math.round((done / total) * 100) : 0;
  return <section className="progress-card" data-tone={value} aria-label="Spotify operation progress">
    <div className="progress-top">
      <StatusDot operation={operation} />
      <strong>{value === 'running' ? `${presentTense[operation.kind]} songs…` : value === 'done' ? 'Done' : 'Stopped'}</strong>
      {value !== 'running' && <button className="icon small" aria-label="Dismiss progress" onClick={onDismiss}><X size={14} /></button>}
    </div>
    <p className="progress-place">{place(operation)}</p>
    <div className="progress-bar" role="progressbar" aria-label="Songs changed" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
      <span style={{ width: `${percent}%` }} />
    </div>
    <p className="progress-count" role="status">{changedCount(operation)}</p>
    {value === 'failed' && <>
      {operation.error && <p className="progress-error">{operation.error}</p>}
      <button className="secondary small" onClick={onView}>View and retry</button>
    </>}
  </section>;
}
