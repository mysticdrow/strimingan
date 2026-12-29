import { useEffect, useRef, useState } from 'react';
import { api } from './api.ts';
import { countryName, language, languageName, plural, t } from './i18n.ts';
import { Card, FREE, Imdb, kindName, listName, Mine, Poster, RatePicker, useWatchlist } from './parts.tsx';
import { go } from './route.ts';
import { useStore } from './state.tsx';
import { TrailerButton } from './Trailers.tsx';
import { WATCHLIST, type Offer, type Reviews, type TitleDetails } from '../shared/types.ts';

function duration(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  return [[hours, t.hours], [minutes % 60, t.minutes]].filter(([n]) => n).map(([n, unit]) => `${n}${t.countSeparator}${unit}`).join(' ');
}

export function TitlePage({ id }: { id: string }) {
  const { settings } = useStore();
  const [title, setTitle] = useState<TitleDetails | null>(null);
  const [error, setError] = useState('');
  const panel = useRef<HTMLDivElement>(null);
  const close = () => go({ title: null });

  useEffect(() => {
    const abort = new AbortController();
    setTitle(null);
    setError('');
    panel.current?.scrollTo(0, 0);
    panel.current?.focus();
    api<TitleDetails>('GET', `/titles/${id}`, undefined, abort.signal).then(setTitle, (failure: Error) => abort.signal.aborted || setError(failure.message));
    return () => abort.abort();
  }, [id, settings.country, settings.language]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('dialog[open]')) close();
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="title-page" ref={panel} role="dialog" aria-label={title?.title ?? t.titleDetails} tabIndex={-1}>
      <div className="back-bar"><button className="button" onClick={close}>{t.back}</button></div>
      {error && <div className="notice"><p>{error}</p></div>}
      {!title && !error && <p className="notice muted">{t.loading}</p>}
      {title && <Content key={title.id} title={title} />}
    </div>
  );
}

function Content({ title }: { title: TitleDetails }) {
  const { genres, rated, ask, auth, chat, setAssistantOpen } = useStore();
  const { saved, toggle } = useWatchlist(title.id);
  const mine = rated.get(title.id);
  const facts = [
    title.year,
    kindName(title.kind),
    title.runtime && (title.kind === 'SHOW' ? t.episode(duration(title.runtime)) : duration(title.runtime)),
    title.seasons.length > 0 && plural(title.seasons.length, t.seasons),
    title.countries.map(countryName).join(', '),
    title.age && t.age(title.age.replace(/\+$/, '')),
  ].filter(Boolean);
  const genreNames = title.genres.map((g) => genres.find((known) => known.id === g)?.name ?? g);

  return (
    <>
      <div className="hero" style={title.backdrop ? { backgroundImage: `url("${title.backdrop}")` } : undefined} />
      <div className="title-body">
        <div className="title-side">
          <Poster src={title.poster} title={title.title} />
        </div>
        <div className="title-main">
          <h1>{title.title}</h1>
          {title.originalTitle !== title.title && <p className="original">{title.originalTitle}</p>}
          <p className="facts">{facts.join(' · ')}</p>
          <p className="muted">{genreNames.join(', ')}</p>
          <div className="big-scores">
            <Imdb value={title.imdb} votes={title.votes} />
            {title.rottenTomatoes !== null && <span className="score plain"><small>Rotten Tomatoes</small>{title.rottenTomatoes}%</span>}
            {mine && <Mine value={mine.rating} />}
          </div>

          <MyRating title={title} />

          <div className="row actions">
            <TrailerButton title={title} />
            <button className="button" aria-pressed={saved} onClick={() => void toggle()}>{saved ? t.onWatchlist : t.addToWatchlist}</button>
            <ListMenu id={title.id} />
            <button
              className="button quiet"
              disabled={chat.busy}
              onClick={() => (auth.connected ? ask(t.askIfForMePrompt(title.title, title.year)) : setAssistantOpen(true))}
            >
              {t.askIfForMe}
            </button>
          </div>

          {title.description && <p className="description">{title.description}</p>}
          {title.directors.length > 0 && <p><span className="muted">{t.directedBy}</span> {title.directors.join(', ')}</p>}
          {title.cast.length > 0 && <p><span className="muted">{t.cast}</span> {title.cast.map((c) => c.name).join(', ')}</p>}
          {title.seasons.length > 0 && (
            <p><span className="muted">{t.episodesInSeasons}</span> {title.seasons.map((s) => `S${s.number}: ${s.episodes}`).join(', ')}</p>
          )}
        </div>
      </div>

      <div className="title-sections">
        <Where title={title} />
        <ReviewBox title={title} />
        {title.similar.length > 0 && (
          <section>
            <h2>{t.similar}</h2>
            <div className="strip">{title.similar.map((t) => <Card key={t.id} title={t} />)}</div>
          </section>
        )}
      </div>
    </>
  );
}

function MyRating({ title }: { title: TitleDetails }) {
  const { rated, act } = useStore();
  const mine = rated.get(title.id);
  const [note, setNote] = useState(mine?.note ?? '');
  useEffect(() => setNote(mine?.note ?? ''), [mine?.note]);
  const changed = mine && note.trim() !== mine.note;
  return (
    <section className="my-rating">
      <h2>{mine ? t.yourRating : t.rateZeroToTen}</h2>
      <RatePicker title={title} />
      {mine && (
        <>
          <textarea
            value={note} rows={2} aria-label={t.ratingNote} placeholder={t.ratingNoteHint}
            onChange={(e) => setNote(e.target.value)}
          />
          <div className="row">
            {changed && (
              <button className="button" onClick={() => void act(() => api('PUT', `/ratings/${title.id}`, { rating: mine.rating, note }))}>{t.saveNote}</button>
            )}
            <button className="text-button" onClick={() => void act(() => api('DELETE', `/ratings/${title.id}`))}>{t.deleteRating}</button>
          </div>
        </>
      )}
    </section>
  );
}

