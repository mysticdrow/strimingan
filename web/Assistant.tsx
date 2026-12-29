import { useEffect, useRef, useState } from 'react';
import { api } from './api.ts';
import { t, when } from './i18n.ts';
import { Markdown } from './markdown.tsx';
import { go } from './route.ts';
import { useStore } from './state.tsx';
import { PROVIDER_NAMES, type ChatEntry, type ChatSummary, type ModelInfo, type Provider } from '../shared/types.ts';

const USAGE: Record<Provider, string> = {
  chatgpt: 'https://chatgpt.com/settings/usage',
  openai: 'https://platform.openai.com/usage',
  openrouter: 'https://openrouter.ai/settings/keys',
};

/** Where a provider shows and limits the usage. */
export function UsageLink({ provider, className }: { provider: Provider; className?: string }) {
  return <a className={className} href={USAGE[provider]} target="_blank" rel="noreferrer">{provider === 'chatgpt' ? t.manageLimit : t.usageAndKeys}</a>;
}

export function Assistant() {
  const { auth, chat, ask, act, setAssistantOpen } = useStore();
  const [text, setText] = useState('');
  const [history, setHistory] = useState(false);
  const { width, handle } = usePanelWidth();
  const log = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);

  // Opening a chat shows its end.
  useEffect(() => void (atBottom.current = true), [chat.id, history]);
  useEffect(() => {
    if (atBottom.current) log.current?.scrollTo(0, log.current.scrollHeight);
  }, [chat.id, chat.entries.length, chat.streaming, chat.status, history, width]);

  const send = () => {
    if (!text.trim() || chat.busy) return;
    atBottom.current = true;
    ask(text.trim());
    setText('');
  };
  const start = () => void act(async () => (await api('POST', '/chats'), setHistory(false)));

  return (
    <aside className="assistant" aria-label={t.assistant} style={{ '--panel-width': `${width}px` } as React.CSSProperties}>
      {handle}
      <header>
        <h2>{history ? t.chats : t.assistant}</h2>
        <button className="text-button" aria-expanded={history} onClick={() => setHistory(!history)}>{history ? t.back : t.history}</button>
        {(history || chat.entries.length > 0) && <button className="text-button" onClick={start}>{t.newChat}</button>}
        <button className="text-button" onClick={() => setAssistantOpen(false)}>{t.hide}</button>
      </header>
      {history ? (
        <History onOpen={() => setHistory(false)} />
      ) : (
        <>
          <div className="log" ref={log} onScroll={(e) => (atBottom.current = e.currentTarget.scrollHeight - e.currentTarget.scrollTop - e.currentTarget.clientHeight < 60)}>
            {!auth.connected && <Connect />}
            {auth.connected && !chat.entries.length && (
              <div className="ideas">
                <p>{t.assistantIntro}</p>
                {t.ideas.map((idea) => <button key={idea} onClick={() => ask(idea)}>{idea}</button>)}
              </div>
            )}
            {chat.entries.map((entry, i) => <Entry key={i} entry={entry} />)}
            {chat.streaming && <div className="answer"><Markdown text={chat.streaming} /></div>}
            {chat.busy && !chat.streaming && <p className="working" role="status">{chat.status || t.thinking}…</p>}
          </div>
          {auth.connected && (
            <form className="composer" onSubmit={(e) => (e.preventDefault(), send())}>
              <textarea
                value={text} rows={2} placeholder={t.messagePlaceholder} aria-label={t.messageLabel}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    send();
                  }
                }}
              />
              {chat.busy ? (
                <button type="button" className="button" onClick={() => void act(() => api('POST', '/chat/stop'))}>{t.stop}</button>
              ) : (
                <button className="button primary" disabled={!text.trim()}>{t.send}</button>
              )}
              <ModelPicker compact />
              <p className="muted small">{auth.provider === 'chatgpt' ? t.usingPlan : t.payingFor(PROVIDER_NAMES[auth.provider])} <UsageLink provider={auth.provider} /></p>
            </form>
          )}
        </>
      )}
    </aside>
  );
}

const DEFAULT_WIDTH = 400;
const MIN_WIDTH = 340;
/** Beside the catalogue the panel must leave it room; on smaller windows it lies on top (see styles.css). */
const fit = (width: number) => Math.round(Math.max(MIN_WIDTH, Math.min(width, innerWidth > 1280 ? innerWidth - 620 : innerWidth - 60)));

function usePanelWidth() {
  const [wanted, setWanted] = useState(() => Number(localStorage.getItem('assistant-width')) || DEFAULT_WIDTH);
  const [, setWindowWidth] = useState(innerWidth);
  useEffect(() => {
    const onResize = () => setWindowWidth(innerWidth);
    addEventListener('resize', onResize);
    return () => removeEventListener('resize', onResize);
  }, []);
  const width = fit(wanted);
  const change = (next: number) => {
    setWanted(fit(next));
    localStorage.setItem('assistant-width', String(fit(next)));
  };
  const handle = (
    <div
      className="resizer" role="separator" aria-orientation="vertical" aria-label={t.panelWidth} tabIndex={0}
      aria-valuenow={width} aria-valuemin={MIN_WIDTH} aria-valuemax={fit(Infinity)}
      title={t.panelWidthHint}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && change(innerWidth - e.clientX)}
      onDoubleClick={() => change(DEFAULT_WIDTH)}
      onKeyDown={(e) => {
        const step = { ArrowLeft: 24, ArrowRight: -24 }[e.key];
        if (!step) return;
        e.preventDefault();
        change(width + step);
      }}
    />
  );
  return { width, handle };
}

