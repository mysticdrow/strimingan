import { useEffect, useRef, useState } from 'react';
import { api } from './api.ts';
import { Assistant } from './Assistant.tsx';
import { Browse, setFilters } from './Browse.tsx';
import { Lists } from './Lists.tsx';
import { t } from './i18n.ts';
import { CountryPicker, Dialog, GearIcon, LanguagePicker, ServicePicker } from './parts.tsx';
import { Ratings } from './Ratings.tsx';
import { go, useRoute, type View } from './route.ts';
import { Settings } from './Settings.tsx';
import { useStore } from './state.tsx';
import { TitlePage } from './TitlePage.tsx';
import { DEFAULT_FILTERS } from '../shared/types.ts';

const VIEWS: [View, 'catalogue' | 'myRatings' | 'lists'][] = [['browse', 'catalogue'], ['ratings', 'myRatings'], ['lists', 'lists']];

/** Reads the result that the sign-in redirect left in the address, once. */
const loginResult = new URLSearchParams(location.search).get('login');
if (loginResult) history.replaceState(null, '', `/${location.hash}`);

export function App() {
  const { settings, assistantOpen, setAssistantOpen, notify, onScreen, lists } = useStore();
  const route = useRoute();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [welcome, setWelcome] = useState(loginResult === 'ok' && !localStorage.getItem('plan-explained'));
  const search = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!loginResult) return;
    setAssistantOpen(true);
    if (loginResult !== 'ok' && loginResult !== 'openrouter') notify(loginResult);
  }, [notify, setAssistantOpen]);

  useEffect(() => {
    onScreen.current = route.title
      ? `the page of title ${route.title}`
      : route.view === 'ratings'
        ? "the user's ratings"
        : route.view === 'lists'
          ? `list ${route.list ?? lists[0]?.id}`
          : `catalogue with filters ${JSON.stringify(route.filters)}`;
  }, [route, lists, onScreen]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement).closest('input, textarea, select');
      if (e.key === '/' && !typing) {
        e.preventDefault();
        search.current?.focus();
        search.current?.select();
      } else if (e.key === 'j' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        setAssistantOpen(!assistantOpen);
      }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [assistantOpen, setAssistantOpen]);

  if (settings.services === null) return <Onboarding />;
  return (
    <div className="app">
      <header className="top">
        <button className="brand" onClick={() => go({ view: 'browse', filters: DEFAULT_FILTERS, title: null })}><img src="/icon.svg" alt="" />Strimingan</button>
        <nav aria-label={t.views}>
          {VIEWS.map(([view, name]) => (
            <button key={view} aria-current={route.view === view && !route.title ? 'page' : undefined} onClick={() => go({ view, title: null })}>{t[name]}</button>
          ))}
        </nav>
        <input
          ref={search} type="search" className="search" value={route.filters.q} placeholder={t.searchTitles} aria-label={t.searchTitles} title={t.shortcut('/')}
          onChange={(e) => setFilters({ q: e.target.value }, route.filters)}
        />
        <LanguagePicker />
        <button className="button quiet icon-button" title={t.settings} aria-label={t.settings} onClick={() => setSettingsOpen(true)}><GearIcon /></button>
        <button className="button primary" aria-pressed={assistantOpen} title={t.shortcut('Ctrl+J')} onClick={() => setAssistantOpen(!assistantOpen)}>{t.assistant}</button>
      </header>
      <div className="body">
        <main>
          <div className="view" inert={route.title !== null}>
            {route.view === 'browse' && <Browse />}
            {route.view === 'ratings' && <Ratings />}
            {route.view === 'lists' && <Lists />}
          </div>
          {route.title && <TitlePage id={route.title} />}
        </main>
        {assistantOpen && <Assistant />}
      </div>
      {settingsOpen && <Settings onClose={() => setSettingsOpen(false)} />}
      {welcome && (
        <Dialog title={t.planTitle} onClose={() => (localStorage.setItem('plan-explained', '1'), setWelcome(false))}>
          <p>{t.planText} <a href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer">{t.planLink}</a>.</p>
        </Dialog>
      )}
    </div>
  );
}

function Onboarding() {
  const { act } = useStore();
  const [chosen, setChosen] = useState<string[]>([]);
  const save = (patch: object) => void act(() => api('PUT', '/settings', patch));
  return (
    <div className="onboarding">
      <div className="row onboarding-head"><img src="/icon.svg" alt="" /><LanguagePicker /></div>
      <h1>{t.whichServices}</h1>
      <p>{t.whichServicesText}</p>
      <CountryPicker onChange={(country) => (setChosen([]), save({ country }))} />
      <ServicePicker value={chosen} onChange={setChosen} />
      <div className="row">
        <button className="button primary" disabled={!chosen.length} onClick={() => save({ services: chosen })}>{t.showCatalogue}</button>
        <button className="text-button" onClick={() => save({ services: [] })}>{t.skipServices}</button>
      </div>
    </div>
  );
}
