import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openCog, readCogRaster } from '../data/cogReader.js';
import { writeGeoTiff, worldFile } from '../export/geotiff.js';
import {
  alignedGrid,
  autoResolution,
  computeDsmDiff,
  diffStatistics,
  intersectBbox,
  niceRange,
} from './dsmDiff.js';
import { densify, niceTicks, profileCsv, profileSvg, seriesStatistics } from './profile.js';
import { gridAzimuth, measureRows, planarArea, planarLength } from './measureTool.js';
import { clipCommands } from './assetExport.js';

// Ein "Server" mit HTTP-Range über Bytes im Speicher, wie die STAC-Assets.
function rangeFetch(files) {
  const calls = [];
  const fetchImpl = async (url, { headers } = {}) => {
    const bytes = files[url];
    if (!bytes) return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) };
    const [, start, end] = /bytes=(\d+)-(\d+)/.exec(headers?.Range || '') || [];
    calls.push(url);
    const slice = start === undefined ? bytes : bytes.subarray(Number(start), Math.min(bytes.length, Number(end) + 1));
    return { ok: true, status: start === undefined ? 200 : 206, arrayBuffer: async () => slice.slice().buffer };
  };
  return { fetchImpl, calls };
}

const fixture = JSON.parse(readFileSync(new URL('../data/fixtures/cogLzwFloat32.json', import.meta.url), 'utf8'));
const fromBase64 = (text) => new Uint8Array(Buffer.from(text, 'base64'));

async function readAll(cog, fetchImpl) {
  const level = cog.levels[0];
  const out = new Float64Array(level.width * level.height);
  for (let ty = 0; ty < Math.ceil(level.height / level.tileHeight); ty += 1)
    for (let tx = 0; tx < Math.ceil(level.width / level.tileWidth); tx += 1) {
      const tile = await readCogRaster(cog, 0, tx, ty, { fetchImpl });
      for (let r = 0; r < level.tileHeight; r += 1)
        for (let c = 0; c < level.tileWidth; c += 1) {
          const row = ty * level.tileHeight + r;
          const col = tx * level.tileWidth + c;
          if (row < level.height && col < level.width) out[row * level.width + col] = tile[r * level.tileWidth + c];
        }
    }
  return out;
}

for (const predictor of ['p1', 'p3'])
  test(`GDAL-LZW-Float32 (${predictor}) liest wertgenau, NoData wird NaN`, async () => {
    const { fetchImpl } = rangeFetch({ 'mem://a.tif': fromBase64(fixture[predictor]) });
    const cog = await openCog('mem://a.tif', { fetchImpl });
    assert.equal(cog.width, 32);
    assert.equal(cog.pixelSize, 0.5);
    assert.equal(cog.originX, 2600000);
    assert.equal(cog.originY, 1200016);
    const values = await readAll(cog, fetchImpl);
    fixture.expected.forEach((expected, i) => {
      if (expected === null) assert.ok(Number.isNaN(values[i]), `index ${i} is NoData`);
      else assert.equal(values[i], expected, `index ${i}`);
    });
  });

test('GeoTIFF/COG-Schreiber: Rundlauf über den COG-Leser (Deflate, Prädiktor 3, Übersichten)', async () => {
  const width = 300;
  const height = 200;
  const values = new Float32Array(width * height);
  for (let r = 0; r < height; r += 1)
    for (let c = 0; c < width; c += 1) values[r * width + c] = Math.fround(c * 0.01 - r * 0.02 + 5);
  values[0] = Number.NaN;
  const bytes = await writeGeoTiff({ values, width, height, originX: 2600000, originY: 1200000, res: 1, cog: true });
  const { fetchImpl } = rangeFetch({ 'mem://diff.tif': bytes });
  const cog = await openCog('mem://diff.tif', { fetchImpl });
  assert.equal(cog.width, width);
  assert.equal(cog.height, height);
  assert.equal(cog.originX, 2600000);
  assert.equal(cog.originY, 1200000);
  assert.ok(cog.levels.length > 1, 'COG has overviews');
  const back = await readAll(cog, fetchImpl);
  assert.ok(Number.isNaN(back[0]), 'NaN is written as NoData and read back as NaN');
  for (let i = 1; i < values.length; i += 1) assert.equal(back[i], values[i]);
});

test('World File (TFW) nennt die Zellmitte oben links', () => {
  const text = worldFile({ originX: 2600000, originY: 1200000, res: 0.5 });
  const lines = text.trim().split(/\r?\n/).map(Number);
  assert.deepEqual(lines, [0.5, 0, 0, -0.5, 2600000.25, 1199999.75]);
});

