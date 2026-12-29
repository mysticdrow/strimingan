import { accessToken, authStatus } from './auth.ts';
import { cached } from './cache.ts';
import { lastOpen, newChat, readChat, rememberOpen, removeChat, savedChats, writeChat, type Chat, type Item } from './chats.ts';
import { UserError } from './errors.ts';
import { t } from './i18n.ts';
import { emit } from './events.ts';
import { getSettings } from './store.ts';
import { instructions, runTool, TOOL_NAMESPACE } from './tools.ts';
import type { ChatEntry, ChatState, ChatSummary, ModelInfo } from '../shared/types.ts';

const API = process.env.STRIMINGAN_OPENAI_API || 'https://api.openai.com/v1';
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

function toApiError(status: number, body: any): ApiError {
  const error = body?.error ?? {};
  const detail = error.message ?? body?.detail ?? '';
  return new ApiError(status, String(error.code ?? ''), String(error.param ?? ''), typeof detail === 'string' ? detail : JSON.stringify(detail));
}

async function authorizedFetch(path: string, init: RequestInit, signal?: AbortSignal): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(API + path, {
      ...init,
      headers: { ...init.headers, authorization: `Bearer ${await accessToken(attempt > 0)}` },
      ...(signal && { signal }),
    });
    if (response.status !== 401 || attempt > 0) return response;
    await response.body?.cancel();
  }
}

const EFFORTS = ['low', 'medium', 'high', 'xhigh'];
const modelsCache = cached<ModelInfo[]>(3600_000);

/** Models that the user's plan offers, the one OpenAI recommends first. */
export const models = (): Promise<ModelInfo[]> => modelsCache(authStatus().email ?? '', loadModels);

async function loadModels(): Promise<ModelInfo[]> {
  const response = await authorizedFetch('/models', {}, AbortSignal.timeout(20_000));
  const body = (await response.json().catch(() => null)) as { models?: any[] } | null;
  if (!response.ok || !body?.models) throw friendly(toApiError(response.status, body));
  return body.models
    .filter((m) => m.visibility === 'list')
    .map((m) => ({
      id: String(m.slug),
      name: String(m.display_name ?? m.slug),
      efforts: (m.supported_reasoning_levels ?? [])
        .map((level: any) => String(level.effort ?? level))
        .filter((effort: string) => EFFORTS.includes(effort)),
      defaultEffort: typeof m.default_reasoning_level === 'string' ? m.default_reasoning_level : null,
    }));
}

/** The chosen model, or the recommended one if none was chosen or the plan no longer has it. */
async function pickModel(): Promise<string> {
  const { model } = getSettings();
  const available = await models().catch((error) => {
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

/** Optional request features, switched off for the session if the plan route rejects them. */
const features = { web_search: true, reasoning: true, include: true };

async function respond(run: Run, model: string, system: string): Promise<Item[]> {
  const { effort } = getSettings();
  const chat = run.chat.id;
  const response = await authorizedFetch(
    '/responses',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model,
        instructions: system,
        input: trimHistory(run.chat.history),
        tools: [TOOL_NAMESPACE, ...(features.web_search ? [{ type: 'web_search' }] : [])],
        ...(features.reasoning && effort && { reasoning: { effort } }),
        ...(features.include && { include: ['reasoning.encrypted_content'] }),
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
        if (event.item?.type === 'web_search_call') {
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
  const { chat } = args[0];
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
      const culprit = (Object.keys(features) as (keyof typeof features)[]).find(
        (feature) => features[feature] && (about.includes(feature) || (feature === 'web_search' && /^tools/.test(error.param))),
      );
      if (!culprit) throw error;
      console.error(`Responses API rejected "${culprit}", continuing without it:`, error.message);
      features[culprit] = false;
    }
  }
}

/** Server-side ids are meaningless with store: false, so only the content is sent back. */
export function forReplay(item: Item): Item[] {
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

const USAGE_CODES = ['subscription_sharing_usage_limit_exceeded'];

function friendly(error: unknown): UserError {
  if (error instanceof UserError) return error;
  if (!(error instanceof ApiError)) {
    console.error('Assistant:', error);
    return new UserError(t().errors.openaiInterrupted, 502);
  }
  console.error('OpenAI error', error.status, error.code, error.param, error.message);
  if (USAGE_CODES.includes(error.code) || error.status === 429)
    return new UserError(t().errors.openaiLimit, 429);
  if (error.code === 'subscription_sharing_user_not_eligible')
    return new UserError(t().errors.openaiPlan, 403);
  if (/unavailable/.test(error.code) || error.status === 503)
    return new UserError(t().errors.openaiDown, 503);
  if (error.status === 401) return new UserError(t().errors.openaiSignIn, 401);
  if (error.code === 'incomplete' || error.code === 'interrupted')
    return new UserError(t().errors.answerCut, 502);
  return new UserError(t().errors.openaiRefused(error.message || error.code || error.status), 502);
}

// --- One user turn ---------------------------------------------------------------------------

export function sendMessage(text: string, onScreen: string): void {
  const chat = current();
  if (runs.has(chat.id)) throw new UserError(t().errors.stillAnswering, 409);
  if (!authStatus().connected) throw new UserError(t().errors.connectFirst, 401);
  const run: Run = { chat, abort: new AbortController(), text: '', status: '' };
  runs.set(chat.id, run);
  chat.entries.push({ role: 'user', text });
  chat.history.push({ type: 'message', role: 'user', content: [{ type: 'input_text', text }] });
  save(chat);
  rememberOpen(chat.id);
  publish(chat);
  // The request returns right away; progress reaches the page through the event stream.
  void turn(run, onScreen)
    .catch((error) => {
      if (run.abort.signal.aborted) {
        if (run.text.trim()) {
          chat.entries.push({ role: 'assistant', text: run.text });
          chat.history.push({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: run.text }] });
        }
        return;
      }
      const shown = friendly(error);
      chat.entries.push({ role: 'error', text: shown.message, ...(shown.status === 429 && { usage: true }) });
    })
    .finally(() => {
      if (runs.get(chat.id) !== run) return; // The chat was deleted meanwhile.
      runs.delete(chat.id);
      chat.history = trimHistory(chat.history);
      save(chat);
      publish(chat);
    });
}

async function turn(run: Run, onScreen: string): Promise<void> {
  const { chat } = run;
  const { signal } = run.abort;
  const [system, model] = await Promise.all([instructions(onScreen), pickModel()]);
  signal.throwIfAborted();
  // One model cannot use another one's hidden reasoning.
  if (chat.model !== model) chat.history = chat.history.filter((item) => !isReasoning(item));
  chat.model = model;

  for (let step = 0; step < MAX_STEPS; step++) {
    const output = await respondWithFallback(run, model, system);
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
    chat.history.push(...output.flatMap(forReplay), ...results.map((r) => r.output));
    chat.entries.push(...results.flatMap((r) => (r.entry ? [r.entry] : [])));
    signal.throwIfAborted();
    if (!calls.length) return;
    save(chat);
    publish(chat);
  }
  throw new UserError(t().errors.tooManySteps);
}
