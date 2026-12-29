// The assistant with an OpenAI key and with OpenRouter, against stand-ins for both.
import './isolate.ts';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

async function fake(handler: (request: IncomingMessage, body: any, response: ServerResponse) => void) {
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    handler(request, body ? JSON.parse(body) : null, response);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
}
const json = (response: ServerResponse, value: unknown, status = 200) =>
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));

const OPENAI_KEY = 'sk-proj-aaaaaaaaaaaaaaaaaaaa';
const ROUTER_KEY = 'sk-or-v1-bbbbbbbbbbbbbbbbbbbb';
/** One entry per call for an answer: SSE events, or an error status with a body. */
let script: (object[] | { status: number; body: object })[] = [];
const requests: any[] = [];
const exchanges: any[] = [];

function answer(request: IncomingMessage, body: any, response: ServerResponse) {
  requests.push({ ...body, url: request.url, authorization: request.headers.authorization });
  const next = script.shift() ?? { status: 500, body: {} };
  if (!Array.isArray(next)) return json(response, next.body, next.status);
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  response.end(next.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''));
}
const openai = await fake((request, body, response) => {
  if (request.headers.authorization !== `Bearer ${OPENAI_KEY}`) return json(response, { error: { message: 'Incorrect API key' } }, 401);
  if (request.url === '/models')
    return json(response, { object: 'list', data: ['gpt-4o', 'gpt-6-sol', 'gpt-9-astra', 'gpt-6.2-sol', 'gpt-6.2-sol-2026-11-02', 'gpt-realtime-2', 'gpt-5-image', 'text-embedding-3-small'].map((id) => ({ id, object: 'model' })) });
  answer(request, body, response);
});
const routerModel = (id: string, name: string, more = {}) => ({
  id, name, endpoints: ['/api/v1/responses'], architecture: { output_modalities: ['text'] },
  reasoning: { supported_efforts: ['max', 'high', 'low'], default_effort: 'high' }, ...more,
});
const openrouter = await fake((request, body, response) => {
  if (request.url === '/api/v1/auth/keys') return exchanges.push(body), json(response, { key: ROUTER_KEY });
  if (request.url?.startsWith('/api/v1/models'))
    return json(response, { data: [
      routerModel('zed/one:free', 'Zed: One (free)'), routerModel('anthropic/claude-x', 'Anthropic: Claude X'), routerModel('openai/gpt-6.2-sol', 'OpenAI: GPT-6.2 Sol'),
      routerModel('openai/gpt-6.2-sol:batch', 'OpenAI: Batch'), routerModel('a/painter', 'A: Painter', { architecture: { output_modalities: ['image', 'text'] } }), routerModel('a/old', 'A: Old', { endpoints: ['/api/v1/chat/completions'] }),
    ] });
  if (request.headers.authorization !== `Bearer ${ROUTER_KEY}`) return json(response, { error: { code: 401, message: 'No' } }, 401);
  if (request.url === '/api/v1/key') return json(response, { data: {} });
  answer(request, body, response);
});
const justwatch = await fake((_request, _body, response) => json(response, { data: { packages: [], genres: [] } }));
Object.assign(process.env, { STRIMINGAN_OPENAI_API: openai.url, STRIMINGAN_OPENROUTER: openrouter.url, STRIMINGAN_JUSTWATCH: justwatch.url });

const keyFile = join(process.env.STRIMINGAN_CONFIG!, 'api-key.json');
let base = '';
let app: ReturnType<(typeof import('../server/http.ts'))['createApp']>;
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
  for (const server of [openai, openrouter, justwatch]) server.close();
});

const call = async (method: string, path: string, body?: unknown) => {
  const response = await fetch(base + path, { method, headers: { 'x-strimingan': '1' }, ...(body !== undefined && { body: JSON.stringify(body) }) });
  return { status: response.status, body: (await response.json()) as any };
};
const state = async () => (await call('GET', '/api/state')).body;
async function ask(text: string): Promise<any> {
  assert.equal((await call('POST', '/api/chat', { text })).status, 200);
  for (let i = 0; i < 200; i++) {
    const { body } = await call('GET', '/api/chat');
    if (!body.busy) return body.entries.at(-1);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('the assistant never finished');
}
const say = (text: string) => [
  { type: 'response.output_item.done', item: { id: 'msg_1', type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] } },
  { type: 'response.completed', response: {} },
];
const reasoning = { id: 'rs_1', type: 'reasoning', summary: [], content: [{ type: 'reasoning_text', text: 'Hm' }], signature: 'sig', format: 'anthropic-claude-v1' };
const useLists = [
  { type: 'response.output_item.done', item: reasoning },
  { type: 'response.output_item.done', item: { id: 'fc_1', type: 'function_call', call_id: 'call_1', name: 'get_lists', arguments: '{}' } },
  { type: 'response.completed', response: {} },
];

test('a wrong key is refused and never stored', async () => {
  for (const key of ['', 'hello', 'sk-proj-wrongwrongwrongwrong', 'sk-or-v1-wrongwrongwrongwrong']) assert.equal((await call('PUT', '/api/key', { key })).status, 400);
  assert.equal((await state()).auth.connected, false);
  assert.equal(existsSync(keyFile), false);
});

