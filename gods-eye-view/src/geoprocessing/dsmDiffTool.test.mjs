import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { initDsmDiffTool } from './dsmDiffTool.js';
import { writeGeoTiff } from '../export/geotiff.js';
import { lv95ToWgs84 } from '../data/lv95.js';

/** Kamera-Ausschnitt um Bern-Nord in LV95 (Breite × Höhe in m). */
function viewAround(widthM, heightM) {
  const [e, n] = [2600000, 1200000];
  const [west, south] = lv95ToWgs84(e - widthM / 2, n - heightM / 2);
  const [east, north] = lv95ToWgs84(e + widthM / 2, n + heightM / 2);
  return Cesium.Rectangle.fromDegrees(west, south, east, north);
}

function setup({ cogPixel = 1 } = {}) {
  let rectangle = viewAround(8400, 6900);
  const moveListeners = [];
  const viewer = {
    camera: {
      computeViewRectangle: () => rectangle,
      moveEnd: { addEventListener: (fn) => (moveListeners.push(fn), () => moveListeners.splice(moveListeners.indexOf(fn), 1)) },
    },
    scene: {},
  };
  const [lon, lat] = lv95ToWgs84(2600000, 1200000);
  const entry = (id, time) => ({
    id,
    group: 'kry',
    time,
    bbox: [lon - 0.01, lat - 0.01, lon + 0.01, lat + 0.01],
    dsmRaster: `mem://${id}.tif`,
  });
  const index = {
    ensure: async () => {},
    entries: () => [entry('kry-2025-09-19t1', Date.UTC(2025, 8, 19)), entry('kry-2026-08-19t1', Date.UTC(2026, 7, 19))],
  };
  // Zwei kleine COGs (400 × 400 m) um den Mittelpunkt, wie die DSM-Raster.
  const files = {};
  const fetchImpl = async (url, { headers } = {}) => {
    if (!files[url]) return { ok: false, status: 404, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) };
    const [, start, end] = /bytes=(\d+)-(\d+)/.exec(headers.Range);
    return { ok: true, status: 206, arrayBuffer: async () => files[url].slice(Number(start), Number(end) + 1).buffer };
  };
  let view = null;
  let actions = null;
  const tool = initDsmDiffTool({
    viewer,
    dataManager: { layers: new Map() },
    publish: (next) => (view = next),
    connect: (next) => ((actions = next), () => {}),
    index,
    fetchImpl,
    saver: { canPickFolder: false, folderName: () => '' },
  });
  return {
    tool,
    get view() {
      return view;
    },
    actions: () => actions,
    files,
    cogPixel,
    zoomTo(widthM, heightM) {
      rectangle = viewAround(widthM, heightM);
      for (const fn of moveListeners) fn();
    },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test('DSM-Differenz: Zellgrössen zeigen ihre Rastergrösse; zu grosse sind gesperrt', async () => {
  const s = setup();
  const later = {};
  for (const id of ['kry-2025-09-19t1', 'kry-2026-08-19t1']) {
    const size = 400 / s.cogPixel;
    later[`mem://${id}.tif`] = await writeGeoTiff({
      values: new Float32Array(size * size).fill(2500),
      width: size,
      height: size,
      originX: 2599800,
      originY: 1200200,
      res: s.cogPixel,
      cog: true,
    });
  }
  s.actions().openDsmDiff();
  await settle();
  // Vor dem Lesen der COG-Köpfe: Gebiet = Kartenausschnitt (8.4 × 6.9 km).
  let options = Object.fromEntries(s.view.resolutions.map((choice) => [choice.id, choice]));
  assert.match(s.view.areaText, /map view/);
  assert.equal(options['0.5'].disabled, true, '0.5 m over 8.4 × 6.9 km is too large');
  assert.equal(options['1'].disabled, true);
  assert.equal(options['2'].disabled, false);
  assert.match(options.auto.label, /2 m/);
  s.actions().setDsmDiff({ resolution: '0.5' });
  assert.equal(s.view.canCompute, false);
  assert.match(s.view.limitHint, /2 × 2 km/);

  // Hineinzoomen auf 1.5 × 1.2 km: der Dialog folgt der Karte.
  s.zoomTo(1500, 1200);
  options = Object.fromEntries(s.view.resolutions.map((choice) => [choice.id, choice]));
  assert.equal(options['0.5'].disabled, false);
  assert.equal(s.view.canCompute, true);
  assert.equal(s.view.limitHint, '');

  // Köpfe gelesen (nach der nächsten Kamerabewegung): Gebiet = Überlappung
  // (400 m); 0.5 m ist feiner als die Daten (1 m).
  Object.assign(s.files, later);
  s.zoomTo(1500, 1200);
  await settle();
  await settle();
  options = Object.fromEntries(s.view.resolutions.map((choice) => [choice.id, choice]));
  assert.match(s.view.areaText, /overlap/);
  assert.equal(options['0.5'].disabled, true);
  assert.match(options['0.5'].label, /finer than the data/);
  assert.match(s.view.limitHint, /1 m cells/);
  assert.match(options.auto.label, /1 m/);
  s.tool.destroy();
});

test('Auswahllisten: nur Assets, deren echte Ausdehnung den Ausschnitt schneidet', async () => {
  const { assetsCovering } = await import('./assets.js');
  const [lon, lat] = lv95ToWgs84(2640000, 1140000);
  // Beide STAC-bboxen sind 1x1-km-Platzhalter in der Nähe; nur ALETSCH reicht
  // mit seinem COG wirklich in den Ausschnitt.
  const entry = (id, east) => ({ id, group: 'kry', time: Date.UTC(2025, 8, 6), bbox: [lon, lat, lon + 0.01, lat + 0.01], dsmRaster: `mem://${id}.tif`, east });
  const entries = [entry('kry-aletsch', 2640000), entry('kry-gries', 2660000)];
  const open = async (href) => {
    const east = entries.find((e) => href.includes(e.id)).east;
    return { originX: east, originY: 1141000, width: 2000, height: 2000, pixelSize: 0.5 };
  };
  const view = { wgs84: [lon - 0.02, lat - 0.02, lon + 0.02, lat + 0.02], lv95: [2639000, 1139000, 2641500, 1141500] };
  const assets = await assetsCovering(entries, view, ['dsmRaster'], { open });
  assert.deepEqual(assets.map((asset) => asset.flightId), ['kry-aletsch']);
});

test('Auswahllisten mit Footprint: sofort, ohne einen COG-Kopf zu lesen', async () => {
  const { assetsCovering, assetYearLabel } = await import('./assets.js');
  const ring = (w, s, e, n) => [[w, s, e, s, e, n, w, n, w, s]];
  const entries = [
    { id: 'kry-2025-09-06t11260000', group: 'kry', time: Date.UTC(2025, 8, 6), bbox: [8, 46, 8.1, 46.1], area: 'WEISSMIES', footprint: ring(8, 46, 8.1, 46.1), dsmRaster: 'mem://a.tif' },
    // Die bbox schneidet den Ausschnitt, der Footprint nicht.
    { id: 'kry-2024-08-23t10170000', group: 'kry', time: Date.UTC(2024, 7, 23), bbox: [7.9, 45.9, 8.3, 46.3], area: 'ALETSCH', footprint: ring(8.2, 46.2, 8.3, 46.3), dsmRaster: 'mem://b.tif' },
    { id: 'ram-2021-08-14t11470000', group: 'ram', time: Date.UTC(2021, 7, 14), bbox: [8, 46, 8.1, 46.1], area: '', footprint: ring(8.05, 46.05, 8.2, 46.2), dsmRaster: 'mem://c.tif' },
  ];
  const open = async () => {
    throw new Error('no COG head may be read for entries with a footprint');
  };
  const view = { wgs84: [8.06, 46.06, 8.09, 46.09], lv95: [0, 0, 1, 1] };
  const assets = await assetsCovering(entries, view, ['dsmRaster'], { open });
  assert.deepEqual(assets.map((asset) => asset.flightId), ['kry-2025-09-06t11260000', 'ram-2021-08-14t11470000']);
  assert.equal(assetYearLabel(assets[0]), '2025 · WEISSMIES · GLAMOS · kry-2025-09-06t11260000');
  assert.equal(assetYearLabel(assets[1]), '2021 · RM · ram-2021-08-14t11470000');
  assert.equal(assetYearLabel(assets[1], 'GURSCHEN'), '2021 · GURSCHEN · RM · ram-2021-08-14t11470000');
});

test('DSM-Differenz: Liste "Jahr · Gebiet · GLAMOS|RM · Item-ID", folgt dem Verzeichnis', async () => {
  const [lon, lat] = lv95ToWgs84(2600000, 1200000);
  const ring = [[lon - 0.01, lat - 0.01, lon + 0.01, lat - 0.01, lon + 0.01, lat + 0.01, lon - 0.01, lat + 0.01, lon - 0.01, lat - 0.01]];
  const bbox = [lon - 0.01, lat - 0.01, lon + 0.01, lat + 0.01];
  const listeners = new Set();
  let entries = [];
  let loading = true;
  const index = {
    ensure: async () => {},
    entries: () => entries,
    status: () => ({ ready: entries.length > 0, loading }),
    subscribe: (fn) => (listeners.add(fn), () => listeners.delete(fn)),
  };
  let view = null;
  const viewer = {
    camera: { computeViewRectangle: () => viewAround(2000, 2000), moveEnd: { addEventListener: () => () => {} } },
    scene: {},
  };
  const tool = initDsmDiffTool({
    viewer,
    dataManager: { layers: new Map() },
    publish: (next) => (view = next),
    connect: () => () => {},
    index,
    fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) }),
    saver: { canPickFolder: false, folderName: () => '' },
  });
  await tool.open();
  // Das Verzeichnis lädt noch: keine Fehlmeldung "kein DSM-Raster".
  assert.equal(view.loading, true);
  assert.equal(view.assets.length, 0);
  assert.equal(view.message, '');
  entries = [
    { id: 'kry-2025-09-06t11260000', group: 'kry', time: Date.UTC(2025, 8, 6), bbox, area: 'WEISSMIES', footprint: ring, dsmRaster: 'mem://a.tif' },
    { id: 'ram-2024-06-01t09000000', group: 'ram', time: Date.UTC(2024, 5, 1), bbox, area: 'GURSCHEN', footprint: ring, dsmRaster: 'mem://b.tif' },
  ];
  loading = false;
  for (const fn of listeners) fn();
  await settle();
  assert.equal(view.loading, false);
  assert.deepEqual(
    view.assets.map((asset) => asset.label),
    ['2025 · WEISSMIES · GLAMOS · kry-2025-09-06t11260000', '2024 · GURSCHEN · RM · ram-2024-06-01t09000000'],
  );
  assert.equal(view.aId, 'kry-2025-09-06t11260000|dsmRaster');
  assert.equal(view.bId, 'ram-2024-06-01t09000000|dsmRaster');
  tool.close();
  assert.equal(listeners.size, 0, 'closing unsubscribes from the index');
  tool.destroy();
});
