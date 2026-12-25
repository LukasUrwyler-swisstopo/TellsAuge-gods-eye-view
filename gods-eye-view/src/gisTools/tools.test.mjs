// Werkzeuge nach RustGIS: STAC-Suche, Rastern von Punkten, Äquidistanz,
// Ergebnis-Layer und Diagramm.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { assetKind, fetchCollections, itemSummary, layerAsset, searchItems } from './stacSearchTool.js';
import { CLASS_FILTERS, coveredArea, createPointGridder } from './pointCloudTools.js';
import { copcDepthLimit } from '../layers/swissSpecialFlights/pointCloudLayer.js';
import { autoInterval } from './rasterTools.js';
import { createAnalysisLayer, hillshade, rampColor } from './analysisLayer.js';
import { drawnAreas, cropGrid, toolResolution } from './rasterSources.js';
import { decimalYear, seriesChartSvg } from './seriesChart.js';

const COG = 'image/tiff; application=geotiff; profile=cloud-optimized';
const item = (id, assets) => ({ id, bbox: [7.99, 46.40, 8.01, 46.42], properties: { datetime: '2023-01-01T00:00:00Z' }, assets });

test('STAC-Suche: das feinste COG bzw. COPC eines Items, sonst keines', () => {
  assert.equal(assetKind({ type: COG, href: 'https://x/a.tif' }), 'cog');
  assert.equal(assetKind({ type: 'application/vnd.laszip+copc', href: 'https://x/a.copc.laz' }), 'copc');
  assert.equal(assetKind({ type: 'application/x.ascii-xyz+zip', href: 'https://x/a.xyz.zip' }), null);
  const alti = item('swissalti3d_2019_2643-1140', {
    a: { type: COG, href: 'https://data.geo.admin.ch/a_2.tif', 'eo:gsd': 2 },
    b: { type: COG, href: 'https://data.geo.admin.ch/a_0.5.tif', 'eo:gsd': 0.5 },
    c: { type: 'application/x.ascii-xyz+zip', href: 'https://data.geo.admin.ch/a.xyz.zip', 'eo:gsd': 0.5 },
  });
  assert.equal(layerAsset(alti).href, 'https://data.geo.admin.ch/a_0.5.tif');
  const summary = itemSummary(alti);
  assert.deepEqual(
    { id: summary.id, date: summary.date, kind: summary.asset.kind, gsd: summary.asset.gsd, assets: summary.assets },
    { id: 'swissalti3d_2019_2643-1140', date: '2023-01-01', kind: 'cog', gsd: 0.5, assets: 3 },
  );
  assert.equal(itemSummary(item('x', { z: { type: 'text/csv', href: 'https://x/a.csv' } })).asset, null);
  assert.equal(layerAsset(item('y', { a: { type: COG, href: 'javascript:alert(1)' } })), null, 'only http(s)');
});

test('STAC-Suche: Collections und Items seitenweise, mit Ausschnitt und Jahr', async () => {
  const asked = [];
  const fetchImpl = async (url) => {
    asked.push(url);
    if (url.includes('/collections')) {
      const second = url.includes('page=2');
      return {
        ok: true,
        json: async () => ({
          collections: second ? [{ id: 'b', title: 'Beta' }] : [{ id: 'a', title: 'Alpha' }],
          links: second ? [] : [{ rel: 'next', href: 'https://data.geo.admin.ch/api/stac/v0.9/collections?page=2' }],
        }),
      };
    }
    return { ok: true, json: async () => ({ features: [item('one', { a: { type: COG, href: 'https://x/1.tif' } })], links: [] }) };
  };
  const collections = await fetchCollections({ fetchImpl });
  assert.deepEqual(collections.map((entry) => entry.id), ['a', 'b']);
  const { items, more } = await searchItems({ collection: 'ch.swisstopo.swissalti3d', bbox: [7.9, 46.3, 8.2, 46.6], year: 2019, fetchImpl });
  assert.equal(items.length, 1);
  assert.equal(more, false);
  const search = new URL(asked.at(-1));
  assert.equal(search.searchParams.get('collections'), 'ch.swisstopo.swissalti3d');
  assert.equal(search.searchParams.get('bbox'), '7.90000,46.30000,8.20000,46.60000');
  assert.equal(search.searchParams.get('datetime'), '2019-01-01T00:00:00Z/2019-12-31T23:59:59Z');
  await assert.rejects(searchItems({ collection: 'x', bbox: [0, 0, 1, 1], fetchImpl: async () => ({ ok: false, status: 503 }) }), /HTTP 503/);
});

