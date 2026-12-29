import { cached } from './cache.ts';
import { lastOpen, newChat, readChat, rememberOpen, removeChat, savedChats, writeChat, type Chat, type Item } from './chats.ts';
import { connection, route, type Route } from './connection.ts';
import { UserError } from './errors.ts';
import { t } from './i18n.ts';
import { emit } from './events.ts';
import { getSettings } from './store.ts';
import { instructions, PLAIN_TOOLS, runTool, TOOL_NAMESPACE } from './tools.ts';
import { PROVIDER_NAMES, type ChatEntry, type ChatState, type ChatSummary, type ModelInfo, type Provider } from '../shared/types.ts';

const MAX_STEPS = 24;
/** Tool calls and reasoning older than this many user messages are dropped from the context. */
const FULL_TURNS = 3;

// --- Chats ---------------------------------------------------------------------------------

/** An answer being written. It goes on when the user opens another chat. */
interface Run {
  chat: Chat;
  abort: AbortController;
  /** Text streamed so far in the current step, kept if the user stops the answer. */
  text: string;
  status: string;
}

const runs = new Map<string, Run>();
let open: Chat | null = null;
const current = (): Chat => (open ??= lastOpen());

export function chatState(): ChatState {
  const { id, entries } = current();
  const run = runs.get(id);
  return { id, entries, busy: Boolean(run), streaming: run?.text ?? '', status: run?.status ?? '' };
}

export const isBusy = (): boolean => runs.size > 0;

export function chats(): ChatSummary[] {
  return savedChats().map((chat) => ({ ...chat, busy: runs.has(chat.id) }));
}

/** Tells the page about a change in a chat. */
function publish(chat: Chat): void {
  if (chat.id === current().id) emit({ type: 'chat', state: chatState() });
  emit({ type: 'chats' });
}

function save(chat: Chat): void {
  chat.updated = new Date().toISOString();
  writeChat(chat);
}

function show(chat: Chat): ChatState {
  open = chat;
  rememberOpen(chat.id);
  publish(chat);
  return chatState();
}

export const startChat = (): ChatState => (current().entries.length ? show(newChat()) : chatState());
export const openChat = (id: string): ChatState => show(runs.get(id)?.chat ?? (current().id === id ? current() : readChat(id)));

export function deleteChat(id: string): void {
  const run = runs.get(id);
  runs.delete(id); // Before aborting, so that the end of the answer does not save the chat again.
  run?.abort.abort();
  removeChat(id);
  if (current().id === id) show(newChat());
  else emit({ type: 'chats' });
}

export const stopChat = (): void => runs.get(current().id)?.abort.abort();

// --- Talking to the Responses API ------------------------------------------------------------

class ApiError extends Error {
  status: number;
  code: string;
  param: string;
  constructor(status: number, code: string, param: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.param = param;
  }
}

const STREAM_ERRORS: Record<string, number> = {
  authentication: 401, payment_required: 402, rate_limit_exceeded: 429, provider_overloaded: 503, provider_unavailable: 503,
};

function toApiError(status: number, body: any): ApiError {
  const error = body?.error ?? {};
  const detail = error.message ?? body?.detail ?? '';
  // Inside a stream the status arrives as the code. OpenRouter names the exact kind separately.
  const inStream = Number(error.code) >= 400 ? Number(error.code) : (STREAM_ERRORS[body?.error_type] ?? status);
  if (error.metadata?.limit_source) return new ApiError(402, 'spend_limit', '', String(detail));
  return new ApiError(status === 200 ? inStream : status, String(error.code ?? ''), String(error.param ?? ''), typeof detail === 'string' ? detail : JSON.stringify(detail));
}

async function authorizedFetch({ provider, api, token }: Route, path: string, init: RequestInit, signal?: AbortSignal): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(api + path, {
      ...init,
      headers: { ...init.headers, authorization: `Bearer ${await token(attempt > 0)}` },
      ...(signal && { signal }),
    });
    // Only a session can be renewed, a refused key stays refused.
    if (response.status !== 401 || attempt > 0 || provider !== 'chatgpt') return response;
    await response.body?.cancel();
  }
}