function History({ onOpen }: { onOpen: () => void }) {
  const { chat, chatsVersion, act } = useStore();
  const [chats, setChats] = useState<ChatSummary[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api<ChatSummary[]>('GET', '/chats').then(setChats, (failure: Error) => setError(failure.message));
  }, [chatsVersion]);
  return (
    <div className="log history">
      {error && <p>{error}</p>}
      {chats?.length === 0 && <p className="muted">{t.noChats}</p>}
      <ul>
        {chats?.map((c) => (
          <li key={c.id} className={c.id === chat.id ? 'current' : undefined}>
            <button className="history-open" aria-current={c.id === chat.id || undefined} onClick={() => void act(async () => (await api('POST', `/chats/${c.id}/open`), onOpen()))}>
              <span>{c.title}</span>
              <small className="muted">{c.busy ? t.answering : when(c.updated)}</small>
            </button>
            <button
              className="text-button" aria-label={t.deleteChat(c.title)}
              onClick={() => confirm(t.deleteChatConfirm(c.title)) && void act(() => api('DELETE', `/chats/${c.id}`))}
            >
              {t.delete}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Entry({ entry }: { entry: ChatEntry }) {
  switch (entry.role) {
    case 'user':
      return <div className="question">{entry.text}</div>;
    case 'assistant':
      return <div className="answer"><Markdown text={entry.text} /></div>;
    case 'action':
      return entry.list ? (
        <button className="made-list" onClick={() => go({ view: 'lists', list: entry.list!, title: null })}>{entry.text}<span>{t.open}</span></button>
      ) : (
        <p className="action">{entry.text}</p>
      );
    case 'error':
      return (
        <div className="failure" role="alert">
          <p>{entry.text}</p>
          {entry.usage && <UsageLink provider={entry.usage === true ? 'chatgpt' : entry.usage} className="button" />}
        </div>
      );
  }
}

export function Connect() {
  const { auth, act } = useStore();
  const [key, setKey] = useState('');
  return (
    <div className="connect">
      {auth.planDenied ? (
        <p>{t.planDenied}</p>
      ) : (
        <p>{t.connectText}</p>
      )}
      <a className="chatgpt-button" href="/api/login" data-oai-siwc-button="">{t.continueWithChatGPT}</a>
      <p>{t.payPerUse}</p>
      <a className="button" href="/api/login/openrouter">{t.connectOpenRouter}</a>
      <form className="key-form" onSubmit={(e) => (e.preventDefault(), void act(() => api('PUT', '/key', { key })))}>
        <input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder={t.apiKey} aria-label={t.apiKey} />
        <button className="button" disabled={!key.trim()}>{t.saveKey}</button>
      </form>
      <p className="muted small">{t.whatIsSent}</p>
    </div>
  );
}

/** The compact form sits under the message box, the other one in the settings. */
export function ModelPicker({ compact }: { compact?: boolean }) {
  const { settings, act, auth } = useStore();
  const [models, setModels] = useState<ModelInfo[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    setError('');
    if (auth.connected) api<ModelInfo[]>('GET', '/models').then(setModels, (failure: Error) => setError(failure.message));
  }, [auth.connected, auth.provider, auth.email]);
  if (error || !models) return <p className="muted small">{error || t.loadingModels}</p>;
  const model = models.find((m) => m.id === settings.model) ?? models[0];
  if (!model) return null;
  const usual = model.defaultEffort && (t.efforts[model.defaultEffort] ?? model.defaultEffort);
  return (
    <div className={compact ? 'model-bar' : 'fields'}>
      <label className="field">
        <span>{t.model}</span>
        <select value={model.id} onChange={(e) => void act(() => api('PUT', '/settings', { model: e.target.value, effort: null }))}>
          {[...Map.groupBy(models, (m) => m.group)].map(([group, own]) => {
            const options = own.map((m) => <option key={m.id} value={m.id}>{m.name}</option>);
            return group ? <optgroup key={group} label={group}>{options}</optgroup> : options;
          })}
        </select>
      </label>
      {model.efforts.length > 0 && (
        <label className="field" title={t.effortHint}>
          <span>{compact ? t.thinks : t.howLongThinks}</span>
          <select value={settings.effort ?? ''} onChange={(e) => void act(() => api('PUT', '/settings', { effort: e.target.value || null }))}>
            <option value="">{usual ? `${usual} (${t.byDefault})` : t.byDefault}</option>
            {model.efforts.map((e) => <option key={e} value={e}>{t.efforts[e] ?? e}</option>)}
          </select>
        </label>
      )}
    </div>
  );
}
