import test from 'node:test';
import assert from 'node:assert/strict';
import { searchNearest, sortByDistance } from './stacNearest.js';

// 60 × 60 Kacheln westlich des Ausschnitts, von der API stur ab Westen geliefert.
const TILES = [];
for (let x = 0; x < 60; x += 1) for (let y = 0; y < 60; y += 1) TILES.push({ id: `${x}-${y}`, bbox: [5 + x / 100, 46 + y / 100, 5.01 + x / 100, 46.01 + y / 100], date: '2026-03-06' });
const api = (calls) => async (box) => {
  calls.push(box);
  const hits = TILES.filter(({ bbox: b }) => b[0] < box[2] && b[2] > box[0] && b[1] < box[3] && b[3] > box[1]);
  return { items: hits.slice(0, 200), more: hits.length > 200, next: hits.length > 200 ? 'next' : null };
};

test('STAC-Items: im Umkreis die wirklich nächsten zuerst, auch bei abgeschnittener Antwort', async () => {
  const calls = [];
  const view = [6, 46.2, 6.4, 46.4];
  const { items, next } = await searchNearest(api(calls), { view, within: [4, 45, 8, 47.5] });
  const truth = sortByDistance(TILES, view);
  assert.deepEqual(items.slice(0, 10).map(({ id }) => id), truth.slice(0, 10).map(({ id }) => id));
  assert.equal(next, 'next', '"Mehr laden" geht im Umkreis weiter');
  assert.equal(new Set(items.map(({ id }) => id)).size, items.length);
  assert.ok(calls.length <= 7);
});

test('STAC-Items: im Ausschnitt ebenso; vollständige Antwort ohne weitere Abfrage', async () => {
  const calls = [];
  const view = [5, 46, 5.6, 46.6];
  const { items } = await searchNearest(api(calls), { view });
  const truth = sortByDistance(TILES, view);
  assert.deepEqual(new Set(items.slice(0, 4).map(({ id }) => id)), new Set(truth.slice(0, 4).map(({ id }) => id)));
  calls.length = 0;
  await searchNearest(api(calls), { view: [5.2, 46.2, 5.25, 46.25] });
  assert.equal(calls.length, 1);
});

test('STAC-Items: gleiche Lage – das Neuste zuerst; ohne Lage zuletzt', () => {
  const bbox = [7, 46, 7.1, 46.1];
  const list = sortByDistance([{ id: 'x' }, { id: 'y' }, { id: 'alt', bbox, date: '2020-01-01' }, { id: 'neu', bbox, date: '2024-01-01' }], [7, 46, 8, 47]);
  assert.deepEqual(list.map(({ id }) => id), ['neu', 'alt', 'x', 'y']);
});
