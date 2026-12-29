import { useSyncExternalStore } from 'react';
import { DEFAULT_FILTERS, type Filters } from '../shared/types.ts';

export type View = 'browse' | 'ratings' | 'lists';

export interface Route {
  view: View;
  filters: Filters;
  list: string | null;
  /** Title opened on top of the view. */
  title: string | null;
}

const PATHS: Record<View, string> = { browse: '/', ratings: '/ratings', lists: '/lists' };
const LISTS = ['genres', 'notGenres', 'countries', 'only'] as const;
const NUMBERS = ['yearMin', 'yearMax', 'imdbMin', 'votesMin'] as const;

function parse(hash: string): Route {
  const [path = '/', query = ''] = hash.replace(/^#/, '').split('?');
  const params = new URLSearchParams(query);
  const filters: Filters = { ...DEFAULT_FILTERS, q: params.get('q') ?? '' };
  for (const key of LISTS) filters[key] = params.get(key)?.split(',').filter(Boolean) ?? [];
  for (const key of NUMBERS) filters[key] = params.has(key) ? Number(params.get(key)) : null;
  filters.kind = (params.get('kind') as Filters['kind']) ?? 'ALL';
  filters.sort = (params.get('sort') as Filters['sort']) ?? 'POPULAR';
  filters.scope = params.get('scope') === 'all' ? 'all' : 'mine';
  filters.hideRated = params.has('hideRated');
  const list = /^\/lists\/([\w-]+)/.exec(path)?.[1] ?? null;
  return {
    view: path.startsWith('/ratings') ? 'ratings' : path.startsWith('/lists') ? 'lists' : 'browse',
    filters,
    list,
    title: params.get('t'),
  };
}

function format({ view, filters, list, title }: Route): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (JSON.stringify(value) === JSON.stringify(DEFAULT_FILTERS[key as keyof Filters]) || value === null) continue;
    params.set(key, String(value));
  }
  if (title) params.set('t', title);
  const query = params.toString();
  return `#${PATHS[view]}${view === 'lists' && list ? `/${list}` : ''}${query ? `?${query}` : ''}`;
}

let current = parse(location.hash);
const listeners = new Set<() => void>();

function refresh() {
  current = parse(location.hash);
  for (const listener of listeners) listener();
}
addEventListener('popstate', refresh);

export const getRoute = (): Route => current;

export function go(patch: Partial<Route>, replace = false): void {
  const next = format({ ...current, ...patch });
  if (next === format(current)) return;
  history[replace ? 'replaceState' : 'pushState'](null, '', next);
  refresh();
}

export const useRoute = (): Route =>
  useSyncExternalStore(
    (listener) => (listeners.add(listener), () => listeners.delete(listener)),
    () => current,
  );
