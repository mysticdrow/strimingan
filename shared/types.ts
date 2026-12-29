import type { Language } from './i18n.ts';

export type Kind = 'MOVIE' | 'SHOW';

export interface Offer {
  pkg: string;
  name: string;
  icon: string;
  /** FLATRATE, FREE, ADS, RENT or BUY */
  type: string;
  url: string;
  best: string;
}

export interface Title {
  id: string;
  kind: Kind;
  title: string;
  originalTitle: string;
  year: number | null;
  description: string;
  runtime: number | null;
  poster: string | null;
  genres: string[];
  imdbId: string | null;
  imdb: number | null;
  votes: number | null;
  tmdbId: string | null;
  offers: Offer[];
}

export interface TitleDetails extends Title {
  backdrop: string | null;
  countries: string[];
  age: string | null;
  rottenTomatoes: number | null;
  justwatchUrl: string;
  cast: { name: string; character: string }[];
  directors: string[];
  seasons: { number: number; episodes: number }[];
  similar: Title[];
}

export type Sort = 'POPULAR' | 'TRENDING' | 'IMDB_SCORE' | 'RELEASE_YEAR' | 'ALPHABETICAL' | 'RANDOM';

export interface Filters {
  q: string;
  kind: 'ALL' | Kind;
  genres: string[];
  notGenres: string[];
  yearMin: number | null;
  yearMax: number | null;
  imdbMin: number | null;
  votesMin: number | null;
  countries: string[];
  sort: Sort;
  /** Narrows the search to these services; empty means all that `scope` allows. */
  only: string[];
  /** "mine" limits results to the services the user has. */
  scope: 'mine' | 'all';
  hideRated: boolean;
}

export const DEFAULT_FILTERS: Filters = {
  q: '',
  kind: 'ALL',
  genres: [],
  notGenres: [],
  yearMin: null,
  yearMax: null,
  imdbMin: null,
  votesMin: null,
  countries: [],
  sort: 'POPULAR',
  only: [],
  scope: 'mine',
  hideRated: false,
};

export interface Page {
  total: number;
  cursor: string | null;
  titles: Title[];
}

export interface Service {
  id: string;
  name: string;
  icon: string;
  types: string[];
}

export interface Genre {
  id: string;
  name: string;
}

export interface Rating {
  id: string;
  rating: number;
  note: string;
  date: string;
  title: string;
  originalTitle: string;
  year: number | null;
  kind: Kind;
  imdbId: string | null;
  imdb: number | null;
  genres: string[];
  poster: string | null;
}

export interface ListItem {
  id: string;
  title: string;
  year: number | null;
  reason: string;
}

export interface TitleList {
  id: string;
  name: string;
  description: string;
  by: 'me' | 'ai';
  updated: string;
  items: ListItem[];
}

/** The title id in a link the assistant writes, such as strimingan:tm305113. */
export const linkedTitle = (href: string): string | null => /^strimingan:(t[ms]\d+)$/.exec(href)?.[1] ?? null;

export const WATCHLIST = 'watchlist';

export interface PublicSettings {
  language: Language;
  country: string;
  /** null until the user has picked their services for the first time. */
  services: string[] | null;
  includePaid: boolean;
  theme: 'auto' | 'light' | 'dark';
  model: string | null;
  effort: string | null;
  hasTmdbKey: boolean;
  dataDir: string;
}

export type Provider = 'chatgpt' | 'openai' | 'openrouter';

/** The company that receives the messages, as named in texts. */
export const PROVIDER_NAMES: Record<Provider, string> = { chatgpt: 'OpenAI', openai: 'OpenAI', openrouter: 'OpenRouter' };

export interface AuthStatus {
  connected: boolean;
  provider: Provider;
  /** Signed in, but without permission to spend the ChatGPT plan. */
  planDenied: boolean;
  email: string | null;
}

export interface AppState {
  settings: PublicSettings;
  services: Service[];
  genres: Genre[];
  ratings: Rating[];
  lists: TitleList[];
  auth: AuthStatus;
}

export interface Trailer {
  /** YouTube video id. */
  key: string;
  name: string;
}

export interface TrailerInfo {
  /** unsure: the sources used for whole pages of cards know none; opening the title searches further. */
  state: 'found' | 'none' | 'unsure' | 'failed';
  trailers: Trailer[];
}

export interface Reviews {
  /** The language of the app first, then English. */
  wikipedia: { lang: string; url: string; sections: { heading: string; text: string }[] }[];
  /** Some source could not be reached, so the lists may be incomplete. */
  failed: boolean;
  users: { author: string; rating: number | null; text: string; url: string; lang: string }[];
}

export type ChatEntry =
  | { role: 'user'; text: string }
  | { role: 'assistant'; text: string }
  | { role: 'action'; text: string; list?: string }
  /** usage: whose limit or credit ran out; true in chats from before API keys, meaning ChatGPT. */
  | { role: 'error'; text: string; usage?: Provider | true };

export interface ChatState {
  id: string;
  entries: ChatEntry[];
  busy: boolean;
  /** Text of the answer being written right now. */
  streaming: string;
  status: string;
}

export interface ChatSummary {
  id: string;
  title: string;
  updated: string;
  busy: boolean;
}

export interface ModelInfo {
  id: string;
  name: string;
  efforts: string[];
  /** Whose model it is, for providers that offer many. */
  group?: string;
  /** Used when the user has not chosen one; null if the provider does not say. */
  defaultEffort: string | null;
}

export type ServerEvent =
  | { type: 'state' }
  | { type: 'chat'; state: ChatState }
  | { type: 'delta'; chat: string; text: string }
  | { type: 'status'; chat: string; text: string }
  /** The list of chats changed. */
  | { type: 'chats' }
  | { type: 'trailers'; id: string; info: TrailerInfo }
  | { type: 'navigate'; to: Destination };

export type Destination = { view: 'browse'; filters: Filters } | { view: 'title'; id: string } | { view: 'list'; id: string };
