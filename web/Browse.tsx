import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api.ts';
import { countryName, plural, score, t, wholeNumber } from './i18n.ts';
import { Card } from './parts.tsx';
import { getRoute, go, useRoute } from './route.ts';
import { useStore } from './state.tsx';
import { DEFAULT_FILTERS, type Filters, type Page, type Sort, type Title } from '../shared/types.ts';

const SORTS: Sort[] = ['POPULAR', 'TRENDING', 'IMDB_SCORE', 'RELEASE_YEAR', 'ALPHABETICAL', 'RANDOM'];
const COUNTRIES = [
  'PL', 'US', 'GB', 'KR', 'JP', 'ES', 'FR', 'DE', 'IT', 'AR', 'AU', 'AT', 'BE', 'BR', 'CA', 'CL', 'CN', 'CO', 'CZ', 'DK',
  'FI', 'GR', 'HK', 'HU', 'IE', 'IL', 'IN', 'IR', 'IS', 'MX', 'NL', 'NO', 'NZ', 'PT', 'RO', 'SE', 'TH', 'TR', 'TW', 'UA', 'ZA',
];

export function setFilters(patch: Partial<Filters>, from: Filters): void {
  // Refining a search replaces the address, so Back leaves the catalogue instead of undoing each letter.
  const { view, title } = getRoute();
  go({ view: 'browse', filters: { ...from, ...patch }, title: null }, view === 'browse' && !title);
}

export function activeFilters(filters: Filters): number {
  const skip = ['q', 'sort', 'scope'];
  return Object.entries(filters).filter(
    ([key, value]) => !skip.includes(key) && JSON.stringify(value) !== JSON.stringify(DEFAULT_FILTERS[key as keyof Filters]),
  ).length;
}

export function Browse() {
  const { filters } = useRoute();
  const { rated, settings } = useStore();
  const [titles, setTitles] = useState<Title[]>([]);
  const [page, setPage] = useState<{ total: number; cursor: string | null } | null>(null);
  const [error, setError] = useState('');
  const [railOpen, setRailOpen] = useState(false);
  const request = useRef<AbortController | null>(null);
  const loading = useRef(false);
  // hideRated is applied here, so it must not trigger a new search.
  const key = JSON.stringify([{ ...filters, hideRated: false }, settings.services, settings.country, settings.language, settings.includePaid]);

  const load = useCallback(
    async (cursor: string | null) => {
      request.current?.abort();
      const abort = new AbortController();
      request.current = abort;
      loading.current = true;
      setError('');
      try {
        const next = await api<Page>('POST', '/search', { filters: JSON.parse(key)[0], cursor }, abort.signal);
        setTitles((before) => (cursor ? [...new Map([...before, ...next.titles].map((t) => [t.id, t])).values()] : next.titles));
        setPage({ total: next.total, cursor: next.cursor });
      } catch (failure) {
        if (!abort.signal.aborted) setError((failure as Error).message);
      } finally {
        if (request.current === abort) loading.current = false;
      }
    },
    [key],
  );

  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setPage(null);
    const timer = setTimeout(() => void load(null), 180);
    scroller.current?.scrollTo(0, 0);
    return () => clearTimeout(timer);
  }, [load]);

  const cursor = page?.cursor ?? null;
  const more = useRef<HTMLDivElement>(null);
  const shown = filters.hideRated ? titles.filter((t) => !rated.has(t.id)) : titles;
  useEffect(() => {
    if (!cursor || !more.current) return;
    const observer = new IntersectionObserver(([entry]) => entry?.isIntersecting && !loading.current && void load(cursor), {
      root: scroller.current,
      rootMargin: '900px',
    });
    observer.observe(more.current);
    return () => observer.disconnect();
  }, [cursor, load]);

  const count = activeFilters(filters);
  return (
    <div className="browse">
      <aside className={railOpen ? 'rail open' : 'rail'} aria-label={t.filters}>
        <FilterRail filters={filters} />
        <button className="button rail-done" onClick={() => setRailOpen(false)}>{t.showResults}</button>
      </aside>
      <div className="results" ref={scroller}>
        <div className="results-head">
          <button className="button quiet rail-toggle" onClick={() => setRailOpen(true)}>{t.filters}{count ? ` (${count})` : ''}</button>
          <p aria-live="polite">{page ? plural(page.total, t.titles) : t.searching}</p>
          <label className="sort">
            <span className="muted">{t.order}</span>
            <select
              value={filters.sort}
              onChange={(e) => {
                const sort = e.target.value as Sort;
                // Otherwise the top is filled with titles rated by a handful of people.
                setFilters({ sort, ...(sort === 'IMDB_SCORE' && filters.votesMin === null && { votesMin: 1000 }) }, filters);
              }}
            >
              {SORTS.map((id) => <option key={id} value={id}>{t.sorts[id]}</option>)}
            </select>
          </label>
        </div>
        {error && (
          <div className="notice">
            <p>{error}</p>
            <button className="button" onClick={() => void load(null)}>{t.tryAgain}</button>
          </div>
        )}
        {page && !error && shown.length === 0 && !cursor && <Empty filters={filters} />}
        <div className={page ? 'grid' : 'grid stale'}>
          {shown.map((title) => <Card key={title.id} title={title} />)}
          {!page && !titles.length && !error && Array.from({ length: 12 }, (_, i) => <div key={i} className="card ghost" />)}
        </div>
        {cursor && <div ref={more} key={cursor} className="more muted">{t.loadingMore}</div>}
      </div>
    </div>
  );
}

