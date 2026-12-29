// Importe jedes Systems, Export-Pop-up, Gelände, Spektralindex, STAC weltweit, VPC.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { crsSync, gridTransform, transformBox, workCrsFor } from '../data/crsRegistry.js';
import { readBandTile, summarize } from '../data/cogBands.js';
import { openCog } from '../data/cogReader.js';
import { writeGeoTiffBands } from '../export/geotiff.js';
import { fileRangeResponse } from '../import/importedLayers.js';
import { stretchRange, toneValue } from '../import/styledRaster.js';
import { csvText, dxfText, gpxText, writeLas, wkt } from '../export/exportFormats.js';
import { alignGrid, convertRes, crsChoices, resampleGrid } from '../export/exportDialog.js';
import { terrainDerivative } from './terrain.js';
import { PROVIDER_GROUPS, STAC_PROVIDERS, collectionThemes, datetimeRange, fetchStaticCollections, isStaticCatalogUrl, layerAsset, s3ToHttps, searchStaticItems, splitTiles } from './stacApi.js';
import { vpcItem } from './vpcTool.js';

test('Koordinatensysteme: LV95 streng, UTM über proj4, Rechensystem nach Gebiet', () => {
  const lv95 = crsSync(2056);
  const [e, n] = lv95.forward(7.43863, 46.95108);
  assert.ok(Math.abs(e - 2600000) < 5 && Math.abs(n - 1200000) < 5, `${e} ${n}`);
  const utm = crsSync(32632);
  const [x, y] = utm.forward(9, 46);
  assert.ok(Math.abs(x - 500000) < 0.01, 'Mittelmeridian der Zone 32');
  const [lon, lat] = utm.inverse(x, y);
  assert.ok(Math.abs(lon - 9) < 1e-9 && Math.abs(lat - 46) < 1e-9);
  assert.equal(workCrsFor([7.9, 46.4, 8.1, 46.5]).epsg, 2056);
  assert.equal(workCrsFor([16.3, 48.15, 16.45, 48.25]).epsg, 32633, 'Wien: UTM 33N');
  assert.equal(workCrsFor([-58.5, -34.7, -58.3, -34.5]).epsg, 32721, 'Buenos Aires: UTM 21S');
  const box = transformBox([2600000, 1199000, 2601000, 1200000], lv95, crsSync(4326));
  assert.ok(box[0] < 7.44 && box[2] > 7.44);
  // Gitter LV95 → UTM: die Knoten-Interpolation bleibt weit unter einer Zelle.
  const grid = { originX: 2600000, originY: 1200000, res: 1, width: 64, height: 64 };
  const at = gridTransform(grid, lv95, utm, 16);
  const [gx, gy] = at(37, 21);
  const [ex, ey] = utm.forward(...lv95.inverse(2600037.5, 1199978.5));
  assert.ok(Math.hypot(gx - ex, gy - ey) < 0.01);
});

test('GeoTIFF mit 3 Bändern UInt16 in UTM: geschrieben und vom eigenen COG-Leser gelesen', async () => {
  const width = 300;
  const height = 280;
  const bands = [0, 1, 2].map((k) => Float32Array.from({ length: width * height }, (_, i) => (i % width) + k * 1000));
  // NoData je Pixel: alle Bänder leer (wie GDAL).
  for (const band of bands) band[5] = Number.NaN;
  const bytes = await writeGeoTiffBands({ bands, width, height, originX: 450000, originY: 5100000, res: 10, epsg: 32632, dataType: 'uint16', noData: 0, cog: true });
  const blob = new Blob([bytes]);
  const cog = await openCog('mem://test.tif', { fetchImpl: (url, init) => fileRangeResponse(blob, init) });
  assert.equal(cog.epsg, 32632);
  assert.equal(cog.samples, 3);
  assert.equal(cog.bits, 16);
  assert.equal(cog.pixelSize, 10);
  assert.ok(cog.levels.length >= 2, 'mit Übersicht');
  const tile = await readBandTile(cog, 0, 0, 0, 2, { fetchImpl: (url, init) => fileRangeResponse(blob, init) });
  assert.equal(tile[7], 2007);
  const green = await readBandTile(cog, 0, 0, 0, 1, { fetchImpl: (url, init) => fileRangeResponse(blob, init) });
  assert.ok(Number.isNaN(green[5]), 'NoData 0 in allen Bändern → NaN');
});

