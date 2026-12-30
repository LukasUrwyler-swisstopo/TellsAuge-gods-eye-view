import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assetTypeLabel,
  callBridge,
  initStacMonitor,
  isPhotoSelection,
  itemBounds,
  itemCheckKind,
  parseAssetDescription,
  photoKind,
  photoTabTitle,
  selectionState,
  zoomPlan,
} from './stacMonitorTool.js';
import { assetProduct, layerForAsset } from '../layers/swissSpecialFlights/model.js';

const reply = (status, body) => ({ ok: status < 400, status, json: async () => body });

/** Warten, bis `check()` stimmt (die Aufträge fragen alle 700 ms nach). */
async function waitFor(check, ms = 3000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timeout');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Monitor mit Attrappen; `routes(url, init)` beantwortet die Brücke. */
function monitorWith(routes) {
  const calls = [];
  let view = null;
  let actions = null;
  const tool = initStacMonitor({
    viewer: {},
    publish: (next) => (view = next),
    connect: (next) => ((actions = next), () => {}),
    fetchImpl: async (url, init) => {
      calls.push({ url, body: init?.body ? JSON.parse(init.body) : undefined });
      if (url.includes('/api/log')) return reply(200, { lines: [], seq: 0 });
      return routes(url, init) ?? reply(404, {});
    },
    saver: {},
    workspace: { open() {}, activate() {}, close() {} },
    index: { ensure: async () => {}, entries: () => [] },
    clock: {},
  });
  return { tool, calls, view: () => view, actions: () => actions };
}

const ONE_ITEM = { items: [{ id: 'kry-a', display: 'kry-a', assets: [] }], itemCount: 1, assetCount: 0, collectionCount: 1 };

test('Vorgabe beim Öffnen: Auftragstyp Alle, Endungen nur tif/tiff und copc.laz/laz', async () => {
  const m = monitorWith((url) => {
    if (url.endsWith('/api/status')) return reply(200, { ok: true, itemsLoaded: 1, loadJob: null });
    if (url.endsWith('/api/items')) return reply(200, ONE_ITEM);
    return null;
  });
  try {
    await m.tool.open();
    await waitFor(() => m.view()?.items?.length === 1);
    assert.equal(m.view().typ, '');
    const { filters } = m.calls.find((call) => call.url.endsWith('/api/items')).body;
    assert.equal(filters.search, '');
    assert.deepEqual(filters.exts, ['.tif', '.tiff', '.copc.laz', '.laz']);
    // Schon geladen: kein neues Laden.
    assert.ok(!m.calls.some((call) => call.url.endsWith('/api/load')));
  } finally {
    m.tool.destroy();
  }
});

test('Die Brücke lädt beim Start noch: das Register liest mit, statt neu zu laden', async () => {
  let loaded = false;
  const m = monitorWith((url) => {
    if (url.endsWith('/api/status')) return reply(200, { ok: true, itemsLoaded: 0, loadJob: 'pre' });
    if (url.includes('/api/job?id=pre')) {
      loaded = true;
      return reply(200, { id: 'pre', kind: 'load', total: 0, done: 0, finished: true, error: null, summary: '1 Items geladen (PROD).', results: [], cursor: 0 });
    }
    if (url.endsWith('/api/items')) return reply(200, loaded ? ONE_ITEM : { items: [], itemCount: 0, assetCount: 0, collectionCount: 0 });
    return null;
  });
  try {
    await m.tool.open();
    await waitFor(() => m.view()?.loadingHint);
    assert.equal(m.view().busy, true, 'der Ladehinweis steht, solange die Brücke lädt');
    await waitFor(() => m.view()?.items?.length === 1);
    assert.equal(m.view().busy, false);
    assert.equal(m.view().message, '1 Items geladen (PROD).');
    assert.ok(!m.calls.some((call) => call.url.endsWith('/api/load')));
  } finally {
    m.tool.destroy();
  }
});

test('Nie geladen (Vorladen aus oder fehlgeschlagen): das Register lädt selbst die ganze Collection', async () => {
  const m = monitorWith((url) => {
    if (url.endsWith('/api/status')) return reply(200, { ok: true, itemsLoaded: 0, loadJob: null, loadError: 'STAC-API: HTTP 503' });
    if (url.endsWith('/api/load')) return reply(200, { ok: true, job: 'j1' });
    return null;
  });
  try {
    await m.tool.open();
    await waitFor(() => m.calls.some((call) => call.url.endsWith('/api/load')));
    const load = m.calls.find((call) => call.url.endsWith('/api/load'));
    assert.deepEqual(load.body, {}, 'ohne Suchbegriff: immer die ganze Collection');
  } finally {
    m.tool.destroy();
  }
});

test('Die Brücke bekommt den Pflicht-Header und JSON; Fehler werden verständlich', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, init });
    return reply(200, { ok: true, job: 'abc' });
  };
  const data = await callBridge(fetchImpl, '/api/load', { search: 'kry' });
  assert.equal(data.job, 'abc');
  assert.equal(seen[0].url, '/stac-bridge/api/load');
  assert.equal(seen[0].init.method, 'POST');
  assert.equal(seen[0].init.headers['X-GEV-Request'], '1');
  assert.equal(seen[0].init.body, JSON.stringify({ search: 'kry' }));
  // Kein Token im Browser: der Vite-Proxy hängt ihn an.
  assert.ok(!Object.keys(seen[0].init.headers).some((name) => /token/i.test(name)));

  await assert.rejects(
    callBridge(async () => reply(503, { ok: false, error: 'bridge-not-running' }), '/api/status'),
    /STAC bridge is not running/,
  );
  await assert.rejects(
    callBridge(async () => reply(400, { ok: false, error: 'Zuerst Zugangsdaten laden.' }), '/api/check', {}),
    /Zuerst Zugangsdaten laden/,
  );
  await assert.rejects(
    callBridge(async () => {
      throw new TypeError('Failed to fetch');
    }, '/api/status'),
    /app server does not answer/,
  );
});

