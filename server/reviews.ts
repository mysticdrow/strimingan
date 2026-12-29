import { setTimeout as sleep } from 'node:timers/promises';
import { cached } from './cache.ts';
import { language } from './i18n.ts';
import type { Language } from '../shared/i18n.ts';
import type { Reviews, Title, TitleDetails } from '../shared/types.ts';

const USER_AGENT = 'Strimingan/1.0 (personal, locally hosted film browser)';
const DAY = 24 * 3600_000;

async function getJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: { 'user-agent': USER_AGENT, ...init.headers },
    signal: AbortSignal.timeout(12_000),
  });
  const body = response.ok ? ((await response.json()) as any) : null;
  // MediaWiki reports its own failures with status 200.
  if (!body || body.error) throw new Error(`${new URL(url).host} answered ${response.status} ${body?.error?.code ?? ''}`);
  return body as T;
}

// --- Wikipedia: what critics said -------------------------------------------------

/** Headings in every language of the app, English first. */
const RECEPTION = new RegExp([
  'reception|critical re|reviews|response',
  'cr[ií]ti[ck]|recepci[oó]n|recepção|receção|rese[ñn]as|acogida|opiniones', // Spanish, Portuguese, Italian, French
  'accoglienza|accueil|réception|rezeption|kritik',
  'odbi[oó]r|krytyk|recenzj|^oceny|opinie',
  'критик|отзыв|восприятие|реакци|сприйняття|відгуки|рецензі|оцінки',
  '評価|批評|評判|反響|평가|반응|비평',
].join('|'), 'i');
const NOT_RECEPTION = new RegExp([
  'box.office|viewership|ratings$|accolades|awards|audience',
  'taquilla|recaudaci[oó]n|audiencia|premios|galardones|candidaturas|bilheteria|bilheteira|audiência|pr[êé]mios',
  'incassi|premi$|riconoscimenti|entrées|diffusion|récompenses|distinctions|altersfreigabe|einspiel|auszeichnung|einschaltquoten',
  'oglądalność|nagrody',
  'сборы|награды|рейтинги|збори|нагороди',
  '興行|受賞|視聴率|흥행|수상|시청률',
].join('|'), 'i');

/** Picks the sections on critical reception out of a plain-text article ("== Heading ==" markers). */
export function receptionSections(article: string): { heading: string; text: string }[] {
  const parts = article.split(/^(={2,5}) *(.+?) *\1 *$/m);
  const sections: { heading: string; text: string }[] = [];
  let insideLevel = 0;
  for (let i = 1; i < parts.length; i += 3) {
    const level = parts[i]!.length;
    const heading = parts[i + 1]!;
    const text = (parts[i + 2] ?? '').trim();
    if (insideLevel && level <= insideLevel) insideLevel = 0;
    const matches = RECEPTION.test(heading) && !NOT_RECEPTION.test(heading);
    if (matches && !insideLevel) insideLevel = level;
    if (insideLevel && !NOT_RECEPTION.test(heading) && text.length > 80) sections.push({ heading, text });
  }
  return sections;
}

async function wikipediaReception(imdbId: string, lang: Language): Promise<Reviews['wikipedia']> {
  const languages = [...new Set([lang, 'en'])];
  const wikidata = 'https://www.wikidata.org/w/api.php?format=json&action=';
  const matches = await getJson<{ query: { search: { title: string }[] } }>(
    `${wikidata}query&list=search&srsearch=${encodeURIComponent(`haswbstatement:P345=${imdbId}`)}`,
  );
  const item = matches.query.search[0]?.title;
  if (!item) return [];
  const entity = await getJson<{ entities: Record<string, { sitelinks?: Record<string, { title: string }> }> }>(
    `${wikidata}wbgetentities&props=sitelinks&sitefilter=${languages.map((l) => `${l}wiki`).join('|')}&ids=${item}`,
  );
  const links = entity.entities[item]?.sitelinks ?? {};
  const found = await Promise.all(
    languages.map(async (lang) => {
      const title = links[`${lang}wiki`]?.title;
      if (!title) return [];
      const page = await getJson<{ query: { pages: { extract?: string }[] } }>(
        `https://${lang}.wikipedia.org/w/api.php?action=query&prop=extracts&explaintext=1&format=json&formatversion=2&titles=${encodeURIComponent(title)}`,
      );
      const sections = receptionSections(page.query.pages[0]?.extract ?? '');
      const url = `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title.replaceAll(' ', '_'))}`;
      return sections.length ? [{ lang, url, sections }] : [];
    }),
  );
  return found.flat();
}

// --- TMDB (optional, needs the user's own free key) ---------------------------------

export function tmdb<T>(path: string, key: string): Promise<T> {
  // v4 tokens are JWTs and go in a header; v3 keys only work as a query parameter.
  const isToken = key.startsWith('eyJ');
  const url = new URL(`https://api.themoviedb.org/3/${path}`);
  if (!isToken) url.searchParams.set('api_key', key);
  return getJson<T>(url.href, isToken ? { headers: { authorization: `Bearer ${key}` } } : {});
}

export const tmdbPath = (t: Title) => `${t.kind === 'MOVIE' ? 'movie' : 'tv'}/${t.tmdbId}`;

export async function checkTmdbKey(key: string): Promise<boolean> {
  try {
    await tmdb('configuration', key);
    return true;
  } catch {
    return false;
  }
}

async function userReviews(title: TitleDetails, key: string): Promise<Reviews['users']> {
  const data = await tmdb<{
    results: {
      author: string;
      content: string;
      url: string;
      iso_639_1?: string;
      author_details?: { rating: number | null };
    }[];
  }>(`${tmdbPath(title)}/reviews`, key);
  return data.results.slice(0, 15).map((r) => ({
    author: r.author,
    rating: r.author_details?.rating ?? null,
    text: r.content.replace(/\r/g, '').trim(),
    url: r.url,
    lang: r.iso_639_1 ?? '',
  }));
}

const wikiCache = cached<Reviews['wikipedia']>(DAY);
const userCache = cached<Reviews['users']>(DAY);

export async function reviews(title: TitleDetails, tmdbKey: string | null): Promise<Reviews> {
  const lang = language();
  let failed = false;
  const quiet = (error: Error): [] => {
    console.error('Reviews:', error.message);
    failed = true;
    return [];
  };
  const [wikipedia, users] = await Promise.all([
    title.imdbId
      ? wikiCache(`${lang}:${title.imdbId}`, () =>
          wikipediaReception(title.imdbId!, lang).catch(async () => {
            await sleep(1500); // Wikidata refuses bursts, for example when the assistant reads several titles at once.
            return wikipediaReception(title.imdbId!, lang);
          }),
        ).catch(quiet)
      : [],
    tmdbKey && title.tmdbId ? userCache(title.id, () => userReviews(title, tmdbKey)).catch(quiet) : [],
  ]);
  return { wikipedia, users, failed };
}