test('Streckung, Ton und Kennzahlen', () => {
  const stats = summarize(Array.from({ length: 1000 }, (_, i) => i));
  assert.equal(stats.min, 0);
  assert.equal(stats.max, 999);
  assert.ok(Math.abs(stats.p2 - 20) < 2 && Math.abs(stats.p98 - 978) < 2);
  assert.deepEqual(stretchRange(stats, 'minmax'), [0, 999]);
  assert.deepEqual(stretchRange(stats, 'none', [0, 255]), [0, 255]);
  assert.deepEqual(stretchRange(stats, 'custom', null, [10, 20]), [10, 20]);
  assert.equal(toneValue(50, 0, 100), 0.5);
  assert.ok(toneValue(50, 0, 100, { gamma: 2 }) > 0.7);
  assert.equal(toneValue(50, 0, 100, { brightness: 100 }), 1);
});

test('Export: Formate, Systeme, Gitter und Umrechnung', () => {
  const line = { name: '1500 m', properties: { elevation: 1500, layer: 'contours' }, geometry: { type: 'LineString', coordinates: [[2600000, 1200000], [2600010, 1200005]] } };
  const dxf = dxfText([line]);
  assert.match(dxf, /POLYLINE/);
  assert.match(dxf, /\r\n30\r\n1500\.000\r\n/, 'Höhe aus dem Attribut');
  assert.equal(wkt(line.geometry, 1), 'LINESTRING (2600000.0 1200000.0, 2600010.0 1200005.0)');
  assert.match(csvText([line], 0), /^\ufeffname;elevation;layer;wkt\r\n1500 m;1500;contours;LINESTRING/);
  assert.match(gpxText([{ name: 'P', geometry: { type: 'Point', coordinates: [8.5, 47.1, 400] } }]), /<wpt lat="47\.1000000" lon="8\.5000000"><ele>400\.00<\/ele><name>P<\/name><\/wpt>/);
  const las = writeLas({ x: Float64Array.of(2600000.5), y: Float64Array.of(1200000.25), z: Float64Array.of(500), cls: Uint8Array.of(2), count: 1 }, { epsg: 2056 });
  const view = new DataView(las.buffer);
  assert.equal(String.fromCharCode(...las.slice(0, 4)), 'LASF');
  assert.equal(view.getUint32(107, true), 1);
  assert.equal(las[view.getUint32(96, true) + 15], 2, 'Klasse');
  assert.deepEqual(crsChoices([7.9, 46.4, 8.1, 46.5], 2056).slice(0, 4), [2056, 21781, 4326, 3857]);
  assert.ok(crsChoices([11.3, 47.2, 11.5, 47.3], 32632).includes(25832), 'Europa: ETRS89 UTM');
  assert.ok(Math.abs(convertRes(1 / 3600, crsSync(4326), crsSync(2056), 46) - 21.48) < 0.1, '1″ ≈ 21 m bei 46°');
  assert.deepEqual(alignGrid([10.2, 20.1, 14.9, 23.7], 1), { originX: 10, originY: 24, width: 5, height: 4, res: 1 });
  const source = { values: Float32Array.of(1, 2, 3, 4), width: 2, height: 2, originX: 0, originY: 2, res: 1 };
  const lv95 = crsSync(2056);
  const out = resampleGrid(source, lv95, { originX: 0, originY: 2, width: 2, height: 2, res: 1 }, lv95, 'nearest');
  assert.deepEqual([...out], [1, 2, 3, 4]);
});

