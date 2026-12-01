import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  HEIGHT_RAMP,
  colorizeHeights,
  heightColor,
  heightStretch,
  validTilePart,
} from './rasterLayer.js';
import { SPECIAL_FLIGHT_LAYERS, describeSpecialFlight, flightsOf } from './model.js';
import { maskImplausibleHeights, openCog, readCogRaster } from '../../data/cogReader.js';

test('Ebenen: je Auftrag DSM-Hillshade und DSM-Raster, die alten Ids bleiben die Hillshades', () => {
  const byId = Object.fromEntries(SPECIAL_FLIGHT_LAYERS.map((layer) => [layer.id, layer]));
  assert.equal(byId['ch-glamos-dsm'].product, 'hillshade');
  assert.equal(byId['ch-glamos-dsm'].panelName, 'DSM-Hillshade');
  assert.equal(byId['ch-glamos-dsm-raster'].product, 'dsmRaster');
  assert.equal(byId['ch-rm-dsm'].panelName, 'DSM-Hillshade');
  assert.equal(byId['ch-rm-dsm-raster'].panelName, 'DSM-Raster');
  const ids = SPECIAL_FLIGHT_LAYERS.map((layer) => layer.id);
  assert.ok(ids.indexOf('ch-glamos-dsm-raster') === ids.indexOf('ch-glamos-dsm') + 1, 'Raster right after the Hillshade');
});

test('DSM-Raster-Ebene findet die Befliegungen mit -dsm-raster.tif', () => {
  const item = {
    id: 'kry-2026-09-01t10000000',
    bbox: [7, 46, 8, 47],
    properties: { datetime: '2026-09-01T10:00:00Z' },
    assets: {
      'kry-x-dsm-hillshade.tif': { href: 'https://x/kry-x-dsm-hillshade.tif' },
      'kry-x-dsm-raster.tif': { href: 'https://x/kry-x-dsm-raster.tif' },
    },
  };
  const flight = describeSpecialFlight(item);
  const raster = SPECIAL_FLIGHT_LAYERS.find((layer) => layer.id === 'ch-glamos-dsm-raster');
  assert.equal(flightsOf([flight], raster).length, 1);
  assert.equal(flight[raster.product], 'https://x/kry-x-dsm-raster.tif');
});

test('Farbverlauf: 6 Klassen dunkelgrün, gelb, rot-orange, violett, blau, hellblau; ausserhalb begrenzt', () => {
  assert.equal(HEIGHT_RAMP.length, 6);
  const [green, yellow, orange, violet, blue, light] = HEIGHT_RAMP.map(([, color]) => color);
  assert.ok(green[1] > green[0] && green[1] > green[2] && green[1] < 120, 'sehr tief: dunkelgrün');
  assert.ok(yellow[0] > 200 && yellow[1] > 180 && yellow[2] < 100, 'gelb');
  assert.ok(orange[0] > 200 && orange[1] < 120 && orange[2] < 80, 'rot-orange');
  assert.ok(violet[0] > violet[1] && violet[2] > violet[1], 'violett');
  assert.ok(blue[2] > 180 && blue[0] < 100, 'hoch: blau');
  assert.ok(light[2] > light[1] && light[1] > light[0] && light[0] < 200, 'sehr hoch: hellblau, nicht weiss');
  assert.deepEqual(heightColor(0), green);
  assert.deepEqual(heightColor(1), light);
  assert.deepEqual(heightColor(-3), heightColor(0));
  assert.deepEqual(heightColor(7), heightColor(1));
});

test('Streckung 2–98 % ignoriert NoData und Ausreisser', () => {
  const values = new Float32Array(1000);
  for (let i = 0; i < 1000; i += 1) values[i] = 2000 + i;
  values[0] = Number.NaN;
  values[999] = 9000; // Ausreisser
  const { min, max } = heightStretch(values);
  assert.ok(min > 2015 && min < 2025, `min ${min}`);
  assert.ok(max > 2970 && max < 2985, `max ${max}`);
  assert.deepEqual(heightStretch(new Float32Array([Number.NaN])), { min: 0, max: 1 });
});

