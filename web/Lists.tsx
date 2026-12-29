import { useEffect, useState } from 'react';
import { api } from './api.ts';
import { plural, shortDate, t } from './i18n.ts';
import { Imdb, kindName, listName, Mine, openTitle, Poster, ServiceIcons } from './parts.tsx';
import { go, useRoute } from './route.ts';
import { useStore } from './state.tsx';
import { RowTrailer } from './Trailers.tsx';
import { WATCHLIST, type Title } from '../shared/types.ts';

export function Lists() {
  const { settings, lists, rated, act, ask, auth, setAssistantOpen, chat } = useStore();
  const route = useRoute();
  const list = lists.find((l) => l.id === route.list) ?? lists[0]!;
  const [titles, setTitles] = useState<Map<string, Title>>(new Map());
  const [error, setError] = useState('');
  const ids = list.items.map((i) => i.id).join();

  useEffect(() => {
    if (!ids) return;
    const abort = new AbortController();
    setError('');
    api<Title[]>('GET', `/lists/${list.id}/titles`, undefined, abort.signal).then(
      (found) => setTitles(new Map(found.map((t) => [t.id, t]))),
      (failure: Error) => abort.signal.aborted || setError(failure.message),
    );
    return () => abort.abort();
  }, [list.id, ids, settings.language, settings.country]);

  const create = () => {
    const name = prompt(t.newListName);
    if (name?.trim()) void act(async () => go({ list: (await api<{ id: string }>('POST', '/lists', { name })).id }));
  };
  const rename = () => {
    const name = prompt(t.renameListPrompt, list.name);
    if (name?.trim()) void act(() => api('PUT', `/lists/${list.id}`, { name }));
  };
  const remove = () => {
    if (confirm(t.deleteListConfirm(list.name)))
      void act(async () => {
        await api('DELETE', `/lists/${list.id}`);
        go({ list: null });
      });
  };
  const recommend = () =>
    auth.connected
      ? ask(t.recommendPrompt)
      : setAssistantOpen(true);

  return (
    <div className="page">
      <nav className="list-tabs" aria-label={t.lists}>
        {lists.map((l) => (
          <button key={l.id} aria-current={l.id === list.id ? 'page' : undefined} onClick={() => go({ list: l.id })}>
            {listName(l)} <span>{l.items.length}</span>
          </button>
        ))}
        <button className="add" onClick={create}>{t.newList}</button>
      </nav>
      <div className="list-head">
        <div>
          <h1>{listName(list)}</h1>
          <p className="muted">
            {plural(list.items.length, t.items)}
            {list.by === 'ai' && `, ${t.madeByAssistant(shortDate(new Date(list.updated)))}`}
          </p>
          {list.description && <p>{list.description}</p>}
        </div>
        {list.id !== WATCHLIST && (
          <div className="row">
            <button className="button quiet" onClick={rename}>{t.rename}</button>
            <button className="button quiet" onClick={remove}>{t.deleteList}</button>
          </div>
        )}
      </div>
      {error && <p className="notice">{error}</p>}
      {!list.items.length && (
        <div className="notice">
          <p>{t.emptyList}</p>
          <button className="button" disabled={chat.busy} onClick={recommend}>{t.askForRecommendations}</button>
        </div>
      )}
      <ul className="rows">
        {list.items.map((item) => {
          const title = titles.get(item.id);
          const mine = rated.get(item.id);
          const name = title?.title ?? item.title; // Saved in the language of that time.
          return (
            <li key={item.id}>
              <button className="row-art" onClick={() => openTitle(item.id)} aria-label={t.details(name)}><Poster src={title?.poster ?? null} title={name} /></button>
              <div>
                <h3><button onClick={() => openTitle(item.id)}>{name}</button></h3>
                <p className="muted small">{item.year}{title && `, ${kindName(title.kind)}`}</p>
                {item.reason && <p className="note">{item.reason}</p>}
                <div className="row-extras">{title && <ServiceIcons offers={title.offers} limit={6} />}<RowTrailer title={item} /></div>
              </div>
              <div className="row-end">
                <span className="scores">{title && <Imdb value={title.imdb} />}{mine && <Mine value={mine.rating} />}</span>
                <button className="text-button" onClick={() => void act(() => api('POST', `/lists/${list.id}/toggle`, { id: item.id }))}>{t.removeFromList}</button>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