test('Gelände: Hillshade, Neigung und Exposition einer schiefen Ebene', () => {
  // Ebene, die nach Osten um 1 m je m ansteigt (45°), Hang schaut nach Westen.
  const width = 5;
  const values = Float32Array.from({ length: 25 }, (_, i) => i % width);
  const grid = { values, width, height: 5, res: 1 };
  assert.ok(Math.abs(terrainDerivative(grid, { mode: 'slope' })[12] - 45) < 1e-4);
  assert.ok(Math.abs(terrainDerivative(grid, { mode: 'slope-percent' })[12] - 100) < 1e-3);
  assert.ok(Math.abs(terrainDerivative(grid, { mode: 'aspect' })[12] - 270) < 1e-4, 'Exposition West');
  const west = terrainDerivative(grid, { mode: 'hillshade', azimuth: 270, altitude: 45 })[12];
  const east = terrainDerivative(grid, { mode: 'hillshade', azimuth: 90, altitude: 45 })[12];
  assert.ok(west > 250 && east < 1, `${west} ${east}`);
  const flat = terrainDerivative({ values: new Float32Array(9), width: 3, height: 3, res: 1 }, { mode: 'aspect' });
  assert.ok(Number.isNaN(flat[4]), 'flach: keine Exposition');
});

test('STAC weltweit und VPC', () => {
  assert.deepEqual(collectionThemes({ id: 'cop-dem-glo-30', title: 'Copernicus DEM GLO-30' }), ['heights']);
  assert.deepEqual(collectionThemes({ id: 'sentinel-2-l2a', title: 'Sentinel-2 Level-2A' }), ['eo']);
  assert.ok(collectionThemes({ id: 'ch.swisstopo.swisssurface3d', title: 'swissSURFACE3D', description: 'point cloud LAS' }).includes('pointcloud'));
  assert.equal(datetimeRange('2023', ''), '2023-01-01T00:00:00Z/2023-12-31T23:59:59Z');
  assert.equal(datetimeRange('2023-05-01', '2024'), '2023-05-01T00:00:00Z/2024-12-31T23:59:59Z');
  assert.equal(datetimeRange('', ''), null);
  assert.equal(s3ToHttps('s3://copernicus-dem-30m/a/b.tif'), 'https://copernicus-dem-30m.s3.amazonaws.com/a/b.tif');
  const COG = 'image/tiff; application=geotiff; profile=cloud-optimized';
  const item = { assets: { B04: { href: 'https://x/B04.tif', type: COG, 'eo:gsd': 10 }, visual: { href: 'https://x/TCI.tif', type: COG, 'eo:gsd': 10 }, thumbnail: { href: 'https://x/t.jpg', type: 'image/jpeg' } } };
  assert.equal(layerAsset(item).key, 'visual', 'Echtfarben zuerst');
  assert.equal(layerAsset(item, 'B04').href, 'https://x/B04.tif');
  const vpc = vpcItem({ id: 'flug', href: 'https://x/a.copc.laz', header: { min: [2600000, 1200000, 500], max: [2601000, 1201000, 900], points: 42 } });
  assert.equal(vpc.properties['pc:count'], 42);
  assert.equal(vpc.properties['proj:epsg'], 2056);
  assert.deepEqual(vpc.properties['proj:bbox'], [2600000, 1200000, 500, 2601000, 1201000, 900]);
  assert.equal(vpc.assets.data.href, 'https://x/a.copc.laz');
  assert.ok(vpc.bbox[0] > 7.4 && vpc.bbox[3] < 7.46, 'Umriss in WGS 84');
});

