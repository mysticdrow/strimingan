import { de } from './locales/de.ts';
import { en, type Messages } from './locales/en.ts';
import { es } from './locales/es.ts';
import { fr } from './locales/fr.ts';
import { it } from './locales/it.ts';
import { ja } from './locales/ja.ts';
import { ko } from './locales/ko.ts';
import { pl } from './locales/pl.ts';
import { pt } from './locales/pt.ts';
import { ru } from './locales/ru.ts';
import { uk } from './locales/uk.ts';

/**
 * To add a language: copy locales/en.ts, translate it, and list it here. The code is also sent to the catalogue
 * and picks the Wikipedia edition, so add the usual headings to RECEPTION in server/reviews.ts.
 */
export const MESSAGES = { de, en, es, fr, it, pl, pt, ru, uk, ja, ko } satisfies Record<string, Messages>;
export type Language = keyof typeof MESSAGES;
export const LANGUAGES: Record<Language, string> = {
  de: 'Deutsch', en: 'English', es: 'Español', fr: 'Français', it: 'Italiano', pl: 'Polski', pt: 'Português',
  ru: 'Русский', uk: 'Українська', ja: '日本語', ko: '한국어',
};
export const isLanguage = (value: unknown): value is Language => typeof value === 'string' && Object.hasOwn(MESSAGES, value);
export type { Forms, Messages } from './locales/en.ts';
