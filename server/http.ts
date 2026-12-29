import { createReadStream, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import { chats, chatState, deleteChat, models, openChat, sendMessage, startChat, stopChat } from './assistant.ts';
import { finishLogin, logout, startLogin } from './auth.ts';
import { connectKey, connection, finishOpenRouter, forgetKey, startOpenRouter } from './connection.ts';
import { UserError } from './errors.ts';
import { t } from './i18n.ts';
import { emit, subscribe } from './events.ts';
import { catalog, details, search, titlesByIds } from './justwatch.ts';
import { checkTmdbKey, reviews } from './reviews.ts';
import {
  deleteList, deleteRating, getList, getLists, getRatings, getSettings, getTaste, publicSettings, saveList, saveRating,
  saveTaste, toggleInList, updateSettings,
} from './store.ts';
import { cleanFilters, searchContext } from './tools.ts';
import { trailersFor, trailersOf } from './trailers.ts';
import { PROVIDER_NAMES, type AppState } from '../shared/types.ts';

const DIST = join(import.meta.dirname, '..', 'dist');
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
};
const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "connect-src 'self'",
  "manifest-src 'self'",
  "img-src 'self' https://images.justwatch.com",
  'frame-src https://www.youtube-nocookie.com',
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

type Body = Record<string, any>;
type Handler = (context: { body: Body; params: string[]; url: URL }) => unknown;

async function state(): Promise<AppState> {
  const { services, genres } = await catalog(getSettings().country);
  return {
    settings: publicSettings(),
    services,
    genres,
    ratings: getRatings(),
    lists: getLists(),
    auth: connection(),
  };
}

/** Runs a change, then tells every open tab to reload its state. */
const changing = (handler: Handler): Handler => async (context) => {
  const result = await handler(context);
  emit({ type: 'state' });
  return result ?? { ok: true };
};

const country = () => getSettings().country;

const routes: [method: string, path: RegExp, handler: Handler][] = [
  ['GET', /^\/api\/state$/, state],
  ['POST', /^\/api\/search$/, ({ body }) =>
    search(cleanFilters(body.filters ?? {}), searchContext(), typeof body.cursor === 'string' ? body.cursor : null)],
  ['GET', /^\/api\/titles\/(\w+)$/, ({ params }) => details(params[0]!, country())],
  ['GET', /^\/api\/titles\/(\w+)\/reviews$/, async ({ params }) =>
    reviews(await details(params[0]!, country()), getSettings().tmdbKey)],
  ['GET', /^\/api\/titles\/(\w+)\/trailers$/, ({ params }) => trailersOf(params[0]!)],
  ['POST', /^\/api\/trailers$/, ({ body }) => trailersFor(body.ids)],

  ['PUT', /^\/api\/ratings\/(\w+)$/, changing(async ({ params, body }) =>
    saveRating(await details(params[0]!, country()), body.rating, typeof body.note === 'string' ? body.note : undefined))],
  ['DELETE', /^\/api\/ratings\/(\w+)$/, changing(({ params }) => deleteRating(params[0]!))],

  ['GET', /^\/api\/lists\/([\w-]+)\/titles$/, ({ params }) => titlesByIds(getList(params[0]!).items.map((i) => i.id), country())],
  ['POST', /^\/api\/lists$/, changing(({ body }) => saveList({ name: String(body.name ?? ''), by: 'me', items: [] }))],
  ['POST', /^\/api\/lists\/([\w-]+)\/toggle$/, changing(async ({ params, body }) =>
    toggleInList(params[0]!, await details(String(body.id), country())))],
  ['PUT', /^\/api\/lists\/([\w-]+)$/, changing(({ params, body }) =>
    saveList({ ...getList(params[0]!), name: String(body.name ?? '') }))],
  ['DELETE', /^\/api\/lists\/([\w-]+)$/, changing(({ params }) => deleteList(params[0]!))],

  ['PUT', /^\/api\/settings$/, changing(async ({ body }) => {
    const key = typeof body.tmdbKey === 'string' ? body.tmdbKey.trim() : body.tmdbKey;
    if (typeof key === 'string' && !(await checkTmdbKey(key))) throw new UserError(t().errors.badTmdbKey);
    updateSettings({ ...body, ...(key !== undefined && { tmdbKey: key }) });
  })],
  ['GET', /^\/api\/taste$/, () => ({ text: getTaste() })],
  ['PUT', /^\/api\/taste$/, ({ body }) => (saveTaste(String(body.text ?? '')), { ok: true })],

  ['GET', /^\/api\/chat$/, chatState],
  ['POST', /^\/api\/chat$/, ({ body }) => {
    const text = String(body.text ?? '').trim();
    if (!text) throw new UserError(t().errors.emptyMessage);
    sendMessage(text.slice(0, 20_000), String(body.onScreen ?? ''));
    return { ok: true };
  }],
  ['POST', /^\/api\/chat\/stop$/, () => (stopChat(), { ok: true })],
  ['GET', /^\/api\/chats$/, chats],
  ['POST', /^\/api\/chats$/, startChat],
  ['POST', /^\/api\/chats\/([\w-]+)\/open$/, ({ params }) => openChat(params[0]!)],
  ['DELETE', /^\/api\/chats\/([\w-]+)$/, ({ params }) => (deleteChat(params[0]!), { ok: true })],
  ['GET', /^\/api\/models$/, () => models()],
  ['PUT', /^\/api\/key$/, changing(({ body }) => connectKey(body.key))],
  ['DELETE', /^\/api\/key$/, changing(forgetKey)],
  ['POST', /^\/api\/logout$/, changing(async () => ({ revoked: await logout() }))],
];