test('Raster auf Zellvielfache, Schnitt und automatische Zellgrösse', () => {
  assert.deepEqual(alignedGrid([10.2, 20.1, 15.9, 25.7], 1), { originX: 11, originY: 25, width: 4, height: 4, res: 1 });
  assert.deepEqual(intersectBbox([0, 0, 10, 10], [5, 5, 20, 20]), [5, 5, 10, 10]);
  assert.equal(intersectBbox([0, 0, 1, 1], [2, 2, 3, 3]), null);
  assert.equal(autoResolution([0, 0, 1000, 1000], 0.5), 0.5);
  assert.equal(autoResolution([0, 0, 10000, 10000], 0.5), 5);
  assert.equal(niceRange(3.2), 5);
  assert.equal(niceRange(0.7), 1);
});

test('Kennzahlen der Differenz: Volumen = Σ Δh · Zellfläche', () => {
  const stats = diffStatistics(Float32Array.from([1, -2, Number.NaN, 3]), 2);
  assert.equal(stats.count, 3);
  assert.equal(stats.area, 12);
  assert.equal(stats.volumeGain, 16);
  assert.equal(stats.volumeLoss, -8);
  assert.equal(stats.volumeNet, 8);
  assert.equal(stats.min, -2);
  assert.equal(stats.max, 3);
  assert.ok(Math.abs(stats.mean - 2 / 3) < 1e-9);
});

test('DSM-1 minus DSM-2 aus zwei COGs: konstanter Versatz und Lücken', async () => {
  const size = 64;
  const plane = (offset) => {
    const values = new Float32Array(size * size);
    for (let r = 0; r < size; r += 1)
      for (let c = 0; c < size; c += 1) values[r * size + c] = 2000 + c * 0.1 + r * 0.05 + offset;
    return values;
  };
  const a = plane(1.5);
  const b = plane(0);
  b[10 * size + 10] = Number.NaN; // Lücke in DSM-2
  const files = {
    'mem://a.tif': await writeGeoTiff({ values: a, width: size, height: size, originX: 2600000, originY: 1200032, res: 0.5, cog: true, tileSize: 32 }),
    'mem://b.tif': await writeGeoTiff({ values: b, width: size, height: size, originX: 2600000, originY: 1200032, res: 0.5, cog: true, tileSize: 32 }),
  };
  const { fetchImpl } = rangeFetch(files);
  const [cogA, cogB] = await Promise.all([openCog('mem://a.tif', { fetchImpl }), openCog('mem://b.tif', { fetchImpl })]);
  const progress = [];
  // Native Auflösung (0.5 m): am Lückenrand gibt es NoData statt einer
  // Mischung aus Interpolation und nächstem Nachbarn.
  const result = await computeDsmDiff({
    cogA,
    cogB,
    bbox: [2600002, 1200002, 2600030, 1200030],
    res: 0.5,
    fetchImpl,
    onProgress: (share) => progress.push(share),
  });
  assert.equal(result.width, 56);
  assert.equal(result.height, 56);
  assert.deepEqual(result.levels, [0.5, 0.5]);
  const finite = [...result.values].filter((value) => Number.isFinite(value));
  assert.ok(finite.length < result.values.length, 'the gap is NoData');
  assert.ok(finite.length >= result.values.length - 4, 'only cells next to the gap are missing');
  for (const value of finite) assert.ok(Math.abs(value - 1.5) < 1e-3, `Δh ${value}`);
  assert.ok(Math.abs(result.stats.mean - 1.5) < 1e-3);
  assert.equal(progress.at(-1), 1);

  // Gröbere Zelle: die Übersichtsstufe (1 m) wird gelesen, nicht die volle Auflösung.
  const coarse = await computeDsmDiff({ cogA, cogB, bbox: [2600002, 1200002, 2600030, 1200030], res: 1, fetchImpl });
  assert.deepEqual(coarse.levels, [1, 1]);
  assert.ok(Math.abs(coarse.stats.mean - 1.5) < 2e-3);
});

test('Profil: Stützpunkte, Kennwerte, Achsteilung', () => {
  const points = [
    { east: 0, north: 0 },
    { east: 30, north: 40 },
    { east: 30, north: 90 },
  ];
  const samples = densify(points, 11);
  assert.equal(samples.length, 11);
  assert.deepEqual(samples[0], { d: 0, east: 0, north: 0 });
  assert.deepEqual(samples.at(-1), { d: 100, east: 30, north: 90 });
  assert.deepEqual(samples[5], { d: 50, east: 30, north: 40 });

  const stats = seriesStatistics(
    [{ d: 0 }, { d: 10 }, { d: 20 }, { d: 30 }],
    [100, 110, Number.NaN, 105],
  );
  assert.equal(stats.min, 100);
  assert.equal(stats.max, 110);
  assert.equal(stats.ascent, 10, 'a gap breaks the curve');
  assert.equal(stats.descent, 0);
  assert.equal(stats.coverage, 0.75);
  assert.deepEqual(niceTicks(0, 100).ticks, [0, 20, 40, 60, 80, 100]);
});

