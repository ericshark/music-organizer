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
  const columns = header.map(name => name.toLowerCase());
  if (!columns.includes('title') || !columns.includes('artist') || new Set(columns).size !== columns.length) {
    throw new Failure('The CSV needs unique column names and both title and artist columns.');
  }
  if (data.length > 5000) throw new Failure('Import up to 5,000 rows at a time.');

  const rows: ImportRow[] = [];
  const errors: string[] = [];
  for (const [index, record] of data.entries()) {
    const read = (column: string) => record[columns.indexOf(column)]?.trim();
    const title = read('title');
    const artist = read('artist');
    const album = read('album') || undefined;
    const rawDuration = read('duration_ms');
    const duration = rawDuration ? Number(rawDuration) : undefined;
    const id = index + 2;
    if (!title || !artist || record.length > columns.length ||
        (duration !== undefined && (!/^\d+$/.test(rawDuration!) || !Number.isSafeInteger(duration) || duration <= 0))) {
      errors.push(`Row ${id}: provide a title, artist, and a positive duration in milliseconds if supplied.`);
      continue;
    }
    rows.push({ id, title, artist, album, duration, status: 'pending', candidates: [] });
  }
  return { rows, errors };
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
  return ['title,artist,album,duration_ms', ...rows.filter(row => !row.selected && row.status !== 'pending' && row.status !== 'skipped')
    .map(row => [row.title, row.artist, row.album, row.duration].map(csvCell).join(','))].join('\r\n') + '\r\n';
}
