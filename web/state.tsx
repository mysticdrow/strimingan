import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api } from './api.ts';
import { setLanguage, t } from './i18n.ts';
import { go } from './route.ts';
import { forgetPending, receiveTrailers, TrailerPlayer, type Playing } from './Trailers.tsx';
import type { AppState, ChatState, Rating, ServerEvent } from '../shared/types.ts';

interface Store extends AppState {
  rated: Map<string, Rating>;
  chat: ChatState;
  /** Grows whenever the list of chats changes. */
  chatsVersion: number;
  play: (trailer: Playing) => void;
  assistantOpen: boolean;
  setAssistantOpen: (open: boolean) => void;
  ask: (text: string) => void;
  /** Runs a change and reports failure in a toast. */
  act: <T>(work: () => Promise<T>) => Promise<T | undefined>;
  notify: (message: string) => void;
  onScreen: React.RefObject<string>;
}

const Context = createContext<Store | null>(null);

export function useStore(): Store {
  const store = useContext(Context);
  if (!store) throw new Error('No store');
  return store;
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AppState | null>(null);
  const [error, setError] = useState('');
  const [chat, setChat] = useState<ChatState>({ id: '', entries: [], busy: false, streaming: '', status: '' });
  const [chatsVersion, setChatsVersion] = useState(0);
  const [playing, play] = useState<Playing | null>(null);
  const [toast, setToast] = useState('');
  const [assistantOpen, setOpen] = useState(() => localStorage.getItem('assistant') === 'open');
  const onScreen = useRef('');

  const setAssistantOpen = useCallback((open: boolean) => {
    localStorage.setItem('assistant', open ? 'open' : 'closed');
    setOpen(open);
  }, []);
  const notify = useCallback((message: string) => setToast(message), []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(''), 6000);
    return () => clearTimeout(timer);
  }, [toast]);

  const reload = useCallback(async () => {
    try {
      const next = await api<AppState>('GET', '/state');
      setLanguage(next.settings.language);
      setState(next);
      setError('');
    } catch (failure) {
      setError((failure as Error).message);
    }
  }, []);

  useEffect(() => {
    void reload();
    void api<ChatState>('GET', '/chat').then(setChat, () => {});
    const events = new EventSource('/api/events');
    // After a lost connection some answers may never have arrived.
    events.onopen = forgetPending;
    events.onmessage = ({ data }) => {
      const event = JSON.parse(data) as ServerEvent;
      switch (event.type) {
        case 'state':
          return void reload();
        case 'chat':
          return setChat(event.state);
        case 'chats':
          return setChatsVersion((n) => n + 1);
        case 'delta':
          return setChat((chat) => (chat.id === event.chat ? { ...chat, streaming: chat.streaming + event.text, status: '' } : chat));
        case 'status':
          return setChat((chat) => (chat.id === event.chat ? { ...chat, status: event.text } : chat));
        case 'trailers':
          return receiveTrailers({ [event.id]: event.info });
        case 'navigate':
          if (event.to.view === 'title') go({ title: event.to.id });
          else if (event.to.view === 'list') go({ view: 'lists', list: event.to.id, title: null });
          else go({ view: 'browse', filters: event.to.filters, title: null });
      }
    };
    // The ratings file may have been edited outside the app in the meantime.
    const onFocus = () => void reload();
    addEventListener('focus', onFocus);
    return () => {
      events.close();
      removeEventListener('focus', onFocus);
    };
  }, [reload]);

  const act = useCallback(async <T,>(work: () => Promise<T>) => {
    try {
      return await work();
    } catch (failure) {
      setToast((failure as Error).message);
      return undefined;
    }
  }, []);

  const ask = useCallback(
    (text: string) => {
      setAssistantOpen(true);
      void act(() => api('POST', '/chat', { text, onScreen: onScreen.current }));
    },
    [act, setAssistantOpen],
  );

  const theme = state?.settings.theme;
  useEffect(() => {
    if (theme) document.documentElement.dataset.theme = theme;
  }, [theme]);

  const store = useMemo<Store | null>(
    () =>
      state && {
        ...state,
        rated: new Map(state.ratings.map((r) => [r.id, r])),
        chat, chatsVersion, play, assistantOpen, setAssistantOpen, ask, act, notify, onScreen,
      },
    [state, chat, chatsVersion, assistantOpen, setAssistantOpen, ask, act, notify],
  );

  if (!store)
    return (
      <div className="boot" role="status">
        {error ? (
          <>
            <p>{error}</p>
            <button className="button" onClick={() => void reload()}>{t.tryAgain}</button>
          </>
        ) : (
          <p>{t.loadingCatalogue}</p>
        )}
      </div>
    );
  return (
    <Context.Provider value={store}>
      {children}
      {playing && <TrailerPlayer playing={playing} onClose={() => play(null)} />}
      {toast && (
        <div className="toast" role="alert">
          <span>{toast}</span>
          <button className="text-button" onClick={() => setToast('')}>{t.close}</button>
        </div>
      )}
    </Context.Provider>
  );
}
