import test from 'node:test';
import assert from 'node:assert/strict';
import { PLACE_GROUPS, findPlace } from './swissPlaces.js';

test('Orte: gültige Ausschnitte, eindeutige Kennungen, "Ganze Schweiz" zuoberst', () => {
  const all = PLACE_GROUPS.flatMap(({ places }) => places);
  assert.equal(all[0].id, 'switzerland');
  assert.equal(new Set(all.map(({ id }) => id)).size, all.length);
  for (const { id, box: [w, s, e, n] } of all) assert.ok(w < e && s < n && w >= -180 && e <= 180, id);
  // Schweizer Orte liegen in der Schweiz (bis auf den Rand).
  for (const { id, box: [w, s, e, n] } of PLACE_GROUPS.slice(1).flatMap(({ places }) => places)) assert.ok(w > 5.9 && s > 45.7 && e < 10.6 && n < 47.9, id);
  assert.equal(findPlace('aletsch').box[0], 7.93);
  assert.equal(findPlace('nirgends'), null);
});
