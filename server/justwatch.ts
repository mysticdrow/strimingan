import { cached } from './cache.ts';
import { UserError } from './errors.ts';
import { language, t } from './i18n.ts';
import type { Language } from '../shared/i18n.ts';
import type { Filters, Genre, Kind, Offer, Page, Service, Title, TitleDetails } from '../shared/types.ts';

const ENDPOINT = process.env.STRIMINGAN_JUSTWATCH || 'https://apis.justwatch.com/graphql';
const IMAGES = 'https://images.justwatch.com';
const PAGE_SIZE = 40;
export const FREE_TYPES = ['FLATRATE', 'FREE', 'ADS'];
export const ALL_TYPES = [...FREE_TYPES, 'RENT', 'BUY'];

const TITLE_FIELDS = `
  id objectType
  content(country: $country, language: $language) {
    title originalTitle originalReleaseYear shortDescription runtime
    posterUrl(profile: S332, format: WEBP)
    genres { shortName }
    externalIds { imdbId tmdbId }
    scoring { imdbScore imdbVotes tomatoMeter }
  }
  offers(country: $country, platform: WEB) {
    monetizationType presentationType standardWebURL
    package { shortName clearName icon(profile: S100, format: WEBP) }
  }`;

interface RawTitle {
  id: string;
  objectType: Kind;
  content: {
    title: string;
    originalTitle: string | null;
    originalReleaseYear: number | null;
    shortDescription: string | null;
    runtime: number | null;
    posterUrl: string | null;
    genres: { shortName: string }[];
    externalIds: { imdbId: string | null; tmdbId: string | null } | null;
    scoring: { imdbScore: number | null; imdbVotes: number | null; tomatoMeter: number | null } | null;
  };
  offers: {
    monetizationType: string;
    presentationType: string;
    standardWebURL: string;
    package: { shortName: string; clearName: string; icon: string };
  }[];
}

async function gql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
  let response: Response;
  try {
    response = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new UserError(t().errors.justwatchOffline, 502);
  }
  const body = (await response.json().catch(() => null)) as { data?: T; errors?: { message: string }[] } | null;
  if (!response.ok || !body?.data || body.errors?.length) {
    console.error('JustWatch error', response.status, body?.errors?.map((e) => e.message).join('; '));
    throw new UserError(
      response.status === 429
        ? t().errors.justwatchBusy
        : t().errors.justwatchRefused,
      502,
    );
  }
  return body.data;
}

const image = (path: string | null) => (path ? IMAGES + path : null);
const QUALITY = ['SD', 'HD', '_4K'];

function toOffers(raw: RawTitle['offers']): Offer[] {
  const offers = new Map<string, Offer>();
  for (const offer of raw) {
    if (!ALL_TYPES.includes(offer.monetizationType)) continue;
    const key = `${offer.package.shortName}/${offer.monetizationType}`;
    const known = offers.get(key);
    if (known && QUALITY.indexOf(offer.presentationType) <= QUALITY.indexOf(known.best)) continue;
    offers.set(key, {
      pkg: offer.package.shortName,
      name: offer.package.clearName,
      icon: image(offer.package.icon)!,
      type: offer.monetizationType,
      url: offer.standardWebURL,
      best: offer.presentationType,
    });
  }
  return [...offers.values()]
    .map((offer) => ({ ...offer, best: offer.best.replace('_', '') }))
    .sort((a, b) => ALL_TYPES.indexOf(a.type) - ALL_TYPES.indexOf(b.type));
}

/** Every title sent to the page lately, by language and id, so that looking one up again needs no request. */
const seen = new Map<string, Title>();

