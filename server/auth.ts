// Sign in with ChatGPT for locally hosted apps:
// https://developers.openai.com/siwc/token-sharing-open-source
import { createHash, createPublicKey, randomBytes, randomUUID, verify, type webcrypto } from 'node:crypto';
import { join } from 'node:path';
import { UserError } from './errors.ts';
import { t } from './i18n.ts';
import { CONFIG_DIR, readText, writeAtomic } from './paths.ts';
import type { AuthStatus } from '../shared/types.ts';

const ISSUER = process.env.STRIMINGAN_OPENAI_ISSUER || 'https://auth.openai.com';
const RESOURCE = 'https://api.openai.com/v1';
const PLAN_SCOPE = 'chatgpt.tokens.use.direct';
const SCOPE = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`;
const FILE = join(CONFIG_DIR, 'openai.json');
/** Refresh errors after which the stored tokens can never work again. */
const DEAD_TOKEN = /^(invalid_grant|invalid_refresh_token|token_expired|refresh_token_(expired|invalidated|reused))$/;

interface Tokens {
  id: string;
  access: string;
  refresh: string | null;
  expiresAt: number;
  scopes: string[];
}

interface Account {
  /** Identifies this installation to OpenAI; opaque and not a secret. */
  hostId: string;
  /** Issued on first sign-in and reused for every later one. */
  clientId: string | null;
  subject: string | null;
  email: string | null;
  tokens: Tokens | null;
}

let account: Account | null = null;

function load(): Account {
  if (!account) {
    const text = readText(FILE);
    account = text
      ? (JSON.parse(text) as Account)
      : { hostId: `urn:uuid:${randomUUID()}`, clientId: null, subject: null, email: null, tokens: null };
  }
  return account;
}

function save(next: Account): void {
  writeAtomic(FILE, JSON.stringify(next, null, 2) + '\n', 0o600);
  account = next;
}

export function authStatus(): AuthStatus {
  const { tokens, email } = load();
  const allowed = Boolean(tokens?.scopes.includes(PLAN_SCOPE));
  return { connected: Boolean(tokens) && allowed, provider: 'chatgpt', planDenied: Boolean(tokens) && !allowed, email: tokens ? email : null };
}

// --- Authorization code flow with PKCE --------------------------------------------------

interface Attempt {
  verifier: string;
  nonce: string;
  clientId: string | null;
  redirectUri: string;
  startedAt: number;
}

const attempts = new Map<string, Attempt>();
const token = () => randomBytes(32).toString('base64url');

export function startLogin(redirectUri: string, switchAccount: boolean): string {
  const current = load();
  if (!readText(FILE)) save(current); // The host id must be stored before the first sign-in.
  for (const [state, attempt] of attempts) if (Date.now() - attempt.startedAt > 15 * 60_000) attempts.delete(state);

  const clientId = switchAccount ? null : current.clientId;
  const attempt: Attempt = { verifier: token(), nonce: token(), clientId, redirectUri, startedAt: Date.now() };
  const state = token();
  attempts.set(state, attempt);

  const url = new URL(`${ISSUER}/api/accounts/authorize`);
  url.search = new URLSearchParams({
    client_id: clientId ?? 'dynamic_agent_client',
    ...(!clientId && { agent_name_hint: 'Strimingan' }),
    ext_agent_host_id: current.hostId,
    ...(clientId && current.tokens && { id_token_hint: current.tokens.id }),
    ...(clientId && current.email && { login_hint: current.email }),
    // Signed in before, but declined plan usage: the user has to be asked again.
    ...(clientId && authStatus().planDenied && { prompt: 'consent' }),
    response_type: 'code',
    redirect_uri: redirectUri,
    scope: SCOPE,
    resource: RESOURCE,
    state,
    nonce: attempt.nonce,
    code_challenge: createHash('sha256').update(attempt.verifier).digest('base64url'),
    code_challenge_method: 'S256',
  }).toString();
  return url.href;
}

export async function finishLogin(params: URLSearchParams): Promise<void> {
  const state = params.get('state') ?? '';
  const attempt = attempts.get(state);
  if (!attempt) throw new UserError(t().errors.signInExpired);
  attempts.delete(state);
  if (params.get('error') === 'access_denied') throw new UserError(t().errors.signInCancelled);
  if (params.get('error')) throw new UserError(t().errors.signInRefused(params.get('error')));

  const returned = params.get('client_id');
  if (attempt.clientId && returned && returned !== attempt.clientId)
    throw new UserError(t().errors.wrongAccount);
  const clientId = attempt.clientId ?? returned;
  const code = params.get('code');
  if (!clientId || !code) throw new UserError(t().errors.incompleteAnswer);

  const response = await tokenRequest({
    grant_type: 'authorization_code',
    client_id: clientId,
    code,
    code_verifier: attempt.verifier,
    redirect_uri: attempt.redirectUri,
    resource: RESOURCE,
  });
  if (!response.id_token) throw new UserError(t().errors.noIdentity);
  const claims = await verifyIdToken(response.id_token, clientId, attempt.nonce);
  const current = load();
  if (attempt.clientId && current.subject && claims.sub !== current.subject)
    throw new UserError(t().errors.differentAccount);
  save({
    hostId: current.hostId,
    clientId,
    subject: claims.sub,
    email: claims.email ?? null,
    tokens: toTokens(response, null),
  });
}

interface TokenResponse {
  id_token?: string;
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope?: string;
}

class TokenError extends Error {
  code: string;
  constructor(code: string) {
    super(`token endpoint: ${code}`);
    this.code = code;
  }
}

async function tokenRequest(form: Record<string, string>): Promise<TokenResponse> {
  const response = await fetch(`${ISSUER}/api/accounts/oauth/token`, {
    method: 'POST',
    body: new URLSearchParams(form),
    signal: AbortSignal.timeout(30_000),
  });
  const body = (await response.json().catch(() => ({}))) as any;
  if (!response.ok || !body.access_token) {
    const code = typeof body.error === 'string' ? body.error : (body.error?.code ?? `http_${response.status}`);
    throw new TokenError(String(code));
  }
  return body as TokenResponse;
}

function toTokens(response: TokenResponse, previous: Tokens | null): Tokens {
  return {
    id: response.id_token ?? previous?.id ?? '',
    access: response.access_token,
    refresh: response.refresh_token ?? previous?.refresh ?? null,
    expiresAt: Date.now() + response.expires_in * 1000,
    scopes: response.scope?.split(' ') ?? previous?.scopes ?? [],
  };
}

export async function verifyIdToken(jwt: string, audience: string, nonce: string): Promise<{ sub: string; email?: string }> {
  const [header = '', payload = '', signature = ''] = jwt.split('.');
  const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString());
  const { kid, alg } = decode(header);
  const jwks = (await (
    await fetch(`${ISSUER}/.well-known/jwks.json`, { signal: AbortSignal.timeout(15_000) })
  ).json()) as { keys: (webcrypto.JsonWebKey & { kid: string })[] };
  const jwk = jwks.keys.find((k) => k.kid === kid);
  const valid =
    alg === 'RS256' &&
    jwk !== undefined &&
    verify(
      'RSA-SHA256',
      Buffer.from(`${header}.${payload}`),
      createPublicKey({ key: jwk, format: 'jwk' }),
      Buffer.from(signature, 'base64url'),
    );
  const claims = decode(payload);
  const audiences = [claims.aud].flat();
  if (
    !valid ||
    claims.iss !== ISSUER ||
    !audiences.includes(audience) ||
    claims.nonce !== nonce ||
    !(claims.exp * 1000 > Date.now() - 60_000) ||
    !claims.sub
  )
    throw new UserError(t().errors.badSignature);
  return claims;
}

// --- Using and ending the session --------------------------------------------------------

let refreshing: Promise<string> | null = null;

export async function accessToken(forceRefresh = false): Promise<string> {
  const { tokens } = load();
  if (!tokens) throw new UserError(t().errors.connectFirst, 401);
  if (!forceRefresh && tokens.expiresAt - Date.now() > 120_000) return tokens.access;
  // Refresh tokens rotate, so two refreshes must never run at once.
  refreshing ??= refresh(tokens).finally(() => (refreshing = null));
  return refreshing;
}

async function refresh(tokens: Tokens): Promise<string> {
  const current = load();
  try {
    if (!tokens.refresh) throw new TokenError('invalid_refresh_token');
    const response = await tokenRequest({
      grant_type: 'refresh_token',
      client_id: current.clientId!,
      refresh_token: tokens.refresh,
      resource: RESOURCE,
    });
    save({ ...current, tokens: toTokens(response, tokens) });
    return response.access_token;
  } catch (error) {
    if (error instanceof TokenError && DEAD_TOKEN.test(error.code)) {
      save({ ...current, tokens: null });
      throw new UserError(t().errors.sessionExpired, 401);
    }
    throw new UserError(t().errors.sessionRefresh, 502);
  }
}

/** Returns false when OpenAI could not be reached to revoke the session. */
export async function logout(): Promise<boolean> {
  const current = load();
  const refreshToken = current.tokens?.refresh;
  save({ ...current, tokens: null });
  if (!refreshToken || !current.clientId) return true;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(`${ISSUER}/api/accounts/oauth/revoke`, {
        method: 'POST',
        body: new URLSearchParams({
          token: refreshToken,
          token_type_hint: 'refresh_token',
          client_id: current.clientId,
        }),
        signal: AbortSignal.timeout(8_000),
      });
      if (response.ok) return true;
    } catch {
      // Try once more, then report that revocation is unconfirmed.
    }
  }
  return false;
}