test('Ausdehnung eines Items aus bbox (2D/3D) oder Geometrie', () => {
  assert.deepEqual(itemBounds({ bbox: [7, 46, 8, 47] }), [7, 46, 8, 47]);
  assert.deepEqual(itemBounds({ bbox: [7, 46, 500, 8, 47, 3000] }), [7, 46, 8, 47]);
  const ring = [[7.1, 46.2], [7.4, 46.2], [7.4, 46.5], [7.1, 46.2]];
  assert.deepEqual(itemBounds({ geometry: { type: 'MultiPolygon', coordinates: [[ring]] } }), [7.1, 46.2, 7.4, 46.5]);
  assert.equal(itemBounds({}), null);
});

test('Prüfzustand eines Items: grün nur wenn alle Assets ok, rot bei einem Fehler', () => {
  assert.equal(itemCheckKind({ assets: [{ kind: 'ok' }, { kind: 'ok' }] }), 'ok');
  assert.equal(itemCheckKind({ assets: [{ kind: 'ok' }, { kind: 'err' }] }), 'err');
  assert.equal(itemCheckKind({ assets: [{ kind: 'ok' }, { kind: 'warn' }] }), 'err');
  assert.equal(itemCheckKind({ assets: [{ kind: 'ok' }, { kind: 'none' }] }), '');
});

test('Zoom to Asset: Ebene je Auftrag und Produkt', () => {
  assert.equal(layerForAsset('kry-2026-09-01t1', 'kry-x-rgbn-mosaic.tif').id, 'ch-glamos-dop');
  assert.equal(layerForAsset('ram-2025-06-22t1', 'ram-x-qdop-rgb-mosaic.tif').id, 'ch-rm-qdop');
  assert.equal(layerForAsset('kry-2026-09-01t1', 'kry-x-dsm-raster.tif').id, 'ch-glamos-dsm-raster', 'heights have their own layer');
  assert.equal(layerForAsset('ram-2025-06-22t1', 'ram-x-dsm-raster.tif').id, 'ch-rm-dsm-raster');
  assert.equal(layerForAsset('kry-2026-09-01t1', 'kry-x-dsm-hillshade.tif').id, 'ch-glamos-dsm');
  assert.equal(layerForAsset('ram-2025-06-22t1', 'ram-x-pointcloud.copc.laz').id, 'ch-rm-pointcloud');
  assert.equal(layerForAsset('kry-2026-09-01t1', 'thumbnail'), null);
  assert.equal(assetProduct('x-qdop-rgbn-mosaic.tif'), 'qdop');
  assert.equal(assetProduct('x-dsm-hillshade.tif'), 'hillshade');
});

