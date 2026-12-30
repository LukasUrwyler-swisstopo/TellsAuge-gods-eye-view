// Edit TIN: Eingaben aus Layern, Auswahl und Zeichnungen, Höhenquellen, Rückgängig, Meldungen.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAnalysisLayer, newResultGroup, ANALYSIS_LAYER_ID } from './analysisLayer.js';
import { createEditTinTool } from './editTinTool.js';
import { shapesOf } from './tinInputs.js';
import { createTinSession } from './tinSession.js';
import { buildTin } from './tin.js';
import { createSampler, rasterizeTin, tinStats } from './tinEdit.js';
import { lv95ToWgs84 } from '../data/lv95.js';

const [E0, N0] = [2_600_000, 1_200_000];
const lonLat = ([x, y, z]) => [...lv95ToWgs84(E0 + x, N0 + y).slice(0, 2), ...(z === undefined ? [] : [z])];
const square = (x0, y0, x1, y1) => ({ type: 'Polygon', coordinates: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]].map(lonLat)] });

function sessionWorker() {
  const session = createTinSession();
  const worker = {
    terminate() {},
    postMessage({ task, payload }) {
      let data;
      try {
        data = { type: 'done', result: session.run(task, structuredClone(payload)) };
      } catch (error) {
        data = { type: 'error', message: error.message };
      }
      queueMicrotask(() => worker.onmessage({ data }));
    },
  };
  return worker;
}

function setup() {
  const layer = createAnalysisLayer({ host: () => ({ collection: null, kind: 'none' }) });
  layer.enable();
  const list = [];
  for (let y = 0; y <= 100; y += 5) for (let x = 0; x <= 100; x += 5) list.push([E0 + x, N0 + y, 500 + 0.5 * x]);
  const column = (k) => Float64Array.from(list, (p) => p[k]);
  const { tin } = buildTin({ x: column(0), y: column(1), z: column(2) }, { maxEdge: 50 });
  const grid = { originX: E0, originY: N0 + 100, width: 100, height: 100, res: 1, epsg: 2056 };
  const group = newResultGroup('Hang');
  const raster = layer.addResult({ kind: 'grid', name: 'R', group, fromTin: true, grid: { ...grid, values: rasterizeTin(tin, grid) } });
  const id = layer.addResult({ kind: 'tin', name: 'Hang', group, tin, epsg: 2056, method: 'Delaunay' });
  const layers = [
    { id: 'lakes', name: 'Seen', visible: true, kind: 'import', features: [
      { id: 'a', geometry: square(20, 20, 40, 40), properties: { spiegel: 512.5, name: 'Klein' } },
      { id: 'b', geometry: square(60, 60, 80, 80), properties: { spiegel: '530', name: 'Gross' } },
      { id: 'c', geometry: square(400, 400, 420, 420), properties: { spiegel: null, name: 'Fern' } },
    ] },
    { id: 'pts', name: 'Punkte', visible: true, kind: 'import', features: [{ id: 'p', geometry: { type: 'Point', coordinates: lonLat([52, 52, 700]) }, properties: {} }] },
    { id: 'off', name: 'Aus', visible: false, kind: 'feature', features: [{ id: 'q', geometry: square(0, 0, 9, 9), properties: {} }] },
    { id: 'drawings', visible: true, kind: 'drawings', features: [] },
  ];
  let selected = [];
  const hub = { layers: () => layers, nameOf: (entry) => entry.name ?? 'Zeichnungen', shownOf: (key) => layers.find((entry) => entry.id === key)?.features ?? [], featuresOf: (key) => layers.find((entry) => entry.id === key)?.features ?? [], selectedIds: (key) => (key === 'lakes' ? selected : []), subscribe: () => () => {} };
  const calls = {};
  let view = null;
  const ctx = {
    hub,
    dataManager: { layers: new Map([[ANALYSIS_LAYER_ID, { module: layer }]]) },
    annotations: { drawing: () => false, release: () => {}, draw: (owner, options) => (calls.draw = options), drawShape: (owner, mode, options) => (calls.shape = { mode, ...options }) },
    publish: (_id, next) => (view = next),
  };
  const tool = createEditTinTool(ctx, { createWorker: sessionWorker });
  const at = (x, y) => createSampler(layer.getResultById(id).tin).at(E0 + x, N0 + y);
  return { layer, tool, id, raster, layers, calls, at, select: (ids) => (selected = ids), view: () => view, field: (key) => view.fields.find((entry) => entry.id === key), cell: (x, y) => layer.getResultById(raster).grid.values[(99 - Math.floor(y)) * 100 + Math.floor(x)] };
}

