// Zeitachse: gelbe Markierungen für die Assets im Kartenausschnitt.
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import assert from 'node:assert/strict';
import { sheetsIn, statesOf, createYearLookup } from '../data/swisstopoYears.js';
import { flightAssetsIn } from '../layers/swissSpecialFlights/model.js';
import { groupAssets, initAssetsInView } from './assetsInView.js';
import { createWorldClock } from './worldClock.js';

const DAY = 86_400_000;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('Befliegungen: mit Umriss genau, sonst über die erweiterte bbox', () => {
  const flights = [
    { id: 'genau', time: 1, bbox: [7.7, 46.4, 7.71, 46.41], footprint: [[7.7, 46.4, 7.8, 46.4, 7.8, 46.5, 7.7, 46.5, 7.7, 46.4]] },
    { id: 'grob', time: 2, bbox: [7.9, 46.4, 7.91, 46.41], footprint: null, area: 'BLATTEN' },
    { id: 'fern', time: 3, bbox: [9.7, 46.4, 9.71, 46.41], footprint: null },
  ];
  assert.deepEqual(flightAssetsIn(flights, [7.75, 46.42, 7.78, 46.45]).map((asset) => asset.label), ['genau', 'BLATTEN']);
  assert.deepEqual(flightAssetsIn(flights, [7.95, 46.42, 7.98, 46.45]).map((asset) => asset.id), ['grob']);
});

test('swisstopo-Jahre: Aufnahmejahr mit passendem Stand, je Blatt eine Abfrage', async () => {
  const of = (flightyear, bgdi_flugjahr) => ({ properties: { flightyear, bgdi_flugjahr } });
  assert.deepEqual([...statesOf([of(1940, 1938), of(1940, 1942), of(1940, 1940), of(2023, 2024), of(null, 2000)])], [[1940, 1940], [2023, 2024]]);
  assert.equal(sheetsIn([7.77, 46.43, 7.771, 46.431]).size, 1);
  assert.equal(sheetsIn([7, 46.2, 9, 47.2]).size, 9);
  assert.equal(sheetsIn([20, 40, 21, 41]).size, 0, 'ausserhalb der Schweiz');
  let calls = 0;
  let changed = 0;
  const lookup = createYearLookup({ layer: 'x', onChange: () => (changed += 1), fetchImpl: async () => ((calls += 1), { ok: true, json: async () => ({ results: [of(2017, 2017)] }) }) });
  const box = [7.77, 46.43, 7.771, 46.431];
  assert.equal(lookup.statesIn(box).size, 0);
  await pause(5);
  assert.deepEqual([...lookup.statesIn(box)], [[2017, 2017]]);
  assert.deepEqual([calls, changed], [1, 1]);
});

test('Markierungen folgen Ausschnitt und Layern; der Klick holt das Asset nach vorne', async () => {
  const clock = createWorldClock();
  let on = true;
  const front = [];
  clock.register({
    id: 'dsm',
    name: 'DSM',
    coverage: () => (on ? { start: 0, end: 20 * DAY, marks: [DAY] } : null),
    assetsIn: ([west]) => [{ id: 'a', time: 5 * DAY + 1, label: 'A' }, { id: 'b', time: 9 * DAY, label: 'B' }].filter((asset) => west < 10 || asset.id === 'b'),
    showAsset: (id) => front.push(id),
  });
  clock.register({ id: 'dop', coverage: () => ({ start: 0, end: DAY, marks: [2 * DAY] }), assetsIn: () => [{ id: 'a', time: 5 * DAY, label: 'A' }] });
  clock.register({ id: 'start', coverage: () => ({ start: 0, end: DAY, marks: [3 * DAY] }) });
  assert.deepEqual(clock.coverage().marks, [3 * DAY], 'Layer mit Assets haben keine eigenen Striche mehr');
  clock.showAsset('dsm', 'b');
  assert.deepEqual(front, ['b']);

  let box = [7, 46, 8, 47];
  let move = null;
  const seen = [];
  const control = initAssetsInView({ viewer: { camera: { moveEnd: { addEventListener: (fn) => ((move = fn), () => {}) } } }, clock, settle: 1, boxOf: () => box, publish: (marks) => seen.push(marks) });
  await pause(15);
  assert.deepEqual(seen.at(-1).map((mark) => mark.assets.map((asset) => `${asset.layer}/${asset.id}`)), [['DSM/a', 'dop/a'], ['DSM/b']]);
  box = [11, 46, 12, 47];
  move();
  await pause(15);
  assert.deepEqual(seen.at(-1).map((mark) => mark.assets.length), [1, 1]);
  on = false;
  clock.coverageChanged();
  await pause(15);
  assert.equal(seen.at(-1).length, 1);
  const count = seen.length;
  clock.coverageChanged();
  await pause(15);
  assert.equal(seen.length, count, 'ohne Änderung nichts Neues');
  control.destroy();
  assert.equal(groupAssets([{ time: 1, id: '2023', year: true }, { time: 1, id: 'f' }]).length, 2, 'Jahresstand und Befliegung bleiben getrennt');
});

test('Die Markierungen erreichen den Store der App: applicationPinia wird aufgerufen, nicht übergeben', async () => {
  const text = await readFile(new URL('../app/tools.js', import.meta.url), 'utf8');
  assert.match(text, /useWorldTimeStore\(applicationPinia\(\)\)\.setAssets/);
  assert.doesNotMatch(text, /Store\(applicationPinia\)/);
});