async function readBody(request: IncomingMessage): Promise<Body> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 1_000_000) throw new UserError(t().errors.tooLarge, 413);
    chunks.push(chunk);
  }
  if (!size) return {};
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (body && typeof body === 'object') return body;
  } catch {
    // Reported below.
  }
  throw new UserError(t().errors.badRequest);
}

function sendJson(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  response.end(JSON.stringify(value));
}

function sendFile(response: ServerResponse, pathname: string): void {
  let file = join(DIST, normalize(decodeURIComponent(pathname)));
  if (!file.startsWith(DIST + sep) || !statSync(file, { throwIfNoEntry: false })?.isFile()) {
    if (extname(pathname)) {
      response.writeHead(404).end();
      return;
    }
    file = join(DIST, 'index.html');
  }
  response.writeHead(200, {
    'content-type': MIME[extname(file)] ?? 'application/octet-stream',
    'cache-control': pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    'content-security-policy': CSP,
    // YouTube refuses to play embeds that hide which site they are on.
    'referrer-policy': 'strict-origin-when-cross-origin',
    'x-content-type-options': 'nosniff',
  });
  createReadStream(file).pipe(response);
}

export function createApp(port: number): { server: Server; lastRequest: () => number } {
  const origin = `http://127.0.0.1:${port}`;
  // Checking Host stops other websites from reaching the app through DNS rebinding.
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  const origins = hosts.map((h) => `http://${h}`);
  let last = Date.now();

  const server = createServer(async (request, response) => {
    last = Date.now();
    try {
      const url = new URL(request.url ?? '/', origin);
      const method = request.method ?? 'GET';
      if (!hosts.includes(request.headers.host ?? '')) {
        response.writeHead(421).end();
        return;
      }
      // Browsers always send Origin with cross-site writes, and JSON is required below.
      if (method !== 'GET') {
        const from = request.headers.origin;
        if ((from && !origins.includes(from)) || request.headers['x-strimingan'] !== '1') throw new UserError(t().errors.otherWebsite, 403);
      }

      if (url.pathname === '/api/events' && method === 'GET') return subscribe(response);
      if (url.pathname === '/api/login' && method === 'GET') {
        const redirect = startLogin(`${origin}/auth/callback`, url.searchParams.has('switch'));
        response.writeHead(302, { location: redirect, 'cache-control': 'no-store' }).end();
        return;
      }
      if (url.pathname === '/api/login/openrouter' && method === 'GET') {
        // OpenRouter documents local callbacks for the name localhost only.
        response.writeHead(302, { location: startOpenRouter(`http://localhost:${port}/auth/openrouter`), 'cache-control': 'no-store' }).end();
        return;
      }
      const openRouter = url.pathname === '/auth/openrouter';
      if ((openRouter || url.pathname === '/auth/callback') && method === 'GET') {
        let result = openRouter ? 'openrouter' : 'ok';
        try {
          await (openRouter ? finishOpenRouter : finishLogin)(url.searchParams);
          if (!openRouter) forgetKey();
        } catch (error) {
          console.error('Sign-in failed:', (error as Error).message);
          result = error instanceof UserError ? error.message : t().errors.signInFailed(PROVIDER_NAMES[openRouter ? 'openrouter' : 'chatgpt']);
        }
        emit({ type: 'state' });
        // Back to the usual address, because the browser keeps the look of the app for each one separately.
        response.writeHead(302, { location: `${openRouter ? origin : ''}/?login=${encodeURIComponent(result)}`, 'cache-control': 'no-store' }).end();
        return;
      }

      if (url.pathname.startsWith('/api/')) {
        for (const [routeMethod, path, handler] of routes) {
          const match = routeMethod === method ? path.exec(url.pathname) : null;
          if (!match) continue;
          const body = method === 'GET' ? {} : await readBody(request);
          sendJson(response, 200, await handler({ body, params: match.slice(1), url }));
          return;
        }
        throw new UserError(t().errors.noSuchAddress, 404);
      }
      if (method !== 'GET') throw new UserError(t().errors.noSuchAddress, 404);
      sendFile(response, url.pathname);
    } catch (error) {
      if (!(error instanceof UserError)) console.error(error);
      if (response.headersSent) response.destroy();
      else if (error instanceof UserError) sendJson(response, error.status, { error: error.message });
      else sendJson(response, 500, { error: t().errors.internal });
    }
  });
  return { server, lastRequest: () => last };
}
