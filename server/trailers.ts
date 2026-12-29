import { join } from 'node:path';
import { UserError } from './errors.ts';
import { language, t } from './i18n.ts';
import { emit } from './events.ts';
import { basics, isTitleId } from './justwatch.ts';
import { CACHE_DIR, readText, writeAtomic } from './paths.ts';
import { tmdb, tmdbPath } from './reviews.ts';
import { getSettings } from './store.ts';
import type { Language } from '../shared/i18n.ts';
import type { Title, Trailer, TrailerInfo } from '../shared/types.ts';

// --- Choosing the right video ---------------------------------------------------------

export interface VideoCandidate {
  key: string;
  name: string;
  length: string;
}

const words = (s: string): string[] =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replaceAll('ł', 'l')
    .match(/[\p{L}\p{N}]+/gu) ?? [];

/** Lists below are read through words(), so they can be written with accents. */
const wordSet = (...lists: string[]) => new Set(words(lists.join(' ')));

const TRAILER = /trailer|tráiler|teaser|zwiastun|zapowiedź|bande.annonce|fragman|трейл|тизер|тийзър|予告|예고편|티저|预告|預告/i;
const NOT_TRAILER = wordSet('reaction reakcja réaction reaktion reazione реакция реакція reação review recenzja análisis обзор огляд 리뷰 fan fanmade concept parodia parody breakdown explained omówienie');
const SEASON = wordSet('season sezon series seria temporada staffel stagione saison сезон シーズン 시즌');
const SEQUEL = wordSet('ii iii iv part część parte partie teil часть частина two three druga trzecia chapter rozdział');
const isSeason = (w: string) => SEASON.has(w) || /^s\d+$/.test(w);
const isSequel = (w: string) => SEQUEL.has(w) || /^(part|parte|teil)?\d{1,2}$/.test(w);
const YEAR = /^(19|20)\d\d$/;
/** Words that say nothing about which film it is. */
const FILLER = wordSet(
  'trailer teaser zwiastun zapowiedź bande annonce fragman трейлер тизер 予告 予告編 特報 예고편 티저 tv spot clip promo first look new nowy neuer nuovo nouveau novo новый новий main date announcement',
  'official oficjalny oficial estreno officiel officielle offizieller offiziell ufficiale resmi официальный русский офіційний український 公式 本予告 공식 메인 final finalny original oryginalny originale exclusive',
  'pl polski polska po polsku napisy dubbing lektor en eng english sub subs subtitles subtitulado subtitulada doblado doblada español castellano latino german deutsch hindi',
  'ita italiano in vf vostfr vost français française ov omu дубляж дублированный на русском с субтитрами українською дубльований з субтитрами 字幕 字幕版 吹替 吹替版 日本語 한글 자막 한국어 더빙 dublado legendado português brasil pt br',
  'hd 4k uhd 1080p film filmu serial serialu movie serie série series película filme kino фильм фільм сериал серіал 映画 劇場版 ドラマ 영화 드라마 miniseries anime netflix amazon prime video hbo max disney apple hulu',
  'skyshowtime canal paramount peacock player tvp mubi bbc itv cinema cinéma al au im в у кино кіно',
);
/** Words in a name that say it is in the user's language. */
const LOCAL: Partial<Record<Language, Set<string>>> = {
  de: wordSet('deutsch german'),
  es: wordSet('español castellano subtitulado subtitulada doblado doblada'),
  fr: wordSet('vf vostfr français bande annonce'),
  it: wordSet('italiano ita ufficiale'),
  ja: wordSet('予告 予告編 本予告 字幕版 吹替版 日本語'),
  ko: wordSet('예고편 자막 한국어'),
  pl: wordSet('pl polski zwiastun napisy'),
  pt: wordSet('dublado legendado português'),
  ru: wordSet('русский трейлер дублированный дубляж'),
  uk: wordSet('українською український дубльований'),
};