function toTitle({ id, objectType, content, offers }: RawTitle, lang: Language): Title {
  const title: Title = {
    id,
    kind: objectType,
    title: content.title,
    originalTitle: content.originalTitle ?? content.title,
    year: content.originalReleaseYear,
    description: content.shortDescription ?? '',
    runtime: content.runtime || null,
    poster: image(content.posterUrl),
    genres: content.genres.map((g) => g.shortName),
    imdbId: content.externalIds?.imdbId ?? null,
    imdb: content.scoring?.imdbScore || null,
    votes: content.scoring?.imdbVotes || null,
    tmdbId: content.externalIds?.tmdbId ?? null,
    offers: toOffers(offers),
  };
  seen.delete(`${lang}:${id}`);
  seen.set(`${lang}:${id}`, title);
  if (seen.size > 5000) seen.delete(seen.keys().next().value!);
  return title;
}

export const isTitleId = (id: unknown): id is string => typeof id === 'string' && /^t[ms]\d{1,12}$/.test(id);

const searchCache = cached<Page>(10 * 60_000);
const detailsCache = cached<TitleDetails>(60 * 60_000);
const batchCache = cached<Title[]>(60 * 60_000);
const catalogCache = cached<{ services: Service[]; genres: Genre[] }>(24 * 3600_000);

export function catalog(country: string) {
  const lang = language();
  return catalogCache(`${lang}:${country}`, async () => {
    const data = await gql<{
      packages: { shortName: string; clearName: string; icon: string; monetizationTypes: string[] }[];
      genres: { shortName: string; translation: string }[];
    }>(
      `query Catalog($country: Country!, $language: Language!) {
        packages(country: $country, platform: WEB) {
          shortName clearName icon(profile: S100, format: WEBP) monetizationTypes
        }
        genres { shortName translation(language: $language) }
      }`,
      { country, language: lang },
    );
    return {
      services: data.packages
        .map((p) => ({
          id: p.shortName,
          name: p.clearName,
          icon: image(p.icon)!,
          types: p.monetizationTypes.filter((t) => ALL_TYPES.includes(t)),
        }))
        .filter((p) => p.types.length > 0),
      genres: data.genres
        .map((g) => ({ id: g.shortName, name: g.translation }))
        .sort((a, b) => a.name.localeCompare(b.name, lang)),
    };
  });
}

export interface SearchContext {
  country: string;
  services: string[];
  includePaid: boolean;
}

export function toJustWatchFilter(filters: Filters, context: SearchContext): Record<string, unknown> {
  const range = (min: number | null, max: number | null = null) => ({
    ...(min !== null && { min }),
    ...(max !== null && { max }),
  });
  const packages = filters.only.length ? filters.only : filters.scope === 'mine' ? context.services : [];
  return {
    ...(filters.q.trim() && { searchQuery: filters.q.trim() }),
    ...(filters.kind !== 'ALL' && { objectTypes: [filters.kind] }),
    ...(filters.genres.length && { genres: filters.genres }),
    ...(filters.notGenres.length && { excludeGenres: filters.notGenres }),
    ...((filters.yearMin !== null || filters.yearMax !== null) && {
      releaseYear: range(filters.yearMin, filters.yearMax),
    }),
    ...(filters.imdbMin !== null && { imdbScore: range(filters.imdbMin) }),
    ...(filters.votesMin !== null && { imdbVotes: range(filters.votesMin) }),
    ...(filters.countries.length && { productionCountries: filters.countries }),
    ...(packages.length > 0 && {
      packages,
      monetizationTypes: context.includePaid ? ALL_TYPES : FREE_TYPES,
    }),
  };
}

export function search(
  filters: Filters,
  context: SearchContext,
  cursor: string | null = null,
  size = PAGE_SIZE,
): Promise<Page> {
  const lang = language();
  const variables = {
    country: context.country,
    language: lang,
    filter: toJustWatchFilter(filters, context),
    sort: filters.sort,
    first: size,
    after: cursor ?? '',
  };
  const load = async (): Promise<Page> => {
    const { popularTitles } = await gql<{
      popularTitles: {
        totalCount: number;
        pageInfo: { endCursor: string; hasNextPage: boolean };
        edges: { node: RawTitle }[];
      };
    }>(
      `query Search($country: Country!, $language: Language!, $filter: TitleFilter,
                    $sort: PopularTitlesSorting!, $first: Int!, $after: String) {
        popularTitles(country: $country, filter: $filter, sortBy: $sort, first: $first, after: $after) {
          totalCount
          pageInfo { endCursor hasNextPage }
          edges { node { ${TITLE_FIELDS} } }
        }
      }`,
      variables,
    );
    return {
      total: popularTitles.totalCount,
      cursor: popularTitles.pageInfo.hasNextPage ? popularTitles.pageInfo.endCursor : null,
      titles: popularTitles.edges.map((e) => toTitle(e.node, lang)),
    };
  };
  return filters.sort === 'RANDOM' ? load() : searchCache(JSON.stringify(variables), load);
}