test('Auswahlzustand eines Items: keine, einige, alle', () => {
  const item = { id: 'kry-1', assets: [{ key: 'a' }, { key: 'b' }] };
  assert.equal(selectionState(item, new Set()), 'none');
  assert.equal(selectionState(item, new Set(['kry-1::a'])), 'some');
  assert.equal(selectionState(item, new Set(['kry-1::a', 'kry-1::b'])), 'all');
});

test('Spalte Typ: Format aus dem STAC-Medientyp, sonst aus dem Dateinamen', () => {
  const cog = 'image/tiff; application=geotiff; profile=cloud-optimized';
  assert.equal(assetTypeLabel({ ext: '.tif', mediaType: cog }), 'COG / .tif');
  assert.equal(assetTypeLabel({ ext: '.laz', mediaType: 'application/vnd.laszip+copc' }), 'COPC / .laz');
  assert.equal(assetTypeLabel({ ext: '.laz', key: 'kry-x-pointcloud.copc.laz' }), 'COPC / .laz');
  assert.equal(assetTypeLabel({ ext: '.tif', mediaType: 'image/tiff; application=geotiff' }), 'GeoTIFF / .tif');
  // Ältere Brücke ohne Medientyp: das COG-Kennzeichen.
  assert.equal(assetTypeLabel({ ext: '.tif', cog: true }), 'COG / .tif');
  assert.equal(assetTypeLabel({ ext: '.jpg', mediaType: 'image/jpeg' }), '.jpg');
});

test('Items sind nach dem Laden aufgeklappt, auch bei vielen Assets; zuklappen je Item oder alle', async () => {
  const assets = (id) =>
    Array.from({ length: 300 }, (_, i) => ({ key: `${id}-${i}.tif`, ext: '.tif', status: '–', kind: 'none' }));
  const items = [
    { id: 'kry-a', display: 'kry-a', assets: assets('kry-a') },
    { id: 'kry-b', display: 'kry-b', assets: assets('kry-b') },
  ];
  const fetchImpl = async (url) => {
    if (url.endsWith('/api/status')) return reply(200, { ok: true, itemsLoaded: true });
    if (url.includes('/api/log')) return reply(200, { lines: [], seq: 0 });
    if (url.endsWith('/api/items')) return reply(200, { items, itemCount: 2, assetCount: 600, collectionCount: 10 });
    return reply(404, {});
  };
  let view = null;
  let actions = null;
  const tool = initStacMonitor({
    viewer: {},
    publish: (next) => (view = next),
    connect: (next) => ((actions = next), () => {}),
    fetchImpl,
    saver: {},
    workspace: { open() {}, activate() {}, close() {} },
    index: { ensure: async () => {}, entries: () => [] },
    clock: {},
  });
  try {
    await tool.open();
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(view.items.length, 2);
    assert.equal(view.collapsed.size, 0, '600 assets: still all expanded');
    assert.equal(view.allExpanded, true);
    actions.stacExpand({ item: 'kry-a' });
    assert.deepEqual([...view.collapsed], ['kry-a']);
    assert.equal(view.allExpanded, false);
    actions.stacExpand({ all: true });
    assert.equal(view.collapsed.size, 0);
    actions.stacExpand({ all: false });
    assert.deepEqual([...view.collapsed].sort(), ['kry-a', 'kry-b']);
    // Ein Foto gewählt: der Knopf zeigt "Einzelphoto anzeigen"; ein Raster nicht.
    actions.stacSelect({ asset: 'kry-a::kry-a-0.tif' });
    assert.equal(view.photoCount, 0);
    actions.stacSelect({ asset: 'kry-a::kry-a-0.tif' });
    actions.stacSelect({ asset: 'ram-x::ram-x-ebo-photo.jpg' });
    assert.equal(view.photoCount, 1);
  } finally {
    tool.destroy();
  }
});