test('Randkacheln: der Füllrand ausserhalb des Bildes zählt nicht zur Streckung', () => {
  // Bild 3×3 in Kacheln 4×4: rechts und unten je eine Füllspalte/-zeile (0).
  const stage = { width: 3, height: 3, tileWidth: 4, tileHeight: 4 };
  const values = Float32Array.from([1, 2, 3, 0, 4, 5, 6, 0, 7, 8, 9, 0, 0, 0, 0, 0]);
  assert.deepEqual([...validTilePart(values, stage, 0, 0)], [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const full = { width: 8, height: 8, tileWidth: 4, tileHeight: 4 };
  assert.equal(validTilePart(values, full, 0, 0), values, 'inner tiles are passed through');
});

test('Einfärben: NoData durchsichtig, tief/hoch an den Enden', () => {
  const rgba = colorizeHeights(Float32Array.from([100, Number.NaN, 200]), { min: 100, max: 200 });
  assert.deepEqual([...rgba.slice(0, 4)], [...HEIGHT_RAMP[0][1], 255]);
  assert.equal(rgba[7], 0, 'NoData stays transparent');
  assert.deepEqual([...rgba.slice(8, 12)], [...HEIGHT_RAMP.at(-1)[1], 255]);
});

test('echtes GDAL-Float32 (LZW): Streckung und Farben aus der Datei', async () => {
  const fixture = JSON.parse(readFileSync(new URL('../../data/fixtures/cogLzwFloat32.json', import.meta.url), 'utf8'));
  const bytes = new Uint8Array(Buffer.from(fixture.p1, 'base64'));
  const fetchImpl = async (url, { headers }) => {
    const [, start, end] = /bytes=(\d+)-(\d+)/.exec(headers.Range);
    return { ok: true, status: 206, arrayBuffer: async () => bytes.slice(Number(start), Number(end) + 1).buffer };
  };
  const cog = await openCog('mem://dsm.tif', { fetchImpl });
  assert.equal(cog.samples, 1);
  assert.equal(cog.bits, 32, 'recognised as height raster');
  const values = await readCogRaster(cog, 0, 0, 0, { fetchImpl });
  const stretch = heightStretch(values);
  assert.ok(stretch.min >= 990 && stretch.max <= 1016, JSON.stringify(stretch));
  const rgba = colorizeHeights(values, stretch);
  assert.equal(rgba[3], 0, 'NoData corner is transparent');
  assert.equal(rgba[(5 * 16 + 5) * 4 + 3], 255);
});

test('fehlerhafte Übersichten: mitgemitteltes NoData (±1e29 … −1.3e38) wird NoData, Streckung bleibt plausibel', () => {
  const values = new Float32Array(1000);
  for (let i = 0; i < 1000; i += 1) values[i] = 2000 + i;
  // wie in kry-2026-08-13t08222100: 3 % Fehlwerte in der gröbsten Übersicht
  for (let i = 0; i < 30; i += 1) values[i * 33] = i % 2 ? 9.84e29 : -1.3e38;
  maskImplausibleHeights(values);
  assert.equal([...values].filter(Number.isNaN).length, 30);
  const { min, max } = heightStretch(values);
  assert.ok(min > 2000 && max < 3000, `${min} – ${max}`);
  assert.equal(maskImplausibleHeights(Float32Array.from([-430, 8849]))[1], 8849, 'real extremes stay');
});

test('COG-Leser: Gleitkommawerte ab 1e30 sind NoData, auch wenn ein anderer NoData-Wert deklariert ist', async () => {
  const { writeGeoTiff } = await import('../../export/geotiff.js');
  const values = Float32Array.from({ length: 64 }, (_, i) => 1500 + i);
  values[3] = -1.3e38;
  values[9] = 2.75e37;
  const bytes = await writeGeoTiff({ values, width: 8, height: 8, originX: 2600000, originY: 1200000, res: 1, noData: -9999, tileSize: 16 });
  const fetchImpl = async (url, { headers }) => {
    const [, start, end] = /bytes=(\d+)-(\d+)/.exec(headers.Range);
    return { ok: true, status: 206, arrayBuffer: async () => bytes.slice(Number(start), Number(end) + 1).buffer };
  };
  const cog = await openCog('mem://x.tif', { fetchImpl });
  const read = await readCogRaster(cog, 0, 0, 0, { fetchImpl });
  assert.ok(Number.isNaN(read[3]));
  assert.ok(Number.isNaN(read[9]));
  assert.equal(read[0], 1500);
});

test('Spezialbefliegung eingeschaltet: live springt die Zeitachse auf 2025, eine gewählte Zeit bleibt', async () => {
  const { DEFAULT_FLIGHT_YEAR, jumpToDefaultFlightYear } = await import('./model.js');
  const seeks = [];
  const clock = (live) => ({ isLive: () => live, seek: (ms) => seeks.push(ms) });
  jumpToDefaultFlightYear(clock(true));
  assert.equal(seeks.length, 1);
  assert.equal(new Date(seeks[0]).getUTCFullYear(), DEFAULT_FLIGHT_YEAR);
  assert.equal(DEFAULT_FLIGHT_YEAR, 2025);
  jumpToDefaultFlightYear(clock(false));
  assert.equal(seeks.length, 1, 'a chosen time stays');
  jumpToDefaultFlightYear(null);
});