/** Ranks search results so that a sequel's or another film's trailer does not win, and drops the ones that do not fit. */
export function rankTrailers(title: Pick<Title, 'title' | 'originalTitle' | 'year' | 'kind'>, videos: VideoCandidate[], lang: Language): VideoCandidate[] {
  const names = [title.title, title.originalTitle].map(words);
  const own = new Set(names.flat());
  const isShow = title.kind === 'SHOW';
  const neutral = (w: string) => own.has(w) || FILLER.has(w) || YEAR.test(w) || isSeason(w) || isSequel(w);
  const scored = videos.flatMap((video, index) => {
    const found = words(video.name);
    const seconds = video.length.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);
    if (!TRAILER.test(video.name) || !(seconds >= 20 && seconds <= 390)) return [];
    let score = 0;
    for (const name of names) {
      const match = name.length ? name.filter((w) => found.includes(w)).length / name.length : 0;
      if (match < 0.65) continue;
      // A one-word name also begins many longer ones ("Powrót", "Powrót w kosmos"), so it has to stand on its own.
      const alone = name.length > 1 || video.name.split(/\s[-–—]\s|[|:()[\]/,.!•]/).some((part) => {
        const inside = words(part);
        return inside.includes(name[0]!) && inside.every(neutral);
      });
      if (alone) score = Math.max(score, match * 10);
    }
    if (!score) return [];
    score -= index * 0.1;
    for (const w of found) {
      if (own.has(w)) continue;
      if (!neutral(w)) score -= 0.5; // Probably part of another film's name.
      if (NOT_TRAILER.has(w)) score -= 8;
      if (isSequel(w) && w !== '1') score -= isShow ? 1.5 : 4;
      if (isSeason(w) && !isShow) score -= 3;
      if (YEAR.test(w) && title.year) {
        const difference = Number(w) - title.year;
        score += Math.abs(difference) <= 1 ? 1.5 : isShow && difference > 0 ? -1 : -6;
      }
      if (/^(official|oficjalny|oficial|finalny|final)$/.test(w)) score += 1;
      if (LOCAL[lang]?.has(w)) score += 0.5;
    }
    return score >= 6 ? [{ video, score }] : [];
  });
  return scored.sort((a, b) => b.score - a.score).map((s) => s.video);
}

// --- Finding videos -------------------------------------------------------------------

const YOUTUBE = process.env.STRIMINGAN_YOUTUBE || 'https://www.youtube.com/youtubei/v1/search?prettyPrint=false';

function collectVideos(node: unknown, into: VideoCandidate[] = []): VideoCandidate[] {
  if (Array.isArray(node)) for (const child of node) collectVideos(child, into);
  else if (node && typeof node === 'object') {
    const video = (node as { videoRenderer?: any }).videoRenderer;
    if (video?.videoId)
      into.push({
        key: String(video.videoId),
        name: String(video.title?.runs?.map((r: { text: string }) => r.text).join('') ?? ''),
        length: String(video.lengthText?.simpleText ?? ''),
      });
    else for (const child of Object.values(node)) collectVideos(child, into);
  }
  return into;
}

/** Set when YouTube refuses to answer, so that it is left alone for a while. */
let youtubePausedUntil = 0;

/** Only for a title the user has opened: YouTube blocks anyone who searches for a whole catalogue. */
async function searchYouTube(query: string): Promise<VideoCandidate[]> {
  if (Date.now() < youtubePausedUntil) throw new Error('YouTube search is paused after a refusal');
  const response = await fetch(YOUTUBE, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      context: { client: { clientName: 'WEB', clientVersion: '2.20261201.00.00', hl: language(), gl: getSettings().country } },
      query,
      params: 'EgIQAQ==', // Videos only.
    }),
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) {
    if (response.status === 403 || response.status === 429) youtubePausedUntil = Date.now() + 3600_000;
    throw new Error(`YouTube answered ${response.status}`);
  }
  return collectVideos(await response.json());
}