test('Fotos (JPG) erkennt die Auswahl, Raster und Punktwolken nicht', () => {
  assert.equal(isPhotoSelection('ram-2025-05-30t08093600::ram-2025-05-30t08093600-ebo-photo.jpg'), true);
  assert.equal(isPhotoSelection('ram-2025-05-30t08093600::thumbnail.jpg'), true);
  assert.equal(isPhotoSelection('kry-a::kry-a-dsm-raster.tif'), false);
  assert.equal(isPhotoSelection('kry-a::kry-a-pointcloud.copc.laz'), false);
});

const EBO_DESCRIPTION =
  'Area: BLATTEN, SourceReferenceSystem: (EPSG:2056) CH1903+, CameraSystem: Spiegelreflexkamera (Handkamera), Acquisition time: 2025-05-30T08:09:36.00, Commentary: Rapid Mapping Bergsturz Blatten - Befliegung vom 30.05.2025, Einzelbild Oblique - rapidData "ebo"';

test('Fotos: Art aus dem Dateinamen, Registertitel und Felder der Beschreibung', () => {
  assert.equal(photoKind('ram-2025-05-30t08093600-ebo-photo.jpg'), 'EBO');
  assert.equal(photoKind('ram-2025-05-30t08093600-ebn-photo.JPG'), 'EBN');
  assert.equal(photoKind('thumbnail.jpg'), '');
  assert.equal(photoTabTitle('ram-x-ebo-photo.jpg'), 'Single photo - EBO');
  assert.equal(photoTabTitle('ram-x-ebn-photo.jpg'), 'Single photo - EBN');
  assert.equal(photoTabTitle('thumbnail.jpg'), 'Thumbnail');
  // Mit der Aufnahmezeit (UTC), damit mehrere Register unterscheidbar sind.
  assert.equal(photoTabTitle('ram-x-ebo-photo.jpg', '2025-05-30T08:09:36Z'), 'Single photo - EBO 08:09:36');
  const fields = parseAssetDescription(EBO_DESCRIPTION);
  assert.equal(fields.Area, 'BLATTEN');
  assert.equal(fields.SourceReferenceSystem, '(EPSG:2056) CH1903+');
  assert.equal(fields.CameraSystem, 'Spiegelreflexkamera (Handkamera)');
  assert.equal(fields.Commentary, 'Rapid Mapping Bergsturz Blatten - Befliegung vom 30.05.2025, Einzelbild Oblique - rapidData "ebo"');
  assert.deepEqual(parseAssetDescription(''), {});
});

