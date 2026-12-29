import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api } from './api.ts';
import { compactNumber, countryName, MARKETS, score, shortNumber, t, wholeNumber } from './i18n.ts';
import { getRoute, go } from './route.ts';
import { useStore } from './state.tsx';
import { TrailerBadge, useTrailers } from './Trailers.tsx';
import { LANGUAGES } from '../shared/i18n.ts';
import { WATCHLIST, type Offer, type Title, type TitleList } from '../shared/types.ts';

export const FREE = ['FLATRATE', 'FREE', 'ADS'];

export function Imdb({ value, votes }: { value: number | null; votes?: number | null }) {
  return (
    <span className={value === null ? 'score imdb none' : 'score imdb'} title={votes ? t.imdbVotes(wholeNumber(votes)) : value === null ? t.noImdb : undefined}>
      <small>IMDb</small>
      {value === null ? '–' : score(value)}
      {votes ? <em>{compactNumber(votes)}</em> : null}
    </span>
  );
}

export function Mine({ value }: { value: number }) {
  return (
    <span className="score mine">
      <small>{t.you}</small>
      {shortNumber(value)}
    </span>
  );
}

export function RatePicker({ title, onDone }: { title: Pick<Title, 'id' | 'title'>; onDone?: () => void }) {
  const { rated, act } = useStore();
  const [hover, setHover] = useState<number | null>(null);
  const [pending, setPending] = useState<number | null>(null);
  const saved = rated.get(title.id)?.rating ?? null;
  const shown = hover ?? pending ?? saved;
  const rate = async (rating: number) => {
    setPending(rating);
    await act(() => api('PUT', `/ratings/${title.id}`, { rating }));
    setPending(null);
    onDone?.();
  };
  return (
    <div className="rate" role="group" aria-label={t.yourRatingOf(title.title)} onMouseLeave={() => setHover(null)}>
      {Array.from({ length: 11 }, (_, n) => (
        <button
          key={n}
          className={shown !== null && n <= shown ? 'on' : ''}
          aria-pressed={saved === n}
          aria-label={t.outOfTen(n)}
          onMouseEnter={() => setHover(n)}
          onClick={() => void rate(n)}
        >
          {n}
        </button>
      ))}
    </div>
  );
}

export function ServiceIcons({ offers, limit = 4 }: { offers: Offer[]; limit?: number }) {
  const { settings } = useStore();
  const mine = new Set(settings.services ?? []);
  const unique = [...new Map(offers.filter((o) => FREE.includes(o.type)).map((o) => [o.pkg, o])).values()].sort(
    (a, b) => Number(mine.has(b.pkg)) - Number(mine.has(a.pkg)),
  );
  if (!unique.length) return <span className="muted small">{offers.length ? t.paidOnly : t.unavailable}</span>;
  return (
    <span className="icons">
      {unique.slice(0, limit).map((o) => (
        <img key={o.pkg} src={o.icon} alt={o.name} title={o.name} className={mine.size && !mine.has(o.pkg) ? 'other' : ''} loading="lazy" />
      ))}
      {unique.length > limit && <span className="muted small">+{unique.length - limit}</span>}
    </span>
  );
}

export function Poster({ src, title }: { src: string | null; title: string }) {
  const [failed, setFailed] = useState(false);
  return src && !failed ? (
    <img className="poster" src={src} alt="" loading="lazy" onError={() => setFailed(true)} />
  ) : (
    <span className="poster blank">{title}</span>
  );
}

export function useWatchlist(id: string) {
  const { lists, act } = useStore();
  const saved = lists.find((l) => l.id === WATCHLIST)?.items.some((i) => i.id === id) ?? false;
  return { saved, toggle: () => act(() => api('POST', `/lists/${WATCHLIST}/toggle`, { id })) };
}

export const kindName = (kind: Title['kind']) => (kind === 'SHOW' ? t.series : t.film);
/** The watchlist is always there, so its name follows the language; other lists are named by the user. */
export const listName = (list: TitleList) => (list.id === WATCHLIST ? t.watchlist : list.name);
export const openTitle = (id: string) => go({ title: id }, getRoute().title === id);

export function Card({ title }: { title: Title }) {
  const { rated } = useStore();
  const { saved, toggle } = useWatchlist(title.id);
  const [rating, setRating] = useState(false);
  const mine = rated.get(title.id);
  const card = useRef<HTMLElement>(null);
  const trailers = useTrailers(title.id, card);
  return (
    <article className="card" ref={card} onMouseLeave={() => setRating(false)}>
      <div className="card-art">
        <button className="card-open" onClick={() => openTitle(title.id)} aria-label={t.details(title.title)}>
          <Poster src={title.poster} title={title.title} />
        </button>
        <TrailerBadge title={title} info={trailers} />
        <div className="card-actions">
          {rating ? (
            <RatePicker title={title} onDone={() => setRating(false)} />
          ) : (
            <>
              <button onClick={() => setRating(true)}>{mine ? t.changeRating : t.rate}</button>
              <button aria-pressed={saved} onClick={() => void toggle()}>{saved ? t.onList : t.addToList}</button>
            </>
          )}
        </div>
      </div>
      <h3><button onClick={() => openTitle(title.id)}>{title.title}</button></h3>
      <p className="muted small">{title.year ?? t.unknownYear}, {kindName(title.kind)}{trailers?.state === 'none' && `, ${t.noTrailerShort}`}</p>
      <div className="card-row">
        <span className="scores">
          <Imdb value={title.imdb} />
          {mine && <Mine value={mine.rating} />}
        </span>
        <ServiceIcons offers={title.offers} limit={3} />
      </div>
    </article>
  );
}