const EFFORTS = ['low', 'medium', 'high', 'xhigh'];
const modelsCache = cached<ModelInfo[]>(3600_000);

/** The models on offer, first the one used until the user chooses. */
export const models = (via = route()): Promise<ModelInfo[]> =>
  modelsCache(`${via.provider} ${via.account}`, () => loadModels(via));

async function loadModels(via: Route): Promise<ModelInfo[]> {
  const path = via.provider === 'openrouter' ? '/models?supported_parameters=tools' : '/models';
  const response = await authorizedFetch(via, path, {}, AbortSignal.timeout(20_000));
  const body = (await response.json().catch(() => null)) as { models?: any[]; data?: any[] } | null;
  const list = via.provider === 'chatgpt' ? body?.models : body?.data;
  if (!response.ok || !list) throw friendly(toApiError(response.status, body), via.provider);
  if (via.provider === 'chatgpt') return planModels(list);
  return balancedFirst(via.provider === 'openai' ? openAiModels(list) : openRouterModels(list));
}

const planModels = (list: any[]): ModelInfo[] =>
  list
    .filter((m) => m.visibility === 'list')
    .map((m) => ({
      id: String(m.slug),
      name: String(m.display_name ?? m.slug),
      efforts: (m.supported_reasoning_levels ?? [])
        .map((level: any) => String(level.effort ?? level))
        .filter((effort: string) => EFFORTS.includes(effort)),
      defaultEffort: typeof m.default_reasoning_level === 'string' ? m.default_reasoning_level : null,
    }));

/** The API lists every model of the account by id only, with those for sound, images and embeddings among them. */
const OTHER_USE = /audio|realtime|image|transcribe|tts|search|codex|cyber|chat|\d{4}-\d\d-\d\d/;

export const openAiModels = (list: any[]): ModelInfo[] =>
  list
    .map((m) => String(m.id))
    .filter((id) => Number(/^gpt-(\d+)/.exec(id)?.[1]) >= 5 && !OTHER_USE.test(id))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
    .map((id) => ({
      id,
      name: id.replace(/^gpt/, 'GPT').replace(/-([a-z])/g, (_, letter: string) => ` ${letter.toUpperCase()}`),
      efforts: ['low', 'medium', 'high'],
      defaultEffort: null,
    }));

export const openRouterModels = (list: any[]): ModelInfo[] =>
  list
    .filter((m) =>
      (!m.endpoints || m.endpoints.includes('/api/v1/responses')) &&
      String(m.architecture?.output_modalities ?? 'text') === 'text' &&
      !/:(?!free$)/.test(m.id)) // Variants such as :batch answer hours later.
    .map((m) => {
      const [, group = '', name = ''] = /^(.+?): (.+)$/.exec(String(m.name)) ?? ['', String(m.id).split('/')[0], String(m.name ?? m.id)];
      return {
        id: String(m.id),
        name,
        group,
        efforts: EFFORTS.filter((effort) => m.reasoning?.supported_efforts?.includes(effort)),
        defaultEffort: typeof m.reasoning?.default_effort === 'string' ? m.reasoning.default_effort : null,
      };
    })
    // Stable, so each company's models stay in OpenRouter's order: the newest first.
    .sort((a, b) => a.group.localeCompare(b.group, 'en'));

/** With a key every answer costs money, so the default is OpenAI's middle line and not simply the first model. */
const BALANCED = /^(?:openai\/)?gpt-(\d+(?:\.\d+)?)-sol$/;

function balancedFirst(list: ModelInfo[]): ModelInfo[] {
  const version = (m: ModelInfo) => Number(BALANCED.exec(m.id)?.[1] ?? -1);
  const best = list.reduce<ModelInfo | null>((top, m) => (version(m) > (top ? version(top) : -1) ? m : top), null);
  return best ? [best, ...list.filter((m) => m !== best)] : list;
}

