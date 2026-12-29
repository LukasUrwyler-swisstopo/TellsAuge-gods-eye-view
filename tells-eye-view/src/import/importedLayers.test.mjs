import test from 'node:test';
import assert from 'node:assert/strict';
import {
  IMPORTED_LAYERS_ID,
  ImportError,
  checkImportUrl,
  createImportedLayers,
  fileKind,
  fileRangeResponse,
  importKind,
  isLv95Wkt,
  lv95BoxToWgs84,
  maximumLevelFor,
} from './importedLayers.js';
import { initOnlineImport, localImportRoute } from './onlineImport.js';

const LV95_WKT =
  'PROJCRS["CH1903+ / LV95",BASEGEOGCRS["CH1903+",DATUM["CH1903+",ELLIPSOID["Bessel 1841",6377397.155,299.1528128]]],ID["EPSG",2056]]';

/** Ein COG wie openCog ihn beschreibt (LV95, Bern). */
const cogDouble = (patch = {}) => ({
  url: 'x',
  epsg: 2056,
  samples: 3,
  bits: 8,
  originX: 2_600_000,
  originY: 1_200_500,
  width: 2000,
  height: 2000,
  pixelSize: 0.25,
  levels: [],
  ...patch,
});

const marksDouble = () => ({ attach() {}, showLayer() {}, hideLayer() {} });

test('Adresse: http(s), Dateityp aus dem Pfad, verständliche Fehler', () => {
  assert.deepEqual(checkImportUrl(' https://data.geo.admin.ch/a/b-rgb-mosaic.tif '), {
    url: 'https://data.geo.admin.ch/a/b-rgb-mosaic.tif',
    kind: 'cog',
  });
  assert.equal(importKind('https://x/y/z.copc.laz?sig=1'), 'copc');
  assert.equal(importKind('https://x/y/z.TIFF'), 'cog');
  assert.equal(importKind('https://x/y/z.jpg'), null);
  assert.throws(() => checkImportUrl('data.geo.admin.ch/a.tif'), ImportError);
  assert.throws(() => checkImportUrl('ftp://x/a.tif'), /http/);
  assert.throws(() => checkImportUrl('https://x/a.zip'), /GeoTIFF/);
});

test('Koordinatensystem: LV95 an Name oder EPSG-Code erkannt, anderes nicht', () => {
  assert.equal(isLv95Wkt(LV95_WKT), true);
  assert.equal(isLv95Wkt('PROJCS["CH1903+ / LV95",AUTHORITY["EPSG","2056"]]'), true);
  assert.equal(isLv95Wkt('PROJCS["CH1903 / LV03",AUTHORITY["EPSG","21781"]]'), false);
  assert.equal(isLv95Wkt(null), false);
});

test('LV95-Rechteck → WGS84 umschliessend (Bern), Kachelstufe aus der Pixelgrösse', () => {
  const [west, south, east, north] = lv95BoxToWgs84([2_600_000, 1_199_500, 2_601_000, 1_200_500]);
  assert.ok(west < 7.44 && east > 7.44 && south < 46.95 && north > 46.95, `${west} ${south} ${east} ${north}`);
  assert.ok(maximumLevelFor(0.25, 46.9) >= 19);
  assert.ok(maximumLevelFor(10, 46.9) < maximumLevelFor(0.25, 46.9));
});

