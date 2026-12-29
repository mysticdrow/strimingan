import { statSync } from 'node:fs';
import { join } from 'node:path';
import { parseCsv, toCsv } from './csv.ts';
import { UserError } from './errors.ts';
import { t } from './i18n.ts';
import { isTitleId } from './justwatch.ts';
import { CONFIG_DIR, DATA_DIR, readText, writeAtomic } from './paths.ts';
import { isLanguage } from '../shared/i18n.ts';
import { WATCHLIST, type Kind, type ListItem, type PublicSettings, type Rating, type Title, type TitleList } from '../shared/types.ts';

/**
 * A text file that the user may also edit by hand: it is re-read whenever it changed on disk,
 * and never overwritten while its content cannot be understood.
 */
class TextFile<T> {
  private value: T | null = null;
  private stamp = '';
  private readonly file: string;
  private readonly parse: (text: string | null) => T;
  private readonly format: (value: T) => string;
  private readonly mode: number;

  constructor(file: string, parse: (text: string | null) => T, format: (value: T) => string, mode = 0o644) {
    this.file = file;
    this.parse = parse;
    this.format = format;
    this.mode = mode;
  }

  private diskStamp(): string {
    const stat = statSync(this.file, { throwIfNoEntry: false });
    return stat ? `${stat.mtimeMs}:${stat.size}:${stat.ino}` : 'missing';
  }

  read(): T {
    const stamp = this.diskStamp();
    if (this.value === null || stamp !== this.stamp) {
      try {
        this.value = this.parse(readText(this.file));
      } catch (error) {
        throw new UserError(
          t().errors.unreadableFile(this.file, (error as Error).message),
          500,
        );
      }
      this.stamp = stamp;
    }
    return this.value;
  }

  write(value: T): void {
    this.read();
    writeAtomic(this.file, this.format(value), this.mode);
    this.value = value;
    this.stamp = this.diskStamp();
  }
}

// --- Ratings: ratings.csv ---------------------------------------------------------------

const COLUMNS = [
  'rating', 'title', 'original_title', 'year', 'type', 'note', 'date',
  'imdb_rating', 'imdb_id', 'genres', 'id', 'poster',
] as const;

const optionalNumber = (value: string | undefined) => {
  const n = Number((value ?? '').replace(',', '.'));
  return value && Number.isFinite(n) ? n : null;
};

export function parseRatings(text: string | null): Map<string, Rating> {
  const ratings = new Map<string, Rating>();
  if (!text?.trim()) return ratings;
  const [header, ...rows] = parseCsv(text);
  for (const name of ['rating', 'id']) if (!header!.includes(name)) throw new Error(t().errors.missingColumn(name));
  rows.forEach((row, index) => {
    const cell = (name: (typeof COLUMNS)[number]) => row[header!.indexOf(name)] ?? '';
    const rating = optionalNumber(cell('rating'));
    const id = cell('id');
    if (rating === null || rating < 0 || rating > 10 || !isTitleId(id))
      throw new Error(t().errors.badRow(index + 2));
    ratings.set(id, {
      id,
      rating,
      note: cell('note'),
      date: cell('date'),
      title: cell('title'),
      originalTitle: cell('original_title'),
      year: optionalNumber(cell('year')),
      kind: (cell('type') === 'series' ? 'SHOW' : 'MOVIE') satisfies Kind,
      imdbId: cell('imdb_id') || null,
      imdb: optionalNumber(cell('imdb_rating')),
      genres: cell('genres').split(' ').filter(Boolean),
      poster: cell('poster') || null,
    });
  });
  return ratings;
}

export function formatRatings(ratings: Map<string, Rating>): string {
  const rows = [...ratings.values()]
    .sort((a, b) => b.date.localeCompare(a.date))
    .map((r) => [
      String(r.rating), r.title, r.originalTitle, String(r.year ?? ''), r.kind === 'SHOW' ? 'series' : 'film',
      r.note, r.date, String(r.imdb ?? ''), r.imdbId ?? '', r.genres.join(' '), r.id, r.poster ?? '',
    ]);
  return toCsv([[...COLUMNS], ...rows]);
}

const ratingsFile = new TextFile(join(DATA_DIR, 'ratings.csv'), parseRatings, formatRatings);

export const getRatings = (): Rating[] => [...ratingsFile.read().values()].sort((a, b) => b.date.localeCompare(a.date));
export const getRating = (id: string): Rating | undefined => ratingsFile.read().get(id);

export function saveRating(title: Title, rating: number, note?: string): Rating {
  if (typeof rating !== 'number' || !Number.isFinite(rating) || rating < 0 || rating > 10)
    throw new UserError(t().errors.ratingRange);
  const ratings = new Map(ratingsFile.read());
  const entry: Rating = {
    id: title.id,
    rating: Math.round(rating * 10) / 10,
    note: (note ?? ratings.get(title.id)?.note ?? '').trim().slice(0, 5000),
    date: new Date().toISOString().slice(0, 19).replace('T', ' '),
    title: title.title,
    originalTitle: title.originalTitle,
    year: title.year,
    kind: title.kind,
    imdbId: title.imdbId,
    imdb: title.imdb,
    genres: title.genres,
    poster: title.poster,
  };
  ratings.set(title.id, entry);
  ratingsFile.write(ratings);
  return entry;
}

