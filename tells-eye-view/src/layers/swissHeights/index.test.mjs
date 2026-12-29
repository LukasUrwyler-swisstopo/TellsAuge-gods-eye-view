import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultSource, layerRasters } from '../../gisTools/rasterSources.js';
import { needsZoom, tooCoarse } from '../../import/styledRaster.js';
import { HEIGHT_PRODUCTS, MOSAIC_FRAME, createHeightMosaic } from '../../data/swissHeightMosaic.js';
import { decodeTerrarium, overviewRgba, overviewTiles } from './overview.js';
import { SWISS_HEIGHT_LAYERS, createSwissHeightLayer, nextRange, paintHeightTile } from './index.js';

test('nextRange: folgt erst einer deutlichen Änderung', () => {
  assert.deepEqual(nextRange(null, [400, 900]), [400, 900]);
  const now = [400, 900];
  assert.equal(nextRange(now, [410, 930]), now);
  assert.deepEqual(nextRange(now, [400, 1200]), [400, 1200]);
  assert.equal(nextRange(now, null), now);
  assert.deepEqual(nextRange(null, [500, 500]), [499.5, 500.5], 'ebene Fläche');
});

/** Ein Mosaik mit einer Ebene: Höhe = (Ost − 2 600 000) / 10. */
const plane = () => {
  const { cog } = createHeightMosaic(HEIGHT_PRODUCTS.dtm, {});
  return {
    cog,
    loadWindow: async (level) => {
      const res = HEIGHT_PRODUCTS.dtm.resolutions[level];
      return { res, failed: null, empty: false, pixel: (col) => (MOSAIC_FRAME.west + (col + 0.5) * res - 2_600_000) / 10 };
    },
  };
};

test('paintHeightTile: Farben nach Höhe, ausserhalb der Schweiz nichts', async () => {
  // Bern, Stufe 16; Ost ≈ 2 600 000 … 2 600 400.
  const n = 2 ** 16;
  const x = Math.floor(((7.44 + 180) / 360) * n);
  const lat = (46.95 * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2) * n);
  const rgba = await paintHeightTile(plane(), { ramp: 'grey', invert: false, shade: 0 }, [-100, 100], x, y, 16);
  const mean = (col) => Array.from({ length: 256 }, (_, row) => rgba[(row * 256 + col) * 4]).reduce((a, b) => a + b) / 256;
  assert.ok(rgba[3] === 255 && mean(250) > mean(5), 'nach Osten steigend');
  assert.equal(await paintHeightTile(plane(), { ramp: 'grey', invert: false, shade: 0 }, [0, 1], 0, 0, 16), null);
});

test('beide Höhenmodelle stehen den Werkzeugen immer zuoberst zur Wahl, auch ausgeschaltet', () => {
  const layers = SWISS_HEIGHT_LAYERS.map((descriptor) => createSwissHeightLayer(descriptor));
  const dataManager = { layers: new Map(layers.map((layer) => [layer.id, { module: layer }])), isEnabled: (id) => id === layers[0].id };
  const imports = { list: () => [{ id: 'x', name: 'Mein DSM', kind: 'cog' }], sourceOf: () => ({ cog: { bits: 32 }, product: 'dsmRaster', bands: 1, bbox: [7.4, 46.9, 7.5, 47] }) };
  const { front } = layerRasters({ dataManager, imports, view: [7.4, 46.9, 7.5, 47] });
  assert.deepEqual(front.map((entry) => [entry.label, entry.kind, entry.heights]), [['swissSURFACE3D DSM-Raster', 'import', true], ['swissALTI3D DTM-Raster', 'import', true], ['Mein DSM', 'import', true]]);
  assert.deepEqual(front.map((entry) => entry.enabled), [false, true, undefined]);
  assert.equal(front[0].source.layerId, 'ch-swisssurface3d-raster');
  // Vorgewählt ist ein eigenes Raster, sonst der oberste Eintrag.
  assert.equal(defaultSource(front).id, 'import:x');
  assert.equal(defaultSource(front.slice(0, 2)).id, 'layer:ch-swisssurface3d-raster');
  assert.equal(layerRasters({ dataManager, view: [2, 48, 3, 49] }).front.length, 0, 'nicht im Ausschnitt');
});

test('der Layer nimmt nur gültige Einstellungen an und beschreibt seinen Export', () => {
  const layer = createSwissHeightLayer(SWISS_HEIGHT_LAYERS[1]);
  assert.equal(layer.setParams({ opacity: 'x' }), false);
  assert.ok(layer.setParams({ ramp: 'viridis', invert: 'true', stretch: 'country', shade: 0.2, opacity: 0.5 }));
  assert.deepEqual(layer.getParams(), { opacity: 0.5, ramp: 'viridis', invert: true, stretch: 'country', shade: 0.2 });
  layer.setParams({ stretch: 'quatsch' });
  assert.equal(layer.getParams().stretch, 'country');
  const descriptor = layer.rasterExport();
  assert.ok(descriptor.viewOnly && descriptor.raster.heights && descriptor.sourceEpsg === 2056);
  layer.destroy();
});

test('das Mosaik begrenzt die Kartenkacheln selbst', () => {
  const { cog } = createHeightMosaic(HEIGHT_PRODUCTS.dtm, {});
  assert.ok(needsZoom(cog));
  assert.equal(tooCoarse(cog.levels.at(-1), 6.5), false);
  assert.equal(tooCoarse(cog.levels.at(-1), 13), true);
});

test('Übersicht: Höhen aus terrarium-Kacheln, Farbe mal Relief, leer ohne Relief', () => {
  const heights = decodeTerrarium(Uint8ClampedArray.from([128, 100, 128, 255, 139, 184, 0, 255]));
  assert.deepEqual([...heights], [100.5, 3000]);
  const relief = Uint8ClampedArray.from([204, 204, 204, 255, 0, 0, 0, 0]);
  const rgba = overviewRgba(heights, relief, { ramp: 'grey', invert: false, shade: 0.5 }, [0, 201]);
  const plain = overviewRgba(heights, relief, { ramp: 'grey', invert: false, shade: 0 }, [0, 201]);
  assert.deepEqual([...rgba.slice(0, 4)], [...plain.slice(0, 4)], 'Relief 204 = volle Helligkeit');
  assert.equal(rgba[7], 0);
  const tiles = overviewTiles([7.9, 46.4, 8.1, 46.6]);
  assert.ok(tiles.length >= 1 && tiles.length <= 6);
});