test('Zonenstatistik: Histogramm blockweise, Bericht in Worten, Karten und PDF', async () => {
  const { createZonalAccumulator } = await import('./zonal.js');
  const { buildZonalReport, zonalHistogramSvg, zonalReportPdf } = await import('./zonalReport.js');
  const ring = [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]];
  const accumulator = createZonalAccumulator({ difference: true });
  // Zwei Blöcke: links −2 m, rechts +1 m.
  accumulator.add({ originX: 0, originY: 10, width: 5, height: 10, res: 1, values: new Float32Array(50).fill(-2) }, ring);
  accumulator.add({ originX: 5, originY: 10, width: 5, height: 10, res: 1, values: new Float32Array(50).fill(1) }, ring);
  const stats = accumulator.result(ring);
  assert.equal(stats.count, 100);
  assert.equal(stats.net, -50);
  assert.equal(stats.distribution.counts.reduce((a, b) => a + b, 0), 100);
  assert.deepEqual([stats.percentiles.p5, stats.percentiles.p95].map((v) => Math.round(v * 100) / 100), [-2, 1]);
  const report = buildZonalReport(stats, { areaName: 'Zunge', inputLabel: 'DSM-DIFF', difference: true, crsText: 'LV95', res: 1, referenceGiven: false });
  assert.match(report.summary, /Zunge/);
  assert.ok(report.figures.some((group) => group.rows.some((row) => row.strong && /^−50 m³/.test(row.value))), 'Bilanz hervorgehoben');
  assert.match(zonalHistogramSvg(report), /^<svg[\s\S]*<rect/);
  const pdf = await zonalReportPdf(report);
  assert.equal(String.fromCharCode(...pdf.slice(0, 5)), '%PDF-');
});

test('Raster ohne Übersichtsstufen: ob es sichtbar ist, hängt an der Zoomstufe, nicht an der einzelnen Kachel', async () => {
  const { tooCoarse } = await import('../import/styledRaster.js');
  const stage = { tileWidth: 512, tileHeight: 512, pixelSize: 2 };
  // swissALTI3D 2 m bei 46.6° N: Stufe 13 hat 13.1 m je Pixel, Stufe 12 das Doppelte.
  assert.equal(tooCoarse(stage, 13.1), false);
  assert.equal(tooCoarse(stage, 26.2), true);
});

test('Zonenstatistik: NMAD und Perzentile wie direkt gerechnet', async () => {
  const { createZonalAccumulator } = await import('./zonal.js');
  const values = Float32Array.from({ length: 401 }, (_, i) => Math.round(300 * Math.sin(i * 1.7) + (i % 9) * 40) / 100);
  const accumulator = createZonalAccumulator({ difference: true });
  const ring = [[0, 0], [401, 0], [401, 1], [0, 1]];
  accumulator.add({ originX: 0, originY: 1, width: 401, height: 1, res: 1, values }, ring);
  const stats = accumulator.result(ring);
  const sorted = [...values].sort((a, b) => a - b);
  const median = sorted[200];
  const mad = sorted.map((v) => Math.abs(v - median)).sort((a, b) => a - b)[200];
  assert.ok(Math.abs(stats.median - median) < 0.006);
  assert.ok(Math.abs(stats.nmad - 1.4826 * mad) < 0.03, `${stats.nmad} statt ${1.4826 * mad}`);
  assert.ok(Math.abs(stats.percentiles.p5 - sorted[20]) < 0.006 && Math.abs(stats.percentiles.p95 - sorted[380]) < 0.006);
});

test('Zonenstatistik: Histogramm und Höhenklassen tragen die Farben der Karte', async () => {
  const { buildZonalReport, histogramBars, reportHistogram } = await import('./zonalReport.js');
  const { schemeColor } = await import('../geoprocessing/diffClasses.js');
  // −30 … +5 m, je 1 cm gleich viele Zellen, dazu ein einzelner Ausreisser bei +60 m.
  const counts = new Array(9001).fill(0).fill(10, 0, 3501);
  counts[9000] = 1;
  const distribution = { first: -30, step: 0.01, counts };
  const histogram = reportHistogram(distribution);
  assert.ok(histogram.to <= 6, 'der Ausreisser streckt die Achse nicht');
  assert.ok(Math.abs(histogram.shares.reduce((a, b) => a + b, 0) + histogram.outside - 1) < 1e-9);
  const scheme = { edges: [-25, -12.5, -1, 1], colors: [[70, 0, 75], [232, 40, 32], [255, 237, 160], null, [35, 139, 69]] };
  const cells = 35011;
  const net = 10 * counts.slice(0, 3501).reduce((sum, _, i) => sum + (-30 + i * 0.01), 0) + 60;
  const stats = { count: cells, area: cells * 4, polygonArea: cells * 4, cell: 2, min: -30, max: 60, mean: net / cells, median: -12.5, std: 10, nmad: 13, percentiles: { p5: -28, p25: -21, p75: -4, p95: 3 }, gain: 1, loss: -1, net: net * 4, distribution };
  const dates = { reference: { start: '2012-09-14T00:00:00.000Z' }, input: { start: '2026-08-19T00:00:00.000Z' } };
  const report = buildZonalReport(stats, { areaName: 'P', inputLabel: 'A', referenceLabel: 'B', difference: true, crsText: 'LV95', res: 2, referenceGiven: false, scheme, dates });
  for (const bar of histogramBars(report)) {
    assert.deepEqual(bar.color, schemeColor(scheme, (bar.from + bar.to) / 2) ?? [188, 194, 202]);
    for (const edge of scheme.edges) assert.ok(!(edge > bar.from && edge < bar.to), 'Farbe wechselt genau an der Klassengrenze');
  }
  assert.equal(report.classes.length, 5);
  assert.equal(report.classes[0].color, 'rgb(70, 0, 75)');
  assert.ok(report.figures.at(-1).rows.some((row) => /\/a$/.test(row.value)), 'Bilanz pro Jahr, weil beide Tage bekannt sind');
  assert.match(report.base.map((row) => row.value).join('|'), /2012.*2026/);
});

