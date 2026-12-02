export type Track = {
  uri: string | null;
  original?: string;
  title: string;
  artist: string;
  album: string;
  duration: number;
  artwork?: string;
  url?: string;
  available: boolean;
  /** When the song was added to the playlist or liked, as an ISO timestamp. */
  added?: string;
};
export type Playlist = {
  id: string;
  name: string;
  owner: string;
  access: 'owned' | 'collaborative' | 'followed';
  total?: number;
  artwork?: string;
  url: string;
};
export type PlaylistState = { playlist: Playlist; snapshot: string; tracks: Track[] };
export type Decision = 'keep' | 'remove' | 'skip';
export type Review = {
  id: string;
  version: number;
  source: PlaylistState;
  cursor: number;
  decisions: Record<number, Decision>;
  undo: { cursor: number; previous: [number, Decision | null][] }[];
  closed: boolean;
};
export type SourceTrack = {
  id: number;
  title: string;
  artist: string;
  videoId?: string;
  album?: string;
  duration?: number;
};
export type ImportRow = SourceTrack & {
  fromVideo?: boolean;
  status: 'pending' | 'matched' | 'review' | 'missing' | 'skipped';
  candidates: Track[];
  selected?: Track;
};
export type ImportDraft = { id: string; rows: ImportRow[]; errors: string[]; selection: number[] };
export type Outcome = { label: string; result: string };
export type OperationKind = 'cleanup' | 'move' | 'copy' | 'transfer' | 'unlike';
export type Operation = {
  id: string;
  kind: OperationKind;
  status: 'preview' | 'running' | 'paused' | 'conflict' | 'complete';
  target: string;
  targetUrl?: string;
  sourceName?: string;
  reviewId?: string;
  requested: string[];
  outcomes: Outcome[];
  error?: string;
  done: number;
  /** Songs the operation will change, for progress. */
  total?: number;
  /** When the operation was previewed, as an ISO timestamp. */
  created?: string;
};