const KINOCHECK = process.env.STRIMINGAN_KINOCHECK || 'https://api.kinocheck.com';

/** A free public API, limited to 1000 requests a day: https://api.kinocheck.com */
async function askKinoCheck(title: Title): Promise<Trailer[]> {
  if (!title.imdbId) return [];
  interface Video { youtube_video_id?: string; title?: string; categories?: string[] }
  const path = title.kind === 'SHOW' ? 'shows' : 'movies';
  const response = await fetch(`${KINOCHECK}/${path}?imdb_id=${title.imdbId}&language=en`, { signal: AbortSignal.timeout(12_000) });
  const body = (await response.json().catch(() => null)) as { id?: string; message?: string; trailer?: Video | null; videos?: Video[] } | null;
  if (/not found/.test(body?.message ?? '')) return [];
  if (!response.ok || !body?.id) throw new Error(`KinoCheck answered ${response.status} ${body?.message ?? ''}`);
  const videos = [body.trailer, ...(body.videos ?? []).filter((v) => v.categories?.includes('Trailer'))];
  return videos.flatMap((v) => (v?.youtube_video_id ? [{ key: v.youtube_video_id, name: v.title ?? '' }] : []));
}

async function askTmdb(title: Title, key: string): Promise<Trailer[]> {
  if (!title.tmdbId) return [];
  const lang = language();
  const data = await tmdb<{ results: { key: string; name: string; site: string; type: string; iso_639_1: string }[] }>(
    `${tmdbPath(title)}/videos?include_video_language=${lang},en,null`,
    key,
  );
  return data.results
    .filter((v) => v.site === 'YouTube' && ['Trailer', 'Teaser'].includes(v.type))
    .sort((a, b) => Number(b.type === 'Trailer') - Number(a.type === 'Trailer') || Number(b.iso_639_1 === lang) - Number(a.iso_639_1 === lang))
    .map(({ key, name }) => ({ key, name }));
}

// --- Remembering answers --------------------------------------------------------------

const FILE = join(CACHE_DIR, 'trailers.json');
const DAY = 24 * 3600_000;

interface Answer {
  at: number;
  trailers: Trailer[];
  /** Whether TMDB and YouTube were asked too. */
  tmdb: boolean;
  youtube: boolean;
}

let answers: Map<string, Answer> | null = null;
let unsaved = false;

function known(): Map<string, Answer> {
  if (!answers) {
    try {
      answers = new Map(Object.entries(JSON.parse(readText(FILE) ?? '{}') as Record<string, Answer>));
    } catch {
      answers = new Map();
    }
  }
  return answers;
}

function save(): void {
  if (!unsaved) return;
  unsaved = false;
  try {
    writeAtomic(FILE, JSON.stringify(Object.fromEntries([...known()].slice(-20_000))));
  } catch (error) {
    console.error('Cannot save the trailer cache:', (error as Error).message);
  }
}
process.on('exit', save);

function remember(id: string, trailers: Trailer[], youtube: boolean): TrailerInfo {
  const unique = [...new Map(trailers.map((t) => [t.key, t])).values()].slice(0, 5);
  known().delete(id);
  known().set(id, { at: Date.now(), trailers: unique, tmdb: Boolean(getSettings().tmdbKey), youtube });
  if (!unsaved) setTimeout(save, 5000).unref();
  unsaved = true;
  return toInfo(unique, youtube);
}

const toInfo = (trailers: Trailer[], youtube: boolean): TrailerInfo => ({
  state: trailers.length ? 'found' : youtube ? 'none' : 'unsure',
  trailers,
});

function recall(id: string): TrailerInfo | null {
  const answer = known().get(id);
  if (!answer) return null;
  const found = answer.trailers.length > 0;
  // A missing trailer is looked for again soon: new titles usually get one.
  if (Date.now() - answer.at > (found ? 60 : 3) * DAY || (!found && !answer.tmdb && getSettings().tmdbKey)) return null;
  return toInfo(answer.trailers, answer.youtube);
}