test('DSM-Raster-Darstellung: Farbverlauf, Umkehren, Min–Max, Schattierung', async () => {
  const { colorizeHeightsStyled, tileHillshade } = await import('../layers/swissSpecialFlights/rasterLayer.js');
  const values = Float32Array.from({ length: 16 }, (_, i) => 1000 + (i % 4) * 10);
  const stretch = { min: 1005, max: 1025, lo: 1000, hi: 1030 };
  const plain = colorizeHeightsStyled(values, stretch, { ramp: 'gray', stretch: 'minmax', shade: 0 }, 1, 4);
  assert.deepEqual([plain[0], plain[4], plain[12]], [0, 85, 255], 'Min–Max: 1000 m schwarz, 1010 m ein Drittel, 1030 m weiss');
  const inverted = colorizeHeightsStyled(values, stretch, { ramp: 'gray', stretch: 'minmax', invert: true, shade: 0 }, 1, 4);
  assert.equal(inverted[0], 255);
  const shaded = colorizeHeightsStyled(values, stretch, { ramp: 'gray', stretch: 'minmax', shade: 1 }, 1, 4);
  assert.notEqual(shaded[4 * 5], plain[4 * 5], 'Schattierung verändert die Helligkeit am Hang');
  // Vorgabe beim Start: Minimum – Maximum mit 45 % Schattierung.
  const { DEFAULT_DSM_STYLE } = await import('../layers/swissSpecialFlights/rasterLayer.js');
  assert.deepEqual({ ...DEFAULT_DSM_STYLE }, { ramp: 'height', invert: false, stretch: 'minmax', shade: 0.45 });
  // Gemerkte Schummerung (Uint8) ergibt dasselbe Bild wie die frisch gerechnete.
  const cached = colorizeHeightsStyled(values, stretch, { ramp: 'gray', stretch: 'minmax', shade: 1 }, 1, 4, tileHillshade(values, 4, 1));
  for (let i = 0; i < shaded.length; i += 1) assert.ok(Math.abs(cached[i] - shaded[i]) <= 1, `Pixel ${i}`);
});

