import test from 'node:test';
import assert from 'node:assert/strict';
import { openCog } from '../data/cogReader.js';
import { crsSync } from '../data/crsRegistry.js';
import { bilinearAt, gridAnchor, metresPerDegree, snapGridOut } from '../data/rasterGrid.js';
import { writeGeoTiff } from '../export/geotiff.js';
import { createTerrainFunction } from './rasterFunction.js';
import { terrainDerivative } from './terrain.js';

const serve = (bytes) => async (_url, { headers } = {}) => {
  const [, start, end] = /(\d+)-(\d+)/.exec(headers?.Range || '') || [];
  return new Response(start === undefined ? bytes : bytes.slice(Number(start), Number(end) + 1), { status: start === undefined ? 200 : 206 });
};

test('Mehrfachrichtung gewichtet wie gdaldem -multidirectional', () => {
  // Hang von 45° nach Westen: Gewichte cos² = 0.5 (225°), 1 (270°), 0.5 (315°), 0 (360°).
  const values = Float32Array.from({ length: 9 }, (_, i) => i % 3);
  const out = terrainDerivative({ values, width: 3, height: 3, res: 1 }, { multidirectional: true })[4];
  const side = 0.5 + 0.5 * Math.SQRT1_2;
  assert.ok(Math.abs(out - (255 * (0.5 * side + 1 + 0.5 * side)) / 2) < 1e-3, `${out}`);
});

test('Geografisches Raster: 45° bleiben 45°, nach Norden wie nach Osten', () => {
  const p = 1e-5;
  const [mx, my] = metresPerDegree(46.8);
  assert.ok(Math.abs(mx - 76335) < 60 && Math.abs(my - 111168) < 30, `${mx} ${my}`);
  for (const height of [(c) => c * p * mx, (_c, r) => r * p * my]) {
    const values = Float32Array.from({ length: 9 }, (_, i) => height(i % 3, Math.floor(i / 3)));
    const slope = terrainDerivative({ values, width: 3, height: 3, res: p, cellSize: () => [p * mx, p * my] }, { mode: 'slope' })[4];
    assert.ok(Math.abs(slope - 45) < 1e-3, `${slope}`);
  }
});

test('Auf der Zellmitte gilt der Originalwert, auch neben NoData', () => {
  const pixel = (c, r) => (c === 1 && r === 1 ? 7 : Number.NaN);
  assert.equal(bilinearAt(pixel, 1 + 1e-9, 1 - 1e-9, false), 7);
  assert.ok(Number.isNaN(bilinearAt(pixel, 1.2, 1, false)));
  assert.equal(bilinearAt(pixel, 1.2, 1, true), 7);
});

test('Gitter: am Eingang ausgerichtet, sonst auf Vielfachen der Zellgrösse', () => {
  const source = { originX: 2600000.13, originY: 1200000.21 };
  const box = [2600000.13, 1199990.21, 2600010.13, 1200000.21];
  assert.deepEqual(snapGridOut(box, 0.5, gridAnchor(source, 0.5, 0.5)), { ...source, width: 20, height: 20, res: 0.5 });
  assert.deepEqual(gridAnchor(source, 0.5, 1), [0, 0]);
  assert.deepEqual(gridAnchor(source, 0.5, 0.5, false), [0, 0]);
});

test('PixelIsPoint: Ursprung eine halbe Zelle versetzt (wie GDAL)', async () => {
  const bytes = await writeGeoTiff({ values: new Float32Array(1024), width: 32, height: 32, originX: 2600000, originY: 1200000, res: 2, cog: true, tileSize: 32 });
  const area = await openCog('mem://area.tif', { fetchImpl: serve(bytes) });
  assert.deepEqual([area.originX, area.originY], [2600000, 1200000]);
  // GeoKey GTRasterType (1025, 0, 1, 1) auf 2 = PixelIsPoint setzen.
  const point = Uint8Array.from(bytes);
  const at = Buffer.from(point.buffer).indexOf(Buffer.from([1, 4, 0, 0, 1, 0, 1, 0]));
  assert.ok(at > 0);
  point[at + 6] = 2;
  const cog = await openCog('mem://point.tif', { fetchImpl: serve(point) });
  assert.deepEqual([cog.originX, cog.originY], [2599999, 1200001]);
});

test('Export-Block auf krummem Ursprung entspricht der direkten Rechnung', async () => {
  const size = 32;
  const values = Float32Array.from({ length: size * size }, (_, i) => 1000 + Math.sin(i * 1.7) + (i % size));
  const bytes = await writeGeoTiff({ values, width: size, height: size, originX: 2600000.13, originY: 1200000.21, res: 0.5, cog: true, tileSize: 32 });
  const fetchImpl = serve(bytes);
  const cog = await openCog('mem://a.tif', { fetchImpl });
  const fn = createTerrainFunction({ cog, crs: crsSync(2056), fetchImpl }, { mode: 'slope' });
  const block = await fn.computeBlock({ originX: fn.origin[0], originY: fn.origin[1], width: size, height: size, res: fn.nativeRes }, crsSync(2056));
  const direct = terrainDerivative({ values, width: size, height: size, res: 0.5 }, { mode: 'slope' });
  for (let i = 0; i < block.length; i += 1) assert.ok(Math.abs(block[i] - direct[i]) < 1e-4);
});