// --- Checking -------------------------------------------------------------------------

/** Set after repeated failures, so that an unreachable or exhausted source is left alone for a while. */
let pausedUntil = 0;
let failures = 0;
const running = new Map<string, Promise<TrailerInfo>>();

/** Asks the sources that allow many questions. */
function quickCheck(id: string): Promise<TrailerInfo> {
  const work = running.get(id) ?? (async () => {
    if (Date.now() < pausedUntil) throw new Error('trailer checks are paused after repeated failures');
    try {
      const { country, tmdbKey } = getSettings();
      const title = await basics(id, country);
      const fromTmdb = tmdbKey ? await askTmdb(title, tmdbKey).catch(() => []) : [];
      const info = remember(id, fromTmdb.length ? fromTmdb : await askKinoCheck(title), false);
      failures = 0;
      return info;
    } catch (error) {
      if (++failures >= 5) {
        failures = 0;
        pausedUntil = Date.now() + 5 * 60_000;
      }
      throw error;
    }
  })().finally(() => running.delete(id));
  running.set(id, work);
  return work;
}

/** For a title the user has opened: also searches YouTube when the other sources know nothing. */
export async function trailersOf(id: string): Promise<TrailerInfo> {
  let info = recall(id);
  if (!info || info.state === 'unsure') {
    try {
      info ??= await quickCheck(id).catch((error: Error): TrailerInfo => {
        console.error('Trailers:', error.message);
        return { state: 'unsure', trailers: [] };
      });
      if (info.state === 'unsure') {
        const title = await basics(id, getSettings().country);
        const lang = language();
        const year = title.year ?? '';
        const { trailerWord } = t();
        let ranked = rankTrailers(title, await searchYouTube(`${title.originalTitle} ${year} ${trailerWord.includes('trailer') ? '' : 'trailer '}${trailerWord}`), lang);
        if (!ranked.length && title.title !== title.originalTitle)
          ranked = rankTrailers(title, await searchYouTube(`${title.title} ${year} ${trailerWord}`), lang);
        info = remember(id, ranked.map(({ key, name }) => ({ key, name })), true);
      }
    } catch (error) {
      console.error('Trailers:', (error as Error).message);
      return { state: 'failed', trailers: [] };
    }
  }
  emit({ type: 'trailers', id, info });
  return info;
}

const WORKERS = 4;
/** Newest last. Taken from the end, so what is on screen now goes before what was scrolled past. */
const queue: string[] = [];
let busy = 0;

function work(): void {
  while (busy < WORKERS && queue.length) {
    const id = queue.pop()!;
    busy++;
    void quickCheck(id)
      .catch((error: Error): TrailerInfo => {
        if (Date.now() >= pausedUntil) console.error('Trailers:', error.message);
        return { state: 'failed', trailers: [] };
      })
      .then((info) => {
        busy--;
        emit({ type: 'trailers', id, info });
        work();
      });
  }
}

/** For cards on screen. Returns what is already known; the rest follows as "trailers" events. */
export function trailersFor(ids: unknown): Record<string, TrailerInfo> {
  if (!Array.isArray(ids) || !ids.every(isTitleId)) throw new UserError(t().errors.badTitleIds);
  const ready: Record<string, TrailerInfo> = {};
  // Reversed, because the queue is taken from the end and the first card should go first.
  for (const id of ids.slice(0, 100).reverse()) {
    const info = recall(id);
    if (info) {
      ready[id] = info;
      continue;
    }
    const waiting = queue.indexOf(id);
    if (waiting >= 0) queue.splice(waiting, 1);
    queue.push(id);
  }
  queue.splice(0, queue.length - 200);
  work();
  return ready;
}