test('Punkte rastern: höchster, tiefster, mittlerer Punkt, Dichte, Klassenfilter', () => {
  const grid = { originX: 0, originY: 2, width: 2, height: 2, res: 1 };
  // Zwei Punkte in der Zelle oben links, einer unten rechts (Klasse 2), einer ausserhalb.
  const xs = new Float64Array([0.2, 0.7, 1.5, 5]);
  const ys = new Float64Array([1.5, 1.2, 0.5, 5]);
  const zs = new Float64Array([10, 12, 3, 99]);
  const cls = new Uint8Array([1, 1, 2, 1]);
  const run = (statistic, filter = CLASS_FILTERS.all) => {
    const gridder = createPointGridder(grid, statistic, filter.test);
    gridder.add(xs, ys, zs, cls, 4);
    return gridder.finish();
  };
  const max = run('max');
  assert.deepEqual([...max.grid.values].map((v) => (Number.isNaN(v) ? null : v)), [12, null, null, 3]);
  assert.equal(max.used, 3);
  assert.equal(max.empty, 2);
  assert.equal(run('min').grid.values[0], 10);
  assert.equal(run('mean').grid.values[0], 11);
  assert.deepEqual([...run('density').grid.values], [2, 0, 0, 1]);
  const ground = run('max', CLASS_FILTERS.ground);
  assert.ok(Number.isNaN(ground.grid.values[0]));
  assert.equal(ground.grid.values[3], 3);
});

test('Äquidistanz, Zellgrösse, Ausschnitt und gezeichnete Flächen', () => {
  assert.equal(autoInterval([400, 450]), 2);
  assert.equal(autoInterval([1500, 4000]), 100);
  assert.equal(toolResolution([0, 0, 1000, 1000], 0.5), 0.5);
  // Neue Grenze 64 Mio. Zellen (im Speicher); grössere Gebiete rechnen die Werkzeuge blockweise.
  assert.equal(toolResolution([0, 0, 10000, 10000], 0.5), 2);
  const grid = { originX: 0, originY: 10, width: 10, height: 10, res: 1, values: new Float32Array(100).map((_, i) => i) };
  // Nordkante 6 → ab Zeile 4 (Ursprung N 10), Spalte 2.
  const part = cropGrid(grid, [2, 2, 5, 6]);
  assert.deepEqual([part.originX, part.originY, part.width, part.height], [2, 6, 3, 4]);
  assert.equal(part.values[0], 42);
  const areas = drawnAreas([
    { id: 'a', manual: true, type: 'area', name: 'Gletscher', ring: [[8, 46.4], [8.01, 46.4], [8.01, 46.41]] },
    { id: 'p', manual: true, type: 'pin', anchor: { lon: 8, lat: 46 } },
    { id: 'v', manual: false, type: 'area', ring: [[8, 46.4], [8.01, 46.4], [8.01, 46.41]] },
  ]);
  assert.equal(areas.length, 1);
  assert.equal(areas[0].name, 'Gletscher');
  assert.ok(areas[0].ring[0][0] > 2.6e6 && areas[0].ring[0][1] > 1.1e6, 'ring in LV95');
});

