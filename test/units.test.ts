import './isolate.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { trimHistory } from '../server/assistant.ts';
import { parseCsv, toCsv } from '../server/csv.ts';
import { toJustWatchFilter } from '../server/justwatch.ts';
import { receptionSections } from '../server/reviews.ts';
import { formatRatings, parseRatings } from '../server/store.ts';
import { rankTrailers } from '../server/trailers.ts';
import { LANGUAGES, MESSAGES } from '../shared/i18n.ts';
import { DEFAULT_FILTERS, linkedTitle, type Rating } from '../shared/types.ts';

test('CSV survives quotes, commas, newlines and a LibreOffice re-save', () => {
  const rows = [['a', 'b'], ['x "y", z', 'line 1\nline 2'], ['', 'ż;ó']];
  assert.deepEqual(parseCsv(toCsv(rows)), rows);
  assert.deepEqual(parseCsv('\uFEFFa;b\r\n"1;2";3\r\n'), [['a', 'b'], ['1;2', '3']]);
  assert.throws(() => parseCsv('a,b\n"x'));
});

const rating: Rating = {
  id: 'ts55762', rating: 9, note: 'Świetne, "mroczne"\nzombie', date: '2026-12-22 10:00:00', title: 'Kingdom',
  originalTitle: '킹덤', year: 2019, kind: 'SHOW', imdbId: 'tt6611916', imdb: 8.3, genres: ['hrr', 'drm'], poster: null,
};

test('ratings round-trip through the CSV file', () => {
  assert.deepEqual([...parseRatings(formatRatings(new Map([[rating.id, rating]]))).values()], [rating]);
  assert.equal(parseRatings(null).size, 0);
});

test('a damaged ratings file is reported instead of being read as empty', () => {
  assert.throws(() => parseRatings('title,year\nDune,2021\n'), /rating/);
  assert.throws(() => parseRatings('rating,id\n15,tm1\n'), /row 2/);
  assert.equal(parseRatings('rating,id\n"7,5",tm1\n').get('tm1')?.rating, 7.5);
});

test('filters limit results to own services only when asked and possible', () => {
  const context = { country: 'PL', services: ['nfx'], includePaid: false };
  assert.deepEqual(toJustWatchFilter({ ...DEFAULT_FILTERS, yearMin: 2015, genres: ['hrr'] }, context), {
    genres: ['hrr'], releaseYear: { min: 2015 }, packages: ['nfx'], monetizationTypes: ['FLATRATE', 'FREE', 'ADS'],
  });
  assert.deepEqual(toJustWatchFilter({ ...DEFAULT_FILTERS, scope: 'all' }, context), {});
  assert.deepEqual(toJustWatchFilter(DEFAULT_FILTERS, { ...context, services: [] }), {});
});

test('the trailer of the film itself beats sequels and commentary', () => {
  const dune = { title: 'Diuna', originalTitle: 'Dune', year: 2021, kind: 'MOVIE' as const };
  const ranked = rankTrailers(dune, [
    { key: 'part3', name: 'Diuna: Część trzecia - Oficjalny zwiastun #1 PL', length: '2:28' },
    { key: 'react', name: 'Dune trailer reaction', length: '5:00' },
    { key: 'right', name: 'DIUNA - Oficjalny zwiastun', length: '3:05' },
    { key: 'long', name: 'Diuna zwiastun i cały film', length: '2:10:00' },
    { key: 'other', name: 'Avatar - zwiastun', length: '2:00' },
  ], 'pl');
  assert.equal(ranked[0]?.key, 'right');
  assert.ok(!ranked.some((v) => v.key === 'long' || v.key === 'other'));
});

test('a trailer of another film with a similar name is not offered', () => {
  const names = (title: string, year: number, kind: 'MOVIE' | 'SHOW', ...found: string[]) =>
    rankTrailers({ title, originalTitle: title, year, kind }, found.map((name, i) => ({ key: String(i), name, length: '2:00' })), 'pl').map((v) => v.name);
  assert.deepEqual(names('Powrót', 2022, 'SHOW', 'Powrót w kosmos (2022) | Oficjalny zwiastun | Napisy PL', 'Powrót | Zwiastun | Netflix'), ['Powrót | Zwiastun | Netflix']);
  assert.deepEqual(names('Carrie', 2026, 'SHOW', 'Carrie Official Trailer #1 (2013)'), []);
  assert.deepEqual(names('Breaking Bad', 2008, 'SHOW', 'El Camino: A Breaking Bad Movie | Official Trailer', 'Breaking Bad - Season 1 Trailer')[0], 'Breaking Bad - Season 1 Trailer');
  assert.deepEqual(names('風の谷のナウシカ', 1984, 'MOVIE', '風の谷のナウシカ - 公式予告編').length, 1);
});

