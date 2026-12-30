// Raster-TIN: Quelle, Perimeter, Blöcke, VIP und Z-Toleranz, Ergebnisse und Meldungen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRasterTinTool } from './rasterTinTool.js';
import { createTinSession } from './tinSession.js';
import { createSampler, tinBox } from './tinEdit.js';
import { ANALYSIS_LAYER_ID } from './analysisLayer.js';
import { lv95ToWgs84 } from '../data/lv95.js';

const [E0, N0] = [2_628_000, 1_141_000];
const toLonLat = ([x, y]) => lv95ToWgs84(x, y).slice(0, 2);
const z = (x, y) => 1500 + 0.5 * x + (y > 60 ? 6 : 0);

/** Sitzung statt Worker, Antworten wie dort kopiert. */
export function sessionWorker() {
  const session = createTinSession();
  const worker = {
    onmessage: null,
    terminate() {},
    postMessage({ task, payload }) {
      let data;
      try {
        data = { type: 'done', result: session.run(task, structuredClone(payload)) };
      } catch (error) {
        data = { type: 'error', code: error.code, message: error.message };
      }
      queueMicrotask(() => worker.onmessage({ data }));
    },
  };
  return worker;
}

function setup(layers = null) {
  const views = {};
  const results = [];
  const lv95 = [E0, N0, E0 + 120, N0 + 100];
  const grid = { originX: E0, originY: N0 + 100, width: 120, height: 100, res: 1, epsg: 2056, values: Float32Array.from({ length: 12_000 }, (_, i) => z((i % 120) + 0.5, 100 - Math.floor(i / 120) - 0.5)) };
  const module = { getResults: () => [{ id: 'r1', kind: 'grid', name: 'DTM', grid, ramp: 'terrain' }] };
  const ring = [[E0 + 20, N0 + 20], [E0 + 100, N0 + 20], [E0 + 60, N0 + 90]].map(toLonLat);
  const ctx = {
    dataManager: { layers: new Map([[ANALYSIS_LAYER_ID, { module }]]) },
    annotations: { list: () => [{ id: 'a1', manual: true, type: 'area', name: 'Dreieck', ring }] },
    index: { ensure: async () => {}, entries: () => [] },
    hub: layers && { layers: () => layers, nameOf: ({ name }) => name, shownOf: (id) => layers.find((entry) => entry.id === id)?.features ?? [], featuresOf: () => [], selectedIds: () => [], subscribe: () => () => {} },
    area: () => ({ lv95, wgs84: [...toLonLat([E0, N0]), ...toLonLat([E0 + 120, N0 + 100])] }),
    publish: (id, view) => (views[id] = view),
    addAnalysisResult: (entry) => results.push(entry),
  };
  const tool = createRasterTinTool(ctx, { createWorker: sessionWorker, blockCells: 50 });
  const view = () => views['raster-tin'];
  return { tool, results, view, grid, row: (label) => view().rows.find((entry) => entry.label === label)?.value };
}

test('Raster-TIN: VIP mit Schwellenwert über Blockgrenzen, ganzes Raster', async () => {
  const { tool, results, view, grid, row } = setup();
  tool.open();
  await tool.refresh();
  assert.equal(view().fields[0].value, 'analysis:r1');
  tool.field('area', 'full');
  tool.field('vip:threshold', '0.5');
  await tool.action('compute');
  assert.equal(view().message.kind, 'ok', view().message.text);
  const [raster, tin] = results;
  assert.deepEqual([raster.kind, raster.visible, raster.fromTin, tin.kind, tin.epsg], ['grid', false, true, 'tin', 2056]);
  const sampler = createSampler(tin.tin);
  for (const [x, y] of [[10.5, 10.5], [60.5, 59.5], [60.5, 60.5], [110.5, 95.5]]) assert.ok(Math.abs(sampler.at(E0 + x, N0 + y) - z(x, y)) < 0.01, `${x} ${y}`);
  // Von der ersten zur letzten Zellmitte.
  assert.deepEqual(tinBox(tin.tin), [E0 + 0.5, N0 + 0.5, E0 + 119.5, N0 + 99.5]);
  assert.match(tin.method, /Very Important Points.*0\.5 m/);
  assert.equal(row('Largest deviation'), '0.000 m');
  // Das Eingangsraster bleibt unversehrt.
  assert.equal(grid.values.length, 12_000);
  assert.equal(raster.grid.width, 120);
});