/** The chosen model, or the default one if none was chosen or it is no longer offered. */
async function pickModel(via: Route): Promise<string> {
  const { model } = getSettings();
  const available = await models(via).catch((error) => {
    if (model) return [];
    throw error;
  });
  const picked = !available.length || available.some((m) => m.id === model) ? model : available[0]!.id;
  if (!picked) throw new UserError(t().errors.noModels);
  return picked;
}

export async function* sseEvents(body: AsyncIterable<Uint8Array>): AsyncGenerator<any> {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    const blocks = buffer.split(/\r?\n\r?\n/);
    buffer = blocks.pop()!;
    for (const block of blocks) {
      const data = block.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n');
      if (data && data !== '[DONE]') yield JSON.parse(data);
    }
  }
}

const FEATURES = ['web_search', 'reasoning', 'include'] as const;
/** Optional request features that a model rejected, left out until the app restarts. */
const rejected = new Map<string, Set<string>>();

function toolsFor(provider: Provider, webSearch: boolean): object[] {
  const own = provider === 'chatgpt' ? [TOOL_NAMESPACE] : PLAIN_TOOLS;
  return webSearch ? [...own, { type: provider === 'openrouter' ? 'openrouter:web_search' : 'web_search' }] : own;
}

/** A chat may have started with another provider, and each one takes slightly different items back. */
export function outgoing(history: Item[], provider: Provider): Item[] {
  return history.flatMap((item, i): Item[] => {
    if (item.type === 'function_call') {
      const { namespace: _, ...call } = item;
      return [provider === 'chatgpt' ? { ...call, namespace: TOOL_NAMESPACE.name } : call];
    }
    if (provider !== 'openrouter') return [item];
    if (item.type === 'web_search_call') return [];
    if (item.type === 'message' && item.role === 'assistant')
      return [{ ...item, id: `msg_${i}`, status: 'completed', content: item.content.map((c: Item) => ({ ...c, annotations: [] })) }];
    return [item];
  });
}

async function respond(run: Run, via: Route, model: string, system: string): Promise<Item[]> {
  const without = rejected.get(`${via.provider} ${model}`);
  const { effort } = getSettings();
  const chat = run.chat.id;
  const response = await authorizedFetch(
    via,
    '/responses',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model,
        instructions: system,
        input: outgoing(trimHistory(run.chat.history), via.provider),
        tools: toolsFor(via.provider, !without?.has('web_search')),
        ...(!without?.has('reasoning') && effort && { reasoning: { effort } }),
        // OpenRouter sets aside credit for the longest possible answer, which small balances cannot cover.
        ...(via.provider === 'openrouter' && { max_output_tokens: 16_000 }),
        ...(!without?.has('include') && { include: ['reasoning.encrypted_content'] }),
        store: false,
        stream: true,
      }),
    },
    run.abort.signal,
  );
  if (!response.ok || !response.body) throw toApiError(response.status, await response.json().catch(() => null));

  const output: Item[] = [];
  run.text = '';
  for await (const event of sseEvents(response.body)) {
    switch (event.type) {
      case 'response.output_text.delta':
        run.text += event.delta;
        run.status = '';
        emit({ type: 'delta', chat, text: event.delta });
        break;
      case 'response.output_item.added':
        if (/web_search/.test(event.item?.type)) {
          run.status = t().doing.web;
          emit({ type: 'status', chat, text: run.status });
        }
        break;
      case 'response.output_item.done':
        output.push(event.item);
        break;
      case 'response.completed':
        return output;
      case 'response.incomplete':
        throw new ApiError(200, 'incomplete', '', 'incomplete');
      case 'response.failed':
        throw toApiError(200, event.response);
      case 'error':
        throw toApiError(200, event.error ? event : { error: event });
    }
  }
  throw new ApiError(200, 'interrupted', '', 'stream ended early');
}

