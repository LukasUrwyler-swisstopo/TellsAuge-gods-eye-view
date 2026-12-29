// TIN-Werkzeug: Auswahl, Schwellenwerte, Rechnung, Ergebnis-Layer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { autoSpacing, createTinTool } from './tinTool.js';
import { buildTin } from './tin.js';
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
    const worker = {
      onmessage: null,
      terminate() {},
      postMessage({ points, options }) {
        try {
          worker.onmessage({ data: { type: 'done', result: buildTin(points, options) } });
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
    for (let x = 1; x < 200; x += 2) for (let y = 1; y < 200; y += 2) list.push([E0 + x, N0 + y, 1500 + x * 0.5, 2]);
    list.push([E0 + 100, N0 + 100, 9000, 7]);
    const column = (k) => Float64Array.from(list, (p) => p[k]);
    onPoints(column(0), column(1), column(2), column(3), list.length);
    return { points: list.length, depth: 3 };
  };
  const tool = createTinTool(ctx, { createWorker, read });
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
  assert.deepEqual([mesh.kind, mesh.mesh], ['lines', true]);
  // Gelesen über den Perimeter hinaus, streng daran zugeschnitten, ohne Rauschen.
  assert.ok(ctx.read.bbox[0] < E0 + 50 && ctx.read.spacing === 1);
  const filled = raster.grid.values.filter(Number.isFinite);
  assert.ok(Math.abs(filled.length * 4 - 5000) < 150, String(filled.length * 4));
  assert.ok(Math.max(...filled) < 1600, String(Math.max(...filled)));
  const area = mesh.lines.reduce((sum, { coords }) => sum + Math.abs(coords.slice(1).reduce((s, [x, y], i) => s + (coords[i][0] - E0) * (y - N0) - (x - E0) * (coords[i][1] - N0), 0) / 2), 0);
  assert.ok(Math.abs(area - 5000) < 0.5, String(area));
  for (const { coords, slope } of mesh.lines) {
    assert.ok(coords.every(([e, , z]) => Math.abs(z - (1500 + (e - E0) * 0.5)) < 0.01));
    assert.ok(Math.abs(slope - 26.565) < 0.01);
  }
  // Die Höhen der Ecken überstehen die Projektdatei.
  assert.deepEqual(unpackLines(packLines(mesh.lines)), mesh.lines);

  tool.field('method', 'thiessen');
  assert.equal(field('maxSlope'), undefined);
  tool.field('faces', false);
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