/** Titles in the given order; ids that no longer exist are left out. */
export function titlesByIds(ids: string[], country: string): Promise<Title[]> {
  const valid = [...new Set(ids.filter(isTitleId))].slice(0, 100);
  if (!valid.length) return Promise.resolve([]);
  const lang = language();
  return batchCache(`${lang}:${country}:${valid.join()}`, async () => {
    const nodes = valid.map((id, i) => `n${i}: node(id: "${id}") { ... on MovieOrShow { ${TITLE_FIELDS} } }`);
    const data = await gql<Record<string, RawTitle | null>>(
      `query Batch($country: Country!, $language: Language!) { ${nodes.join('\n')} }`,
      { country, language: lang },
    );
    return valid.flatMap((_, i) => (data[`n${i}`]?.content ? [toTitle(data[`n${i}`]!, lang)] : []));
  });
}

export function details(id: string, country: string): Promise<TitleDetails> {
  if (!isTitleId(id)) throw new UserError(t().errors.badTitleId);
  const lang = language();
  return detailsCache(`${lang}:${country}:${id}`, async () => {
    const { node } = await gql<{
      node:
        | (RawTitle & {
            content: {
              fullPath: string;
              ageCertification: string | null;
              productionCountries: string[];
              backdrops: { backdropUrl: string }[];
              credits: { role: string; name: string; characterName: string | null }[];
            };
            seasons?: { totalEpisodeCount: number | null; content: { seasonNumber: number } }[];
            similarTitlesV2: { edges: { node: RawTitle }[] } | null;
          })
        | null;
    }>(
      `query Details($id: ID!, $country: Country!, $language: Language!) {
        node(id: $id) {
          ... on MovieOrShow {
            ${TITLE_FIELDS}
            content(country: $country, language: $language) {
              fullPath ageCertification productionCountries
              backdrops(profile: S1920, format: WEBP) { backdropUrl }
              credits { role name characterName }
            }
            similarTitlesV2(country: $country, first: 12) { edges { node { ${TITLE_FIELDS} } } }
          }
          ... on Show {
            seasons { totalEpisodeCount content(country: $country, language: $language) { seasonNumber } }
          }
        }
      }`,
      { id, country, language: lang },
    );
    if (!node?.content) throw new UserError(t().errors.titleNotFound, 404);
    const { content } = node;
    return {
      ...toTitle(node, lang),
      backdrop: image(content.backdrops[0]?.backdropUrl ?? null),
      countries: content.productionCountries ?? [],
      age: content.ageCertification || null,
      rottenTomatoes: content.scoring?.tomatoMeter ?? null,
      justwatchUrl: `https://www.justwatch.com${content.fullPath}`,
      cast: content.credits
        .filter((c) => c.role === 'ACTOR')
        .slice(0, 12)
        .map((c) => ({ name: c.name, character: c.characterName ?? '' })),
      directors: [...new Set(content.credits.filter((c) => c.role === 'DIRECTOR').map((c) => c.name))],
      seasons: (node.seasons ?? [])
        .map((s) => ({ number: s.content.seasonNumber, episodes: s.totalEpisodeCount ?? 0 }))
        .sort((a, b) => a.number - b.number),
      similar: (node.similarTitlesV2?.edges ?? []).map((e) => toTitle(e.node, lang)),
    };
  });
}

/** Basic facts about a title, without a request if it was shown recently. */
export const basics = async (id: string, country: string): Promise<Title> => seen.get(`${language()}:${id}`) ?? details(id, country);