function ListMenu({ id }: { id: string }) {
  const { lists, act } = useStore();
  const others = lists.filter((l) => l.id !== WATCHLIST);
  const [name, setName] = useState('');
  return (
    <details className="menu" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && e.relatedTarget && (e.currentTarget.open = false)}>
      <summary className="button quiet">{t.otherLists}</summary>
      <div className="menu-body">
        {others.map((l) => (
          <label className="check" key={l.id}>
            <input type="checkbox" checked={l.items.some((i) => i.id === id)} onChange={() => void act(() => api('POST', `/lists/${l.id}/toggle`, { id }))} />
            {listName(l)}
          </label>
        ))}
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) return;
            void act(async () => {
              const list = await api<{ id: string }>('POST', '/lists', { name });
              await api('POST', `/lists/${list.id}/toggle`, { id });
              setName('');
            });
          }}
        >
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t.newList} aria-label={t.newListName} />
          <button className="button">{t.create}</button>
        </form>
      </div>
    </details>
  );
}

function Where({ title }: { title: TitleDetails }) {
  const { settings } = useStore();
  const mine = new Set(settings.services ?? []);
  const group = (offers: Offer[]) => (
    <div className="offers">
      {offers.map((o) => (
        <a key={o.pkg + o.type} href={/^https?:/.test(o.url) ? o.url : undefined} target="_blank" rel="noreferrer" className={mine.has(o.pkg) && FREE.includes(o.type) ? 'have' : ''}>
          <img src={o.icon} alt="" />
          <span>{o.name}<small>{t.offers[o.type]}, {o.best}</small></span>
        </a>
      ))}
    </div>
  );
  const included = title.offers.filter((o) => FREE.includes(o.type)).sort((a, b) => Number(mine.has(b.pkg)) - Number(mine.has(a.pkg)));
  const paid = title.offers.filter((o) => !FREE.includes(o.type));
  return (
    <section>
      <h2>{t.whereToWatch}</h2>
      {!title.offers.length && <p className="muted">{t.nowhere(countryName(settings.country))}</p>}
      {included.length > 0 && group(included)}
      {paid.length > 0 && (
        <details open={!included.length}>
          <summary>{t.rentAndBuy(paid.length)}</summary>
          {group(paid)}
        </details>
      )}
      <p className="muted small">{t.availabilityFrom} <a href={title.justwatchUrl} target="_blank" rel="noreferrer">JustWatch</a>.</p>
    </section>
  );
}

function ReviewBox({ title }: { title: TitleDetails }) {
  const { ask, auth, chat, settings } = useStore();
  const [reviews, setReviews] = useState<Reviews | null>(null);
  const [lang, setLang] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    api<Reviews>('GET', `/titles/${title.id}/reviews`, undefined, abort.signal).then(setReviews, () =>
      abort.signal.aborted || setReviews({ wikipedia: [], users: [], failed: true }));
    return () => abort.abort();
  }, [title.id]);
  const query = encodeURIComponent(title.originalTitle);
  const article = reviews?.wikipedia[lang];
  return (
    <section className="reviews">
      <h2>{t.reviews}</h2>
      {!reviews && <p className="muted">{t.lookingForReviews}</p>}
      {article && (
        <>
          <div className="row">
            {reviews!.wikipedia.length > 1 && (
              <div className="segmented" role="group" aria-label={t.language}>
                {reviews!.wikipedia.map((w, i) => <button key={w.lang} aria-pressed={i === lang} onClick={() => setLang(i)}>{languageName(w.lang)}</button>)}
              </div>
            )}
            {article.lang !== language && auth.connected && (
              <button className="text-button" disabled={chat.busy} onClick={() => ask(t.summarisePrompt(title.title, title.year))}>
                {t.summarise}
              </button>
            )}
          </div>
          <LongText key={article.lang} text={article.sections.map((s) => s.text).join('\n\n')} />
          <p className="muted small">{t.criticsFrom} <a href={article.url} target="_blank" rel="noreferrer">Wikipedia</a> (CC BY-SA).</p>
        </>
      )}
      {reviews?.users.map((r) => (
        <article key={r.url} className="user-review">
          <p><strong>{r.author}</strong> {r.rating !== null && <span className="muted">{r.rating}/10</span>}</p>
          <LongText text={r.text} />
        </article>
      ))}
      {reviews && !article && !reviews.users.length && (
        <p className="muted">{reviews.failed ? t.reviewsFailed : t.noReviews}</p>
      )}
      <div className="row small links">
        {title.imdbId && <a href={`https://www.imdb.com/title/${title.imdbId}/reviews/`} target="_blank" rel="noreferrer">{t.imdbReviews}</a>}
        {t.reviewSite && <a href={t.reviewSite.search + encodeURIComponent(title.title)} target="_blank" rel="noreferrer">{t.reviewSite.name}</a>}
        <a href={`https://www.rottentomatoes.com/search?search=${query}`} target="_blank" rel="noreferrer">Rotten Tomatoes</a>
        <a href={`https://www.metacritic.com/search/${query}/`} target="_blank" rel="noreferrer">Metacritic</a>
      </div>
      {reviews && !settings.hasTmdbKey && <p className="muted small">{t.tmdbHint}</p>}
    </section>
  );
}

function LongText({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 700;
  return (
    <div className={long && !open ? 'long clipped' : 'long'}>
      {text.split(/\n+/).map((p, i) => <p key={i}>{p}</p>)}
      {long && <button className="text-button" onClick={() => setOpen(!open)}>{open ? t.collapse : t.readMore}</button>}
    </div>
  );
}