test('STAC-Anbieter: Gruppen, eindeutige Ids, statische Kataloge erkannt', () => {
  const ids = STAC_PROVIDERS.map((entry) => entry.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const entry of STAC_PROVIDERS) {
    assert.ok(Object.hasOwn(PROVIDER_GROUPS, entry.group), entry.id);
    assert.equal(Boolean(entry.static), isStaticCatalogUrl(entry.url), entry.id);
    assert.match(entry.url, /^https:\/\//);
  }
  for (const group of ['ch', 'heights', 'ortho', 'eo']) assert.ok(STAC_PROVIDERS.filter((entry) => entry.group === group).length >= 3, group);
});

test('Statischer STAC-Katalog: Collections aus den Links, Items nach Ausschnitt und Datum', async () => {
  const base = 'https://example.org/stac/';
  const docs = {
    [`${base}catalog.json`]: { type: 'Catalog', links: [{ rel: 'child', href: './dtm/collection.json', title: 'Digitales Terrainmodell LIDAR 50cm' }, { rel: 'child', href: 'ortho/collection.json' }] },
    [`${base}dtm/collection.json`]: { type: 'Collection', extent: { spatial: { bbox: [[7, 46, 8, 47]] } }, links: [{ rel: 'child', href: './2024/catalog.json' }, { rel: 'item', href: './far.json' }] },
    [`${base}dtm/2024/catalog.json`]: { type: 'Catalog', links: [{ rel: 'item', href: './a.json' }, { rel: 'item', href: './old.json' }] },
    [`${base}dtm/2024/a.json`]: { type: 'Feature', id: 'a', bbox: [7.4, 46.9, 7.5, 47], properties: { datetime: '2024-05-01T00:00:00Z' }, assets: { dtm: { type: 'image/tiff; application=geotiff; profile=cloud-optimized', href: './a.tif' } } },
    [`${base}dtm/2024/old.json`]: { type: 'Feature', id: 'old', bbox: [7.4, 46.9, 7.5, 47], properties: { datetime: '2014-05-01T00:00:00Z' }, assets: {} },
    [`${base}dtm/far.json`]: { type: 'Feature', id: 'far', bbox: [7.9, 46.1, 8, 46.2], properties: { datetime: '2024-05-01T00:00:00Z' }, assets: {} },
  };
  const asked = [];
  const fetchImpl = async (url) => {
    asked.push(url);
    return docs[url] ? { ok: true, json: async () => structuredClone(docs[url]) } : { ok: false, status: 404 };
  };
  const collections = await fetchStaticCollections({ api: `${base}catalog.json`, fetchImpl });
  assert.deepEqual(collections.map((entry) => [entry.title, entry.id]), [
    ['Digitales Terrainmodell LIDAR 50cm', `${base}dtm/collection.json`],
    ['ortho', `${base}ortho/collection.json`],
  ]);
  assert.ok(collections[0].themes.includes('heights'));
  const { items, partial } = await searchStaticItems({ href: `${base}dtm/collection.json`, bbox: [7.3, 46.8, 7.6, 47.1], from: '2020', to: '2025', fetchImpl });
  assert.deepEqual(items.map((item) => item.id), ['a'], 'ausserhalb und zu alt fallen weg');
  assert.equal(items[0].asset.href, `${base}dtm/2024/a.tif`, 'relative Asset-Adresse aufgelöst');
  assert.equal(partial, false);
  // Collection ausserhalb des Ausschnitts: keine Kinder abrufen.
  asked.length = 0;
  assert.equal((await searchStaticItems({ href: `${base}dtm/collection.json`, bbox: [10, 50, 11, 51], fetchImpl })).items.length, 0);
  assert.equal(asked.length, 1);
});

test('Zonenstatistik: Karte der Fläche (Landeskarte 1:25 000, LV95) im Pop-up und im PDF', async () => {
  const { buildZonalReport, polygonCentre, zonalMapExtent, zonalReportPdf } = await import('./zonalReport.js');
  const polygon = [[2646000, 1140000], [2647000, 1140000], [2647000, 1140600], [2646000, 1140600]];
  const stats = { polygonArea: 6e5, area: 6e5, mean: -5.2, median: -5.4, min: -16, max: 5.7, std: 1.56, nmad: 1.2, percentiles: { p5: -9, p25: -6, p75: -4, p95: 1 }, gain: 3032, loss: -3.108e6, net: -3.105e6, distribution: { first: -16, step: 5.4, counts: [1, 4, 9, 4, 1] }, count: 2_400_000 };
  const report = buildZonalReport(stats, { areaName: 'Fläche 1', inputLabel: 'DSM 2025', referenceLabel: 'DSM 2024', difference: true, crsText: 'LV95', res: 0.5, referenceGiven: false, polygon });
  assert.deepEqual(polygonCentre(polygon), [2646500, 1140300]);
  // Etwas herausgezoomt: die Fläche füllt gut die Hälfte der Breite.
  const [e0, n0, e1, n1] = zonalMapExtent(polygon, 540 / 300);
  assert.ok(e0 < 2646000 && e1 > 2647000 && n0 < 1140000 && n1 > 1140600);
  assert.ok((e1 - e0) / 1000 > 1.7 && (e1 - e0) / 1000 < 2.5);
  assert.match(report.map.src, /pixelkarte-farbe-pk25\.noscale/, 'Landeskarte 1:25 000');
  assert.match(report.map.src, /CRS=EPSG%3A2056/);
  assert.ok(report.map.ticksE.length >= 2 && report.map.ticksN.length >= 1);
  assert.equal(report.map.points.split(' ').length, 4);
  // Ausserhalb der Schweiz (kein Polygon in LV95): keine Karte.
  assert.equal(buildZonalReport(stats, { areaName: 'x', inputLabel: 'y', difference: true, crsText: 'UTM', res: 1, referenceGiven: false, polygon: null }).map, null);
  const calls = [];
  const bytes = await zonalReportPdf(report, {
    renderMap: async (ring, options) => {
      calls.push(options);
      return { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), width: 30, height: 20, layer: 'ch.swisstopo.pixelkarte-farbe-pk25.noscale', bbox: zonalMapExtent(ring, options.widthPx / options.heightPx) };
    },
  });
  assert.equal(calls.length, 1);
  assert.ok(calls[0].widthPx > 1300 && calls[0].heightPx > 450, 'scharf genug (≈ 216 dpi)');
  assert.ok(new TextDecoder('latin1').decode(bytes).includes('/DCTDecode'), 'Kartenbild eingebettet');
  // Ohne Karte (Fehler beim WMS): der Bericht entsteht trotzdem.
  const fallback = await zonalReportPdf(report, { renderMap: async () => { throw new Error('offline'); } });
  assert.ok(fallback.length > 500);
});

