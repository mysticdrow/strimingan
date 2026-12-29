import { isLanguage, MESSAGES, type Forms, type Language, type Messages } from '../shared/i18n.ts';

/** Texts in the current language. A live binding: read it while rendering, never when a module loads. */
export let t: Messages = MESSAGES.en;
export let language: Language = 'en';

const formats = (locale: Language) => ({
  plural: new Intl.PluralRules(locale),
  whole: new Intl.NumberFormat(locale),
  compact: new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }),
  score: new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
  short: new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }),
  regions: new Intl.DisplayNames(locale, { type: 'region' }),
  languages: new Intl.DisplayNames(locale, { type: 'language' }),
  clock: new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }),
  day: new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long' }),
  dayAndYear: new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', year: 'numeric' }),
  date: new Intl.DateTimeFormat(locale),
});
let f = formats(language);

export function setLanguage(next: Language): void {
  document.documentElement.lang = next;
  localStorage.setItem('language', next);
  if (next === language) return;
  language = next;
  t = MESSAGES[next];
  f = formats(next);
}

export const wholeNumber = (n: number) => f.whole.format(n);
export const compactNumber = (n: number) => f.compact.format(n);
/** Always one decimal, like IMDb. */
export const score = (n: number) => f.score.format(n);
export const shortNumber = (n: number) => f.short.format(n);
export const plural = (n: number, forms: Forms) => `${wholeNumber(n)}${t.countSeparator}${forms[f.plural.select(n) as keyof Forms] ?? forms.other}`;
export const countryName = (code: string) => f.regions.of(code) ?? code;
export function languageName(code: string): string {
  const name = f.languages.of(code) ?? code;
  return name.charAt(0).toLocaleUpperCase(language) + name.slice(1);
}
export const shortDate = (date: Date) => f.date.format(date);

export function when(iso: string): string {
  const date = new Date(iso);
  const midnight = new Date().setHours(0, 0, 0, 0);
  if (date.getTime() >= midnight) return t.today(f.clock.format(date));
  if (date.getTime() >= new Date(midnight).setDate(new Date(midnight).getDate() - 1)) return t.yesterday(f.clock.format(date));
  return (date.getFullYear() === new Date().getFullYear() ? f.day : f.dayAndYear).format(date);
}

/** Countries whose catalogue can be chosen. */
export const MARKETS = ['PL', 'ES', 'AR', 'AT', 'AU', 'BE', 'BR', 'CA', 'CH', 'CL', 'CO', 'CZ', 'DE', 'DK', 'FI', 'FR', 'GB', 'HU', 'IE', 'IT', 'JP', 'KR', 'MX', 'NL', 'NO', 'PE', 'PT', 'RU', 'SE', 'SK', 'UA', 'US'];

// The choice itself is kept by the server; this copy covers the moment before it answers.
const remembered = localStorage.getItem('language');
if (isLanguage(remembered)) setLanguage(remembered);
