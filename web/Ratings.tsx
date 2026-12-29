import { useState } from 'react';
import { plural, t } from './i18n.ts';
import { Imdb, kindName, Mine, openTitle, Poster } from './parts.tsx';
import { go } from './route.ts';
import { useStore } from './state.tsx';
import { DEFAULT_FILTERS, type Rating } from '../shared/types.ts';

const ORDERS: Record<string, (a: Rating, b: Rating) => number> = {
  date: (a, b) => b.date.localeCompare(a.date),
  best: (a, b) => b.rating - a.rating || b.date.localeCompare(a.date),
  worst: (a, b) => a.rating - b.rating || b.date.localeCompare(a.date),
  above: (a, b) => b.rating - (b.imdb ?? b.rating) - (a.rating - (a.imdb ?? a.rating)),
  below: (a, b) => a.rating - (a.imdb ?? a.rating) - (b.rating - (b.imdb ?? b.rating)),
};

export function Ratings() {
  const { ratings, settings } = useStore();
  const [order, setOrder] = useState('date');
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();
  const shown = ratings
    .filter((r) => !needle || `${r.title} ${r.originalTitle} ${r.note}`.toLowerCase().includes(needle))
    .sort(ORDERS[order]!);

  if (!ratings.length)
    return (
      <div className="page">
        <h1>{t.myRatings}</h1>
        <p>{t.noRatings}</p>
        <button className="button" onClick={() => go({ view: 'browse', filters: { ...DEFAULT_FILTERS, votesMin: 100_000 } })}>{t.showKnown}</button>
      </div>
    );
  return (
    <div className="page">
      <h1>{t.myRatings}</h1>
      <div className="toolbar">
        <p>{plural(ratings.length, t.titles)}</p>
        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t.titleOrNote} aria-label={t.searchRatings} />
        <select value={order} onChange={(e) => setOrder(e.target.value)} aria-label={t.order}>
          {Object.keys(ORDERS).map((id) => <option key={id} value={id}>{t.ratingOrders[id]}</option>)}
        </select>
      </div>
      <ul className="rows">
        {shown.map((r) => (
          <li key={r.id}>
            <button className="row-art" onClick={() => openTitle(r.id)} aria-label={t.details(r.title)}><Poster src={r.poster} title={r.title} /></button>
            <div>
              <h3><button onClick={() => openTitle(r.id)}>{r.title}</button></h3>
              <p className="muted small">{r.year}, {kindName(r.kind)}</p>
              {r.note && <p className="note">{r.note}</p>}
            </div>
            <span className="scores"><Imdb value={r.imdb} /><Mine value={r.rating} /></span>
          </li>
        ))}
      </ul>
      {!shown.length && <p className="muted">{t.noRatingMatches(query)}</p>}
      <p className="muted small">{t.ratingsFile(`${settings.dataDir}/ratings.csv`)}</p>
    </div>
  );
}
