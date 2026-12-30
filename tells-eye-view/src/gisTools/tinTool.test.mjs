// TIN-Werkzeug: Auswahl, Schwellenwerte, Rechnung, Ergebnis-Layer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { autoSpacing, createTinTool } from './tinTool.js';
import { createRasterTinTool } from './rasterTinTool.js';
import { createTinSession } from './tinSession.js';
import { tinToLines } from './tin.js';
import { packLines, unpackLines } from '../project/projectState.js';
import { lv95ToWgs84 } from '../data/lv95.js';

const [E0, N0] = [2_628_000, 1_141_000];
const toLonLat = ([x, y]) => lv95ToWgs84(x, y).slice(0, 2);

function setup() {
  const views = {};
  const results = [];
  const lv95 = [E0, N0, E0 + 200, N0 + 200];
  const item = { id: 'i1', kind: 'copc', name: 'Wolke.copc.laz' };
  const ring = [[E0 + 50, N0 + 50], [E0 + 150, N0 + 50], [E0 + 100, N0 + 150]].map(toLonLat);
  const ctx = {
    annotations: { list: () => [{ id: 'a1', manual: true, type: 'area', name: 'Dreieck', ring }] },
    index: { ensure: async () => {}, entries: () => [] },
    imports: { list: () => [item], sourceOf: () => ({ url: 'x', bbox: [...toLonLat([E0, N0]), ...toLonLat([E0 + 200, N0 + 200])] }) },
    area: () => ({ lv95, wgs84: [...toLonLat([E0, N0]), ...toLonLat([E0 + 200, N0 + 200])] }),
    publish: (id, view) => (views[id] = view),
    addAnalysisResult: (entry) => results.push(entry),
  };
  const createWorker = () => {
    const session = createTinSession();
    const worker = {
      onmessage: null,
      terminate() {},
      postMessage({ task, payload }) {
        try {
          worker.onmessage({ data: { type: 'done', result: session.run(task, payload) } });
        } catch (error) {
          worker.onmessage({ data: { type: 'error', code: error.code, message: error.message } });
        }
      },
    };
    return worker;
  };
  // Punkte alle 2 m auf einer Ebene, Klasse 2; einer als Rauschen (7).
  const read = async (_href, bbox, { onPoints, spacing }) => {
    ctx.read = { bbox, spacing };
    const list = [];
    for (let x = 1; x < 200; x += 2) for (let y = 1; y < 200; y += 2) if (!ctx.water || Math.hypot(x - 100, y - 100) > 31) list.push([E0 + x, N0 + y, 1500 + x * 0.5, 2]);
    list.push([E0 + 100, N0 + 100, 9000, 7]);
    const column = (k) => Float64Array.from(list, (p) => p[k]);
    onPoints(column(0), column(1), column(2), column(3), list.length);
    return { points: list.length, depth: 3 };
  };
  const tool = createTinTool(ctx, { createWorker, read, readHeader: async (url) => ((ctx.header = url), { min: [E0, N0, 1500], max: [E0 + 200, N0 + 200, 1600] }) });
  return { ctx, tool, results, view: () => views['pc-tin'] };
}

test('TIN-Werkzeug: Delaunay und Thiessen im Perimeter, Raster und Flächen', async () => {
  const { ctx, tool, results, view } = setup();
  const field = (id) => view().fields.find((entry) => entry.id === id);
  tool.open();
  await tool.refresh();
  assert.equal(field('cloud').value, 'import:i1');
  tool.field('area', 'a1');
  tool.field('spacing', '2');
  await tool.action('compute');
  assert.equal(view().message.kind, 'ok', view().message.text);
  const [raster, mesh] = results;
  assert.deepEqual([raster.kind, raster.grid.epsg, raster.grid.res], ['grid', 2056, 2]);
  assert.deepEqual([mesh.kind, mesh.name, mesh.epsg], ['tin', raster.group.name, 2056]);
  // Das Raster gehört zum TIN und liegt ausgeschaltet darunter.
  assert.deepEqual([raster.fromTin, raster.visible, raster.group.id === mesh.group.id], [true, false, true]);
  const lines = tinToLines(mesh.tin);
  // Gelesen über den Perimeter hinaus, streng daran zugeschnitten, ohne Rauschen.
  assert.ok(ctx.read.bbox[0] < E0 + 50 && ctx.read.spacing === 1);
  const filled = raster.grid.values.filter(Number.isFinite);
  assert.ok(Math.abs(filled.length * 4 - 5000) < 150, String(filled.length * 4));
  assert.ok(Math.max(...filled) < 1600, String(Math.max(...filled)));
  const area = lines.reduce((sum, { coords }) => sum + Math.abs(coords.slice(1).reduce((s, [x, y], i) => s + (coords[i][0] - E0) * (y - N0) - (x - E0) * (coords[i][1] - N0), 0) / 2), 0);
  assert.ok(Math.abs(area - 5000) < 0.5, String(area));
  for (const { coords, slope } of lines) {
    assert.ok(coords.every(([e, , z]) => Math.abs(z - (1500 + (e - E0) * 0.5)) < 0.01));
    assert.ok(Math.abs(slope - 26.565) < 0.01, `${slope} ${JSON.stringify(coords)}`);
  }
  // Die Höhen der Ecken überstehen die Projektdatei.
  assert.deepEqual(unpackLines(packLines(lines)), lines);

  // VIP: auf der schiefen Ebene bleiben nur Rand und Ecken.
  tool.field('select', 'vip');
  tool.field('vip:threshold', '0.2');
  await tool.action('compute');
  assert.equal(view().message.kind, 'ok', view().message.text);
  const [, less] = results.splice(2);
  assert.ok(tinToLines(less.tin).length < lines.length / 2, `${tinToLines(less.tin).length} ${lines.length}`);
  assert.match(less.method, /Very Important Points/);
  // Die quadratische Fläche braucht ein grösseres Fenster.
  tool.field('vip:degree', '2');
  assert.equal(field('vip:window').value, '5');

  tool.field('method', 'thiessen');
  assert.equal(field('maxSlope'), undefined);
  tool.field('layer', false);
  await tool.action('compute');
  assert.equal(results.length, 3);
  assert.match(results[2].method, /Voronoi/);
  tool.close();
});