test('Formen: Schlusspunkt weg, Höhe aus der Geometrie oder einem Feld', () => {
  const plain = shapesOf([{ geometry: { type: 'Polygon', coordinates: [[[0, 0, 5], [1, 0, 5], [1, 1, 5], [0, 0, 5]]] } }], (x, y) => [x, y]);
  assert.deepEqual(plain.polygon, [[[[0, 0, 5], [1, 0, 5], [1, 1, 5]]]]);
  assert.deepEqual(shapesOf([{ geometry: { type: 'MultiPoint', coordinates: [[1, 2, 3], [4, 5]] } }], (x, y) => [x, y], () => 9).point, [[1, 2, 9], [4, 5, 9]]);
});

/** Eine Eingabe wählen: "add:<Art>" legt sie an; liefert den Zugriff auf ihre Felder. */
function pick({ tool, view }, shape, source, kind) {
  tool.field(`add:${shape}`, source);
  const key = Math.max(...view().fields.map(({ id }) => Number(/^add:(\d+):source$/.exec(id)?.[1] ?? 0)));
  if (kind) tool.field(`add:${key}:kind`, kind);
  return { set: (name, value) => tool.field(`add:${key}:${name}`, value), get: (name) => view().fields.find(({ id }) => id === `add:${key}:${name}`) };
}

test('Wasserflächen aus einem Layer: Höhe aus dem Feld, nur ausgewählte, Raster folgt, Rückgängig', async () => {
  const app = setup();
  const { tool, view, field, at, cell, select, layer, id } = app;
  tool.open();
  assert.equal(field('tin').value, id);
  assert.deepEqual(field('add:polygon').options.map(({ value }) => value), ['', '@clip', 'layer:lakes']);
  assert.equal(view().actions.at(-1).disabled, true, 'noch nichts gewählt');
  const lakes = pick(app, 'polygon', 'layer:lakes');
  assert.equal(lakes.get('kind').value, 'replace');
  // Text und leere Felder zählen nicht als Zahlen, "530" schon.
  assert.deepEqual(lakes.get('height').options.map(({ value }) => value), ['constant', 'lowest', 'offset', 'field:spiegel']);
  lakes.set('height', 'field:spiegel');
  select(['a']);
  tool.present();
  assert.equal(lakes.get('onlySelected').value, true);
  await tool.action('compute');
  assert.equal(view().message.kind, 'ok', view().message.text);
  assert.equal(at(30, 30), 512.5);
  assert.equal(cell(30, 30), 512.5);
  assert.equal(at(70, 70), 535);
  assert.match(layer.getResultById(id).method, /^Delaunay · Constant height: Seen \(3\) \(1, .+Hard\)$/);
  // Angewendetes ist abgewählt, nichts wird versehentlich zweimal gerechnet.
  assert.equal(lakes.get('source'), undefined);
  assert.equal(view().actions.at(-1).disabled, true);
  const all = pick(app, 'polygon', 'layer:lakes');
  all.set('height', 'field:spiegel');
  all.set('onlySelected', false);
  await tool.action('compute');
  assert.equal(at(70, 70), 530);
  assert.equal(view().message.kind, 'warn', 'eine Fläche liegt ausserhalb');
  assert.match(view().message.text, /1 outside/);

  // Rückgängig bringt die Eingaben des Schritts zurück.
  await tool.action('undo');
  assert.equal(at(70, 70), 535);
  assert.equal(at(30, 30), 512.5);
  assert.equal(all.get('height').value, 'field:spiegel');
  await tool.action('undo');
  assert.equal(all.get('source'), undefined);
  assert.equal(lakes.get('source').value, 'layer:lakes');
  assert.equal(at(30, 30), 515);
  assert.equal(cell(30, 30), 515.25);
  assert.equal(layer.getResultById(id).method, 'Delaunay');
  assert.equal(view().actions.find((entry) => entry.id === 'undo').disabled, true);
  await tool.action('redo');
  assert.equal(at(30, 30), 512.5);
  assert.equal(lakes.get('source'), undefined);
});

