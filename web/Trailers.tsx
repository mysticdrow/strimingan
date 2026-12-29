import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { api } from './api.ts';
import { language, t } from './i18n.ts';
import { Dialog } from './parts.tsx';
import { useStore } from './state.tsx';
import type { Title, TrailerInfo } from '../shared/types.ts';

// --- What is known, by title id. Kept outside React so that one answer redraws one card. ---

const known = new Map<string, TrailerInfo>();
const listeners = new Set<() => void>();
const requested = new Set<string>();
let batch: string[] = [];

export function receiveTrailers(found: Record<string, TrailerInfo>): void {
  for (const [id, info] of Object.entries(found)) {
    // A failed check must not hide an earlier answer, and may be repeated later.
    if (info.state === 'failed') {
      requested.delete(id);
      if (known.has(id)) continue;
    }
    known.set(id, info);
  }
  for (const listener of listeners) listener();
}

export function forgetPending(): void {
  for (const id of requested) if (!known.has(id) && !batch.includes(id)) requested.delete(id);
}

function request(id: string): void {
  if (requested.has(id)) return;
  requested.add(id);
  if (!batch.length)
    setTimeout(() => {
      const ids = batch;
      batch = [];
      api<Record<string, TrailerInfo>>('POST', '/trailers', { ids }).then(receiveTrailers, () => ids.forEach((i) => requested.delete(i)));
    }, 120);
  batch.push(id);
}

const useKnown = (id: string): TrailerInfo | undefined =>
  useSyncExternalStore(
    (listener) => (listeners.add(listener), () => listeners.delete(listener)),
    () => known.get(id),
  );

/** Checks for a trailer once the element comes near the screen. */
export function useTrailers(id: string, element: RefObject<HTMLElement | null>): TrailerInfo | undefined {
  const info = useKnown(id);
  useEffect(() => {
    if (!element.current || (known.has(id) && known.get(id)!.state !== 'failed')) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      request(id);
      observer.disconnect();
    }, { rootMargin: '150px' });
    observer.observe(element.current);
    return () => observer.disconnect();
  }, [id, element]);
  return info;
}

// --- Buttons --------------------------------------------------------------------------------

const PlayIcon = () => <svg className="play-icon" viewBox="0 0 10 12" aria-hidden="true"><path d="M0 0.8v10.4a.8.8 0 0 0 1.2.7l8.4-5.2a.8.8 0 0 0 0-1.4L1.2.1A.8.8 0 0 0 0 .8z" /></svg>;

/** On cards and in lists: always visible when there is something to play; a question while that is not certain. */
export function TrailerBadge({ title, info }: { title: Pick<Title, 'id' | 'title' | 'year'>; info: TrailerInfo | undefined }) {
  const { play, act, notify } = useStore();
  const [asking, setAsking] = useState(false);
  const ask = async () => {
    setAsking(true);
    const answer = await act(() => api<TrailerInfo>('GET', `/titles/${title.id}/trailers`));
    setAsking(false);
    if (!answer) return;
    receiveTrailers({ [title.id]: answer });
    if (answer.state === 'found') play({ title, trailers: answer.trailers });
    else notify(answer.state === 'failed' ? t.trailerCheckFailed : t.trailerNotFound(title.title));
  };
  if (!info || info.state === 'none') return null;
  if (info.state !== 'found')
    return <button className="trailer-badge unsure" disabled={asking} onClick={() => void ask()} aria-label={t.findTrailerOf(title.title)}>{asking ? t.searching : t.trailerMaybe}</button>;
  return <button className="trailer-badge" onClick={() => play({ title, trailers: info.trailers })} aria-label={t.trailerOf(title.title)}><PlayIcon />{t.trailer}</button>;
}

export const youtubeSearch = (title: Pick<Title, 'title' | 'year'>) =>
  `https://www.youtube.com/results?search_query=${encodeURIComponent(`${title.title} ${title.year ?? ''} ${t.trailerWord}`)}`;

/** On the title page: checks every source right away and says how it went. */
export function TrailerButton({ title }: { title: Title }) {
  const { play } = useStore();
  const shared = useKnown(title.id);
  const [checked, setChecked] = useState<TrailerInfo | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    api<TrailerInfo>('GET', `/titles/${title.id}/trailers`, undefined, abort.signal).then(setChecked, () =>
      abort.signal.aborted || setChecked({ state: 'failed', trailers: [] }));
    return () => abort.abort();
  }, [title.id]);
  const info = shared?.state === 'found' ? shared : checked;
  if (!info) return <button className="button" disabled>{t.lookingForTrailer}</button>;
  if (info.state === 'found') return <button className="button primary with-icon" onClick={() => play({ title, trailers: info.trailers })}><PlayIcon />{t.watchTrailer}</button>;
  return (
    <span className="no-trailer">
      {info.state === 'failed' ? t.trailerCheckFailed : t.noTrailer}{' '}
      <a href={youtubeSearch(title)} target="_blank" rel="noreferrer">{t.searchYouTube}</a>
    </span>
  );
}

// --- Player ---------------------------------------------------------------------------------

export interface Playing {
  title: Pick<Title, 'id' | 'title' | 'year'>;
  trailers: TrailerInfo['trailers'];
}

export function TrailerPlayer({ playing: { title, trailers }, onClose }: { playing: Playing; onClose: () => void }) {
  const [index, setIndex] = useState(0);
  const video = trailers[index]!;
  return (
    <Dialog title={title.title} onClose={onClose} wide>
      <iframe
        className="player" title={video.name} allow="autoplay; encrypted-media; fullscreen; picture-in-picture" allowFullScreen
        src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(video.key)}?autoplay=1&hl=${language}`}
      />
      <div className="row small">
        <span className="muted">{video.name}</span>
        {trailers.length > 1 && <button className="text-button" onClick={() => setIndex((index + 1) % trailers.length)}>{t.nextTrailer(index + 1, trailers.length)}</button>}
        <a href={`https://www.youtube.com/watch?v=${encodeURIComponent(video.key)}`} target="_blank" rel="noreferrer">{t.openYouTube}</a>
        <a href={youtubeSearch(title)} target="_blank" rel="noreferrer">{t.searchOthers}</a>
      </div>
    </Dialog>
  );
}

/** For rows that have no title data of their own to attach the check to. */
export function RowTrailer({ title }: { title: Pick<Title, 'id' | 'title' | 'year'> }) {
  const ref = useRef<HTMLSpanElement>(null);
  const info = useTrailers(title.id, ref);
  return <span ref={ref} className="row-trailer"><TrailerBadge title={title} info={info} /></span>;
}