export function deleteRating(id: string): void {
  const ratings = new Map(ratingsFile.read());
  if (ratings.delete(id)) ratingsFile.write(ratings);
}

// --- Lists: lists.json ----------------------------------------------------------------

const emptyWatchlist = (): TitleList => ({
  id: WATCHLIST,
  name: t().watchlist,
  description: '',
  by: 'me',
  updated: '',
  items: [],
});

const listsFile = new TextFile<TitleList[]>(
  join(DATA_DIR, 'lists.json'),
  (text) => {
    const lists = text?.trim() ? (JSON.parse(text) as TitleList[]) : [];
    if (!Array.isArray(lists) || lists.some((l) => !l.id || !l.name || !Array.isArray(l.items)))
      throw new Error(t().errors.badFormat);
    return lists.some((l) => l.id === WATCHLIST) ? lists : [emptyWatchlist(), ...lists];
  },
  (lists) => JSON.stringify(lists, null, 2) + '\n',
);

export const getLists = (): TitleList[] => listsFile.read();

export function getList(id: string): TitleList {
  const list = getLists().find((l) => l.id === id);
  if (!list) throw new UserError(t().errors.noSuchList, 404);
  return list;
}

const slug = (name: string) =>
  name.toLowerCase().replaceAll('ł', 'l').normalize('NFKD').replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'list';

export function saveList(input: { id?: string; name: string; description?: string; by: 'me' | 'ai'; items: ListItem[] }): TitleList {
  const name = input.name.trim().slice(0, 120);
  if (!name) throw new UserError(t().errors.listNeedsName);
  const lists = getLists();
  const existing = input.id ? getList(input.id) : undefined;
  let id = existing?.id ?? slug(name);
  for (let n = 2; !existing && lists.some((l) => l.id === id); n++) id = `${slug(name)}-${n}`;
  const list: TitleList = {
    id,
    name,
    description: (input.description ?? existing?.description ?? '').trim().slice(0, 2000),
    by: existing?.by ?? input.by,
    updated: new Date().toISOString(),
    items: [...new Map(input.items.map((i) => [i.id, i])).values()],
  };
  listsFile.write(existing ? lists.map((l) => (l.id === id ? list : l)) : [...lists, list]);
  return list;
}

export function toggleInList(listId: string, title: Title, reason = ''): TitleList {
  const list = getList(listId);
  const items = list.items.some((i) => i.id === title.id)
    ? list.items.filter((i) => i.id !== title.id)
    : [{ id: title.id, title: title.title, year: title.year, reason }, ...list.items];
  return saveList({ ...list, items });
}

export function deleteList(id: string): void {
  if (id === WATCHLIST) throw new UserError(t().errors.listNotDeletable);
  getList(id);
  listsFile.write(getLists().filter((l) => l.id !== id));
}

// --- Taste notes: taste.md --------------------------------------------------------------

const tasteFile = new TextFile<string>(join(DATA_DIR, 'taste.md'), (text) => text ?? '', (text) => text);

export const getTaste = (): string => tasteFile.read();
export const saveTaste = (text: string): void => tasteFile.write(`${text.trim().slice(0, 20_000)}\n`);

// --- Settings -------------------------------------------------------------------------

type Settings = Omit<PublicSettings, 'hasTmdbKey' | 'dataDir'> & { tmdbKey: string | null };

const DEFAULTS: Settings = {
  language: 'en',
  country: 'US',
  services: null,
  includePaid: false,
  theme: 'auto',
  model: null,
  effort: null,
  tmdbKey: null,
};

const settingsFile = new TextFile<Settings>(
  join(CONFIG_DIR, 'settings.json'),
  (text) => ({ ...DEFAULTS, ...(text?.trim() ? JSON.parse(text) : {}) }),
  (settings) => JSON.stringify(settings, null, 2) + '\n',
  0o600,
);

export const getSettings = (): Settings => settingsFile.read();

export function publicSettings(): PublicSettings {
  const { tmdbKey, ...rest } = getSettings();
  return { ...rest, hasTmdbKey: Boolean(tmdbKey), dataDir: DATA_DIR };
}

export function updateSettings(patch: Record<string, unknown>): void {
  const next: Settings = { ...getSettings() };
  const text = (v: unknown, pattern: RegExp) => typeof v === 'string' && pattern.test(v);
  if (isLanguage(patch.language)) next.language = patch.language;
  if (text(patch.country, /^[A-Z]{2}$/)) next.country = patch.country as string;
  if (Array.isArray(patch.services) && patch.services.every((s) => text(s, /^[a-z0-9]{2,5}$/)))
    next.services = [...new Set(patch.services as string[])];
  if (typeof patch.includePaid === 'boolean') next.includePaid = patch.includePaid;
  if (text(patch.theme, /^(auto|light|dark)$/)) next.theme = patch.theme as Settings['theme'];
  if (patch.model === null || text(patch.model, /^[\w.:/~-]{1,120}$/)) next.model = patch.model as string | null;
  if (patch.effort === null || text(patch.effort, /^[a-z]{1,20}$/)) next.effort = patch.effort as string | null;
  if (patch.tmdbKey === null || text(patch.tmdbKey, /^[\w.-]{20,400}$/)) next.tmdbKey = patch.tmdbKey as string | null;
  settingsFile.write(next);
}