test('Online-COG: jedes System mit EPSG-Code und 8/16/32 Bit, als Unterzeile mit Export; ohne EPSG gefragt', async () => {
  const cogs = {
    'https://x/ok.tif': cogDouble(),
    'https://x/lv03.tif': cogDouble({ epsg: 21781 }),
    'https://x/none.tif': cogDouble({ epsg: null, originX: 500, originY: 900 }),
    'https://x/wide.tif': cogDouble({ samples: 4, bits: 16 }),
    'https://x/dsm.tif': cogDouble({ samples: 1, bits: 32 }),
  };
  const layers = createImportedLayers({
    open: async (url) => {
      if (!cogs[url]) throw new Error('COG request failed (404)');
      return cogs[url];
    },
    marks: marksDouble(),
  });
  assert.equal(layers.id, IMPORTED_LAYERS_ID);
  assert.equal(layers.showInTogglePanel, false, 'ohne Import nicht im Contents Pane');
  const result = await layers.importUrl({ url: 'https://x/ok.tif', name: 'Mein DOP' });
  assert.equal(result.kind, 'cog');
  assert.equal(result.name, 'Mein DOP');
  assert.equal(layers.showInTogglePanel, true);
  assert.equal((await layers.importUrl({ url: 'https://x/lv03.tif' })).kind, 'cog', 'LV03 (proj4)');
  await assert.rejects(layers.importUrl({ url: 'https://x/none.tif' }), /no coordinate system/);
  // Mit Pop-up: der Benutzer nennt den Code; er steht auch in der Projektdatei.
  layers.setCrsAsker(async ({ name }) => (name === 'none.tif' ? 21781 : null));
  const asked = await layers.importUrl({ url: 'https://x/none.tif' });
  assert.equal(layers.sourceOf(asked.id).epsg, 21781);
  assert.equal(layers.projectEntries().at(-1).epsg, 21781);
  assert.match(layers.list().at(-1).info, /not stated in the file/);
  layers.remove(asked.id);
  layers.setCrsAsker(null);
  await assert.rejects(layers.importUrl({ url: 'https://x/missing.tif' }), /404/);
  assert.equal((await layers.importUrl({ url: 'https://x/wide.tif' })).kind, 'cog', '16 Bit, 4 Bänder');
  const heights = await layers.importUrl({ url: 'https://x/dsm.tif' });
  assert.equal(heights.name, 'dsm.tif', 'ohne Namen der Dateiname');
  const rows = layers.getRowControls().sublayers;
  assert.deepEqual(rows.map((row) => row.name), ['dsm.tif', 'wide.tif', 'lv03.tif', 'Mein DOP'], 'jüngster zuoberst');
  assert.match(rows[3].info, /COG · 3 × 8 Bit · 0.25 m · LV95/);
  assert.match(rows[2].info, /EPSG:21781/);
  assert.match(rows[1].info, /4 × 16 Bit/);
  assert.equal(typeof rows[0].onExport, 'function', 'Export-Symbol im Contents Pane');
  assert.equal(layers.sourceOf(rows[0].id).product, 'dsmRaster');
  assert.equal(layers.sourceOf(rows[2].id).epsg, 21781);
  assert.ok(rows[3].slider, 'Transparenz für Raster');
  rows[3].onToggle();
  assert.equal(layers.list().find((entry) => entry.name === 'Mein DOP').visible, false);
  rows[0].onRename('DSM Aletsch');
  assert.equal(layers.getRowControls().sublayers[0].name, 'DSM Aletsch');
  rows[0].onRename('dsm.tif');
  rows[3].onRemove();
  assert.deepEqual(layers.list().map((entry) => entry.name), ['lv03.tif', 'wide.tif', 'dsm.tif']);
});

test('Online-COPC: LV95 laut WKT als Punktwolke, ohne WKT an den Koordinaten erkannt', async () => {
  const created = [];
  const layers = createImportedLayers({
    readCopc: async (url) =>
      url.includes('nowkt')
        ? { min: [url.includes('utm') ? 400_000 : 2_600_000, 1_200_000, 500], max: [url.includes('utm') ? 401_000 : 2_601_000, 1_201_000, 900], wkt: null, points: 10 }
        : { min: [2_600_000, 1_200_000, 500], max: [2_601_000, 1_201_000, 900], wkt: LV95_WKT, points: 1234567 },
    createPointCloud: (descriptor, { index }) => {
      const module = { descriptor, entries: index.entries(), init() {}, enable() {}, disable() {}, destroy() {} };
      created.push(module);
      return module;
    },
    marks: marksDouble(),
  });
  const result = await layers.importUrl({ url: 'https://x/cloud.copc.laz' });
  assert.equal(result.kind, 'copc');
  assert.equal(created.length, 1);
  assert.equal(created[0].descriptor.product, 'pointcloud');
  assert.equal(created[0].entries[0].pointcloud, 'https://x/cloud.copc.laz');
  assert.match(layers.getRowControls().sublayers[0].info, /COPC/);
  const plain = await layers.importUrl({ url: 'https://x/nowkt.copc.laz' });
  assert.equal(layers.sourceOf(plain.id).epsg, 2056);
  await assert.rejects(layers.importUrl({ url: 'https://x/utm-nowkt.copc.laz' }), /no coordinate system/);
});

