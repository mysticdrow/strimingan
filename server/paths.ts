import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

function documentsDir(): string {
  const config = process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
  try {
    const match = /^XDG_DOCUMENTS_DIR="(.+)"$/m.exec(readFileSync(join(config, 'user-dirs.dirs'), 'utf8'));
    if (match?.[1]) return match[1].replace('$HOME', homedir());
  } catch {
    // No user-dirs file: fall through to the usual default.
  }
  return join(homedir(), 'Documents');
}

/** Files meant for the user: ratings, lists, taste notes. */
export const DATA_DIR = process.env.STRIMINGAN_DATA || join(documentsDir(), 'Strimingan');
/** Settings and credentials. */
export const CONFIG_DIR =
  process.env.STRIMINGAN_CONFIG || join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'strimingan');
/** Things that can be fetched again. */
export const CACHE_DIR = process.env.STRIMINGAN_CACHE || join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'strimingan');

export function writeAtomic(file: string, content: string, mode = 0o644): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o755 });
  const temp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(temp, content, { mode });
  renameSync(temp, file);
}

export function readText(file: string): string | null {
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}
