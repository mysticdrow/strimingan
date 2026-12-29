import { isLanguage, MESSAGES, type Language, type Messages } from '../shared/i18n.ts';
import { getSettings } from './store.ts';

let reading = false;

/** The language chosen in the app; English when the settings themselves cannot be read. */
export function language(): Language {
  if (reading) return 'en';
  reading = true;
  try {
    const { language } = getSettings();
    return isLanguage(language) ? language : 'en';
  } catch {
    return 'en';
  } finally {
    reading = false;
  }
}

export const t = (): Messages => MESSAGES[language()];
