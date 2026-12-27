import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { createDsmDiffLayer } from './dsmDiffLayer.js';
import { clipCommands, contentsExports, initAssetExport } from './assetExport.js';
import { lv95ToWgs84 } from '../data/lv95.js';
import { requestExport } from '../export/exportDialog.js';

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** DSM-DIFF mit einem Ergebnis bei Bern (100 × 100 m, Δh = −3 m, eine Zelle NoData). */
function diffLayer() {
  const collection = {
    get length() {
      return 0;
    },
    add() {},
    contains: () => false,
    remove() {},
    isDestroyed: () => false,
  };
  const layer = createDsmDiffLayer({ host: () => ({ collection, kind: 'globe' }) });
  layer.init({ scene: { requestRender() {} }, imageryLayers: collection });
  const values = new Float32Array(10000).fill(-3);
  values[0] = Number.NaN;
  layer.setResult({
    grid: { originX: 2600000, originY: 1200100, width: 100, height: 100, res: 1, values },
    stats: { count: 9999, area: 9999, mean: -3, std: 0, min: -3, max: -3, volumeGain: 0, volumeLoss: 29997, volumeNet: -29997, p98: 3 },
    a: { date: '2026-08-13', flightId: 'kry-a', href: 'a.tif', groupLabel: 'GLAMOS' },
    b: { date: '2025-09-18', flightId: 'kry-b', href: 'b.tif', groupLabel: 'GLAMOS' },
  });
  return layer;
}

const extentAround = (east, north, half) => {
  const [west, south] = lv95ToWgs84(east - half, north - half);
  const [eastLon, northLat] = lv95ToWgs84(east + half, north + half);
  return { wgs84: [west, south, eastLon, northLat], lv95: [east - half, north - half, east + half, north + half] };
};

test('Info-XYZ: Δh von DSM-DIFF als Sektion, nur eingeschaltet und im Raster', () => {
  const layer = diffLayer();
  assert.equal(layer.probeSection({ east: 2600050, north: 1200050 }), null, 'off: no section');
  layer.enable();
  const section = layer.probeSection({ east: 2600050, north: 1200050 });
  assert.equal(section.title, 'DSM-DIFF');
  assert.equal(section.accent, true);
  assert.equal(section.rows[0].label, 'Δh (DSM-1 − DSM-2)');
  assert.equal(section.rows[0].value, '-3.00 m');
  assert.equal(section.rows[0].hint, '2026-08-13 − 2025-09-18');
  assert.equal(section.copy, '-3.00');
  assert.equal(layer.probeSection({ east: 2600000.5, north: 1200099.5 }).rows[0].value, 'No data');
  assert.equal(layer.probeSection({ east: 2700000, north: 1200050 }), null, 'outside the grid');
  layer.destroy();
});

/** Zwei Zeichnungen; "p2" ist selektiert. */
const drawings = {
  getRowControls: () => ({
    sublayers: ['p1', 'p2'].map((id, i) => ({
      id,
      name: `Punkt ${i + 1}`,
      visible: true,
      onExport: () => requestExport({ kind: 'vector', title: `Punkt ${i + 1}`, baseName: 'Punkt', bbox: [7.4, 46.9, 7.5, 47], sourceEpsg: 4326, vector: { layerId: 'drawings', only: [id], features: [{ id, name: id, kind: 'point', geometry: { type: 'Point', coordinates: [7.43864, 46.95108] }, properties: {} }] } }),
    })),
  }),
};

function setup({ layer, enabled = () => false, entries = [], extra = [], half = 500 }) {
  const dataManager = { layers: new Map([['ch-dsm-diff', { module: layer }], ['drawings', { module: drawings }], ...extra]), isEnabled: enabled };
  const [west, south] = lv95ToWgs84(2600050 - half, 1200050 - half);
  const [east, north] = lv95ToWgs84(2600050 + half, 1200050 + half);
  const viewer = { camera: { computeViewRectangle: () => Cesium.Rectangle.fromDegrees(west, south, east, north) }, scene: {} };
  const written = [];
  const loaded = [];
  const saver = {
    canPickFolder: true,
    ensureFolder: async () => ({ name: 'Export' }),
    existing: async () => [],
    writeFiles: async (files) => (written.push(...files), { status: 'saved', folder: 'Export', names: files.map((f) => f.name) }),
    saveUrl: async (_dir, name) => loaded.push(name),
    folderName: () => 'Export',
  };
  const out = { written, loaded, view: null, actions: null };
  out.tool = initAssetExport({
    viewer,
    dataManager,
    hub: { selectedIds: (id) => (id === 'drawings' ? ['p2'] : []), isSelected: (id, feature) => id === 'drawings' && feature === 'p2' },
    publish: (next) => (out.view = next),
    connect: (next) => ((out.actions = next), () => {}),
    index: { ensure: async () => {}, entries: () => entries },
    fetchImpl: async () => { throw new Error('offline'); },
    saver,
  });
  out.dataManager = dataManager;
  return out;
}
const idle = async (out) => {
  for (let i = 0; i < 200 && out.view?.busy; i += 1) await settle();
};

