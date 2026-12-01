import test from 'node:test';
import assert from 'node:assert/strict';
import { createSpecialFlightIndex } from './flightIndex.js';

const V4 = 'gev:ch-spezialbefliegungen-index:v4';
const V5 = 'gev:ch-spezialbefliegungen-index:v5';

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    has: (key) => map.has(key),
    get: (key) => map.get(key),
  };
}

test('Verzeichnis v5: ein v4-Stand gilt sofort, wird aber neu eingelesen (Gebiet, Footprint, 16-Bit-DOP)', async () => {
  const old = { id: 'kry-2025-09-06t11260000', group: 'kry', time: Date.UTC(2025, 8, 6), bbox: [8, 46, 8.1, 46.1], dsmRaster: 'https://x/r.tif' };
  const storage = memoryStorage({ [V4]: JSON.stringify({ builtAt: Date.UTC(2026, 10, 27), entries: [old] }) });
  const feature = {
    id: 'kry-2025-09-06t11260000',
    bbox: [8, 46, 8.1, 46.1],
    geometry: { type: 'Polygon', coordinates: [[[8, 46], [8.1, 46], [8.1, 46.1], [8, 46.1], [8, 46]]] },
    properties: { datetime: '2025-09-06T11:26:00Z' },
    assets: {
      'kry-2025-09-06t11260000-dsm-raster.tif': {
        href: 'https://x/r.tif',
        description: 'Area: WEISSMIES, SourceReferenceSystem: (EPSG:2056) CH1903+ / LV95_LN02',
      },
    },
  };
  let requests = 0;
  const fetchImpl = async (url) => {
    requests += 1;
    return { ok: true, json: async () => ({ features: url.includes('datetime=2025-') ? [feature] : [], links: [] }) };
  };
  const index = createSpecialFlightIndex({ fetchImpl, storage, now: () => Date.UTC(2026, 10, 28) });
  assert.equal(index.entries().length, 1, 'the v4 entries are usable at once');
  assert.equal(index.entries()[0].area, undefined);
  const done = new Promise((resolve) => index.subscribe(() => !index.status().loading && resolve()));
  await index.ensure();
  await done;
  assert.ok(requests > 0, 'the old state is read again');
  assert.equal(index.entries()[0].area, 'WEISSMIES');
  assert.equal(index.entries()[0].footprint.length, 1);
  assert.equal(storage.has(V4), false, 'v4 is removed');
  assert.equal(JSON.parse(storage.get(V5)).entries[0].area, 'WEISSMIES');
});