test('Zoom to Asset mit einem Foto: Register "Einzelphoto - EBO" mit Foto, Zeit und Punkt', async () => {
  const id = 'ram-2025-05-30t08093600';
  const key = `${id}-ebo-photo.jpg`;
  const href = `https://data.geo.admin.ch/ch.swisstopo.spezialbefliegungen/${id}/${key}`;
  const items = [{ id, display: id, assets: [{ key, ext: '.jpg', area: 'BLATTEN', status: '–', kind: 'none' }] }];
  const fetchImpl = async (url) => {
    if (url.endsWith('/api/status')) return reply(200, { ok: true, itemsLoaded: true });
    if (url.includes('/api/log')) return reply(200, { lines: [], seq: 0 });
    if (url.endsWith('/api/items')) return reply(200, { items, itemCount: 1, assetCount: 1, collectionCount: 1 });
    if (url.endsWith('/api/globe'))
      return reply(200, {
        items: [
          {
            id,
            geometry: { type: 'Point', coordinates: [7.865687, 46.441972] },
            properties: { datetime: '2025-05-30T08:09:36Z' },
            assets: { [key]: { href, type: 'image/jpeg', description: EBO_DESCRIPTION } },
          },
        ],
      });
    return reply(404, {});
  };
  const opened = [];
  let actions = null;
  const tool = initStacMonitor({
    viewer: {},
    publish: () => {},
    connect: (next) => ((actions = next), () => {}),
    fetchImpl,
    saver: {},
    workspace: { open: (tab) => opened.push(tab), activate() {}, close() {} },
    index: { ensure: async () => {}, entries: () => [] },
    clock: { seek: () => assert.fail('a photo does not move the timeline') },
  });
  try {
    await tool.open();
    await new Promise((resolve) => setTimeout(resolve, 30));
    actions.stacSelect({ asset: `${id}::${key}` });
    actions.stacZoomToAsset();
    await new Promise((resolve) => setTimeout(resolve, 30));
    const photoTab = opened.find((tab) => tab.kind === 'stac-photo');
    assert.ok(photoTab, 'the photo opens in its own tab');
    assert.equal(photoTab.id, 'stac-photo-ram-2025-05-30t08093600_ram-2025-05-30t08093600-ebo-photo_jpg');
    assert.equal(photoTab.title, 'Single photo - EBO 08:09:36');
    assert.equal(photoTab.photo.href, href);
    assert.equal(photoTab.photo.area, 'BLATTEN');
    assert.equal(photoTab.photo.camera, 'Spiegelreflexkamera (Handkamera)');
    assert.equal(photoTab.photo.time, '2025-05-30T08:09:36Z');
    // Punkt des Items in LV95 (Blatten VS): E 2'62x'xxx / N 1'14x'xxx.
    assert.ok(photoTab.photo.point.east > 2_620_000 && photoTab.photo.point.east < 2_640_000);
    assert.ok(photoTab.photo.point.north > 1_135_000 && photoTab.photo.point.north < 1_150_000);
  } finally {
    tool.destroy();
  }
});

test('Zoom to Asset: Ebene an, dann Dark Canvas für das gezeigte Asset; ohne eigene Ebene nicht', async () => {
  const id = 'kry-2025-09-06t12150000';
  const key = `${id}-dsm-raster.tif`;
  const items = [{ id, display: id, assets: [{ key, ext: '.tif', status: '–', kind: 'none' }, { key: 'thumbnail', ext: '.tif', status: '–', kind: 'none' }] }];
  const fetchImpl = async (url) => {
    if (url.endsWith('/api/status')) return reply(200, { ok: true, itemsLoaded: true });
    if (url.includes('/api/log')) return reply(200, { lines: [], seq: 0 });
    if (url.endsWith('/api/items')) return reply(200, { items, itemCount: 1, assetCount: 2, collectionCount: 1 });
    if (url.endsWith('/api/globe'))
      return reply(200, { items: [{ id, bbox: [8.0, 46.4, 8.1, 46.5], properties: { datetime: '2025-09-06T12:15:00Z' } }] });
    return reply(404, {});
  };
  const enabled = new Set();
  const dataManager = {
    layers: new Map([['ch-glamos-dsm-raster', { module: {} }]]),
    setEnabled: async (layerId, on) => (on ? enabled.add(layerId) : enabled.delete(layerId)),
    isEnabled: (layerId) => enabled.has(layerId),
  };
  const shown = [];
  let flights = 0;
  let actions = null;
  const tool = initStacMonitor({
    viewer: { camera: { flyTo: () => (flights += 1) } },
    dataManager,
    darkCanvas: { shown: (layerId) => shown.push([layerId, enabled.has(layerId)]) },
    publish: () => {},
    connect: (next) => ((actions = next), () => {}),
    fetchImpl,
    saver: {},
    workspace: { open() {}, activate() {}, close() {} },
    index: { ensure: async () => {}, entries: () => [] },
    clock: { seek() {} },
  });
  try {
    await tool.open();
    await new Promise((resolve) => setTimeout(resolve, 30));
    actions.stacSelect({ asset: `${id}::${key}` });
    actions.stacZoomToAsset();
    await waitFor(() => flights === 1);
    assert.deepEqual(shown, [['ch-glamos-dsm-raster', true]], 'erst die Ebene an, dann Dark Canvas');
    // Ein Asset ohne eigene Ebene: nur hinzoomen, kein Dark Canvas.
    actions.stacSelect({ all: false });
    actions.stacSelect({ asset: `${id}::thumbnail` });
    actions.stacZoomToAsset();
    await waitFor(() => flights === 2);
    assert.equal(shown.length, 1);
    // In der 2D-Projektion fährt die Karte hin, nicht die Globus-Kamera.
    const { setExtentZoom, setFlatMapState } = await import('../ui/zoomToLayer.js');
    const boxes = [];
    const off = setExtentZoom((box) => boxes.push(box));
    setFlatMapState(() => true);
    try {
      actions.stacZoomToAsset();
      await waitFor(() => boxes.length === 1);
      assert.deepEqual(boxes[0], [8.0, 46.4, 8.1, 46.5]);
      assert.equal(flights, 2);
    } finally {
      setFlatMapState(() => false);
      off();
    }
  } finally {
    tool.destroy();
  }
});