function Empty({ filters }: { filters: Filters }) {
  return (
    <div className="notice">
      <p>{filters.scope === 'mine' ? t.noneOnMine : t.noMatches}</p>
      <div className="row">
        {filters.scope === 'mine' && (
          <button className="button" onClick={() => setFilters({ scope: 'all', only: [] }, filters)}>{t.searchAll}</button>
        )}
        {activeFilters(filters) > 0 && (
          <button className="button quiet" onClick={() => setFilters({ ...DEFAULT_FILTERS, q: filters.q, scope: filters.scope }, filters)}>{t.clearFilters}</button>
        )}
      </div>
    </div>
  );
}

function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map(([id, name]) => <button key={id} aria-pressed={value === id} onClick={() => onChange(id)}>{name}</button>)}
    </div>
  );
}

function YearInput({ label, value, onChange }: { label: string; value: number | null; onChange: (v: number | null) => void }) {
  const [text, setText] = useState(value?.toString() ?? '');
  useEffect(() => setText(value?.toString() ?? ''), [value]);
  return (
    <label>
      <span className="muted">{label}</span>
      <input
        inputMode="numeric"
        maxLength={4}
        value={text}
        placeholder={t.yearPlaceholder}
        onChange={(e) => {
          const next = e.target.value.replace(/\D/g, '');
          setText(next);
          if (next === '') onChange(null);
          else if (/^(18|19|20)\d\d$/.test(next)) onChange(Number(next));
        }}
        onBlur={() => setText(value?.toString() ?? '')}
      />
    </label>
  );
}

