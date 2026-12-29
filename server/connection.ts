// How the assistant reaches a model: a ChatGPT sign-in (auth.ts), an OpenAI key or OpenRouter.
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { accessToken, authStatus } from './auth.ts';
import { UserError } from './errors.ts';
import { t } from './i18n.ts';
import { CONFIG_DIR, readText, writeAtomic } from './paths.ts';
import { updateSettings } from './store.ts';
import { PROVIDER_NAMES, type AuthStatus, type Provider } from '../shared/types.ts';

const OPENAI = process.env.STRIMINGAN_OPENAI_API || 'https://api.openai.com/v1';
const OPENROUTER = process.env.STRIMINGAN_OPENROUTER || 'https://openrouter.ai';
const FILE = join(CONFIG_DIR, 'api-key.json');
/** In dollars. Only a suggestion on OpenRouter's page, where the user can change or remove it. */
const SUGGESTED_LIMIT = '10';

type KeyProvider = Exclude<Provider, 'chatgpt'>;

interface Stored {
  provider: KeyProvider | null;
  key: string | null;
  /** On disk, because the idle server may exit while the user is still on OpenRouter's pages. */
  pending: { state: string; verifier: string; startedAt: number } | null;
}

let stored: Stored | null = null;
const load = (): Stored => (stored ??= { provider: null, key: null, pending: null, ...JSON.parse(readText(FILE) ?? '{}') } as Stored);

function save(next: Stored): void {
  writeAtomic(FILE, JSON.stringify(next, null, 2) + '\n', 0o600);
  stored = next;
}

export interface Route {
  provider: Provider;
  /** Tells accounts of one provider apart. A key may be in it, so it must not leave the server. */
  account: string;
  api: string;
  token: (forceRefresh: boolean) => Promise<string>;
}

/** A stored key comes before the ChatGPT session. */
export function route(): Route {
  const { provider, key } = load();
  if (provider && key)
    return { provider, account: key, api: provider === 'openai' ? OPENAI : `${OPENROUTER}/api/v1`, token: async () => key };
  return { provider: 'chatgpt', account: authStatus().email ?? '', api: OPENAI, token: accessToken };
}

export function connection(): AuthStatus {
  const { provider, key } = load();
  return provider && key ? { connected: true, provider, planDenied: false, email: null } : authStatus();
}

function use(provider: KeyProvider, key: string): void {
  save({ provider, key, pending: null });
  // The models of one provider mean nothing to another.
  updateSettings({ model: null, effort: null });
}

export async function connectKey(input: unknown): Promise<void> {
  const key = typeof input === 'string' ? input.trim() : '';
  if (!/^sk-[\w-]{16,400}$/.test(key)) throw new UserError(t().errors.unknownKey);
  const provider: KeyProvider = key.startsWith('sk-or-') ? 'openrouter' : 'openai';
  // OpenRouter lists its models to anyone, so only the address about the key itself checks it.
  const url = provider === 'openai' ? `${OPENAI}/models` : `${OPENROUTER}/api/v1/key`;
  const who = PROVIDER_NAMES[provider];
  const status = await fetch(url, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20_000) })
    .then(async (response) => (await response.body?.cancel(), response.status), () => 0);
  if (status === 401 || status === 403) throw new UserError(t().errors.badKey(who));
  if (status !== 200) throw new UserError(t().errors.signInFailed(who), 502);
  use(provider, key);
}

export function forgetKey(): void {
  if (!load().key) return;
  save({ provider: null, key: null, pending: null });
  updateSettings({ model: null, effort: null });
}

// --- OpenRouter sign-in: https://openrouter.ai/docs/guides/overview/auth/oauth ----------------

export function startOpenRouter(redirectUri: string): string {
  const pending = { state: randomBytes(32).toString('base64url'), verifier: randomBytes(32).toString('base64url'), startedAt: Date.now() };
  save({ ...load(), pending });
  const url = new URL(`${OPENROUTER}/auth`);
  url.search = new URLSearchParams({
    callback_url: redirectUri,
    code_challenge: createHash('sha256').update(pending.verifier).digest('base64url'),
    code_challenge_method: 'S256',
    state: pending.state,
    key_label: 'Strimingan',
    limit: SUGGESTED_LIMIT,
  }).toString();
  return url.href;
}

export async function finishOpenRouter(params: URLSearchParams): Promise<void> {
  const { pending } = load();
  const code = params.get('code');
  // OpenRouter sends no state back when the user says no.
  if (!code) throw new UserError(t().errors.signInCancelled);
  // Creating an account and paying may take a while, but not days.
  if (!pending || params.get('state') !== pending.state || Date.now() - pending.startedAt > 24 * 3600_000)
    throw new UserError(t().errors.signInExpired);
  save({ ...load(), pending: null });
  const response = await fetch(`${OPENROUTER}/api/v1/auth/keys`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, code_verifier: pending.verifier, code_challenge_method: 'S256' }),
    signal: AbortSignal.timeout(30_000),
  });
  const { key } = (await response.json().catch(() => ({}))) as { key?: unknown };
  if (!response.ok || typeof key !== 'string') throw new UserError(t().errors.signInFailed(PROVIDER_NAMES.openrouter), 502);
  use('openrouter', key);
}