test('TIN-Werkzeug: falsche Schwellenwerte und zu wenige Punkte werden gemeldet', async () => {
  const { tool, results, view } = setup();
  tool.open();
  await tool.refresh();
  tool.field('maxEdge', '-3');
  await tool.action('compute');
  assert.equal(view().message.kind, 'error');
  tool.field('maxEdge', '');
  tool.field('classes', 'building');
  await tool.action('compute');
  assert.match(view().message.text, /Too few points/);
  tool.field('classes', 'ground');
  tool.field('maxEdge', '0.5');
  await tool.action('compute');
  assert.match(view().message.text, /longer edges/);
  assert.equal(results.length, 0);
  assert.equal(view().busy, false);
  // Automatischer Punktabstand: feiner ohne Flächen-Layer.
  assert.deepEqual([autoSpacing([0, 0, 3000, 2000]), autoSpacing([0, 0, 3000, 2000], false)], [10, 5]);
});

test('TIN-Werkzeug: ein 2D-See mit Höhe füllt die Lücke der Punktwolke', async () => {
  const { ctx, tool, results, view } = setup();
  ctx.water = true;
  const circle = Array.from({ length: 48 }, (_, i) => toLonLat([E0 + 100 + 30 * Math.cos((i * Math.PI) / 24), N0 + 100 + 30 * Math.sin((i * Math.PI) / 24)]));
  const features = [{ id: 'm1', name: 'See', geometry: { type: 'Polygon', coordinates: [[...circle, circle[0]]] }, properties: {} }];
  let drawn = [];
  ctx.hub = { layers: () => [{ id: 'drawings', visible: true, kind: 'drawings' }], nameOf: () => 'Zeichnungen', shownOf: () => drawn, featuresOf: () => drawn, selectedIds: () => [], subscribe: () => () => {} };
  let sketch = null;
  Object.assign(ctx.annotations, { draw: (owner, options) => (sketch = { owner, ...options }), release: () => {}, drawing: () => false });
  const field = (id) => view().fields.find((entry) => entry.id === id);
  tool.open();
  await tool.refresh();
  tool.field('spacing', '2');
  await tool.action('compute');
  const cell = ({ grid }, x, y) => grid.values[Math.floor((grid.originY - N0 - y) / 2) * grid.width + Math.floor((E0 + x - grid.originX) / 2)];
  assert.ok(Number.isNaN(cell(results[0], 100, 100)), 'ohne See eine Lücke');
  // Zeichnen: der eigene Stift, danach ist das Polygon die Eingabe.
  tool.field('add:polygon', '@clip');
  assert.equal(sketch.owner, 'pc-tin+');
  sketch.onDone('m1');
  drawn = features;
  sketch.onEnd();
  assert.deepEqual([field('add:1:source').value, field('add:1:height').value], ['mark:m1', 'constant']);
  tool.field('add:1:value', '1533,25');
  await tool.action('compute');
  assert.equal(view().message.kind, 'ok', view().message.text);
  const [raster, { tin }] = results.slice(2);
  assert.equal(cell(raster, 100, 100), 1533.25);
  assert.equal(cell(raster, 80, 100), 1533.25);
  // Auch der Uferstreifen ist zu, und das TIN hat keine Lücke mehr.
  assert.ok(raster.grid.values.slice(raster.grid.width * 20, raster.grid.width * 80).every((v, i) => Number.isFinite(v) || i % raster.grid.width < 1 || i % raster.grid.width > raster.grid.width - 2));
  assert.ok(tinToLines(tin).length > 1000);
  tool.field('method', 'thiessen');
  assert.equal(field('add:polygon'), undefined);
  tool.close();
});