test('Lokale Dateien stehen mit darunter; Ausschalten versteckt sie, Einschalten zeigt sie wieder', () => {
  const visible = new Map([['f1', true]]);
  const api = {
    setVisible: (id, on) => visible.set(id, on),
    remove: (id) => visible.delete(id),
    rename: (id, name) => renamed.push([id, name]),
  };
  const renamed = [];
  const row = (id) => ({
    id,
    name: `${id}.geojson`,
    title: 'GeoJSON',
    actions: [{ action: 'toggle', pressed: String(visible.get(id)) }],
  });
  const layers = createImportedLayers({ marks: marksDouble() });
  layers.setLocalFiles([row('f1')], api);
  assert.equal(layers.showInTogglePanel, true);
  const [sub] = layers.getRowControls().sublayers;
  assert.equal(sub.id, 'file:f1');
  assert.equal(sub.visible, true);
  layers.enable();
  layers.disable();
  assert.equal(visible.get('f1'), false, 'beim Ausschalten versteckt');
  layers.setLocalFiles([row('f1')], api);
  layers.enable();
  assert.equal(visible.get('f1'), true, 'beim Einschalten wieder gezeigt');
  sub.onRename('Gletscherrand');
  assert.deepEqual(renamed, [['f1', 'Gletscherrand']]);
  sub.onRemove();
  assert.equal(visible.has('f1'), false);
});

test('Dialog "Online": Adresse prüfen, importieren, Layer einschalten, Fehler zeigen', async () => {
  const views = [];
  let actions = null;
  const enabled = [];
  const module = {
    async importUrl({ url }) {
      if (url.includes('bad')) throw new ImportError('Nur LV95 (EPSG:2056) lässt sich darstellen.');
      return { id: 'import-1', name: 'ok.tif', kind: 'cog', bbox: [7, 46, 7.1, 46.1] };
    },
    flyTo: () => true,
  };
  const dataManager = {
    layers: new Map([[IMPORTED_LAYERS_ID, { module }]]),
    setEnabled: async (id, on) => enabled.push([id, on]),
  };
  const online = initOnlineImport({
    dataManager,
    publish: (view) => views.push(view),
    connect: (next) => {
      actions = next;
      return () => {};
    },
  });
  actions.openOnlineImport();
  assert.equal(views.at(-1).open, true);
  actions.setOnlineImport({ url: 'https://x/bad.tif' });
  assert.equal(views.at(-1).kind, 'cog');
  await online.run();
  assert.match(views.at(-1).error, /LV95/);
  assert.equal(views.at(-1).open, true, 'bleibt offen bei Fehler');
  actions.setOnlineImport({ url: 'https://x/ok.tif' });
  await online.run();
  assert.equal(views.at(-1).open, false, 'schliesst nach dem Import');
  assert.deepEqual(enabled, [[IMPORTED_LAYERS_ID, true]]);
  online.destroy();
  assert.equal(views.at(-1), null);
});

test('Lokale Datei: Art am Namen, Teilabrufe aus der Datei wie vom Server (206)', async () => {
  assert.equal(fileKind('Orthofoto_2025.TIF'), 'cog');
  assert.equal(fileKind('wolke.copc.laz'), 'copc');
  assert.equal(fileKind('punkte.laz'), 'copc');
  assert.equal(fileKind('grenzen.geojson'), null);
  const file = new Blob([Uint8Array.from({ length: 100 }, (_, i) => i)]);
  const part = await fileRangeResponse(file, { headers: { Range: 'bytes=10-13' } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), 'bytes 10-13/100');
  assert.deepEqual([...new Uint8Array(await part.arrayBuffer())], [10, 11, 12, 13]);
  const tail = await fileRangeResponse(file, { headers: { Range: 'bytes=98-200' } });
  assert.deepEqual([...new Uint8Array(await tail.arrayBuffer())], [98, 99], 'am Dateiende gekürzt');
  assert.equal((await fileRangeResponse(file, { headers: { Range: 'bytes=500-600' } })).status, 416);
  assert.equal((await fileRangeResponse(file)).status, 200);
  const aborted = AbortSignal.abort();
  await assert.rejects(fileRangeResponse(file, { headers: { Range: 'bytes=0-1' }, signal: aborted }), /abort/i);
});