test('Raster-TIN: Z-Toleranz im Perimeter, Z-Faktor, Meldungen', async () => {
  const { tool, results, view, row } = setup();
  tool.open();
  await tool.refresh();
  tool.field('area', 'a1');
  tool.field('select', 'tolerance');
  tool.field('tolerance', '0.05');
  tool.field('zFactor', '2');
  tool.field('raster', false);
  await tool.action('compute');
  assert.equal(view().message.kind, 'ok', view().message.text);
  assert.equal(results.length, 1);
  assert.ok(Math.abs(createSampler(results[0].tin).at(E0 + 60, N0 + 40) - 2 * z(60, 40)) < 0.15);
  // Genau der Perimeter: 80 × 70 / 2 = 2800 m².
  assert.match(row('Area (plan view)'), /^2,?800 m²/);
  tool.field('maxPoints', '200');
  tool.field('tolerance', '0.001');
  await tool.action('compute');
  assert.equal(view().message.kind, 'warn');
  assert.match(view().message.text, /not reached/);
  tool.field('zFactor', '-1');
  await tool.action('compute');
  assert.equal(view().message.kind, 'error');
  tool.field('zFactor', '1');
  tool.field('env:validMin', '5000');
  await tool.action('compute');
  assert.match(view().message.text, /no data/);
  assert.equal(view().busy, false);
  tool.close();
  assert.equal(view().open, false);
});

test('Raster-TIN: See in 2D mit Höhe, Bruchkante in 3D und geneigtes 3D-Polygon; danach Clip', async () => {
  const place = ([x, y, ...height]) => [...toLonLat([E0 + x, N0 + y]), ...height];
  const ring = (...points) => ({ type: 'Polygon', coordinates: [[...points, points[0]].map(place)] });
  const layers = [
    { id: 'lake', name: 'Seen', visible: true, kind: 'import', features: [{ id: '1', geometry: ring([10, 10], [40, 10], [40, 40], [10, 40]), properties: {} }, { id: '9', geometry: ring([5000, 0], [5100, 0], [5100, 90]), properties: {} }] },
    { id: 'edge', name: 'Kante', visible: true, kind: 'import', features: [{ id: '2', geometry: { type: 'LineString', coordinates: [[50, 20, 1600], [90, 20, 1610]].map(place) }, properties: {} }] },
    { id: 'ramp', name: 'Rampe', visible: true, kind: 'import', features: [{ id: '3', geometry: ring([60, 70, 1590], [100, 70, 1600], [100, 90, 1600], [60, 90, 1590]), properties: {} }] },
  ];
  const { tool, results, view, row } = setup(layers);
  const field = (id) => view().fields.find((entry) => entry.id === id);
  tool.open();
  await tool.refresh();
  tool.field('area', 'full');
  // Je ein eigenes Feld, anfangs keines gewählt; "Weitere …" erst nach der ersten Wahl.
  const own = () => view().fields.filter(({ id }) => id.startsWith('add:'));
  assert.deepEqual(own().map(({ id, value }) => [id, value]), [['add:line', ''], ['add:point', ''], ['add:polygon', '']]);
  assert.match(own()[0].heading, /Improve the TIN/);
  tool.field('add:polygon', 'layer:lake');
  assert.deepEqual(own().filter(({ id }) => /source|add:[a-z]+$/.test(id)).map(({ label }) => label), ['Lines as breaklines', 'Points as further nodes', 'Polygons for corrections (lake, erase, clip)', 'More polygons']);
  tool.field('add:line', 'layer:edge');
  tool.field('add:polygon', 'layer:ramp');
  assert.deepEqual([field('add:1:kind').value, field('add:1:height').value, field('add:2:height').value, field('add:3:kind').value], ['replace', 'constant', 'given', 'outline']);
  await tool.action('compute');
  assert.match(view().message.text, /^Seen \(2\): .*height in metres/);
  assert.equal(results.length, 0);
  tool.field('add:1:value', '1495');
  await tool.action('compute');
  assert.equal(view().message.kind, 'ok', view().message.text);
  const [raster, { tin, method }] = results;
  const surface = createSampler(tin);
  const near = (x, y, expected, limit = 0.05) => assert.ok(Math.abs(surface.at(E0 + x, N0 + y) - expected) < limit, `${x} ${y}: ${surface.at(E0 + x, N0 + y)}`);
  near(25, 25, 1495);
  near(70, 20, 1605);
  near(80, 70, 1595);
  near(2, 95, z(2, 95), 0.6);
  // Das Höhenraster zeigt dieselbe Oberfläche; die Abweichung gilt dem TIN davor.
  assert.equal(raster.grid.values[(100 - 25) * 120 + 25], 1495);
  assert.match(row('Largest deviation'), /^[01]\./);
  assert.match(method, /TIN improved with Breaklines: Kante \(1\) .*Rampe.*Constant height: Seen \(2\) \(1, 1,?495\.00 m, Hard\)/);
  // Entfernen; ein verschwundener Layer fällt von selbst weg.
  tool.field('add:1:source', '');
  assert.equal(field('add:1:source'), undefined);
  layers.pop();
  tool.present();
  assert.equal(field('add:3:source'), undefined);
  assert.equal(field('add:2:source').value, 'layer:edge');
  // Clip: nur das Innere des Polygons bleibt, 30 × 30 m.
  tool.field('add:polygon', 'layer:lake');
  tool.field('add:4:kind', 'clip');
  assert.equal(field('add:4:height'), undefined);
  await tool.action('compute');
  assert.match(row('Area (plan view)'), /^900 m²/);
});