test('TIN aus Punktwolke und aus Raster haben dieselben Einstellungen', async () => {
  const { tool, view } = setup();
  const views = {};
  const raster = createRasterTinTool({ annotations: { list: () => [] }, index: { ensure: async () => {}, entries: () => [] }, area: () => null, publish: (id, next) => (views[id] = next), dataManager: { layers: new Map() } });
  tool.open();
  raster.open();
  // Nur diese Felder hängen am Datentyp.
  const own = /^(cloud|classes|spacing|rule|ownSpacing|points:.*|source|resolution|env:.*)$/;
  const shared = (fields) => fields.filter(({ id }) => !own.test(id)).map(({ id, type, label, advanced, options }) => [id, type, id === 'area' || id === 'rasterRes' ? '' : label, Boolean(advanced), id === 'area' ? '' : options?.map(({ value }) => value).join()]);
  for (const method of ['delaunay', 'thiessen'])
    for (const select of ['all', 'vip', 'tolerance']) {
      for (const each of [tool, raster]) {
        each.field('method', method);
        each.field('select', select);
      }
      assert.deepEqual(shared(view().fields), shared(views['raster-tin'].fields), `${method} ${select}`);
    }
  tool.close();
  raster.close();
});

test('TIN-Werkzeuge: jede Option ist erklärt, Konkurrierendes gilt nie gleichzeitig', () => {
  const { tool, view } = setup();
  const field = (id) => view().fields.find((entry) => entry.id === id);
  tool.open();
  for (const id of ['method', 'select']) for (const option of field(id).options) assert.match(option.title, /What it is: .*\n.*Advantage: /s, option.value);
  // VIP oder Z-Toleranz: nur die Felder der gewählten Auswahl.
  const shown = () => ['vip:threshold', 'tolerance', 'maxPoints'].filter((id) => field(id));
  assert.deepEqual(shown(), []);
  tool.field('select', 'vip');
  assert.deepEqual(shown(), ['vip:threshold', 'maxPoints']);
  tool.field('select', 'tolerance');
  assert.deepEqual(shown(), ['tolerance', 'maxPoints']);
  // Eigene Angabe und Auswahlliste: die Liste zeigt die eigene, eine neue Wahl verwirft sie.
  tool.field('ownSpacing', '0.75');
  tool.field('points:classList', '2, 9');
  assert.deepEqual([field('spacing').value, field('classes').value], ['own', 'own']);
  tool.field('spacing', '2');
  tool.field('classes', 'all');
  assert.deepEqual([field('spacing').value, field('ownSpacing').value, field('classes').value, field('points:classList').value], ['2', '', 'all', '']);
  tool.close();
});

test('TIN-Werkzeug: Z-Toleranz, Höchstzahl, Z-Faktor, Thiessen mit VIP, ganze Punktwolke', async () => {
  const { ctx, tool, results, view } = setup();
  const field = (id) => view().fields.find((entry) => entry.id === id);
  const row = (label) => view().rows.find((entry) => entry.label === label)?.value;
  tool.open();
  await tool.refresh();
  tool.field('spacing', '2');
  tool.field('select', 'tolerance');
  tool.field('zFactor', '2');
  tool.field('raster', false);
  await tool.action('compute');
  assert.equal(view().message.kind, 'ok', view().message.text);
  assert.equal(results.length, 1);
  // Auf der Ebene genügen wenige Punkte; die Höhen sind verdoppelt.
  assert.ok(tinToLines(results[0].tin).length < 2000);
  assert.ok(tinToLines(results[0].tin).every(({ coords }) => coords.every(([e, , z]) => Math.abs(z - 2 * (1500 + (e - E0) * 0.5)) < 0.02)));
  assert.match(row('Z tolerance'), /automatic/);
  assert.match(row('Largest deviation'), /^0\.00/);

  // Thiessen mit weit auseinander liegenden Punkten: keine Löcher.
  tool.field('zFactor', '1');
  tool.field('raster', true);
  tool.field('select', 'vip');
  tool.field('vip:threshold', '0.2');
  tool.field('method', 'thiessen');
  await tool.action('compute');
  assert.equal(view().message.kind, 'ok', view().message.text);
  const [cells, lines] = results.slice(1);
  assert.deepEqual([cells.kind, lines.kind, lines.mesh], ['grid', 'lines', true]);
  assert.ok(cells.grid.values.every(Number.isFinite), 'lückenlos');
  assert.ok(row('Deviation from the input (RMSE)'));

  // Ganze Punktwolke: Ausdehnung aus dem Kopf der Datei.
  tool.field('area', 'full');
  await tool.action('compute');
  assert.deepEqual(ctx.header, 'x');
  assert.equal(field('area').value, 'full');
  assert.ok(ctx.read.bbox[0] < E0 + 1 && ctx.read.bbox[0] > E0 - 60);

  tool.field('layer', false);
  tool.field('raster', false);
  await tool.action('compute');
  assert.match(view().message.text, /at least one result/);
  tool.close();
});
