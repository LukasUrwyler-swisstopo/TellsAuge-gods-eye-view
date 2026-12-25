// Rapid Mapping ▸ DSM-DIFF: Assets "…-dsm-diff.tif" (nur Auftrag "ram"), unter
// DSM-Raster, mit derselben Symbologie wie die temporären DSM-DIFF.
import test from 'node:test';
import assert from 'node:assert/strict';
import { colorizeDiffs, createSpecialFlightRasterLayer, maskImplausibleDiffs } from './rasterLayer.js';
import { SPECIAL_FLIGHT_LAYERS, assetProduct, describeSpecialFlight, flightsOf, layerForAsset } from './model.js';
import { DEFAULT_DIFF_OPACITY, diffColor, diffLegend } from '../../geoprocessing/dsmDiffLayer.js';

const ID = 'ram-2025-05-30t08090000';
const item = (id, assets) => ({
  id,
  bbox: [7.75, 46.37, 7.85, 46.43],
  properties: { datetime: '2025-05-30T08:09:00Z' },
  assets: Object.fromEntries(assets.map((suffix) => [`${id}-${suffix}`, { href: `https://x/${id}-${suffix}` }])),
});

test('Ebene "DSM-DIFF" nur bei Rapid Mapping, direkt unter DSM-Raster', () => {
  const ids = SPECIAL_FLIGHT_LAYERS.map((layer) => layer.id);
  assert.equal(ids.indexOf('ch-rm-dsm-diff'), ids.indexOf('ch-rm-dsm-raster') + 1);
  const layer = SPECIAL_FLIGHT_LAYERS.find((entry) => entry.id === 'ch-rm-dsm-diff');
  assert.equal(layer.group, 'ram');
  assert.equal(layer.product, 'dsmDiff');
  assert.equal(layer.panelName, 'DSM-DIFF');
  assert.equal(SPECIAL_FLIGHT_LAYERS.filter((entry) => entry.product === 'dsmDiff').length, 1, 'kein GLAMOS-DSM-DIFF');
});

test('Asset "…-dsm-diff.tif": Produkt, Ebene und Verzeichniseintrag', () => {
  assert.equal(assetProduct(`${ID}-dsm-diff.tif`), 'dsmDiff');
  assert.equal(layerForAsset(ID, `${ID}-dsm-diff.tif`)?.id, 'ch-rm-dsm-diff');
  assert.equal(layerForAsset('kry-2025-08-01t10000000', 'kry-2025-08-01t10000000-dsm-diff.tif'), null);
  const flight = describeSpecialFlight(item(ID, ['dsm-diff.tif', 'dsm-raster.tif']));
  assert.equal(flight.dsmDiff, `https://x/${ID}-dsm-diff.tif`);
  const layer = SPECIAL_FLIGHT_LAYERS.find((entry) => entry.id === 'ch-rm-dsm-diff');
  assert.equal(flightsOf([flight], layer).length, 1);
  // Nur die Differenz: das Item zählt trotzdem.
  assert.ok(describeSpecialFlight(item(ID, ['dsm-diff.tif'])));
  assert.equal(describeSpecialFlight(item(ID, ['dsm-raster.tif'])).dsmDiff, null);
});

test('Farben wie die temporären DSM-DIFF; |Δh| < 1 m, NoData und Unplausibles durchsichtig', () => {
  const values = maskImplausibleDiffs(Float32Array.from([0, 0.5, -1.5, 3, -60, 120, Number.NaN, -3.4e38, 5000]));
  assert.ok(Number.isNaN(values[7]) && Number.isNaN(values[8]), 'NoData (−3.4e38) und ±5000 m maskiert');
  const rgba = colorizeDiffs(values);
  const pixel = (i) => [...rgba.slice(i * 4, i * 4 + 4)];
  assert.deepEqual(pixel(0), [0, 0, 0, 0]);
  assert.deepEqual(pixel(1), [0, 0, 0, 0]);
  assert.deepEqual(pixel(2), [...diffColor(-1.5), 255]);
  assert.deepEqual(pixel(3), [...diffColor(3), 255]);
  assert.deepEqual(pixel(4), [...diffColor(-60), 255], 'tief: dunkelrot');
  assert.deepEqual(pixel(5), [...diffColor(120), 255], 'hoch: dunkelgrün');
  assert.deepEqual(pixel(6), [0, 0, 0, 0]);
  assert.ok(pixel(4)[0] > pixel(4)[1], 'Abtrag rot');
  assert.ok(pixel(5)[1] > pixel(5)[0], 'Ablagerung grün');
});

test('Zeile: Legende und Transparenz wie die temporären DSM-DIFF (deckend, Transparenz 0 %)', () => {
  const layer = SPECIAL_FLIGHT_LAYERS.find((entry) => entry.id === 'ch-rm-dsm-diff');
  const module = createSpecialFlightRasterLayer(layer, {
    index: {
      entries: () => [describeSpecialFlight(item(ID, ['dsm-diff.tif']))],
      status: () => ({ ready: true, loading: false, pagesDone: 0, error: null }),
      ensure: async () => {},
      subscribe: () => () => {},
    },
    clock: {
      register: () => () => {},
      hold: () => () => {},
      subscribe: () => () => {},
      isLive: () => false,
      now: () => Date.parse('2025-06-01T00:00:00Z'),
      wallNow: () => Date.now(),
      seek: () => {},
      coverageChanged: () => {},
    },
    host: () => ({ collection: null, kind: 'none' }),
  });
  assert.equal(module.getParams().opacity, DEFAULT_DIFF_OPACITY);
  const controls = module.getRowControls();
  assert.deepEqual(controls.legend, diffLegend());
  assert.equal(controls.slider.label, 'Transparency');
  assert.equal(controls.slider.value, 0, 'Vorgabe: Transparenz 0 %');
  assert.deepEqual(controls.slider.params(40), { opacity: 0.6 });
  assert.equal(controls.segmented, null, 'keine Bänder-Wahl');
  assert.match(controls.infoTitle, /lower than before.*higher/);
  assert.equal(module.setParams({ opacity: 0.6 }), true);
  assert.equal(module.getRowControls().slider.value, 40);
});