test('Linien, Punkte und Polygone zusammen: ein Schritt, einmal rückgängig', async () => {
  const app = setup();
  const { tool, view, at, layers, layer, id } = app;
  layers.push({ id: 'edge', name: 'Kante', visible: true, kind: 'import', features: [{ id: 'e', geometry: { type: 'LineString', coordinates: [[10, 90], [50, 90]].map(lonLat) }, properties: {} }] });
  tool.open();
  const clip = pick(app, 'polygon', 'layer:lakes', 'clip');
  assert.equal(clip.get('height'), undefined);
  tool.field('add:polygon', '');
  clip.set('source', '');
  const lake = pick(app, 'polygon', 'layer:lakes');
  const edge = pick(app, 'line', 'layer:edge');
  pick(app, 'point', 'layer:pts');
  lake.set('value', '480');
  await tool.action('compute');
  assert.match(view().message.text, /^Kante \(1\): .*height in metres/);
  edge.set('value', '620');
  await tool.action('compute');
  assert.match(view().message.text, /Punkte \(1\): 1 applied – Kante \(1\): 1 applied – Seen \(3\): 2 applied/);
  assert.equal(at(30, 30), 480);
  assert.ok(Math.abs(at(30, 90) - 620) < 0.05);
  assert.ok(Math.abs(at(52, 52) - 700) < 1);
  assert.equal(view().rows.filter(({ label }) => /Punkte|Kante|Seen/.test(label)).length, 3);
  await tool.action('undo');
  assert.equal(layer.getResultById(id).method, 'Delaunay');
  assert.ok(Math.abs(at(30, 90) - 515) < 1e-6);
});

