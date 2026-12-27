import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { initSwipeTool } from './swipeTool.js';
import { swipeSideOf } from './swipeSides.js';
import { lv95ToWgs84 } from '../data/lv95.js';

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

function setup() {
  const [lon, lat] = lv95ToWgs84(2600000, 1200000);
  const ring = [[lon - 0.01, lat - 0.01, lon + 0.01, lat - 0.01, lon + 0.01, lat + 0.01, lon - 0.01, lat + 0.01, lon - 0.01, lat - 0.01]];
  const far = [[lon + 1, lat + 1, lon + 1.01, lat + 1, lon + 1.01, lat + 1.01, lon + 1, lat + 1, lon + 1, lat + 1]];
  const entry = (id, year, footprint, products) => ({
    id,
    group: id.slice(0, 3),
    time: Date.UTC(year, 7, 1),
    bbox: [lon - 0.01, lat - 0.01, lon + 0.01, lat + 0.01],
    area: 'WEISSMIES',
    footprint,
    ...Object.fromEntries(products.map((product) => [product, `mem://${id}-${product}.tif`])),
  });
  const entries = [
    entry('kry-2025-09-06t11260000', 2025, ring, ['hillshade', 'dsmRaster', 'dop']),
    entry('kry-2016-08-26t11400000', 2016, ring, ['hillshade', 'dop']),
    entry('ram-2024-06-01t09000000', 2024, ring, ['hillshade', 'qdop']),
    // Ausserhalb des Ausschnitts.
    entry('kry-2020-09-14t10020000', 2020, far, ['hillshade', 'dop']),
  ];
  const added = [];
  const imageryLayers = {
    get length() {
      return added.length;
    },
    get: (i) => added[i],
    add: (layer, at) => (at === undefined ? added.push(layer) : added.splice(at, 0, layer)),
    contains: (layer) => added.includes(layer),
    remove: (layer) => added.splice(added.indexOf(layer), 1),
    indexOf: (layer) => added.indexOf(layer),
    raiseToTop() {},
    isDestroyed: () => false,
  };
  const [west, south] = lv95ToWgs84(2599000, 1199000);
  const [east, north] = lv95ToWgs84(2601000, 1201000);
  const viewer = {
    camera: {
      computeViewRectangle: () => Cesium.Rectangle.fromDegrees(west, south, east, north),
      moveEnd: { addEventListener: () => () => {} },
    },
    scene: { requestRender() {}, splitPosition: 0.5, canvas: { clientWidth: 800 } },
    imageryLayers,
  };
  const on = new Set();
  const layerListeners = new Set();
  const dataManager = {
    isEnabled: (id) => on.has(id),
    subscribe: (fn) => (layerListeners.add(fn), () => layerListeners.delete(fn)),
  };
  const toggle = (id, enabled) => {
    if (enabled) on.add(id);
    else on.delete(id);
    for (const fn of layerListeners) fn({ type: 'visibility', layerId: id, enabled });
  };
  let view = null;
  const tool = initSwipeTool({
    viewer,
    dataManager,
    publish: (next) => (view = next),
    connect: () => () => {},
    index: { ensure: async () => {}, entries: () => entries, status: () => ({ loading: false }) },
    fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) }),
  });
  return { tool, toggle, layerListeners, get view() { return view; } };
}

test('Swipe: nur Assets der eingeschalteten Layer, alle Jahre im Ausschnitt', async () => {
  const s = setup();
  await s.tool.open();
  // Kein Layer an: nur Basemap und SWISSIMAGE, mit Hinweis.
  assert.deepEqual(s.view.options.map((option) => option.id), ['none', 'swissimage']);
  assert.match(s.view.message, /Contents Pane/);

  // GLAMOS DSM-Hillshade und GLAMOS DOP an.
  s.toggle('ch-glamos-dsm', true);
  s.toggle('ch-glamos-dop', true);
  await settle();
  const ids = s.view.options.map((option) => option.id);
  assert.deepEqual(ids, [
    'none',
    'swissimage',
    'kry-2025-09-06t11260000|hillshade',
    'kry-2016-08-26t11400000|hillshade',
    'kry-2025-09-06t11260000|dop',
    'kry-2016-08-26t11400000|dop',
  ]);
  const label = s.view.options.find((option) => option.id === 'kry-2016-08-26t11400000|dop').label;
  assert.match(label, /2016 · WEISSMIES · GLAMOS · kry-2016-08-26t11400000$/);
  // Vorgabe: die zwei obersten Layer gegeneinander.
  const sides = () => Object.fromEntries(s.view.live.map(({ id, left, right }) => [id, [left, right]]));
  assert.deepEqual(sides(), { 'ch-glamos-dsm': [true, false], 'ch-glamos-dop': [false, true] });
  assert.deepEqual([s.view.left, s.view.right], ['none', 'none']);

  // Beliebige Kombination je Seite; was nirgends angehakt ist, ist ausgeblendet.
  assert.equal(swipeSideOf('ch-glamos-dsm'), 'left');
  assert.equal(swipeSideOf('ch-glamos-dop'), 'right');
  assert.equal(swipeSideOf('nicht-verwaltet'), 'both');
  s.tool.update({ swap: true });
  assert.equal(swipeSideOf('ch-glamos-dsm'), 'right');
  s.tool.update({ rightLayer: { id: 'ch-glamos-dsm', on: false }, left: 'kry-2025-09-06t11260000|dop' });
  assert.equal(swipeSideOf('ch-glamos-dsm'), 'none');
  assert.equal(s.view.left, 'kry-2025-09-06t11260000|dop');

  // DOP aus: seine Assets fallen weg, die linke Seite wird leer.
  s.toggle('ch-glamos-dop', false);
  await settle();
  assert.ok(!s.view.options.some((option) => option.id.endsWith('|dop')));
  assert.equal(s.view.left, 'none');

  // RM DSM-Hillshade: Rapid Mapping kommt dazu (RM in der Beschriftung).
  s.toggle('ch-rm-dsm', true);
  await settle();
  const rm = s.view.options.find((option) => option.id === 'ram-2024-06-01t09000000|hillshade');
  assert.match(rm.label, /2024 · WEISSMIES · RM · ram-2024-06-01t09000000$/);

  s.tool.destroy();
  assert.equal(swipeSideOf('ch-glamos-dsm'), 'both', 'closing frees every layer');
  assert.equal(s.layerListeners.size, 0, 'closing unsubscribes from the layers');
});