test('Lokaler COG: gelesen über File.slice, steht als "Lokale Datei", ohne Pseudo-Adresse im Titel', async () => {
  const bytes = Uint8Array.from({ length: 64 }, (_, i) => 200 - i);
  const local = new File([bytes], 'mein-dop.tif');
  const network = [];
  let opened = null;
  const layers = createImportedLayers({
    fetchImpl: async (url) => {
      network.push(url);
      throw new Error('kein Netz');
    },
    open: async (url, { fetchImpl }) => {
      // Der Leser holt den Kopf per Range – die Antwort muss aus der Datei kommen.
      const response = await fetchImpl(url, { headers: { Range: 'bytes=0-3' } });
      opened = { url, status: response.status, head: [...new Uint8Array(await response.arrayBuffer())] };
      return cogDouble();
    },
    marks: marksDouble(),
  });
  const result = await layers.importFile(local);
  assert.equal(result.kind, 'cog');
  assert.equal(result.name, 'mein-dop.tif');
  assert.deepEqual(opened.head, [200, 199, 198, 197]);
  assert.equal(opened.status, 206);
  assert.deepEqual(network, [], 'nichts übers Netz');
  const [row] = layers.getRowControls().sublayers;
  assert.match(row.info, /^Local file · COG/);
  assert.match(row.title, /mein-dop\.tif$/);
  assert.doesNotMatch(row.title, /local-file:/);
  assert.equal(layers.list()[0].origin, 'local');
  await assert.rejects(layers.importFile(new File(['x'], 'notiz.txt')), ImportError);
  await assert.rejects(
    createImportedLayers({ open: async () => cogDouble({ epsg: null, originX: 500, originY: 900 }), marks: marksDouble() }).importFile(local),
    /no coordinate system/,
  );
});

test('Lokale COPC: Kopf aus der Datei; eine LAZ ohne COPC-Teil verständlich abgelehnt', async () => {
  const layers = createImportedLayers({
    readCopc: async (url, fetchImpl) => {
      const response = await fetchImpl(url, { headers: { Range: 'bytes=0-3' } });
      const head = new TextDecoder().decode(await response.arrayBuffer());
      if (head !== 'LASF') throw new Error('Invalid file signature: ' + head);
      if (url.includes('plain')) throw new Error('COPC info VLR is required');
      return { min: [2_600_000, 1_200_000, 500], max: [2_601_000, 1_201_000, 900], wkt: LV95_WKT, points: 42 };
    },
    createPointCloud: (descriptor) => ({ descriptor, init() {}, enable() {}, disable() {}, destroy() {} }),
    marks: marksDouble(),
  });
  const result = await layers.importFile(new File(['LASF....'], 'wolke.copc.laz'));
  assert.equal(result.kind, 'copc');
  assert.match(layers.getRowControls().sublayers[0].info, /^Local file · COPC/);
  await assert.rejects(layers.importFile(new File(['LASF....'], 'plain.laz')), /not a COPC/);
});

test('Weiche Import ▸ Lokal: COG/COPC an "Importierte Layer", andere Dateien zurück', async () => {
  const enabled = [];
  const toasts = [];
  const flown = [];
  const module = {
    async importFile(file) {
      if (file.name.startsWith('lv03')) throw new ImportError('Nur LV95 (EPSG:2056) lässt sich darstellen.');
      return { id: 'import-1', name: file.name, kind: 'cog', bbox: [7, 46, 7.1, 46.1] };
    },
    flyTo: (id) => flown.push(id),
  };
  const route = localImportRoute({
    dataManager: {
      layers: new Map([[IMPORTED_LAYERS_ID, { module }]]),
      setEnabled: async (id, on) => enabled.push([id, on]),
    },
    toast: (text) => toasts.push(text),
  });
  assert.equal(route({ name: 'grenzen.geojson' }), null);
  assert.equal(route({ name: 'track.gpx' }), null);
  assert.deepEqual(await route({ name: 'dop.tif' }), { name: 'dop.tif', ok: true, id: 'import-1' });
  assert.deepEqual(enabled, [[IMPORTED_LAYERS_ID, true]]);
  assert.deepEqual(flown, ['import-1']);
  await route({ name: 'zweite.tif' }, { mayFly: () => false });
  assert.deepEqual(flown, ['import-1'], 'nur wer fliegen darf, fliegt');
  const failed = await route({ name: 'lv03.tif' });
  assert.equal(failed.ok, false);
  assert.match(failed.error, /LV95/);
  assert.match(toasts.at(-1), /^lv03\.tif: .*LV95/);
});