test('GeoTIFF: benutzerdefiniertes LV95/LV03 (Esri/FME, ohne EPSG-Code) wird erkannt', async () => {
  const { epsgFromGeoTiff } = await import('../data/cogReader.js');
  const bytes = (text) => Array.from(text, (c) => c.charCodeAt(0));
  const dir = (...entries) => [1, 1, 0, entries.length, ...entries.flat()];
  // Kanton Bern (geofiles.be.ch): 32767 mit Zitat "CH1903+ / LV95".
  assert.equal(epsgFromGeoTiff(dir([1024, 0, 1, 1], [3072, 0, 1, 32767], [3073, 34737, 15, 0]), [], bytes('CH1903+ / LV95|')), 2056);
  // Nur Parameter: Falsch-Ost/-Nord von LV95.
  assert.equal(epsgFromGeoTiff(dir([3072, 0, 1, 32767], [3082, 34736, 1, 0], [3083, 34736, 1, 1]), [2600000, 1200000]), 2056);
  // LV03: 600 000 / 200 000 mit Zentrum Bern.
  assert.equal(epsgFromGeoTiff(dir([3072, 0, 1, 32767], [3082, 34736, 1, 0], [3083, 34736, 1, 1], [3088, 34736, 1, 2]), [600000, 200000, 7.4395833333]), 21781);
  // Gewöhnlicher Code bleibt; Unbekanntes bleibt null.
  assert.equal(epsgFromGeoTiff(dir([3072, 0, 1, 32632])), 32632);
  assert.equal(epsgFromGeoTiff(dir([3072, 0, 1, 32767], [3082, 34736, 1, 0], [3083, 34736, 1, 1]), [500000, 0]), null);
});

