import assert from 'node:assert/strict';
import { test } from 'node:test';
import { writeGeoTiffBands } from '../export/geotiff.js';
import { gridFromBand } from './cogBands.js';
import { crsSync } from './crsRegistry.js';
import { HEIGHT_PRODUCTS, MOSAIC_TILE, createHeightMosaic, inMosaic, mergeRanges, parseTileId } from './swissHeightMosaic.js';

// Zwei Nachbarkacheln (E 2600 und 2601, N 1200) mit Werten aus Spalte und
// Zeile; die linke gibt es in zwei Ausgaben. Kachel zu 2000 × 2000 Zellen.
const SIDE = 2000;
const cellValue = (eKm, col, row) => eKm - 2600 + col / 4096 + row / 64;
async function tileBytes(eKm, extra = 0) {
  const values = new Float32Array(SIDE * SIDE);
  for (let row = 0; row < SIDE; row += 1) for (let col = 0; col < SIDE; col += 1) values[row * SIDE + col] = cellValue(eKm, col, row) + extra;
  if (eKm === 2601) values[0] = -9999;
  const blob = await writeGeoTiffBands({ bands: [values], width: SIDE, height: SIDE, originX: eKm * 1000, originY: 1_201_000, res: 0.5, cog: true });
  return blob instanceof Uint8Array ? blob : new Uint8Array(await new Blob([blob]).arrayBuffer());
}
const href = (year, eKm) => `https://data.test/swissalti3d_${year}_${eKm}-1200_0.5_2056_5728.tif`;
const files = new Map([[href(2019, 2600), await tileBytes(2600, 500)], [href(2024, 2600), await tileBytes(2600)], [href(2024, 2601), await tileBytes(2601)]]);
const item = (year, eKm) => ({ id: `swissalti3d_${year}_${eKm}-1200`, assets: { a: { href: href(year, eKm).replace('_0.5_', '_2_') }, b: { href: href(year, eKm) } } });

function fakeFetch() {
  const calls = { index: 0, files: 0 };
  const impl = async (url, { headers } = {}) => {
    if (url.startsWith('https://data.geo.admin.ch/')) {
      calls.index += 1;
      if (url.includes('page=2')) return { ok: true, status: 200, json: async () => ({ features: [item(2024, 2601)], links: [] }) };
      return { ok: true, status: 200, json: async () => ({ features: [item(2024, 2600), item(2019, 2600)], links: [{ rel: 'next', href: `${url}&page=2` }] }) };
    }
    calls.files += 1;
    const [, from, to] = /(\d+)-(\d+)/.exec(headers.Range).map(Number);
    const part = files.get(url).slice(from, to + 1);
    return { ok: true, status: 206, headers: new Headers({ 'content-range': `bytes ${from}-${from + part.length - 1}/${files.get(url).length}` }), arrayBuffer: async () => part.buffer };
  };
  return { impl, calls };
}

test('parseTileId und mergeRanges', () => {
  assert.deepEqual(parseTileId('swisssurface3d-raster_2021_2640-1149'), { year: 2021, key: '2640-1149' });
  assert.equal(parseTileId('irgendwas'), null);
  assert.deepEqual(mergeRanges([{ start: 500, end: 600 }, { start: 0, end: 100 }, { start: 110, end: 200 }], 20), [{ start: 0, end: 200 }, { start: 500, end: 600 }]);
});

test('das Mosaik liest über die Kachelgrenze die Originalzellen der neusten Ausgabe', async () => {
  const { impl, calls } = fakeFetch();
  const mosaic = createHeightMosaic(HEIGHT_PRODUCTS.dtm, { fetchImpl: impl });
  assert.equal((await mosaic.itemAtPoint(2_600_500, 1_200_500)).year, 2024);
  const lv95 = crsSync(2056);
  const grid = await gridFromBand({ cog: mosaic.cog, crs: lv95 }, lv95, [2_600_990, 1_200_980, 2_601_010, 1_201_000], 0.5, {});
  assert.deepEqual([grid.width, grid.height], [40, 40]);
  for (const [col, row] of [[0, 0], [19, 5], [21, 0], [39, 39]]) {
    const [eKm, c] = col < 20 ? [2600, 1980 + col] : [2601, col - 20];
    assert.ok(Math.abs(grid.values[row * 40 + col] - cellValue(eKm, c, row)) < 1e-4, `${col}/${row}`);
  }
  assert.ok(Number.isNaN(grid.values[20]), 'NoData der Datei');
  assert.equal(calls.index, 2, 'Verzeichnis nur einmal gelesen (zwei Seiten)');
  // Quellhöhen (`native`): auch bei 2 m die Originalzelle unter der Zellmitte, keine Pyramidenstufe.
  const coarse = await gridFromBand({ cog: mosaic.cog, crs: lv95 }, lv95, [2_600_990, 1_200_980, 2_601_010, 1_201_000], 2, { native: true });
  assert.deepEqual([coarse.width, coarse.height], [10, 10]);
  assert.equal(coarse.values[3 * 10 + 2], Math.fround(cellValue(2600, 1980 + 2 * 4 + 2, 3 * 4 + 2)));
  assert.equal(coarse.values[7 * 10 + 6], Math.fround(cellValue(2601, 1 * 4 + 2, 7 * 4 + 2)));
  const before = calls.files;
  await gridFromBand({ cog: mosaic.cog, crs: lv95 }, lv95, [2_600_990, 1_200_980, 2_601_010, 1_201_000], 0.5, {});
  assert.equal(calls.files, before, 'zweites Lesen aus dem Zwischenspeicher');
  assert.ok(Math.abs((await mosaic.heightAt(2_600_000.25, 1_200_999.75)) - cellValue(2600, 0, 0)) < 1e-4);
  assert.ok(mosaic.clear() > 0);
});

test('wo es keine Kacheln gibt, ist das Mosaik leer; der Rahmen umfasst die Schweiz', async () => {
  const mosaic = createHeightMosaic(HEIGHT_PRODUCTS.dsm, { fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ features: [], links: [] }) }) });
  const { empty, pixel } = await mosaic.loadWindow(2, [2_500_000, 1_100_000, 2_500_900, 1_100_900]);
  assert.ok(empty && Number.isNaN(pixel(20_000, 199_000)));
  assert.equal(await mosaic.itemAtPoint(2_500_500, 1_100_500), null);
  for (const level of mosaic.cog.levels) assert.ok(Number.isInteger(level.width / MOSAIC_TILE) && Number.isInteger(level.height / MOSAIC_TILE));
  assert.ok(inMosaic(7.44, 46.95) && !inMosaic(2.35, 48.85));
});