test('an OpenAI key gets plain tools and a sensible default model', async () => {
  await call('PUT', '/api/settings', { model: 'left-over', effort: 'high' });
  assert.equal((await call('PUT', '/api/key', { key: ` ${OPENAI_KEY} ` })).status, 200);
  const { auth, settings } = await state();
  assert.deepEqual(auth, { connected: true, provider: 'openai', planDenied: false, email: null });
  assert.deepEqual([settings.model, settings.effort], [null, null]);
  if (process.platform !== 'win32') assert.equal(statSync(keyFile).mode & 0o777, 0o600);

  assert.deepEqual((await call('GET', '/api/models')).body.map((m: any) => m.name), ['GPT-6.2 Sol', 'GPT-9 Astra', 'GPT-6 Sol']);
  script = [useLists, say('Done')];
  assert.equal((await ask('Show my lists')).text, 'Done');
  const last = requests.at(-1);
  assert.equal(last.model, 'gpt-6.2-sol');
  assert.equal(last.authorization, `Bearer ${OPENAI_KEY}`);
  assert.ok(last.tools.slice(0, -1).every((tool: any) => tool.type === 'function' && tool.strict === false));
  assert.equal(last.tools.at(-1).type, 'web_search');
  assert.ok(!last.input.some((item: any) => 'namespace' in item));
});

test('OpenRouter sign-in proves itself with PKCE and works once', async () => {
  await call('DELETE', '/api/key');
  assert.equal((await state()).auth.connected, false);
  const start = async () => new URL((await fetch(`${base}/api/login/openrouter`, { redirect: 'manual' })).headers.get('location')!);
  const url = await start();
  assert.match(url.searchParams.get('callback_url')!, /^http:\/\/localhost:\d+\/auth\/openrouter$/);
  const finish = async (query: Record<string, string>) =>
    (await fetch(`${base}/auth/openrouter?${new URLSearchParams(query)}`, { redirect: 'manual' })).headers.get('location');
  const success = `${base}/?login=openrouter`;
  assert.notEqual(await finish({ code: 'c', state: 'made-up' }), success);
  assert.notEqual(await finish({ error: 'access_denied' }), success);
  assert.equal(exchanges.length, 0);

  const query = { code: 'c', state: url.searchParams.get('state')! };
  assert.equal(await finish(query), success);
  const { createHash } = await import('node:crypto');
  assert.equal(createHash('sha256').update(exchanges[0].code_verifier).digest('base64url'), url.searchParams.get('code_challenge'));
  assert.notEqual(await finish(query), success);
  assert.equal((await state()).auth.provider, 'openrouter');
});

test('OpenRouter offers suitable models by company, and an id with a slash can be chosen', async () => {
  const models = (await call('GET', '/api/models')).body;
  assert.deepEqual(models.map((m: any) => m.id), ['openai/gpt-6.2-sol', 'anthropic/claude-x', 'zed/one:free']);
  assert.deepEqual(models[1], { id: 'anthropic/claude-x', name: 'Claude X', group: 'Anthropic', efforts: ['low', 'high'], defaultEffort: 'high' });
  await call('PUT', '/api/settings', { model: 'anthropic/claude-x' });
  assert.equal((await state()).settings.model, 'anthropic/claude-x');
});

test('a chat begun with OpenAI goes on through OpenRouter, with reasoning returned unchanged', async () => {
  script = [useLists, say('Next')];
  assert.equal((await ask('And now?')).text, 'Next');
  const [first, second] = requests.slice(-2);
  assert.equal(first.model, 'anthropic/claude-x');
  assert.equal(first.tools.at(-1).type, 'openrouter:web_search');
  assert.ok(!first.input.some((item: any) => item.type === 'reasoning'));
  const earlier = first.input.find((item: any) => item.role === 'assistant');
  assert.equal(earlier.status, 'completed');
  assert.deepEqual(second.input.filter((item: any) => item.type === 'reasoning'), [reasoning]);
});

test('errors name the provider, and only a lack of money links to the usage page', async () => {
  const fail = async (status: number, error: object) => ((script = [{ status, body: { error } }]), ask('Hello'));
  const broke = await fail(402, { code: 402, message: 'Insufficient credits' });
  assert.match(broke.text, /OpenRouter/);
  assert.equal(broke.usage, 'openrouter');
  assert.equal((await fail(403, { code: 403, message: 'Key limit exceeded', metadata: { limit_source: 'openrouter_key_limit' } })).text, broke.text);
  script = [[{ type: 'response.failed', response: { error: { code: 'server_error', message: 'x' }, error_type: 'payment_required' } }]];
  assert.equal((await ask('Hello')).text, broke.text);
  const before = requests.length;
  assert.ok(!(await fail(401, { code: 401, message: 'User not found' })).usage);
  assert.equal(requests.length, before + 1); // A refused key is not tried again.
  assert.ok(!(await fail(429, { code: 429, message: 'Slow down' })).usage);
});

test('a key never reaches the page, the settings or a chat', async () => {
  const pages = await Promise.all(['/api/state', '/api/chat', '/api/chats', '/api/models'].map(async (path) => JSON.stringify((await call('GET', path)).body)));
  const settings = readFileSync(join(process.env.STRIMINGAN_CONFIG!, 'settings.json'), 'utf8');
  for (const text of [...pages, settings]) assert.ok(!text.includes('sk-'));
  await call('DELETE', '/api/key');
  assert.ok(!readFileSync(keyFile, 'utf8').includes('sk-'));
  assert.equal((await call('POST', '/api/chat', { text: 'Hello' })).status, 401);
});