/** Settings stay findable in a language one cannot read. */
export const GearIcon = () => (
  <svg className="icon" viewBox="0 0 24 24" aria-hidden="true"><path fillRule="evenodd" d="M9.9 4.6L10.3 1.5L13.7 1.5L14.1 4.6L15.8 5.3L18.2 3.4L20.6 5.8L18.7 8.2L19.4 9.9L22.5 10.3L22.5 13.7L19.4 14.1L18.7 15.8L20.6 18.2L18.2 20.6L15.8 18.7L14.1 19.4L13.7 22.5L10.3 22.5L9.9 19.4L8.2 18.7L5.8 20.6L3.4 18.2L5.3 15.8L4.6 14.1L1.5 13.7L1.5 10.3L4.6 9.9L5.3 8.2L3.4 5.8L5.8 3.4L8.2 5.3ZM12 8.4a3.6 3.6 0 1 0 0 7.2a3.6 3.6 0 0 0 0-7.2Z" /></svg>
);

const GlobeIcon = () => (
  <svg className="icon line" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9.5" /><ellipse cx="12" cy="12" rx="4.2" ry="9.5" /><path d="M3.4 8.5h17.2M3.4 15.5h17.2" /></svg>
);

/** A globe with the current code; the browser's own list of languages opens on top of it. */
export function LanguagePicker() {
  const { settings, act } = useStore();
  return (
    <span className="button quiet language" title={t.language}>
      <GlobeIcon />
      <span aria-hidden="true">{settings.language.toUpperCase()}</span>
      <select value={settings.language} aria-label={t.language} onChange={(e) => void act(() => api('PUT', '/settings', { language: e.target.value }))}>
        {Object.entries(LANGUAGES).map(([id, name]) => <option key={id} value={id} lang={id}>{name}</option>)}
      </select>
    </span>
  );
}

export function CountryPicker({ onChange }: { onChange: (country: string) => void }) {
  const { settings } = useStore();
  const countries = MARKETS.map((id) => ({ id, name: countryName(id) })).sort((a, b) => a.name.localeCompare(b.name, settings.language));
  return (
    <label className="field">
      <span>{t.catalogueCountry}</span>
      <select value={settings.country} onChange={(e) => onChange(e.target.value)}>
        {countries.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
      </select>
    </label>
  );
}

export function Dialog({ title, onClose, wide, children }: { title: string; onClose: () => void; wide?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal(), []);
  return (
    <dialog ref={ref} className={wide ? 'wide' : undefined} onClose={onClose} onClick={(e) => e.target === ref.current && ref.current.close()} aria-label={title}>
      <div className="dialog-body">
        <header>
          <h2>{title}</h2>
          <button className="button quiet" onClick={() => ref.current?.close()}>{t.close}</button>
        </header>
        {children}
      </div>
    </dialog>
  );
}

const POPULAR = ['nfx', 'prv', 'mxx', 'dnp', 'atp', 'sst', 'cpr', 'plp', 'cru', 'tvp', 'mbi', 'plx'];

export function ServicePicker({ value, onChange }: { value: string[]; onChange: (next: string[]) => void }) {
  const { services } = useStore();
  const [all, setAll] = useState(false);
  const usable = services.filter((s) => s.types.some((t) => FREE.includes(t)));
  const rank = (id: string) => (POPULAR.includes(id) ? POPULAR.indexOf(id) : POPULAR.length);
  const sorted = [...usable].sort((a, b) => rank(a.id) - rank(b.id));
  const shown = all ? sorted : sorted.filter((s, i) => i < 12 || value.includes(s.id));
  return (
    <>
      <div className="services">
        {shown.map((s) => {
          const on = value.includes(s.id);
          return (
            <button key={s.id} aria-pressed={on} onClick={() => onChange(on ? value.filter((v) => v !== s.id) : [...value, s.id])}>
              <img src={s.icon} alt="" />
              <span>{s.name}</span>
            </button>
          );
        })}
      </div>
      {!all && shown.length < sorted.length && (
        <button className="text-button" onClick={() => setAll(true)}>{t.showAllServices(sorted.length)}</button>
      )}
    </>
  );
}