test('only critical reception is taken from an article', () => {
  const long = 'Krytycy przyjęli film dobrze. '.repeat(5);
  const article = `Wstęp\n\n== Fabuła ==\n${long}\n== Odbiór ==\n=== Box office ===\n${long}\n=== Reakcja krytyków ===\n${long}\n== Nagrody ==\n${long}`;
  assert.deepEqual(receptionSections(article).map((s) => s.heading), ['Reakcja krytyków']);
});

test('Spanish articles have their reception recognised too', () => {
  const long = 'La crítica recibió bien la película. '.repeat(5);
  const article = `Intro\n\n== Argumento ==\n${long}\n== Recepción ==\n=== Taquilla ===\n${long}\n=== Crítica ===\n${long}\n== Premios ==\n${long}`;
  assert.deepEqual(receptionSections(article).map((s) => s.heading), ['Crítica']);
});

test('reception is found under the headings of every Wikipedia edition used', () => {
  const picked = (...headings: string[]) =>
    receptionSections(headings.map((h) => `== ${h} ==\n${'text '.repeat(30)}`).join('\n')).map((s) => s.heading);
  assert.deepEqual(picked('Handlung', 'Kritiken', 'Auszeichnungen'), ['Kritiken']);
  assert.deepEqual(picked('Synopsis', 'Accueil critique', 'Box-office', 'Distinctions'), ['Accueil critique']);
  assert.deepEqual(picked('Trama', 'Incassi', 'Critica', 'Riconoscimenti'), ['Critica']);
  assert.deepEqual(picked('Elenco', 'Bilheteria', 'Recepção', 'Prêmios'), ['Recepção']);
  assert.deepEqual(picked('Сюжет', 'Кассовые сборы', 'Оценки критиков', 'Награды и номинации'), ['Оценки критиков']);
  assert.deepEqual(picked('Сюжет', 'Касові збори', 'Сприйняття критиками', 'Нагороди та номінації'), ['Сприйняття критиками']);
  assert.deepEqual(picked('ストーリー', '興行収入', '批評', '受賞・ノミネート'), ['批評']);
  assert.deepEqual(picked('줄거리', '흥행', '평가', '수상'), ['평가']);
});

test('trailers named in other alphabets are recognised', () => {
  const dune = { title: 'デューン 砂の惑星', originalTitle: 'Dune', year: 2021, kind: 'MOVIE' as const };
  const names = ['デューン 砂の惑星 PART2 予告編', '映画『デューン 砂の惑星』日本版本予告'];
  assert.equal(rankTrailers(dune, names.map((name) => ({ key: name, name, length: '2:00' })), 'ja')[0]?.name, names[1]);
  const parasite = { title: 'Паразиты', originalTitle: '기생충', year: 2019, kind: 'MOVIE' as const };
  assert.equal(rankTrailers(parasite, [{ key: 'a', name: 'Паразиты — Русский трейлер (2019)', length: '2:00' }], 'ru').length, 1);
});

test('the assistant\'s links lead to titles', () => {
  assert.equal(linkedTitle('strimingan:tm305113'), 'tm305113');
  assert.equal(linkedTitle('https://example.com/tm1'), null);
});

test('every language is listed and has the plural forms it needs', () => {
  assert.deepEqual(Object.keys(LANGUAGES), Object.keys(MESSAGES));
  for (const [language, { titles, seasons, items }] of Object.entries(MESSAGES))
    for (const n of [1, 2, 5, 12, 22, 101]) {
      const form = new Intl.PluralRules(language).select(n);
      for (const forms of [titles, seasons, items]) assert.ok(form in forms, `${language} has no "${form}" form`);
    }
});

test('old tool output leaves the context but its messages stay', () => {
  const turn = (n: number) => [
    { type: 'message', role: 'user', n },
    { type: 'function_call', n },
    { type: 'function_call_output', n },
    { type: 'message', role: 'assistant', n },
  ];
  const trimmed = trimHistory([1, 2, 3, 4, 5].flatMap(turn));
  assert.equal(trimmed.filter((i) => i.type === 'message').length, 10);
  assert.deepEqual(trimmed.filter((i) => i.type === 'function_call').map((i) => i.n), [3, 4, 5]);
});
