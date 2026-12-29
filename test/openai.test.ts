// Drives the real server against stand-ins for OpenAI, JustWatch, KinoCheck and YouTube.
import assert from 'node:assert/strict';
import { createSign, generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

type Fake = (request: IncomingMessage, body: string, response: ServerResponse) => void;
async function fake(handler: Fake) {
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    handler(request, body, response);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
}
const json = (response: ServerResponse, value: unknown, status = 200) =>
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const signed = (claims: object) => {
  const body = `${part({ alg: 'RS256', kid: 'k1' })}.${part(claims)}`;
  return `${body}.${createSign('RSA-SHA256').update(body).sign(privateKey).toString('base64url')}`;
};

let nonce = '';
let badNonce = false;
let expiresIn = 3600;
const tokenCalls: URLSearchParams[] = [];
const responsesCalls: any[] = [];
/** One entry per call to /responses: SSE events, or an error status with a body. */
let script: (object[] | { status: number; body: object })[] = [];

const auth = await fake((request, body, response) => {
  if (request.url === '/.well-known/jwks.json')
    return json(response, { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1' }] });
  if (request.url === '/api/accounts/oauth/token') {
    const form = new URLSearchParams(body);
    tokenCalls.push(form);
    return json(response, {
      access_token: `access-${tokenCalls.length}`,
      refresh_token: `refresh-${tokenCalls.length}`,
      expires_in: expiresIn,
      scope: 'openid email offline_access resource.invoke chatgpt.tokens.use.direct',
      ...(form.get('grant_type') === 'authorization_code' && {
        id_token: signed({ iss: auth.url, aud: 'oaiapp_1', sub: 'user-1', email: 'x@example.com', nonce: badNonce ? 'other' : nonce, exp: Date.now() / 1000 + 600 }),
      }),
    });
  }
  json(response, {});
});
const api = await fake((request, body, response) => {
  if (request.url === '/models') return json(response, { models: [
    { slug: 'gpt-test', display_name: 'GPT Test', visibility: 'list', default_reasoning_level: 'medium', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }] },
    { slug: 'gpt-other', display_name: 'GPT Other', visibility: 'list' },
  ] });
  responsesCalls.push({ ...JSON.parse(body), authorization: request.headers.authorization });
  const next = script.shift() ?? { status: 500, body: {} };
  if (!Array.isArray(next)) return json(response, next.body, next.status);
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  response.end(next.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''));
});
const node = {
  id: 'tm1', objectType: 'MOVIE', offers: [],
  content: {
    title: 'Diuna', originalTitle: 'Dune', originalReleaseYear: 2021, shortDescription: 'Opis', runtime: 155, posterUrl: null,
    genres: [{ shortName: 'scf' }], externalIds: { imdbId: 'tt1160419', tmdbId: '1' }, scoring: { imdbScore: 8, imdbVotes: 1000, tomatoMeter: 83 },
    fullPath: '/pl/film/diuna', ageCertification: '12', productionCountries: ['US'], backdrops: [], credits: [],
  },
};
const catalogueLanguages: string[] = [];
const justwatch = await fake((_request, body, response) => {
  const { query, variables } = JSON.parse(body);
  catalogueLanguages.push(variables.language);
  if (query.includes('query Catalog'))
    return json(response, { data: { packages: [{ shortName: 'nfx', clearName: 'Netflix', icon: '/i', monetizationTypes: ['FLATRATE'] }], genres: [{ shortName: 'scf', translation: 'Science-Fiction' }] } });
  if (query.includes('query Batch')) return json(response, { data: { n0: node, n1: null } });
  json(response, { data: { node } });
});

let kinoCheckAnswer: object = { message: 'movie not found' };
let youTubeStatus = 200;
const trailerCalls: string[] = [];
const kinoCheck = await fake((request, _body, response) => {
  trailerCalls.push(`kinocheck ${request.url}`);
  json(response, kinoCheckAnswer);
});
const youTube = await fake((_request, body, response) => {
  trailerCalls.push(`youtube ${JSON.parse(body).query}`);
  json(response, { contents: [{ videoRenderer: { videoId: 'yt1', title: { runs: [{ text: 'Diuna - Oficjalny zwiastun' }] }, lengthText: { simpleText: '2:30' } } }] }, youTubeStatus);
});

