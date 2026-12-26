import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { createDsmDiffLayer } from './dsmDiffLayer.js';
import { initAssetExport, temporaryExports } from './assetExport.js';
import { lv95ToWgs84 } from '../data/lv95.js';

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

test('Export: temporäre Layer im Ausschnitt zuoberst, auch ausgeschaltet; Datei als COG', async () => {
  const layer = diffLayer();
  const dataManager = {
    layers: new Map([
      ['ch-dsm-diff', { module: layer }],
      ['flights', { module: {} }],
    ]),
    isEnabled: () => false,
  };
  assert.equal(temporaryExports(dataManager, extentAround(2600050, 1200050, 500)).length, 1);
  assert.equal(temporaryExports(dataManager, extentAround(2650000, 1250000, 500)).length, 0, 'outside the view');

  const [west, south] = lv95ToWgs84(2599500, 1199500);
  const [east, north] = lv95ToWgs84(2600600, 1200600);
  const viewer = { camera: { computeViewRectangle: () => Cesium.Rectangle.fromDegrees(west, south, east, north) }, scene: {} };
  const written = [];
  const saver = {
    canPickFolder: true,
    ensureFolder: async () => ({ name: 'Export' }),
    existing: async () => [],
    writeFiles: async (files) => (written.push(...files), { status: 'saved', folder: 'Export', names: files.map((f) => f.name) }),
    saveUrl: async () => assert.fail('no STAC download'),
    folderName: () => 'Export',
  };
  let view = null;
  let actions = null;
  const tool = initAssetExport({
    viewer,
    dataManager,
    publish: (next) => (view = next),
    connect: (next) => ((actions = next), () => {}),
    index: { ensure: async () => {}, entries: () => [] },
    saver,
  });
  await tool.open();
  assert.equal(view.temps.length, 1);
  assert.equal(view.temps[0].title, 'DSM-DIFF');
  assert.equal(view.temps[0].file, 'DSM-DIFF_2026-08-13_2025-09-18.tif');
  assert.ok(!view.message, 'no "no assets" warning when a temporary layer is listed');
  actions.setAssetExport({ all: true });
  assert.equal(view.count, 1);
  // Nur temporäre Layer gewählt: keine GDAL-Befehle, aber ein Hinweis.
  actions.showClipCommands();
  assert.equal(view.commands, '');
  assert.match(view.message, /Temporary layers are not part of the commands/);
  actions.downloadAssets();
  await settle();
  await settle();
  assert.equal(written.length, 1);
  assert.equal(written[0].name, 'DSM-DIFF_2026-08-13_2025-09-18.tif');
  // GeoTIFF (little endian, "II*\0").
  assert.deepEqual([...written[0].bytes.slice(0, 4)], [0x49, 0x49, 0x2a, 0x00]);
  assert.equal(view.temps[0].progress, 1);
  tool.destroy();
  layer.destroy();
});