test('Export: nur Layer aus dem Contents Pane, mit KBS, Format und nur selektierten Features', async () => {
  const layer = diffLayer();
  const out = setup({ layer });
  await out.tool.open();
  assert.deepEqual(contentsExports(out.dataManager).map((item) => item.name), ['DSM-DIFF', 'Punkt 1', 'Punkt 2']);
  assert.deepEqual(out.view.layers.map((item) => [item.name, item.visible]), [['DSM-DIFF', false], ['Punkt 1', false], ['Punkt 2', false]]);
  const ids = out.view.fields.map((field) => field.id);
  for (const id of ['crs', 'extent', 'onlySelected', 'rasterFormat', 'vectorFormat']) assert.ok(ids.includes(id), id);
  assert.ok(!ids.includes('mode') && !ids.includes('pointFormat'), 'nur Einstellungen der aufgeführten Arten');
  out.actions.setAssetExport({ all: true });
  out.actions.setAssetExport({ field: 'crs', value: '21781' });
  out.actions.setAssetExport({ field: 'onlySelected', value: true });
  out.actions.downloadAssets();
  await idle(out);
  // Punkt 1 ist nicht selektiert: gemeldet, die übrigen sind geschrieben.
  assert.match(out.view.message, /Not exported: Punkt 1/);
  assert.deepEqual(out.written.map((file) => file.name), ['DSM-DIFF_2026-08-13_2025-09-18.tif', 'DSM-DIFF_2026-08-13_2025-09-18.qmd', 'Punkt_2.geojson', 'Punkt_2.qmd']);
  assert.match(new TextDecoder().decode(out.written[1].bytes), /EPSG:21781/);
  assert.match(new TextDecoder().decode(out.written[2].bytes), /EPSG::21781/);
  // Nur eigene Layer: keine GDAL-Befehle, aber ein Hinweis.
  out.actions.showClipCommands();
  assert.equal(out.view.commands, '');
  assert.match(out.view.message, /Own layers are not part/);
  out.tool.destroy();
  layer.destroy();
});

test('Export: von den Befliegungen nur, was eingeschaltet und gezeigt ist', async () => {
  const layer = diffLayer();
  const [lon, lat] = lv95ToWgs84(2600050, 1200050);
  const ring = [lon - 0.01, lat - 0.01, lon + 0.01, lat - 0.01, lon + 0.01, lat + 0.01, lon - 0.01, lat + 0.01, lon - 0.01, lat - 0.01];
  const entry = (id, year) => ({ id, group: 'kry', time: Date.UTC(year, 7, 1), bbox: [lon - 0.01, lat - 0.01, lon + 0.01, lat + 0.01], footprint: [ring], hillshade: `https://x.test/${id}-hs.tif`, dop: `https://x.test/${id}-dop.tif` });
  const out = setup({
    layer,
    enabled: (id) => id === 'ch-glamos-dsm',
    entries: [entry('kry-25', 2025), entry('kry-20', 2020)],
    extra: [['ch-glamos-dsm', { module: { shownFlights: () => ['kry-25'] } }], ['ch-glamos-dop', { module: { shownFlights: () => ['kry-25'] } }]],
  });
  await out.tool.open();
  const flights = out.view.layers.filter((item) => item.info.endsWith('.tif'));
  assert.deepEqual(flights.map((item) => item.info), ['kry-25-hs.tif'], 'weder das andere Jahr noch der ausgeschaltete DOP');
  out.actions.setAssetExport({ toggle: flights[0].id });
  assert.equal(out.view.fields.find((field) => field.id === 'mode').value, 'original');
  out.actions.downloadAssets();
  await idle(out);
  assert.deepEqual(out.loaded, ['kry-25-hs.tif']);
  out.actions.setAssetExport({ field: 'crs', value: '4326' });
  assert.equal(out.view.fields.find((field) => field.id === 'mode').value, 'settings', 'Umrechnen geht nicht mit Originaldateien');
  out.actions.showClipCommands();
  assert.match(out.view.commands, /gdalwarp .* -te_srs EPSG:2056 -t_srs EPSG:4326/);
  assert.match(clipCommands([{ href: 'https://x.test/a.copc.laz', kind: 'pointcloud' }], [0, 0, 1, 1], 21781), /filters\.reprojection\.out_srs="EPSG:21781"/);
  out.tool.destroy();
  layer.destroy();
});

test('Export Data (Rechtsklick): der Layer ist vorausgewählt, bei einer Selektion nur die selektierten Features', async () => {
  const out = setup({ layer: diffLayer() });
  out.actions.openAssetExport({ layerId: 'drawings', subId: 'p2', onlySelected: true });
  await settle();
  const checked = () => out.view.layers.filter((item) => item.checked).map((item) => item.name);
  assert.deepEqual(checked(), ['Punkt 2']);
  assert.equal(out.view.fields.find((field) => field.id === 'onlySelected').value, true);
  // Ein anderer Layer, während das Werkzeug offen ist: ersetzt die Wahl.
  out.actions.openAssetExport({ layerId: 'drawings' });
  await settle();
  assert.deepEqual(checked(), ['Punkt 1', 'Punkt 2']);
  assert.equal(out.view.fields.find((field) => field.id === 'onlySelected').value, false);
});