const dir = mkdtempSync(join(tmpdir(), 'strimingan-test-'));
const chatDir = join(dir, 'config', 'chats');
// A chat saved before this start of the app.
mkdirSync(chatDir, { recursive: true });
writeFileSync(join(chatDir, 'earlier.json'), JSON.stringify({
  updated: '2026-01-01T10:00:00.000Z',
  entries: [{ role: 'user', text: 'Stare pytanie' }, { role: 'assistant', text: 'Stara odpowiedź' }],
  history: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Stare pytanie' }] }],
}));
Object.assign(process.env, {
  STRIMINGAN_CACHE: join(dir, 'cache'), STRIMINGAN_KINOCHECK: kinoCheck.url, STRIMINGAN_YOUTUBE: youTube.url,
  STRIMINGAN_DATA: join(dir, 'data'), STRIMINGAN_CONFIG: join(dir, 'config'),
  STRIMINGAN_OPENAI_ISSUER: auth.url, STRIMINGAN_OPENAI_API: api.url, STRIMINGAN_JUSTWATCH: justwatch.url,
});

let base = '';
let app: Awaited<ReturnType<(typeof import('../server/http.ts'))['createApp']>>;
before(async () => {
  const { createApp } = await import('../server/http.ts');
  const probe = await fake(() => {});
  const port = Number(new URL(probe.url).port);
  await new Promise<void>((resolve) => (probe.close(), setTimeout(resolve, 20)));
  app = createApp(port);
  await new Promise<void>((resolve) => app.server.listen(port, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${port}`;
});
after(() => {
  app.server.closeAllConnections();
  app.server.close();
  for (const server of [auth, api, justwatch, kinoCheck, youTube]) server.close();
});

/** Windows has no such permission bits; there the user's profile folder is private by default. */
const assertPrivate = (file: string) => {
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
};

const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = { 'x-strimingan': '1' }) => {
  const response = await fetch(base + path, { method, headers, ...(body !== undefined && { body: JSON.stringify(body) }) });
  return { status: response.status, body: (await response.json()) as any };
};

async function signIn(): Promise<{ authorize: URL; result: string }> {
  const start = await fetch(`${base}/api/login`, { redirect: 'manual' });
  const authorize = new URL(start.headers.get('location')!);
  nonce = authorize.searchParams.get('nonce')!;
  const isNew = authorize.searchParams.get('client_id') === 'dynamic_agent_client';
  const callback = new URL(authorize.searchParams.get('redirect_uri')!);
  callback.search = new URLSearchParams({ code: 'c', state: authorize.searchParams.get('state')!, ...(isNew && { client_id: 'oaiapp_1' }) }).toString();
  const done = await fetch(callback, { redirect: 'manual' });
  return { authorize, result: done.headers.get('location')! };
}

async function ask(text: string) {
  assert.equal((await call('POST', '/api/chat', { text })).status, 200);
  for (let i = 0; i < 200; i++) {
    const { body } = await call('GET', '/api/chat');
    if (!body.busy) return body.entries as any[];
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('the assistant never finished');
}

const say = (text: string) => [
  { type: 'response.output_text.delta', delta: text },
  { type: 'response.output_item.done', item: { id: 'msg_1', type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] } },
  { type: 'response.completed', response: {} },
];
const use = (name: string, args: object) => [
  { type: 'response.output_item.done', item: { id: 'rs_1', type: 'reasoning', summary: [], encrypted_content: 'enc' } },
  { type: 'response.output_item.done', item: { id: 'fc_1', type: 'function_call', call_id: 'call_1', namespace: 'strimingan', name, arguments: JSON.stringify(args) } },
  { type: 'response.completed', response: {} },
];

test('a sign-in with the wrong nonce is refused', async () => {
  badNonce = true;
  const { result } = await signIn();
  badNonce = false;
  assert.notEqual(result, '/?login=ok');
  assert.equal((await call('GET', '/api/state')).body.auth.connected, false);
});

test('first sign-in registers the app, later ones reuse the issued client', async () => {
  const first = await signIn();
  assert.equal(first.result, '/?login=ok');
  assert.equal(first.authorize.searchParams.get('client_id'), 'dynamic_agent_client');
  assert.match(first.authorize.searchParams.get('ext_agent_host_id')!, /^urn:uuid:/);
  assert.equal(tokenCalls.at(-1)!.get('client_id'), 'oaiapp_1');
  assert.deepEqual((await call('GET', '/api/state')).body.auth, { connected: true, provider: 'chatgpt', planDenied: false, email: 'x@example.com' });
  assertPrivate(join(dir, 'config', 'openai.json'));

  const second = await signIn();
  assert.equal(second.result, '/?login=ok');
  assert.equal(second.authorize.searchParams.get('client_id'), 'oaiapp_1');
  assert.ok(!second.authorize.searchParams.has('agent_name_hint'));
  assert.equal(second.authorize.searchParams.get('ext_agent_host_id'), first.authorize.searchParams.get('ext_agent_host_id'));
});

test('a replayed callback is refused', async () => {
  const done = await fetch(`${base}/auth/callback?code=c&state=made-up`, { redirect: 'manual' });
  assert.notEqual(done.headers.get('location'), '/?login=ok');
});

test('a chat from an earlier run is opened again and stays in the history', async () => {
  const { body } = await call('GET', '/api/chat');
  assert.deepEqual(body.entries.map((e: any) => e.text), ['Stare pytanie', 'Stara odpowiedź']);
  assert.deepEqual((await call('GET', '/api/chats')).body.map((c: any) => c.title), ['Stare pytanie']);
  await call('POST', '/api/chats');
  assert.deepEqual((await call('GET', '/api/chat')).body.entries, []);
});

test('the assistant rates a title and the score lands in the text file', async () => {
  script = [use('rate_title', { id: 'tm1', rating: 9, note: 'Piękna, trochę zimna' }), say('Zapisane.')];
  const entries = await ask('Diuna 9/10');
  assertPrivate(join(chatDir, `${(await call('GET', '/api/chat')).body.id}.json`));
  assert.deepEqual(entries.map((e) => e.role), ['user', 'action', 'assistant']);
  assert.match(readFileSync(join(dir, 'data', 'ratings.csv'), 'utf8'), /^9,Diuna,Dune,2021,film,"Piękna, trochę zimna"/m);

  const [first, second] = responsesCalls.slice(-2);
  assert.equal(first.store, false);
  assert.equal(first.stream, true);
  assert.equal(first.tools[0].type, 'namespace');
  const replayed = second.input.slice(-3);
  assert.deepEqual(replayed.map((i: any) => i.type), ['reasoning', 'function_call', 'function_call_output']);
  assert.ok(replayed.every((i: any) => !('id' in i)));
});

test('the assistant builds a list, dropping titles that do not exist', async () => {
  script = [use('save_list', { name: 'Na wieczór', items: [{ id: 'tm1', reason: 'Bo tak' }, { id: 'tm2', reason: '?' }] }), say('Gotowe.')];
  const entries = await ask('Zrób listę');
  assert.equal(entries.at(-2).list, 'na-wieczor');
  const list = JSON.parse(readFileSync(join(dir, 'data', 'lists.json'), 'utf8')).find((l: any) => l.id === 'na-wieczor');
  assert.deepEqual(list.items.map((i: any) => i.id), ['tm1']);
  assert.equal(list.by, 'ai');
});

test('an unsupported optional feature is dropped and the request repeated', async () => {
  script = [
    { status: 400, body: { error: { code: 'subscription_sharing_unsupported_capability', param: 'tools[1]', message: 'web_search is disabled' } } },
    say('Cześć'),
  ];
  assert.equal((await ask('Hej')).at(-1).text, 'Cześć');
  assert.equal(responsesCalls.at(-1).tools.length, 1);
});

test('a usage limit is explained with a link to usage settings', async () => {
  script = [[{ type: 'response.failed', response: { error: { code: 'subscription_sharing_usage_limit_exceeded', message: 'x' } } }]];
  const last = (await ask('Hej')).at(-1);
  assert.equal(last.role, 'error');
  assert.equal(last.usage, 'chatgpt');
});

test('an earlier chat can be reopened, continued with its context, and deleted', async () => {
  const [recent, old] = (await call('GET', '/api/chats')).body;
  assert.equal(recent.title, 'Diuna 9/10');
  assert.equal((await call('POST', `/api/chats/${old.id}/open`)).body.entries[0].text, 'Stare pytanie');
  script = [say('Nowa odpowiedź')];
  assert.equal((await ask('Dalej')).length, 4);
  assert.deepEqual(responsesCalls.at(-1).input.map((i: any) => i.content[0].text), ['Stare pytanie', 'Dalej']);
  assert.deepEqual((await call('GET', '/api/chats')).body.map((c: any) => c.id), [old.id, recent.id]);

  assert.equal((await call('DELETE', `/api/chats/${old.id}`)).status, 200);
  assert.deepEqual((await call('GET', '/api/chat')).body.entries, []);
  assert.deepEqual((await call('GET', '/api/chats')).body.map((c: any) => c.id), [recent.id]);
  assert.equal((await call('POST', `/api/chats/${old.id}/open`)).status, 404);
  assert.equal((await call('POST', '/api/chats/..%2F..%2Fopenai/open')).status, 404);
});

test('an answer goes on in the background, and does not come back once its chat is deleted', async () => {
  const files = readdirSync(chatDir).length;
  script = [say('W tle')];
  await call('POST', '/api/chat', { text: 'Pierwsze' });
  const first = (await call('GET', '/api/chat')).body.id;
  await call('POST', '/api/chats');
  script.push(say('Druga'));
  assert.equal((await ask('Drugie')).at(-1).text, 'Druga');
  assert.equal((await call('POST', `/api/chats/${first}/open`)).body.entries.at(-1).text, 'W tle');

  script = [say('Za późno')];
  await call('POST', '/api/chat', { text: 'Jeszcze' });
  await call('DELETE', `/api/chats/${first}`);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.ok(!existsSync(join(chatDir, `${first}.json`)));
  assert.equal(readdirSync(chatDir).filter((f) => f.endsWith('.json')).length, files); // -1 for "otwarta", +1 for "Drugie"
});

test('the chosen model and effort are used, without the hidden reasoning of another model', async () => {
  const models = (await call('GET', '/api/models')).body;
  assert.deepEqual(models[0], { id: 'gpt-test', name: 'GPT Test', efforts: ['low', 'medium'], defaultEffort: 'medium' });
  await call('POST', '/api/chats');
  script = [use('get_lists', {}), say('Raz')];
  await ask('Pokaż listy');
  assert.equal(responsesCalls.at(-1).model, 'gpt-test');
  assert.ok(!('reasoning' in responsesCalls.at(-1)));
  assert.ok(responsesCalls.at(-1).input.some((i: any) => i.type === 'reasoning'));

  await call('PUT', '/api/settings', { model: 'gpt-other', effort: 'low' });
  script = [say('Dwa')];
  await ask('Dalej');
  assert.equal(responsesCalls.at(-1).model, 'gpt-other');
  assert.deepEqual(responsesCalls.at(-1).reasoning, { effort: 'low' });
  assert.ok(!responsesCalls.at(-1).input.some((i: any) => i.type === 'reasoning'));
  assert.ok(responsesCalls.at(-1).input.some((i: any) => i.type === 'function_call'));

  await call('PUT', '/api/settings', { model: 'gpt-retired', effort: null });
  script = [say('Trzy')];
  await ask('Dalej');
  assert.equal(responsesCalls.at(-1).model, 'gpt-test');
  await call('PUT', '/api/settings', { model: null });
});

test('reasoning that can no longer be decrypted is left out and the request repeated', async () => {
  await call('POST', '/api/chats');
  script = [use('get_lists', {}), say('Raz')];
  await ask('Pokaż listy');
  script = [{ status: 400, body: { error: { code: 'invalid_encrypted_content', message: 'The encrypted content could not be verified.' } } }, say('Dwa')];
  assert.equal((await ask('Dalej')).at(-1).text, 'Dwa');
  assert.ok(!responsesCalls.at(-1).input.some((i: any) => i.type === 'reasoning'));
});

test('cards never cause a YouTube search; an opened title does, once', async () => {
  const cards = async () => {
    await call('POST', '/api/trailers', { ids: ['tm1'] });
    await new Promise((resolve) => setTimeout(resolve, 60));
    return (await call('POST', '/api/trailers', { ids: ['tm1'] })).body.tm1;
  };
  assert.deepEqual(await cards(), { state: 'unsure', trailers: [] });
  assert.deepEqual(trailerCalls, ['kinocheck /movies?imdb_id=tt1160419&language=en']);

  const found = { state: 'found', trailers: [{ key: 'yt1', name: 'Diuna - Oficjalny zwiastun' }] };
  assert.deepEqual((await call('GET', '/api/titles/tm1/trailers')).body, found);
  assert.deepEqual((await call('GET', '/api/titles/tm1/trailers')).body, found);
  assert.deepEqual(await cards(), found);
  assert.deepEqual(trailerCalls.slice(1), ['youtube Dune 2021 trailer']);

  // Another title, while YouTube refuses to answer: reported, then not asked again.
  youTubeStatus = 403;
  trailerCalls.length = 0;
  for (let i = 0; i < 2; i++) assert.equal((await call('GET', '/api/titles/tm3/trailers')).body.state, 'failed');
  assert.equal(trailerCalls.filter((c) => c.startsWith('youtube')).length, 1);

  kinoCheckAnswer = { id: 'k', trailer: { youtube_video_id: 'kc1', title: 'DUNE Trailer' }, videos: [{ youtube_video_id: 'kc2', title: 'Clip', categories: ['Clip'] }] };
  assert.deepEqual((await call('GET', '/api/titles/tm4/trailers')).body, { state: 'found', trailers: [{ key: 'kc1', name: 'DUNE Trailer' }] });
  assert.equal((await call('POST', '/api/trailers', { ids: ['../x'] })).status, 400);
});

test('an expiring token is refreshed once and the replacement is stored', async () => {
  expiresIn = 1;
  await signIn();
  expiresIn = 3600;
  const before = tokenCalls.length;
  script = [say('ok')];
  await ask('Hej');
  assert.equal(tokenCalls.length, before + 1);
  assert.equal(tokenCalls.at(-1)!.get('refresh_token'), `refresh-${before}`);
  assert.equal(responsesCalls.at(-1).authorization, `Bearer access-${before + 1}`);
});

test('the app starts in English and changes everything with the language', async () => {
  const missing = async () => (await call('GET', '/api/nothing')).body.error;
  assert.equal((await call('GET', '/api/state')).body.settings.language, 'en');
  assert.equal(await missing(), 'There is no such address.');
  for (const [language, message] of [['es', 'Esa dirección no existe.'], ['pl', 'Nie ma takiego adresu.'], ['en', 'There is no such address.']] as const) {
    await call('PUT', '/api/settings', { language });
    assert.equal(await missing(), message);
    await call('GET', '/api/titles/tm1');
    assert.ok(catalogueLanguages.includes(language));
  }
  await call('PUT', '/api/settings', { language: 'xx' });
  assert.equal((await call('GET', '/api/state')).body.settings.language, 'en');
});

test('the built page is served, and nothing outside it', { skip: !existsSync(join(import.meta.dirname, '..', 'dist')) && 'not built' }, async () => {
  const icon = await fetch(`${base}/icon.svg`);
  assert.equal(icon.status, 200);
  assert.equal(icon.headers.get('content-type'), 'image/svg+xml');
  assert.equal((await fetch(`${base}/..%2fpackage.json`)).status, 404);
  assert.equal((await fetch(`${base}/..%5cpackage.json`)).status, 404);
});

test('other websites cannot use the app', async () => {
  assert.equal((await call('DELETE', '/api/ratings/tm1', undefined, { 'x-strimingan': '1', origin: 'https://evil.example' })).status, 403);
  assert.equal((await call('DELETE', '/api/ratings/tm1', undefined, {})).status, 403);
  const { request } = await import('node:http');
  const status = await new Promise((resolve) =>
    request(`${base}/api/state`, { headers: { host: 'evil.example' } }, (r) => resolve(r.statusCode)).end(),
  );
  assert.equal(status, 421);
  assert.equal((await call('GET', '/api/state')).body.ratings.length, 1);
});