test('Zoom to Asset: ein Asset, bis zu 6 Fotos, sonst ein Hinweis neben dem Knopf', () => {
  const photo = (i) => `ram-${i}::ram-${i}-ebo-photo.jpg`;
  assert.deepEqual(zoomPlan(new Set(['kry-a::kry-a-dsm-raster.tif'])), { kind: 'asset' });
  assert.deepEqual(zoomPlan(new Set([photo(1)])), { kind: 'photos' });
  assert.deepEqual(zoomPlan(new Set([1, 2, 3, 4, 5, 6].map(photo))), { kind: 'photos' });
  assert.deepEqual(zoomPlan(new Set([1, 2, 3, 4, 5, 6, 7].map(photo))), { kind: 'note', note: 'At most 6 single photos at a time.' });
  assert.deepEqual(zoomPlan(new Set(['kry-a::a.tif', 'kry-b::b.tif'])), { kind: 'note', note: 'Please select only one asset.' });
  // Gemischt (Foto und Raster): wie mehrere Assets.
  assert.deepEqual(zoomPlan(new Set([photo(1), 'kry-a::a.tif'])), { kind: 'note', note: 'Please select only one asset.' });
  assert.deepEqual(zoomPlan(new Set()), { kind: 'note', note: 'Please select an asset.' });
});

test('Zoom to Asset mit zwei Fotos: zwei Register; mit zwei Rastern: Hinweis neben dem Knopf', async () => {
  const ids = ['ram-2025-05-30t08093600', 'ram-2025-05-30t08094300'];
  const key = (id) => `${id}-ebo-photo.jpg`;
  const items = ids.map((id) => ({ id, display: id, assets: [{ key: key(id), ext: '.jpg', status: '–', kind: 'none' }, { key: `${id}-dsm-raster.tif`, ext: '.tif', status: '–', kind: 'none' }] }));
  const fetchImpl = async (url) => {
    if (url.endsWith('/api/status')) return reply(200, { ok: true, itemsLoaded: true });
    if (url.includes('/api/log')) return reply(200, { lines: [], seq: 0 });
    if (url.endsWith('/api/items')) return reply(200, { items, itemCount: 2, assetCount: 4, collectionCount: 2 });
    if (url.endsWith('/api/globe'))
      return reply(200, {
        items: ids.map((id, i) => ({
          id,
          geometry: { type: 'Point', coordinates: [7.8657, 46.442] },
          properties: { datetime: `2025-05-30T08:09:${['36', '43'][i]}Z` },
          assets: { [key(id)]: { href: `https://x/${key(id)}`, type: 'image/jpeg', description: '' } },
        })),
      });
    return reply(404, {});
  };
  const opened = [];
  let view = null;
  let actions = null;
  const tool = initStacMonitor({
    viewer: {},
    publish: (next) => (view = next),
    connect: (next) => ((actions = next), () => {}),
    fetchImpl,
    saver: {},
    workspace: { open: (tab) => opened.push(tab), activate() {}, close() {} },
    index: { ensure: async () => {}, entries: () => [] },
    clock: {},
  });
  try {
    await tool.open();
    await new Promise((resolve) => setTimeout(resolve, 30));
    for (const id of ids) actions.stacSelect({ asset: `${id}::${key(id)}` });
    assert.equal(view.photoCount, 2);
    actions.stacZoomToAsset();
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.deepEqual(
      opened.filter((tab) => tab.kind === 'stac-photo').map((tab) => tab.title),
      ['Single photo - EBO 08:09:36', 'Single photo - EBO 08:09:43'],
    );
    assert.equal(view.zoomNote, '');
    // Zwei Raster: kein Register, der Hinweis steht neben dem Knopf.
    actions.stacSelect({ all: false });
    for (const id of ids) actions.stacSelect({ asset: `${id}::${id}-dsm-raster.tif` });
    actions.stacZoomToAsset();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(view.zoomNote, 'Please select only one asset.');
    // Eine neue Auswahl nimmt den Hinweis weg.
    actions.stacSelect({ asset: `${ids[0]}::${ids[0]}-dsm-raster.tif` });
    assert.equal(view.zoomNote, '');
  } finally {
    tool.destroy();
  }
});