const isReasoning = (item: Item) => item.type === 'reasoning';

/** Retries without the feature named in an "unsupported" error, once per feature. */
async function respondWithFallback(...args: Parameters<typeof respond>): Promise<Item[]> {
  const [{ chat }, { provider }, model] = args;
  const without = rejected.get(`${provider} ${model}`) ?? new Set();
  rejected.set(`${provider} ${model}`, without);
  for (;;) {
    try {
      return await respond(...args);
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 400) throw error;
      const about = `${error.param} ${error.message}`;
      // Reasoning is encrypted for one account, so an old chat may hold some that can no longer be read.
      if (/encrypted/.test(`${error.code} ${about}`) && chat.history.some(isReasoning)) {
        chat.history = chat.history.filter((item) => !isReasoning(item));
        continue;
      }
      const culprit = FEATURES.find(
        (feature) => !without.has(feature) && (about.includes(feature) || (feature === 'web_search' && /^tools/.test(error.param))),
      );
      if (!culprit) throw error;
      console.error(`Responses API rejected "${culprit}", continuing without it:`, error.message);
      without.add(culprit);
    }
  }
}

/** Server-side ids are meaningless with store: false, so only the content is sent back. */
export function forReplay(item: Item, provider: Provider = 'chatgpt'): Item[] {
  switch (item.type) {
    case 'message':
      return [{
        type: 'message',
        role: item.role,
        content: (item.content ?? []).flatMap((c: Item) => (c.type === 'output_text' ? [{ type: 'output_text', text: c.text }] : [])),
      }];
    case 'function_call':
      return [{ type: 'function_call', call_id: item.call_id, name: item.name, arguments: item.arguments, ...(item.namespace && { namespace: item.namespace }) }];
    case 'reasoning':
      // Its form depends on whose model it is; OpenRouter wants it back unchanged.
      if (provider === 'openrouter') return [item];
      return item.encrypted_content ? [{ type: 'reasoning', summary: item.summary ?? [], encrypted_content: item.encrypted_content }] : [];
    case 'web_search_call':
      return item.action ? [{ type: 'web_search_call', status: item.status ?? 'completed', action: item.action }] : [];
    default:
      return [];
  }
}

export function trimHistory(history: Item[]): Item[] {
  const starts = history.flatMap((item, i) => (item.role === 'user' ? [i] : []));
  const fullFrom = starts.at(-FULL_TURNS) ?? 0;
  const messagesFrom = starts.at(-30) ?? 0;
  return history.filter((item, i) => i >= fullFrom || (i >= messagesFrom && item.type === 'message'));
}

const PLAN_LIMIT = 'subscription_sharing_usage_limit_exceeded';
const NO_CREDIT = /insufficient_quota|credit_balance|(spend|usage)_limit/;

function friendly(error: unknown, provider: Provider): UserError {
  if (error instanceof UserError) return error;
  const who = PROVIDER_NAMES[provider];
  const { errors } = t();
  if (!(error instanceof ApiError)) {
    console.error('Assistant:', error);
    return new UserError(errors.interrupted(who), 502);
  }
  const { status, code } = error;
  console.error(who, 'error', status, code, error.param, status === 401 ? '' : error.message);
  if (provider === 'chatgpt') {
    if (code === PLAN_LIMIT || status === 429) return new UserError(errors.openaiLimit, 429);
    if (code === 'subscription_sharing_user_not_eligible') return new UserError(errors.openaiPlan, 403);
    if (status === 401) return new UserError(errors.openaiSignIn, 401);
  }
  if (status === 401) return new UserError(errors.badKey(who), 401);
  if (status === 402 || NO_CREDIT.test(code)) return new UserError(errors.outOfCredit(who), 402);
  if (status === 429) return new UserError(errors.rateLimited(who), 503);
  if (/unavailable/.test(code) || [502, 503, 529].includes(status)) return new UserError(errors.down(who), 503);
  if (code === 'incomplete' || code === 'interrupted') return new UserError(errors.answerCut, 502);
  return new UserError(errors.refused(who, error.message || code || status), 502);
}