function FilterRail({ filters }: { filters: Filters }) {
  const { services, genres, settings } = useStore();
  const set = (patch: Partial<Filters>) => setFilters(patch, filters);
  const mine = services.filter((s) => settings.services?.includes(s.id));
  const [imdb, setImdb] = useState(filters.imdbMin ?? 0);
  useEffect(() => setImdb(filters.imdbMin ?? 0), [filters.imdbMin]);

  /** Off, then wanted, then excluded, then off again. */
  const cycle = (id: string) => {
    const without = { genres: filters.genres.filter((g) => g !== id), notGenres: filters.notGenres.filter((g) => g !== id) };
    if (filters.genres.includes(id)) set({ ...without, notGenres: [...without.notGenres, id] });
    else if (filters.notGenres.includes(id)) set(without);
    else set({ ...without, genres: [...without.genres, id] });
  };

  return (
    <>
      <section>
        <Segmented
          label={t.kind}
          value={filters.kind}
          options={[['ALL', t.everything], ['MOVIE', t.films], ['SHOW', t.shows]]}
          onChange={(kind) => set({ kind })}
        />
      </section>

      <section>
        <h2>{t.where}</h2>
        <Segmented
          label={t.serviceScope}
          value={filters.scope}
          options={[['mine', t.myServices], ['all', t.allServices]]}
          onChange={(scope) => set({ scope, only: [] })}
        />
        {filters.scope === 'mine' && (
          <div className="service-row">
            {mine.map((s) => {
              const on = filters.only.includes(s.id);
              return (
                <button
                  key={s.id}
                  aria-pressed={on}
                  className={filters.only.length && !on ? 'dim' : ''}
                  title={on ? t.notOnly(s.name) : t.only(s.name)}
                  onClick={() => set({ only: on ? filters.only.filter((o) => o !== s.id) : [...filters.only, s.id] })}
                >
                  <img src={s.icon} alt={s.name} />
                </button>
              );
            })}
            {!mine.length && <p className="muted small">{t.noServicesChosen}</p>}
          </div>
        )}
      </section>

      <section>
        <h2>{t.genre}</h2>
        <div className="chips">
          {genres.map((g) => {
            const state = filters.genres.includes(g.id) ? 'yes' : filters.notGenres.includes(g.id) ? 'no' : '';
            return (
              <button key={g.id} className={state} aria-pressed={state !== ''} aria-label={state === 'no' ? t.excluded(g.name) : g.name} onClick={() => cycle(g.id)}>
                {g.name}
              </button>
            );
          })}
        </div>
        <p className="muted small">{t.excludeHint}</p>
      </section>

      <section>
        <h2>{t.year}</h2>
        <div className="years">
          <YearInput label={t.from} value={filters.yearMin} onChange={(yearMin) => set({ yearMin })} />
          <YearInput label={t.to} value={filters.yearMax} onChange={(yearMax) => set({ yearMax })} />
        </div>
      </section>

      <section>
        <h2>
          {t.imdbScore} <span className="value">{imdb ? t.atLeast(score(imdb)) : t.any}</span>
        </h2>
        <input
          type="range" min={0} max={9.5} step={0.5} value={imdb} aria-label={t.lowestImdb}
          style={{ '--fill': `${(imdb / 9.5) * 100}%` } as React.CSSProperties}
          onChange={(e) => {
            setImdb(Number(e.target.value));
            set({ imdbMin: Number(e.target.value) || null });
          }}
        />
        <label className="field">
          <span className="muted">{t.votes}</span>
          <select value={filters.votesMin ?? ''} onChange={(e) => set({ votesMin: Number(e.target.value) || null })}>
            <option value="">{t.any}</option>
            {[1000, 10_000, 50_000, 100_000, ...(filters.votesMin && ![1000, 10_000, 50_000, 100_000].includes(filters.votesMin) ? [filters.votesMin] : [])]
              .sort((a, b) => a - b)
              .map((n) => <option key={n} value={n}>{t.atLeast(wholeNumber(n))}</option>)}
          </select>
        </label>
      </section>

      <section>
        <h2>{t.productionCountry}</h2>
        <select
          className="wide" value="" aria-label={t.addCountry}
          onChange={(e) => e.target.value && set({ countries: [...filters.countries, e.target.value] })}
        >
          <option value="">{filters.countries.length ? t.addAnother : t.anyCountry}</option>
          {COUNTRIES.filter((c) => !filters.countries.includes(c)).map((c) => <option key={c} value={c}>{countryName(c)}</option>)}
        </select>
        {filters.countries.length > 0 && (
          <div className="chips">
            {filters.countries.map((c) => (
              <button key={c} className="yes" aria-label={t.removeCountry(countryName(c))} onClick={() => set({ countries: filters.countries.filter((x) => x !== c) })}>
                {countryName(c)} ×
              </button>
            ))}
          </div>
        )}
      </section>

      <section>
        <label className="check">
          <input type="checkbox" checked={filters.hideRated} onChange={(e) => set({ hideRated: e.target.checked })} />
          {t.hideRated}
        </label>
        {activeFilters(filters) > 0 && (
          <button className="text-button" onClick={() => set({ ...DEFAULT_FILTERS, q: filters.q, scope: filters.scope, sort: filters.sort })}>{t.clearFilters}</button>
        )}
      </section>
    </>
  );
}