test('Mehrere STAC-Monitore: nummeriert, je eigene Auswahl, alle schliessen; Nummern wieder ab 1', async () => {
  const items = [{ id: 'kry-a', display: 'kry-a', assets: [{ key: 'kry-a-0.tif', ext: '.tif', status: '–', kind: 'none' }] }];
  const fetchImpl = async (url) => {
    if (url.endsWith('/api/status')) return reply(200, { ok: true, itemsLoaded: true });
    if (url.includes('/api/log')) return reply(200, { lines: [], seq: 0 });
    if (url.endsWith('/api/items')) return reply(200, { items, itemCount: 1, assetCount: 1, collectionCount: 1 });
    return reply(404, {});
  };
  // Register wie ui/stores/workspace.js: schliessen ruft onClose.
  const tabs = new Map();
  const workspace = {
    active: null,
    open(tab) {
      tabs.set(tab.id, tab);
      this.active = tab.id;
    },
    activate(id) {
      this.active = id;
    },
    close(id) {
      const tab = tabs.get(id);
      tabs.delete(id);
      if (this.active === id) this.active = null;
      tab?.onClose?.();
    },
  };
  let view = null;
  let actions = null;
  const tool = initStacMonitor({
    viewer: {},
    publish: (next) => (view = next),
    connect: (next) => ((actions = next), () => {}),
    fetchImpl,
    saver: {},
    workspace,
    index: { ensure: async () => {}, entries: () => [] },
    clock: {},
  });
  try {
    await tool.open();
    actions.newStacMonitor();
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.deepEqual(view.monitors.map((monitor) => monitor.title), ['STAC - Item/Asset 1', 'STAC - Item/Asset 2']);
    assert.deepEqual([...tabs.keys()], ['stac-monitor', 'stac-monitor-2']);
    // Auswahl nur im genannten Register.
    actions.stacSelect('stac-monitor-2', { asset: 'kry-a::kry-a-0.tif' });
    assert.equal(view.instances['stac-monitor-2'].selectedCount, 1);
    assert.equal(view.instances['stac-monitor'].selectedCount, 0);
    // Ein Register schliessen, dann ein neues: die freie Nummer 1.
    actions.closeStacMonitor('stac-monitor');
    assert.deepEqual(view.monitors.map((monitor) => monitor.title), ['STAC - Item/Asset 2']);
    actions.newStacMonitor();
    assert.deepEqual(view.monitors.map((monitor) => monitor.title).sort(), ['STAC - Item/Asset 1', 'STAC - Item/Asset 2']);
    actions.closeAllStacMonitors();
    assert.equal(view, null);
    assert.equal(tabs.size, 0);
  } finally {
    tool.destroy();
  }
});
