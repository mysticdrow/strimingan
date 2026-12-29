/** Import this first: keeps the tests away from the settings and data of an installed app. */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'strimingan-units-'));
for (const name of ['CONFIG', 'DATA', 'CACHE']) process.env[`STRIMINGAN_${name}`] = join(dir, name.toLowerCase());
