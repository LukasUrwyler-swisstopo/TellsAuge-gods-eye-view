import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDiffCollector, diffLegendStrip, diffRgba, gridExtent } from './diffRaster.js';
import { createZonalTool } from './rasterTools.js';
import { buildZonalReport, zonalMapExtent, zonalReportPdf } from './zonalReport.js';
import { pointInRing } from './zonal.js';
import { createDsmDiffLayer, dsmDiffTiff } from '../geoprocessing/dsmDiffLayer.js';
import { lv95ToWgs84 } from '../data/lv95.js';

const triangle = [[1, 1], [19, 3], [7, 18]];
const block = (originX, width, value) => ({ originX, originY: 20, width, height: 20, res: 1, values: Float32Array.from({ length: width * 20 }, (_, i) => value(originX + (i % width), Math.floor(i / width))) });

test('DSM-DIFF sammeln: Blöcke zusammengesetzt, genau die Zellen von pointInRing, Lücken bleiben', () => {
  const collector = createDiffCollector({ ring: triangle, res: 1, maxCells: 1e6 });
  const value = (x, row) => (x === 8 && row === 10 ? NaN : x * 100 + row);
  collector.add(block(0, 9, value));
  collector.add(block(9, 11, value));
  const grid = collector.result();
  assert.equal(collector.factor, 1);
  assert.deepEqual(gridExtent(grid), [1, 1, 19, 18]);
  for (let row = 0; row < grid.height; row += 1)
    for (let col = 0; col < grid.width; col += 1) {
      const x = grid.originX + col;
      const sourceRow = 20 - grid.originY + row;
      const got = grid.values[row * grid.width + col];
      const expected = pointInRing(x + 0.5, grid.originY - row - 0.5, triangle) ? value(x, sourceRow) : NaN;
      assert.ok(Object.is(got, expected) || got === expected, `${x}/${sourceRow}: ${got} statt ${expected}`);
    }
});

test('DSM-DIFF sammeln: zu viele Zellen werden ganzzahlig gemittelt, ohne NoData', () => {
  const ring = [[0, 0], [20, 0], [20, 20], [0, 20]];
  const collector = createDiffCollector({ ring, res: 1, maxCells: 1e6, maxSide: 11 });
  collector.add(block(0, 20, (x, row) => (row === 0 && x === 0 ? NaN : x % 2 ? 4 : 2)));
  const grid = collector.result();
  assert.equal(collector.factor, 2);
  assert.deepEqual([grid.width, grid.height, grid.res], [10, 10, 2]);
  assert.ok(Math.abs(grid.values[0] - 10 / 3) < 1e-5, 'Mittel aus drei Zellen');
  assert.equal(grid.values[1], 3);
});

test('DSM-DIFF: Farben wie der Layer, Legende mit Klassengrenzen', () => {
  const rgba = diffRgba({ width: 4, height: 1, values: Float32Array.from([-60, 0.5, NaN, 1.5]) });
  assert.deepEqual([...rgba], [103, 0, 13, 255, 0, 0, 0, 0, 0, 0, 0, 0, 229, 245, 224, 255]);
  const { cells, breaks } = diffLegendStrip();
  assert.equal(cells.length, breaks.length + 1);
  assert.deepEqual([breaks[0], breaks[7], breaks[8], breaks.at(-1)], ['−50', '−1', '+1', '+50']);
});

test('Bericht mit DSM-DIFF: Karte näher an der Fläche, PDF mit eigener Kartenseite', async () => {
  const polygon = [[2646000, 1140000], [2647000, 1140000], [2647000, 1140600], [2646000, 1140600]];
  const stats = { polygonArea: 6e5, area: 6e5, mean: -0.29, median: -0.04, min: -16, max: 5.7, std: 1.5, nmad: 1.2, percentiles: { p5: -9, p25: -3, p75: 0.1, p95: 1 }, gain: 3032, loss: -3e6, net: -3e6, distribution: { first: -16, step: 10.85, counts: [1, 9, 1] }, count: 2_400_000 };
  const info = { areaName: 'Fläche 1', inputLabel: 'A', referenceLabel: 'B', difference: true, crsText: 'LV95', res: 0.5, referenceGiven: false, polygon };
  const report = buildZonalReport(stats, { ...info, diff: { src: 'data:image/png;base64,AA==', bbox: [2646000, 1140000, 2647000, 1140600] } });
  const plain = buildZonalReport(stats, info);
  assert.equal(plain.map.diff, null);
  assert.ok(report.map.diff.width > report.map.width * 0.75, 'die Differenz füllt die Karte');
  assert.equal(report.map.diff.opacity, 0.45, '55 % Transparenz über der Karte');
  const xs = report.map.points.split(' ').map((p) => Number(p.split(',')[0]));
  assert.ok(Math.abs(Math.min(...xs) - report.map.diff.x) < 0.1, 'Bild und Umriss decken sich');
  let asked = null;
  const bytes = await zonalReportPdf(report, {
    renderMap: async (ring, options) => {
      asked = options;
      return { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), width: 30, height: 20, layer: 'x', bbox: zonalMapExtent(ring, options.widthPx / options.heightPx, { close: true }) };
    },
  });
  assert.equal(asked.diff.src, report.diff.src);
  assert.equal(asked.diff.opacity, 0.45);
  assert.match(new TextDecoder('latin1').decode(bytes), /\/Count 3/);
});

