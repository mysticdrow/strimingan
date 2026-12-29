import { useEffect, useState } from 'react';
import { api } from './api.ts';
import { Connect, ModelPicker, UsageLink } from './Assistant.tsx';
import { t } from './i18n.ts';
import { CountryPicker, Dialog, ServicePicker } from './parts.tsx';
import { LANGUAGES } from '../shared/i18n.ts';
import { useStore } from './state.tsx';
import { PROVIDER_NAMES } from '../shared/types.ts';

export function Settings({ onClose }: { onClose: () => void }) {
  const { settings, auth, act, notify } = useStore();
  const save = (patch: object) => act(() => api('PUT', '/settings', patch));
  const [taste, setTaste] = useState<string | null>(null);
  const [savedTaste, setSavedTaste] = useState('');
  const [key, setKey] = useState('');
  useEffect(() => {
    void api<{ text: string }>('GET', '/taste').then(({ text }) => (setTaste(text), setSavedTaste(text)), () => {});
  }, []);

  return (
    <Dialog title={t.settings} onClose={onClose}>
      <section>
        <label className="field">
          <span>{t.language}</span>
          <select value={settings.language} onChange={(e) => void save({ language: e.target.value })}>
            {Object.entries(LANGUAGES).map(([id, name]) => <option key={id} value={id} lang={id}>{name}</option>)}
          </select>
        </label>
      </section>

      <section>
        <h3>{t.myServices}</h3>
        <ServicePicker value={settings.services ?? []} onChange={(services) => void save({ services })} />
        <label className="check">
          <input type="checkbox" checked={settings.includePaid} onChange={(e) => void save({ includePaid: e.target.checked })} />
          {t.includePaid}
        </label>
        <CountryPicker onChange={(country) => void save({ country })} />
      </section>

      <section>
        <h3>{t.assistant}</h3>
        {auth.connected ? (
          <>
            <p>{auth.provider === 'chatgpt' ? t.connectedAccount(auth.email ?? t.noEmail) : t.connectedKey(PROVIDER_NAMES[auth.provider])} <UsageLink provider={auth.provider} /></p>
            <ModelPicker />
            {auth.provider === 'chatgpt' ? <div className="row">
              <button
                className="button quiet"
                onClick={() => void act(async () => {
                  const { revoked } = await api<{ revoked: boolean }>('POST', '/logout');
                  if (!revoked) notify(t.notRevoked);
                })}
              >
                {t.logOut}
              </button>
              <a className="button quiet" href="/api/login?switch">{t.otherAccount}</a>
            </div> : (
              <button className="button quiet" onClick={() => void act(() => api('DELETE', '/key'))}>{t.removeKey}</button>
            )}
          </>
        ) : (
          <Connect />
        )}
        <label className="field column">
          <span>{t.tasteLabel}</span>
          <textarea rows={5} disabled={taste === null} value={taste ?? ''} onChange={(e) => setTaste(e.target.value)} placeholder={t.tasteHint} />
        </label>
        {taste !== null && taste !== savedTaste && (
          <button className="button" onClick={() => void act(async () => (await api('PUT', '/taste', { text: taste }), setSavedTaste(taste)))}>{t.saveNotes}</button>
        )}
      </section>

      <section>
        <h3>{t.tmdbTitle}</h3>
        <p className="muted">
          {t.tmdbText}{' '}
          <a href="https://www.themoviedb.org/settings/api" target="_blank" rel="noreferrer">themoviedb.org</a>.
        </p>
        {settings.hasTmdbKey ? (
          <div className="row"><span>{t.keySaved}</span><button className="text-button" onClick={() => void save({ tmdbKey: null })}>{t.removeKey}</button></div>
        ) : (
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              void act(async () => (await api('PUT', '/settings', { tmdbKey: key }), setKey('')));
            }}
          >
            <input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder={t.keyPlaceholder} aria-label={t.tmdbKey} />
            <button className="button" disabled={!key.trim()}>{t.saveKey}</button>
          </form>
        )}
      </section>

      <section>
        <h3>{t.lookAndFiles}</h3>
        <label className="field">
          <span>{t.theme}</span>
          <select value={settings.theme} onChange={(e) => void save({ theme: e.target.value })}>
            <option value="auto">{t.themes.auto}</option>
            <option value="dark">{t.themes.dark}</option>
            <option value="light">{t.themes.light}</option>
          </select>
        </label>
        <p className="muted">{t.filesText(settings.dataDir)}</p>
        <p className="muted small">
          {t.creditsData} <a href="https://www.justwatch.com" target="_blank" rel="noreferrer">JustWatch</a>. {t.creditsTrailers} <a href="https://kinocheck.com" target="_blank" rel="noreferrer">KinoCheck</a> {t.creditsRest}
        </p>
      </section>
    </Dialog>
  );
}