test('Punkte mit Z, gezeichnete Bruchkante, Clip, Tag; falsche Eingaben ändern nichts', async () => {
  const app = setup();
  const { tool, view, field, at, calls, layers, layer, id } = app;
  tool.open();
  const points = pick(app, 'point', 'layer:pts');
  assert.deepEqual(points.get('kind').options.map(({ value }) => value), ['mass-points', 'node-height', 'delete-nodes']);
  assert.equal(points.get('height').value, 'given');
  await tool.action('compute');
  assert.ok(Math.abs(at(52, 52) - 700) < 1);
  // Zeichnen: die fertige Linie ist sofort die Eingabe.
  tool.field('add:line', '@clip');
  assert.equal(calls.shape.mode, 'line');
  layers.at(-1).features = [{ id: 'l1', name: 'Linie 1', geometry: { type: 'LineString', coordinates: [[10, 12], [40, 12]].map(lonLat) }, properties: {} }];
  calls.shape.onDone(['l1']);
  calls.shape.onEnd();
  const line = (name) => view().fields.find((entry) => /^add:\d+:/.test(entry.id) && entry.id.endsWith(`:${name}`));
  assert.equal(line('source').value, 'mark:l1');
  assert.deepEqual(line('height').options.map(({ value }) => value), ['constant', 'surface', 'offset']);
  await tool.action('compute');
  assert.match(view().message.text, /height in metres/);
  tool.field(line('value').id, '490');
  tool.field(line('type').id, 'soft');
  await tool.action('compute');
  assert.equal(view().message.kind, 'ok', view().message.text);
  assert.ok(Math.abs(at(25, 12) - 490) < 0.05, String(at(25, 12)));
  assert.ok(tinStats(layer.getResultById(id).tin).soft >= 1);
  pick(app, 'polygon', 'layer:lakes', 'clip');
  await tool.action('compute');
  assert.ok(Math.abs(tinStats(layer.getResultById(id).tin).area - 800) < 0.2);
  const tag = pick(app, 'polygon', 'layer:lakes', 'tag');
  tag.set('tag', '1.5');
  await tool.action('compute');
  assert.equal(view().message.kind, 'error');
  tag.set('tag', '7');
  await tool.action('compute');
  const { tin } = layer.getResultById(id);
  assert.ok(tin.tag.every((value, i) => !tin.inside[i] || value === 7));
  // Alles weg: bleibt, wie es ist, und die Eingabe bleibt gewählt.
  const hole = pick(app, 'polygon', 'layer:lakes', 'erase');
  await tool.action('compute');
  assert.match(view().message.text, /not changed/);
  assert.equal(hole.get('kind').value, 'erase');
  tool.close();
  assert.equal(view().open, false);
  tool.open();
  assert.equal(field('add:line').value, '');
});

test('2D-Punkte, -Linien und -Polygone mit eingegebener Höhe; gemischte Layer mit Ersatzhöhe', async () => {
  const app = setup();
  const { tool, view, at, layers } = app;
  const line = (points) => ({ type: 'LineString', coordinates: points.map(lonLat) });
  layers.push(
    { id: 'flat', name: '2D', visible: true, kind: 'import', features: [
      { id: '1', geometry: { type: 'Point', coordinates: lonLat([12.5, 12.5]) }, properties: {} },
      { id: '2', geometry: line([[12, 60], [42, 60]]), properties: {} },
      { id: '3', geometry: square(60, 10, 80, 30), properties: {} },
    ] },
    // Eine Linie in 3D, eine in 2D mit Nullen statt Höhen.
    { id: 'mixed', name: 'Gemischt', visible: true, kind: 'import', features: [
      { id: '4', geometry: line([[12, 80, 600], [42, 80, 610]]), properties: {} },
      { id: '5', geometry: line([[52, 80, 0], [82, 80, 0]]), properties: {} },
    ] },
  );
  tool.open();
  for (const [shape, kind, spot] of [['point', '', [12.5, 12.5]], ['line', '', [27, 60]], ['polygon', 'outline', [70, 10]], ['polygon', 'replace', [70, 20]]]) {
    const input = pick(app, shape, 'layer:flat', kind);
    assert.equal(input.get('height').value, 'constant', shape);
    assert.match(input.get('height').hint, /2D/);
    input.set('value', '777.5');
    await tool.action('compute');
    assert.equal(view().message.kind, 'ok', `${shape} ${kind}: ${view().message.text}`);
    assert.ok(Math.abs(at(...spot) - 777.5) < (kind === 'replace' ? 0.05 : 1), `${shape} ${kind} ${at(...spot)}`);
  }
  let mixed = pick(app, 'line', 'layer:mixed');
  assert.deepEqual([mixed.get('height').value, mixed.get('height').hint], ['given', '']);
  assert.match(mixed.get('fallback').label, /the 1 features/);
  await tool.action('compute');
  assert.match(view().message.text, /1 without a height/);
  mixed = pick(app, 'line', 'layer:mixed');
  mixed.set('fallback', '650');
  await tool.action('compute');
  assert.equal(view().message.kind, 'ok', view().message.text);
  assert.ok(Math.abs(at(27, 80) - 605) < 0.05);
  assert.ok(Math.abs(at(67, 80) - 650) < 0.05);
});