test('Zonenstatistik mit Bezugslayer: DSM-DIFF als Layer nur auf Wunsch, Bilanz wie die Kennzahlen', async () => {
  const grid = (value) => ({ originX: 2646000, originY: 1140100, width: 100, height: 100, res: 1, values: new Float32Array(10000).fill(value) });
  const ring = [[2646010, 1140010], [2646050, 1140010], [2646050, 1140050], [2646010, 1140050]].map(([e, n]) => lv95ToWgs84(e, n).slice(0, 2));
  const results = [
    { id: 'a', name: 'Neu', kind: 'grid', grid: grid(10) },
    { id: 'b', name: 'Alt', kind: 'grid', grid: grid(12) },
  ];
  const box = [7.9, 46.3, 8.2, 46.6];
  let view = null;
  const layer = createDsmDiffLayer();
  const tool = createZonalTool({
    publish: (_, next) => (view = next),
    annotations: { list: () => [{ id: 'f', manual: true, type: 'area', name: 'Fläche 1', ring }] },
    area: () => ({ wgs84: box, lv95: [2640000, 1130000, 2650000, 1150000] }),
    dataManager: { layers: new Map([['analysis-results', { module: { getResults: () => results } }]]) },
    index: { ensure: async () => {}, entries: () => [] },
    addDsmDiff: (result, options) => layer.addResult(result, options),
  });
  const until = async (check) => {
    for (let i = 0; i < 200 && !check(); i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.ok(check(), JSON.stringify(view.message));
  };
  tool.open();
  await until(() => view.fields.find((field) => field.id === 'source').options.length === 2);
  const ids = () => view.fields.map((field) => field.id);
  assert.equal(view.fields.find((field) => field.id === 'referenceMode').options[0].value, 'layer', 'Bezugslayer zuerst');
  assert.equal(view.fields.find((field) => field.id === 'referenceMode').value, 'layer', 'und vorgewählt');
  tool.field('referenceMode', 'height');
  assert.ok(!ids().includes('diffMap'), 'Bezugshöhe: kein DSM-DIFF');
  tool.field('referenceMode', 'layer');
  assert.ok(ids().includes('diffMap') && ids().includes('diffLayer'));
  tool.action('compute');
  await until(() => view.report);
  assert.equal(layer.getResults().length, 0, 'ohne die Option kein Layer');
  tool.field('diffLayer', true);
  tool.action('compute');
  await until(() => view.report);
  assert.equal(layer.getResults().length, 1);
  const entry = layer.getResult();
  assert.equal(layer.getRowControls().sublayers[0].slider.value, 55, 'Vorgabe im Contents Pane: 55 % Transparenz');
  layer.getRowControls().sublayers[0].onRename('Moosfluh 2012–2025');
  assert.equal(layer.getResults()[0].name, 'Moosfluh 2012–2025');
  const filled = entry.grid.values.filter((value) => value === value);
  assert.ok(filled.every((value) => value === -2));
  assert.equal(filled.reduce((sum, value) => sum + value, 0), entry.stats.volumeNet);
  assert.equal(view.message.kind, 'ok');
  assert.ok((await dsmDiffTiff(entry)).length > 100);
  // Farbstufen im Pane Symbology: nur dieses Ergebnis, Bericht unabhängig davon.
  layer.getRowControls().sublayers[0].onSymbology({ method: 'custom', custom: '-3 -1 1 3' });
  assert.deepEqual(entry.scheme.edges, [-3, -1, 1, 3]);
  assert.equal(layer.getRowControls().sublayers[0].legend.length, 5);
  assert.equal(view.report.map.legend.name, 'Fläche 1', 'Legende mit dem Namen des Polygons');
  // Nachweisgrenze über der Änderung: kein Volumen.
  tool.field('lod', '2.5');
  tool.action('compute');
  await until(() => view.report);
  assert.match(view.rows.find((row) => row.label === 'Net volume').value, /^-?0 m³$/);
  tool.field('lod', '');
  tool.field('diffMap', false);
  assert.ok(!ids().includes('diffLayer'), 'Layer nur zusammen mit dem DSM-DIFF');
  tool.close();
});