test('Ergebnis-Layer: Raster und Linien als Unterzeilen, Wert für Data-Info, Export', async () => {
  const layer = createAnalysisLayer({ host: () => ({ collection: null, kind: 'none' }) });
  assert.equal(layer.showInTogglePanel, false);
  const values = new Float32Array([1, 2, 3, Number.NaN]);
  const gridId = layer.addResult({ kind: 'grid', name: 'DSM aus Punktwolke', grid: { originX: 2600000, originY: 1200002, width: 2, height: 2, res: 1, values }, unit: 'm' });
  layer.addResult({ kind: 'lines', name: 'Höhenlinien', lines: [{ level: 100, index: true, coords: [[2600000, 1200000], [2600010, 1200010]] }] });
  assert.equal(layer.showInTogglePanel, true);
  const { sublayers } = layer.getRowControls();
  assert.deepEqual(sublayers.map((sub) => sub.name), ['Höhenlinien', 'DSM aus Punktwolke']);
  layer.enable();
  const found = await layer.describeAt({ east: 2600001.5, north: 1200001.5 });
  assert.equal(found[0].rows[0].value, '2 m');
  // Dynamische Funktionsergebnisse (Neigung, Exposition) zeigen ihre Zellwerte auch.
  const fn = (value) => ({ crs: { epsg: 2056, name: 'LV95' }, nativeRes: 0.5, valueAt: async (x) => (x > 2600100 ? null : value) });
  const slopeId = layer.addResult({ kind: 'function', name: 'Neigung', fn: fn(31.25), unit: '°', measure: 'slope', ramp: 'rdylgn', range: [0, 60] });
  const aspectId = layer.addResult({ kind: 'function', name: 'Exposition', fn: fn(224), unit: '°', measure: 'aspect', ramp: 'spectral', range: [0, 360] });
  const cells = await layer.describeAt({ east: 2600001.5, north: 1200001.5 });
  assert.deepEqual(cells.map((section) => section.title), ['Exposition', 'Neigung', 'DSM aus Punktwolke']);
  assert.equal(cells[0].rows[0].value, '224° · SW');
  assert.equal(cells[1].rows[0].value, '31.25 °');
  assert.equal(cells[1].rows[1].value, '0.5 m');
  assert.equal(cells[1].rows[2].value, 'LV95 (EPSG:2056) · LN02');
  const probe = await layer.probeSection({ east: 2600001.5, north: 1200001.5 });
  assert.deepEqual(probe.rows.map((row) => row.value), ['224° · SW', '31.25 °', '2 m']);
  assert.deepEqual((await layer.describeAt({ east: 2600500, north: 1200001.5 })).length, 0);
  layer.removeResult(slopeId);
  layer.removeResult(aspectId);
  const exports = layer.getExports();
  assert.deepEqual(exports.map((entry) => entry.file), ['DSM_aus_Punktwolke.tif', 'H_henlinien.geojson']);
  const [geojson] = await exports[1].files();
  assert.equal(JSON.parse(new TextDecoder().decode(geojson.bytes)).features[0].properties.hoehe, 100);
  assert.equal(layer.removeResult(gridId), true);
  assert.equal(layer.getResults().length, 1);
});

test('Farbverlauf, Schummerung und Diagramm', () => {
  assert.deepEqual(rampColor('viridis', 0), [68, 1, 84]);
  assert.deepEqual(rampColor('viridis', 1), [253, 231, 37]);
  // Hang nach Osten abfallend: Licht aus Nordwesten macht ihn dunkler als eine Ebene.
  const slope = { width: 3, height: 3, res: 1, values: new Float32Array([3, 2, 1, 3, 2, 1, 3, 2, 1]) };
  const flat = { width: 3, height: 3, res: 1, values: new Float32Array(9).fill(5) };
  assert.ok(hillshade(slope)[4] < hillshade(flat)[4]);
  assert.ok(Math.abs(decimalYear('2020-07-02') - 2020.5) < 0.01);
  const svg = seriesChartSvg([{ date: '2010-08-01', height: 3000, label: '<b>' }, { date: '2020-08-01', height: 2985 }], { slope: -1.5 });
  assert.match(svg, /^<svg /);
  assert.match(svg, /&lt;b&gt;/, 'texts are escaped');
  assert.equal(seriesChartSvg([]), '');
});

test('Punktwolke: zu viele Punkte → gröbere Oktree-Stufe; Fläche mit Punkten', () => {
  // Stufe 0: 1000, Stufe 1: 4000, Stufe 2: 16000 geschätzte Punkte.
  const nodes = [
    { depth: 0, estimate: 1000 },
    ...Array.from({ length: 4 }, () => ({ depth: 1, estimate: 1000 })),
    ...Array.from({ length: 8 }, () => ({ depth: 2, estimate: 2000 })),
  ];
  assert.deepEqual(copcDepthLimit(nodes, 30000), { depth: 2, total: 21000 });
  assert.deepEqual(copcDepthLimit(nodes, 10000), { depth: 1, total: 21000 });
  assert.deepEqual(copcDepthLimit(nodes, 999), { depth: -1, total: 21000 });

  // 4 × 4 Zellen à 1 m, nur die linke Hälfte dicht besetzt: 8 m².
  const dense = new Uint32Array(16);
  for (let r = 0; r < 4; r += 1) for (let c = 0; c < 2; c += 1) dense[r * 4 + c] = 10;
  assert.deepEqual(coveredArea(dense, 4, 4, 1), { area: 8, cell: 1 });
  // Dünn (1 Punkt in jeder zweiten Zelle): zusammengefasst zu 2 × 2 m, Lücken zählen mit.
  const sparse = new Uint32Array(16);
  for (let i = 0; i < 16; i += 2) sparse[i] = 2;
  assert.deepEqual(coveredArea(sparse, 4, 4, 1), { area: 16, cell: 2 });
  assert.deepEqual(coveredArea(new Uint32Array(4), 2, 2, 1), { area: 0, cell: 1 });
});