test('Profil-SVG und CSV nennen Bezugssysteme und Einheiten', () => {
  const samples = [
    { d: 0, east: 2600000, north: 1200000 },
    { d: 50, east: 2600050, north: 1200000 },
  ];
  const profile = {
    name: 'Test <A&B>',
    points: [
      { east: 2600000, north: 1200000 },
      { east: 2600050, north: 1200000 },
    ],
    samples,
    vertexDistances: [0, 50],
    length: 50,
    created: Date.UTC(2026, 10, 27),
    series: [
      { id: 'terrain', kind: 'terrain', label: 'Terrain swissALTI3D', color: '#6b5636', values: [500, 510], stats: seriesStatistics(samples, [500, 510]) },
    ],
    sourceNote: '',
  };
  const svg = profileSvg(profile);
  assert.match(svg, /EPSG:2056/);
  assert.match(svg, /LN02 \(EPSG:5728\)/);
  assert.match(svg, /Test &lt;A&amp;B&gt;/, 'the name is escaped');
  const csv = profileCsv(profile);
  assert.ok(csv.startsWith('﻿distanz_m;E_LV95;N_LV95;Terrain swissALTI3D [m LN02]'));
  assert.match(csv, /\r\n50\.00;2600050\.00;1200000\.00;510\.00\r\n$/);
});

test('Messen: ebene Länge, Fläche und Azimut in LV95, jeder Wert mit EPSG', () => {
  const square = [
    { east: 0, north: 0 },
    { east: 100, north: 0 },
    { east: 100, north: 100 },
    { east: 0, north: 100 },
  ];
  assert.equal(planarArea(square), 10000);
  assert.equal(planarLength(square, true), 400);
  assert.ok(Math.abs(gridAzimuth({ east: 0, north: 0 }, { east: 1, north: 0 }).gon - 100) < 1e-9);
  assert.ok(Math.abs(gridAzimuth({ east: 0, north: 0 }, { east: 0, north: -1 }).deg - 180) < 1e-9);
  const line = [
    { east: 2600000, north: 1200000, lon: 7.4386, lat: 46.9511, ln02: 540 },
    { east: 2600300, north: 1200400, lon: 7.4426, lat: 46.9547, ln02: 560 },
  ];
  const rows = measureRows(line, 'line');
  assert.equal(rows[0].value.replace(/[’',]/g, ''), '500.00 m');
  for (const row of rows.filter((entry) => entry.hint)) assert.match(row.hint, /EPSG:\d{4}/, row.label);
  const polygonRows = measureRows(square.map((p) => ({ ...p, ln02: null })), 'polygon');
  assert.match(polygonRows[0].hint, /EPSG:2056/);
});

test('GDAL/PDAL-Befehle lesen nur den Ausschnitt und maskieren % für .bat', () => {
  const text = clipCommands(
    [
      { href: 'https://data.geo.admin.ch/x/kry-2026_dsm-raster.tif', kind: 'raster', product: 'dsmRaster', date: '2026-09-01', groupLabel: 'GLAMOS', productLabel: 'DSM-Raster' },
      { href: 'https://data.geo.admin.ch/x/a%20b_pointcloud.copc.laz', kind: 'pointcloud', product: 'pointcloud', date: '2026-09-01', groupLabel: 'GLAMOS', productLabel: 'DSM-PointCloud' },
    ],
    [2600000.4, 1200000.6, 2601000, 1201000],
  );
  assert.match(text, /gdal_translate -of COG -co COMPRESS=DEFLATE -co PREDICTOR=FLOATING_POINT -projwin 2600000 1201000 2601000 1200001 -projwin_srs EPSG:2056 "\/vsicurl\/https:\/\/data\.geo\.admin\.ch\/x\/kry-2026_dsm-raster\.tif" "kry-2026_dsm-raster_ausschnitt\.tif"/);
  assert.match(text, /pdal translate "https:\/\/data\.geo\.admin\.ch\/x\/a%%20b_pointcloud\.copc\.laz" "a b_pointcloud_ausschnitt\.laz" --readers\.copc\.bounds="\(\[2600000, 2601000\], \[1200001, 1201000\]\)"/);
  assert.ok(text.includes('\r\n'), 'Windows line endings');
});
