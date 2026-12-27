import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultEnvironment, environmentArea, environmentFields, numberOrNull, parseExtent, setEnvironment } from './environment.js';
import { forEachBlock, loadSourceGrid, maskGrid, rowMask } from './rasterSources.js';
import { fillGaps, defaultPointFilter, pointTest } from './pointFilter.js';
import { simplifyLine } from './simplify.js';
import { terrainDerivative } from './terrain.js';
import { pointInRing } from './zonal.js';

const grid = (value) => ({ originX: 2600000.5, originY: 1200100.5, width: 100, height: 100, res: 1, values: Float32Array.from({ length: 10000 }, (_, i) => value(i % 100, Math.floor(i / 100))) });
const ctx = { area: () => ({ wgs84: [7.4, 46.9, 7.5, 47], lv95: [2600000, 1200000, 2600100, 1200100] }), annotations: { list: () => [] } };
const source = { id: 'a', kind: 'grid', grid: grid((x) => x) };

test('Umgebungen: Ausdehnung, gültiger Bereich, Fangraster', async () => {
  const env = defaultEnvironment();
  assert.ok(environmentFields(env, { use: ['extent', 'epsg'] }).every((field) => field.advanced && !field.changed));
  setEnvironment(env, 'env:extent', "2'600'010, 1'200'010, 2'600'030, 1'200'020");
  setEnvironment(env, 'env:validMin', '15');
  assert.equal(setEnvironment(env, 'name', 'x'), false);
  const area = await environmentArea(ctx, 'view', env, { sources: [source] });
  assert.deepEqual(area.bbox, [2600010, 1200010, 2600030, 1200020]);
  const cut = await loadSourceGrid(ctx, source, area, {});
  assert.ok(cut.values.some((v) => v >= 15) && !cut.values.some((v) => v < 15));
  assert.ok(source.grid.values[0] === 0, 'der Eingang bleibt unverändert');
  // Fangraster "Vielfache der Zellgrösse": ganze Koordinaten statt .5.
  setEnvironment(env, 'env:snap', 'origin');
  let origin = null;
  await forEachBlock(ctx, source, await environmentArea(ctx, 'view', env, { sources: [source] }), 1, (block) => (origin ??= block.originX));
  assert.equal(origin % 1, 0);
  await assert.rejects(environmentArea(ctx, 'view', { ...env, epsg: '4326' }));
  assert.throws(() => parseExtent('1, 2, 3'));
  assert.equal(numberOrNull('1’234,5'), 1234.5);
});

test('Maske je Zeile wie pointInRing', () => {
  const ring = [[3, 2], [90, 20], [40, 60], [70, 95], [10, 80]];
  for (let y = 0.5; y < 100; y += 1) {
    const inside = rowMask(ring, y);
    for (let x = 0.5; x < 100; x += 1) assert.equal(inside(x), pointInRing(x, y, ring), `${x}/${y}`);
  }
  const masked = maskGrid({ originX: 0, originY: 100, width: 100, height: 100, res: 1, values: new Float32Array(10000).fill(1) }, { maskRing: ring });
  assert.ok(masked.values.some(Number.isNaN) && masked.values.some((v) => v === 1));
});

test('Punktfilter, Lücken füllen, Linien vereinfachen, Neigung nach Zevenbergen & Thorne', () => {
  const pass = pointTest(() => true, { ...defaultPointFilter(), classList: '2, 6', zMax: '500' });
  assert.deepEqual([pass(2, 400), pass(2, 600), pass(3, 400)], [true, false, false]);
  assert.throws(() => pointTest(() => true, { ...defaultPointFilter(), classList: 'Wald' }));
  const holes = { width: 5, height: 1, values: Float32Array.from([2, NaN, 4, NaN, NaN]) };
  assert.equal(fillGaps(holes, 1), 2);
  assert.deepEqual([...holes.values.slice(0, 4)], [2, 3, 4, 4]);
  assert.deepEqual(simplifyLine([[0, 0], [1, 0.01], [2, 0], [2, 2]], 0.1), [[0, 0], [2, 0], [2, 2]]);
  // Ebene mit 45°: beide Verfahren gleich; ohne Randzellen ist der Rand leer.
  const plane = { width: 5, height: 5, res: 1, values: Float32Array.from({ length: 25 }, (_, i) => i % 5) };
  assert.ok(Math.abs(terrainDerivative(plane, { mode: 'slope', algorithm: 'zevenbergen-thorne' })[12] - 45) < 1e-6);
  const inner = terrainDerivative(plane, { mode: 'slope', edges: false });
  assert.ok(Number.isNaN(inner[0]) && Math.abs(inner[12] - 45) < 1e-6);
});
