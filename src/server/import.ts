import { parse } from 'csv-parse/sync';
import type { ImportRow, SourceTrack, Track } from '../model.ts';
import { Failure } from './spotify.ts';

export function readCsv(csv: string) {
  let records: string[][];
  try {
    records = parse(csv, { bom: true, skip_empty_lines: true, relax_column_count: true, trim: true });
  } catch {
    throw new Failure('The CSV contains invalid quoting. Check the file and try again.');
  }
  const [header = [], ...data] = records;
  const aliases: Record<string, string> = { 'song title': 'title', 'artist name': 'artist', 'album title': 'album', 'video id': 'video_id' };
  const columns = header.map(name => aliases[name.toLowerCase()] ?? name.toLowerCase());
  if ((!columns.includes('video_id') && !(columns.includes('title') && columns.includes('artist'))) || new Set(columns).size !== columns.length) {
    throw new Failure('Choose a YouTube Takeout CSV with a Video ID column or a track CSV with title and artist columns.');
  }
  if (data.length > 5000) throw new Failure('Import up to 5,000 rows at a time.');

  const rows: ImportRow[] = [];
  const errors: string[] = [];
  for (const [index, record] of data.entries()) {
    const read = (column: string) => record[columns.indexOf(column)]?.trim();
    const video = read('video_id');
    const videoId = video && /^[A-Za-z0-9_-]{11}$/.test(video) ? video : undefined;
    const title = read('title');
    const artist = read('artist');
    const album = read('album') || undefined;
    const rawDuration = read('duration_ms');
    const duration = rawDuration ? Number(rawDuration) : undefined;
    const id = index + 2;
    if ((!videoId && (!title || !artist)) || record.length > columns.length ||
        (duration !== undefined && (!/^\d+$/.test(rawDuration!) || !Number.isSafeInteger(duration) || duration <= 0))) {
      errors.push(`Row ${id}: provide a valid YouTube video ID or title and artist, plus a positive duration in milliseconds if supplied.`);
      continue;
    }
    rows.push({ id, title: title || '', artist: artist || '', videoId, album, duration, status: 'pending', candidates: [] });
  }
  return { rows, errors };
}

export async function youtubeMetadata(videoId: string) {
  const url = new URL('https://www.youtube.com/oembed');
  url.searchParams.set('url', `https://www.youtube.com/watch?v=${videoId}`);
  url.searchParams.set('format', 'json');
  let response: Response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(8000), redirect: 'error' });
  } catch {
    throw new Failure('YouTube metadata lookup did not respond. Try matching again.', 503);
  }
  if ([400, 401, 403, 404, 410].includes(response.status)) return undefined;
  if (!response.ok) throw new Failure('YouTube metadata lookup is temporarily unavailable. Try matching again.', 503);
  const data: { title?: string; author_name?: string } | null = await response.json().catch(() => null);
  if (!data) throw new Failure('YouTube returned unreadable metadata. Try matching again.', 503);
  if (typeof data.title !== 'string' || !data.title.trim()) return undefined;
  const author = typeof data.author_name === 'string' ? data.author_name.trim() : '';
  const topic = / - Topic$/i.test(author);
  return { title: data.title.trim(), artist: author.replace(/ - Topic$/i, ''), topic };
}

const version = /\b(live|remix(?:ed)?|cover|acoustic|instrumental|karaoke|remaster(?:ed)?|demo|radio edit|extended|sped up|slowed|unplugged)\b/giu;
export const normalized = (value: string) => value.normalize('NFKD').replace(/\p{M}/gu, '')
  .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function qualifiers(value: string) {
  return [...new Set((normalized(value).match(version) ?? []).map(word => word.replace(/ed$/, '')))].sort().join(' ');
}

function baseTitle(title: string) {
  return normalized(title.replace(/(?:\s+[-–—]\s+|\s*[([]).*$/u, ''));
}

export function classify(source: SourceTrack, tracks: Track[]): Pick<ImportRow, 'status' | 'selected' | 'candidates'> {
  const unique = new Map(tracks.filter(track => track.available && track.uri).map(track => [track.uri, track]));
  const candidates = [...unique.values()].filter(track => normalized(source.title) === normalized(track.title) ||
    baseTitle(source.title) === baseTitle(track.title));
  const exact = candidates.filter(track => normalized(source.title) === normalized(track.title) &&
    normalized(source.artist) === normalized(track.artist) &&
    qualifiers(`${source.title} ${source.album ?? ''}`) === qualifiers(`${track.title} ${track.album}`) &&
    (!source.album || normalized(source.album) === normalized(track.album)) &&
    (source.duration === undefined || (track.duration > 0 && Math.abs(track.duration - source.duration) <= 3000)));
  if (exact.length === 1) return { status: 'matched', selected: exact[0], candidates };
  return { status: candidates.length ? 'review' : 'missing', candidates };
}

function csvCell(value: string | number | undefined) {
  const text = String(value ?? '');
  const safe = /^[\t\r\n]|^\s*[=+@-]/u.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export function unmatchedCsv(rows: ImportRow[]) {
  return ['title,artist,album,duration_ms,video_id', ...rows.filter(row => !row.selected && row.status !== 'pending' && row.status !== 'skipped')
    .map(row => [row.title, row.artist, row.album, row.duration, row.videoId].map(csvCell).join(','))].join('\r\n') + '\r\n';
}
