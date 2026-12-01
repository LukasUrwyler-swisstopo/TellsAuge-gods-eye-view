// DOP-8BIT: Umschalter "Bänder: RGB | NRG". NRG geht nur mit den 4-Band-
// Mosaiken (…-rgbn-mosaic.tif, ab 2026); 3-Band-Mosaike (bis und mit 2025)
// bleiben RGB, mit kurzer Meldung (einmal je Jahr) und Hinweis in der Zeile.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSpecialFlightRasterLayer, isFourBandDop } from './rasterLayer.js';
import { SPECIAL_FLIGHT_LAYERS, describeSpecialFlight } from './model.js';

const layerOf = (id) => SPECIAL_FLIGHT_LAYERS.find((layer) => layer.id === id);
const item = (id, iso, mosaic) => ({
  id,
  bbox: [7.4, 46.9, 7.5, 47.0],
  properties: { datetime: iso },
  assets: { [`${id}-${mosaic}`]: { href: `https://x/${id}-${mosaic}` } },
});
const FLIGHTS = [
  describeSpecialFlight(item('kry-2025-08-01t10000000', '2025-08-01T10:00:00Z', 'rgb-mosaic.tif')),
  describeSpecialFlight(item('kry-2026-08-19t10195100', '2026-08-19T10:19:51Z', 'rgbn-mosaic.tif')),
];

/** Ebene mit Doubles für Verzeichnis, Zeitachse und Bildebenen-Sammlung. */
function setup(id = 'ch-glamos-dop', at = '2025-09-01T00:00:00Z') {
  let now = Date.parse(at);
  const clockListeners = [];
  const clock = {
    register: () => () => {},
    hold: () => () => {},
    subscribe: (fn) => {
      clockListeners.push(fn);
      return () => {};
    },
    isLive: () => false,
    now: () => now,
    wallNow: () => Date.now(),
    seek: () => {},
    coverageChanged: () => {},
  };
  const index = {
    entries: () => FLIGHTS,
    status: () => ({ ready: true, loading: false, pagesDone: 0, error: null }),
    ensure: async () => {},
    subscribe: () => () => {},
  };
  const layers = [];
  const collection = {
    get length() {
      return layers.length;
    },
    get: (i) => layers[i],
    add: (layer, i = layers.length) => layers.splice(i, 0, layer),
    contains: (layer) => layers.includes(layer),
    remove: (layer) => {
      layers.splice(layers.indexOf(layer), 1);
      return true;
    },
    isDestroyed: () => false,
  };
  const toasts = [];
  const module = createSpecialFlightRasterLayer(layerOf(id), {
    index,
    clock,
    host: () => ({ collection, kind: 'globe' }),
    fetchImpl: async () => {
      throw new Error('kein Netz im Test');
    },
    createCanvas: () => ({ getContext: () => null }),
  });
  module.setNotifier((text) => toasts.push(text));
  module.init({ scene: { requestRender() {} } });
  return {
    module,
    layers,
    toasts,
    /** Zeitachse auf ein anderes Datum. */
    seek(iso) {
      now = Date.parse(iso);
      for (const fn of clockListeners) fn();
    },
  };
}

test('4 Bänder am Dateinamen: …-rgbn-mosaic.tif ja, …-rgb-mosaic.tif nein', () => {
  assert.equal(isFourBandDop('https://x/kry-2026-x-rgbn-mosaic.tif'), true);
  assert.equal(isFourBandDop('https://x/kry-2025-x-rgb-mosaic.tif'), false);
  assert.equal(isFourBandDop(null), false);
});

test('DOP-8BIT: RGB | NRG; NRG bei 3-Band-DOP (2025) meldet kurz und bleibt RGB', () => {
  const t = setup();
  t.module.enable();
  const first = t.layers[0];
  assert.ok(first, 'Mosaik eingehängt');
  let controls = t.module.getRowControls();
  assert.deepEqual(
    controls.segmented.options.map((o) => [o.label, o.active]),
    [
      ['RGB', true],
      ['NRG', false],
    ],
  );
  assert.equal(controls.info, undefined);
  assert.deepEqual(t.module.getParams(), { opacity: 1, bands: 'rgb' });

  assert.equal(t.module.setParams({ bands: 'nrg' }), true);
  assert.equal(t.toasts.length, 1);
  assert.match(t.toasts[0], /3-band RGB DOPs .*2025.*RGB/);
  controls = t.module.getRowControls();
  assert.equal(controls.segmented.options.find((o) => o.id === 'bands-nrg').active, true);
  assert.match(controls.info, /3-band/);
  assert.equal(t.layers.length, 1);
  assert.notEqual(t.layers[0], first, 'mit der neuen Wahl neu aufgebaut');

  t.module.setParams({ bands: 'nrg' });
  assert.equal(t.toasts.length, 1, 'gleiche Wahl: keine zweite Meldung');

  // 2026: 4-Band-Mosaik, NRG möglich – kein Hinweis, keine Meldung.
  t.seek('2026-09-01T00:00:00Z');
  assert.equal(t.module.getRowControls().info, undefined);
  assert.equal(t.toasts.length, 1);
  // Zurück nach 2025: wieder kurz gemeldet.
  t.seek('2025-09-01T00:00:00Z');
  assert.equal(t.toasts.length, 2);

  t.module.setParams({ bands: 'rgb' });
  assert.equal(t.module.getRowControls().info, undefined);
  assert.equal(t.toasts.length, 2);
  t.module.disable();
  assert.equal(t.layers.length, 0);
});

test('NRG ab 2026 gewählt: keine Meldung; nur DOP-8BIT hat den Umschalter', () => {
  const t = setup('ch-rm-dop', '2026-09-01T00:00:00Z');
  t.module.enable();
  // Rapid Mapping hat in diesem Verzeichnis keine Befliegung: kein Hinweis zu NRG.
  t.module.setParams({ bands: 'nrg' });
  assert.equal(t.toasts.length, 0);
  const glamos = setup('ch-glamos-dop', '2026-09-01T00:00:00Z');
  glamos.module.enable();
  glamos.module.setParams({ bands: 'nrg' });
  assert.equal(glamos.toasts.length, 0);
  assert.equal(glamos.module.getRowControls().info, undefined);

  const quick = setup('ch-rm-qdop');
  assert.equal(quick.module.setParams({ bands: 'nrg' }), true, 'gespeicherte Wahl angenommen');
  assert.equal(quick.module.getRowControls().segmented, null);
  assert.deepEqual(quick.module.getParams(), { opacity: 1 });
  const dsm = setup('ch-glamos-dsm-raster');
  assert.equal(dsm.module.setParams({ bands: 'nrg' }), false);
  assert.equal(dsm.module.getRowControls().segmented, null);
});