test('STAC: Collections ohne Zugriff (CORS, Konto) werden erkannt und gemerkt', async () => {
  const { createAccessChecker, probeCollectionAccess } = await import('./stacApi.js');
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  const COG = 'image/tiff; application=geotiff; profile=cloud-optimized';
  const asked = [];
  const item = (href, type = COG) => ({ ok: true, json: async () => ({ features: [{ id: 'x', assets: { data: { type, href } } }] }) });
  const fetchImpl = async (url) => {
    asked.push(url);
    if (url.includes('/collections/open/items')) return item('https://open.example/a.tif');
    if (url.includes('/collections/cop-dem/items')) return item('https://blocked.example/b.tif');
    if (url.includes('/collections/paid/items')) return item('https://paid.example/c.tif');
    if (url.includes('/collections/vector/items')) return item('https://open.example/d.zip', 'application/zip');
    if (url.startsWith('https://open.example/')) return { ok: true, status: 206 };
    if (url.startsWith('https://paid.example/')) return { ok: false, status: 403 };
    if (url.startsWith('https://blocked.example/')) throw new TypeError('Failed to fetch');
    return { ok: false, status: 404 };
  };
  const checker = createAccessChecker({ fetchImpl, storage });
  const api = 'https://stac.example/v1';
  assert.equal(await probeCollectionAccess({ api, collection: 'open', checker, fetchImpl }), true);
  assert.equal(await probeCollectionAccess({ api, collection: 'cop-dem', checker, fetchImpl }), false, 'CORS gesperrt');
  assert.equal(await probeCollectionAccess({ api, collection: 'paid', checker, fetchImpl }), false, 'nur mit Konto (403)');
  assert.equal(await probeCollectionAccess({ api, collection: 'vector', checker, fetchImpl }), null, 'kein COG: bleibt gelistet');
  // Gemerkt: ein neuer Prüfer fragt nicht noch einmal.
  const before = asked.length;
  const again = createAccessChecker({ fetchImpl, storage });
  assert.equal(await probeCollectionAccess({ api, collection: 'cop-dem', checker: again, fetchImpl }), false);
  assert.equal(asked.length, before);
});

test('Kachelsammlung (OpenTopography): je Datei im Ausschnitt ein Item, die nächste zuerst', async () => {
  const tile = (lat, lon) => {
    const name = `Copernicus_DSM_10_${lat < 0 ? 'S' : 'N'}${Math.abs(lat)}_${lon < 0 ? 'W' : 'E'}${Math.abs(lon)}_DEM.tif`;
    return [name, { href: `https://example.org/COP30/${name}`, type: 'image/tiff; application=geotiff; profile=cloud-optimized', bbox: [lon, lat, lon + 1, lat + 1] }];
  };
  const item = { type: 'Feature', id: 'COP30_hh', bbox: [-180, -90, 180, 84], geometry: null, properties: { datetime: '2024-07-23T00:00:00Z' }, assets: { ...Object.fromEntries([tile(0, 6), tile(-10, -78), tile(-9, -78), tile(30, 79)]), 'COP30_hh.vrt': { href: 'https://example.org/COP30_hh.vrt' } }, links: [] };
  const fetchImpl = async () => ({ ok: true, json: async () => structuredClone(item) });
  const search = (bbox, more = {}) => searchStaticItems({ href: 'https://example.org/item.json', bbox, fetchImpl, ...more });
  const peru = await search([-77.7, -9.2, -77.5, -8.9]);
  assert.deepEqual(peru.items.map(({ id }) => id), ['Copernicus_DSM_10_S10_W78_DEM', 'Copernicus_DSM_10_S9_W78_DEM']);
  assert.equal(peru.items[0].asset.href, 'https://example.org/COP30/Copernicus_DSM_10_S10_W78_DEM.tif');
  assert.deepEqual(peru.items[0].bbox, [-78, -10, -77, -9]);
  assert.equal((await search([-77.7, -9.2, -77.5, -8.9], { maxItems: 1 })).items[0].id, 'Copernicus_DSM_10_S10_W78_DEM');
  assert.equal((await search([-30, 10, -29, 11])).items.length, 0, 'offenes Meer: keine Datei');
  // Gewöhnliche Items (mehrere Assets am selben Ort oder ohne eigene Ausdehnung) bleiben ganz.
  const plain = { ...item, assets: { dsm: { ...tile(0, 6)[1] }, dtm: { ...tile(0, 6)[1] } } };
  assert.deepEqual(splitTiles(plain, [0, 0, 1, 1]), [plain]);
});