// --- One user turn ---------------------------------------------------------------------------

export function sendMessage(text: string, onScreen: string): void {
  const chat = current();
  if (runs.has(chat.id)) throw new UserError(t().errors.stillAnswering, 409);
  if (!connection().connected) throw new UserError(t().errors.connectFirst, 401);
  const via = route();
  const run: Run = { chat, abort: new AbortController(), text: '', status: '' };
  runs.set(chat.id, run);
  chat.entries.push({ role: 'user', text });
  chat.history.push({ type: 'message', role: 'user', content: [{ type: 'input_text', text }] });
  save(chat);
  rememberOpen(chat.id);
  publish(chat);
  // The request returns right away; progress reaches the page through the event stream.
  void turn(run, via, onScreen)
    .catch((error) => {
      if (run.abort.signal.aborted) {
        if (run.text.trim()) {
          chat.entries.push({ role: 'assistant', text: run.text });
          chat.history.push({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: run.text }] });
        }
        return;
      }
      const shown = friendly(error, via.provider);
      chat.entries.push({ role: 'error', text: shown.message, ...([402, 429].includes(shown.status) && { usage: via.provider }) });
    })
    .finally(() => {
      if (runs.get(chat.id) !== run) return; // The chat was deleted meanwhile.
      runs.delete(chat.id);
      chat.history = trimHistory(chat.history);
      save(chat);
      publish(chat);
    });
}

async function turn(run: Run, via: Route, onScreen: string): Promise<void> {
  const { chat } = run;
  const { signal } = run.abort;
  const [system, model] = await Promise.all([instructions(onScreen), pickModel(via)]);
  signal.throwIfAborted();
  // One model cannot use another one's hidden reasoning.
  const source = via.provider === 'chatgpt' ? model : `${via.provider} ${model}`;
  if (chat.model !== source) chat.history = chat.history.filter((item) => !isReasoning(item));
  chat.model = source;

  for (let step = 0; step < MAX_STEPS; step++) {
    const output = await respondWithFallback(run, via, model, system);
    signal.throwIfAborted();
    run.text = '';
    run.status = '';
    const calls = output.filter((item) => item.type === 'function_call');
    for (const item of output) {
      if (item.type !== 'message') continue;
      const text = (item.content ?? []).map((c: Item) => c.text ?? c.refusal ?? '').join('');
      if (text.trim()) chat.entries.push({ role: 'assistant', text });
    }
    const results = await Promise.all(
      calls.map(async (call): Promise<{ output: Item; entry?: ChatEntry }> => {
        const reply = (value: unknown): Item => ({ type: 'function_call_output', call_id: call.call_id, output: JSON.stringify(value) });
        try {
          const result = await runTool(call.name, JSON.parse(call.arguments || '{}'), (to) => {
            // An answer going on in the background must not change what the user is looking at.
            if (chat.id === current().id) emit({ type: 'navigate', to });
          });
          return { output: reply(result.output), entry: { role: 'action', text: result.action, ...(result.list && { list: result.list }) } };
        } catch (error) {
          if (!(error instanceof UserError)) console.error('Tool', call.name, error);
          return { output: reply({ error: error instanceof UserError ? error.message : 'Tool failed.' }) };
        }
      }),
    );
    // Calls and their results are stored together, so an interrupted turn never leaves a call unanswered.
    chat.history.push(...output.flatMap((item) => forReplay(item, via.provider)), ...results.map((r) => r.output));
    chat.entries.push(...results.flatMap((r) => (r.entry ? [r.entry] : [])));
    signal.throwIfAborted();
    if (!calls.length) return;
    save(chat);
    publish(chat);
  }
  throw new UserError(t().errors.tooManySteps);
}
