import { randomBytes } from 'node:crypto';
import { readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { UserError } from './errors.ts';
import { t } from './i18n.ts';
import { CONFIG_DIR, readText, writeAtomic } from './paths.ts';
import type { ChatEntry, ChatSummary } from '../shared/types.ts';

/** An item of the Responses API. */
export type Item = Record<string, any>;

export interface Chat {
  id: string;
  updated: string;
  /** What the page shows. */
  entries: ChatEntry[];
  /** What the model gets. */
  history: Item[];
  /** Model that wrote the reasoning items in the history. */
  model: string | null;
}

const DIR = join(CONFIG_DIR, 'chats');
/** Holds the id of the chat that was open last, so that it survives a restart. */
const OPEN = join(DIR, 'open');
const fileOf = (id: string) => join(DIR, `${id}.json`);
const isChatId = (id: string) => /^[\w-]{1,60}$/.test(id);

export function newChat(): Chat {
  const at = new Date();
  const stamp = at.toISOString().slice(0, 19).replace(/[:T]/g, '-');
  return { id: `${stamp}-${randomBytes(3).toString('hex')}`, updated: at.toISOString(), entries: [], history: [], model: null };
}

export function writeChat(chat: Chat): void {
  writeAtomic(fileOf(chat.id), JSON.stringify(chat), 0o600);
}

function parse(text: string, id: string): Chat {
  const chat = JSON.parse(text) as Chat;
  if (!Array.isArray(chat.entries) || !Array.isArray(chat.history)) throw new Error(`${id}: unexpected format`);
  return { ...chat, id, model: chat.model ?? null };
}

export function readChat(id: string): Chat {
  const text = isChatId(id) ? readText(fileOf(id)) : null;
  if (!text) throw new UserError(t().errors.chatGone, 404);
  try {
    return parse(text, id);
  } catch (error) {
    throw new UserError(t().errors.unreadableChat(fileOf(id), (error as Error).message), 500);
  }
}

export function removeChat(id: string): void {
  if (isChatId(id)) rmSync(fileOf(id), { force: true });
}

const summaries = new Map<string, { stamp: string; summary: Omit<ChatSummary, 'busy'> }>();

/** All saved chats, newest first. */
export function savedChats(): Omit<ChatSummary, 'busy'>[] {
  let files: string[] = [];
  try {
    files = readdirSync(DIR).filter((f) => f.endsWith('.json') && isChatId(f.slice(0, -5)));
  } catch {
    // Nothing has been saved yet.
  }
  return files
    .flatMap((file) => {
      const id = file.slice(0, -5);
      const stat = statSync(join(DIR, file), { throwIfNoEntry: false });
      const stamp = `${stat?.mtimeMs}:${stat?.size}`;
      const known = summaries.get(id);
      if (known?.stamp === stamp) return [known.summary];
      try {
        const chat = parse(readText(join(DIR, file))!, id);
        const first = chat.entries.find((e) => e.role === 'user')?.text ?? '…';
        const summary = { id, title: first.replace(/\s+/g, ' ').slice(0, 140), updated: chat.updated };
        summaries.set(id, { stamp, summary });
        return [summary];
      } catch (error) {
        console.error('Skipping an unreadable chat:', (error as Error).message);
        return [];
      }
    })
    .sort((a, b) => b.updated.localeCompare(a.updated));
}

export const rememberOpen = (id: string): void => writeAtomic(OPEN, id, 0o600);

export function lastOpen(): Chat {
  const id = readText(OPEN)?.trim() ?? savedChats()[0]?.id;
  try {
    if (id) return readChat(id);
  } catch {
    // Left empty or deleted since: start afresh.
  }
  return newChat();
}
