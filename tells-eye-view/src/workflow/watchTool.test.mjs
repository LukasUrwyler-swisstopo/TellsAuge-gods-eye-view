// Neue Befliegungen: Gebiet merken, Neues melden, Fehler nicht als "nichts Neues" ausgeben.
import test from 'node:test';
import assert from 'node:assert/strict';
import { describeSpecialFlight } from '../layers/swissSpecialFlights/model.js';
import { WATCH_KEY, createWatchTool } from './watchTool.js';

function setup() {
  const items = { 'ch.swisstopo.swissalti3d': ['swissalti3d_2019_2645-1140'] };
  const out = { toasts: [], view: null, urls: [], offline: false };
  const store = new Map();
  let clock = 1_000_000_000_000;
  // Wie flightIndex.js: das Gemerkte bleibt, bis es neu gelesen wird.
  const stac = { entries: [], held: [], builtAt: 0, error: null };
  const ctx = {
    annotations: { list: () => [], release() {}, show() {} },
    index: {
      entries: () => stac.held,
      ensure: async () => {},
      status: () => ({ loading: false, error: stac.error }),
      summary: () => ({ builtAt: stac.builtAt }),
      refresh: async () => {
        if (!stac.error) Object.assign(stac, { held: [...stac.entries], builtAt: clock });
      },
    },
    area: () => ({ wgs84: [8.0, 46.4, 8.05, 46.45], lv95: null }),
    publish: (_id, view) => (out.view = view),
    toast: (text) => out.toasts.push(text),
    flyToBbox() {},
    fetchImpl: async (url) => {
      out.urls.push(url);
      if (out.offline) throw new Error('offline');
      const collection = new URL(url).searchParams.get('collections');
      return { ok: true, json: async () => ({ features: (items[collection] ?? []).map((id) => ({ id, properties: {} })), links: [] }) };
    },
  };
  const storage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) };
  const tool = createWatchTool(ctx, { storage, now: () => clock, autoStart: false });
  return { tool, out, items, stac, store, tick: (ms) => (clock += ms), stored: () => JSON.parse(store.get(WATCH_KEY)) };
}

test('Gebiet beobachten: Vorhandenes gilt als bekannt, Neues wird gemeldet und gezählt', async () => {
  const { tool, out, items, stored } = setup();
  tool.open();
  tool.field('name', 'Aletsch');
  await tool.action('compute');
  assert.equal(out.view.message.kind, 'ok');
  assert.match(out.view.message.text, /2019 · swissALTI3D/);
  assert.equal(await tool.action('check'), 0);
  assert.equal(out.toasts.length, 0);
  items['ch.swisstopo.swissalti3d'].push('swissalti3d_2025_2645-1140', 'swissalti3d_2025_2646-1140');
  assert.equal(await tool.action('check'), 1);
  assert.match(out.toasts[0], /Aletsch/);
  assert.equal(out.view.badge, 1);
  assert.match(out.view.list.items[0].subtitle, /2025 · swissALTI3D/);
  assert.equal(await tool.action('check'), 0, 'nur einmal gemeldet');
  assert.equal(out.view.badge, 1, 'bleibt, bis es gesehen ist');
  tool.action('seen', stored()[0].id);
  assert.equal(out.view.badge, 0);
  // Angefragt wird nur ein Rechteck, nie der Name.
  assert.ok(out.urls.every((url) => url.startsWith('https://data.geo.admin.ch/') && !url.includes('Aletsch')));
});

test('Ohne Netz: Fehler steht beim Gebiet, der letzte gute Stand bleibt', async () => {
  const { tool, out, tick, stored } = setup();
  tool.open();
  await tool.action('compute');
  const { checked, known } = stored()[0];
  tick(1e9);
  out.offline = true;
  await tool.action('check');
  assert.match(out.view.list.items[0].subtitle, /offline/);
  assert.equal(stored()[0].checked, checked);
  assert.deepEqual(stored()[0].known, known);
});

test('Neue Spezialbefliegung: auch die selbständige Prüfung liest das STAC-Verzeichnis neu', async () => {
  const { tool, out, stac, tick, stored } = setup();
  const flight = (id, date, products) => describeSpecialFlight({ id, bbox: [8.0, 46.4, 8.05, 46.45], geometry: { type: 'Polygon', coordinates: [[[8, 46.4], [8.05, 46.4], [8.05, 46.45], [8, 46.45], [8, 46.4]]] }, properties: { datetime: date }, assets: Object.fromEntries(products.map((name) => [`${id}-${name}`, { href: `https://data.geo.admin.ch/x/${id}/${id}-${name}` }])) });
  stac.entries = [flight('kry-2025-09-06t12150000', '2025-09-06T12:15:00Z', ['dsm-raster.tif'])];
  tool.open();
  tool.field('national', false);
  await tool.action('compute');
  assert.equal(stored()[0].known.length, 1);
  // Einen Tag später steht eine neue im STAC, zuerst nur mit Orthofoto.
  tick(86_400_000);
  stac.entries = [...stac.entries, flight('kry-2026-09-01t10000000', '2026-09-01T10:00:00Z', ['rgbn-mosaic.tif'])];
  assert.equal(await tool.check(), 1);
  assert.match(out.view.list.items[0].subtitle, /2026-09-01.*DOP/);
  // Das nachgelieferte Oberflächenmodell derselben Befliegung meldet sich auch.
  tick(86_400_000);
  stac.entries[1] = flight('kry-2026-09-01t10000000', '2026-09-01T10:00:00Z', ['rgbn-mosaic.tif', 'dsm-raster.tif']);
  assert.equal(await tool.check(), 1);
  // STAC nicht erreichbar: Fehler, nicht "nichts Neues".
  tick(86_400_000);
  stac.error = 'request failed (503)';
  assert.equal(await tool.check(), 0);
  assert.equal(out.view.message.kind, 'error');
  assert.match(out.view.message.text, /503/);
});
