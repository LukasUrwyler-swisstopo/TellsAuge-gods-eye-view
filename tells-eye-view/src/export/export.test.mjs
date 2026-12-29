import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CRS_WEB_MERCATOR,
  exportCrsOptions,
  utmZone,
} from './crs.js';
import { drawnFeatures, safeFileName, signedArea2 } from './features.js';
import { toKml } from './kml.js';
import { shapefileFiles, writeShapefile } from './shapefile.js';
import { crc32, zipStored } from './zip.js';

// Sollwerte PROJ 9 (gdaltransform, QGIS 3.44), 11.11.2026.
const PROJ = [
  ['EPSG:32632', 8.5403, 47.3776, 465298.05900722, 5247229.25582508],
  ['EPSG:32632', 6.1, 46.2, 276260.616276934, 5120357.74803484],
  ['EPSG:25832', 8.5403, 47.3776, 465298.059006912, 5247229.25570346],
  ['EPSG:32756', 151.2093, -33.8688, 334368.633648097, 6250948.34538501],
  ['EPSG:32618', -74.006, 40.7128, 583959.372324085, 4507350.99824332],
];

const optionFor = (id, lon, lat) =>
  exportCrsOptions([[lon, lat]]).options.find((option) => option.id === id);

test('UTM und ETRS89/UTM stimmen mit PROJ auf den Millimeter', () => {
  for (const [id, lon, lat, east, north] of PROJ) {
    const crs = optionFor(id, lon, lat);
    assert.ok(crs, `${id} wird angeboten`);
    const [x, y] = crs.project(lon, lat);
    assert.ok(Math.hypot(x - east, y - north) < 0.001, `${id}: ${x} ${y}`);
  }
  const [x, y] = CRS_WEB_MERCATOR.project(8.5403, 47.3776);
  assert.ok(Math.hypot(x - 950701.847221794, y - 6003927.27768308) < 0.001);
});

test('LV95 nur in der Schweiz, sonst UTM als Vorgabe', () => {
  const swiss = exportCrsOptions([[8.54, 47.37], [7.44, 46.95]]);
  assert.equal(swiss.defaultId, 'EPSG:2056');
  const paris = exportCrsOptions([[2.35, 48.85]]);
  assert.equal(paris.defaultId, 'EPSG:32631');
  assert.ok(!paris.options.some((option) => option.id === 'EPSG:2056'));
  assert.ok(paris.options.some((option) => option.id === 'EPSG:25831'));
  // Eine Form, die über die Grenze reicht: kein LV95.
  const border = exportCrsOptions([[8.54, 47.37], [8.54, 48.5]]);
  assert.ok(!border.options.some((option) => option.id === 'EPSG:2056'));
  assert.equal(utmZone(8.5), 32);
  assert.equal(utmZone(-74), 18);
  assert.equal(utmZone(179.9), 60);
});

const marks = [
  {
    id: 'a', type: 'area', manual: true, name: 'Fläche «Süd»', color: 'amber',
    ring: [[8.53, 47.37], [8.53, 47.38], [8.54, 47.38], [8.54, 47.37], [8.53, 47.37]],
  },
  { id: 'l', type: 'route', manual: true, name: '', color: 'red', path: [[8.53, 47.37], [8.54, 47.38]] },
  { id: 'p', type: 'pin', manual: true, label: 'Pin', color: 'cyan', latitude: 47.37, longitude: 8.53 },
  { id: 'x', type: 'area', manual: false, ring: [[0, 0], [1, 0], [1, 1], [0, 0]] },
];

test('gezeichnete Formen: nur von Hand gezeichnete, mit Typ und Name', () => {
  const features = drawnFeatures(marks);
  assert.deepEqual(features.map((feature) => feature.kind), ['polygon', 'line', 'point']);
  assert.equal(features[0].name, 'Fläche «Süd»');
  assert.equal(safeFileName('a/b:c*?.'), 'a_b_c_');
  assert.equal(safeFileName('   '), 'zeichnung');
});

test('Shapefile: Kopf, Ringe im Uhrzeigersinn, Satzlängen, Attribute', () => {
  const [polygon] = drawnFeatures(marks);
  const crs = exportCrsOptions([[8.53, 47.37]]).options[0];
  const parts = writeShapefile([polygon], crs);
  const shp = new DataView(parts.shp.buffer);
  assert.equal(shp.getInt32(0, false), 9994);
  assert.equal(shp.getInt32(24, false) * 2, parts.shp.length);
  assert.equal(shp.getInt32(28, true), 1000);
  assert.equal(shp.getInt32(32, true), 5);
  // Ring aus dem Datensatz lesen: im Uhrzeigersinn (negative Fläche).
  const points = shp.getInt32(100 + 8 + 40, true);
  const ring = [];
  for (let i = 0; i < points; i += 1) {
    const at = 100 + 8 + 44 + 4 + i * 16;
    ring.push([shp.getFloat64(at, true), shp.getFloat64(at + 8, true)]);
  }
  assert.ok(signedArea2(ring) < 0);
  assert.ok(ring.every(([x, y]) => x > 2_680_000 && y > 1_240_000));
  const shx = new DataView(parts.shx.buffer);
  assert.equal(shx.getInt32(24, false) * 2, parts.shx.length);
  assert.equal(shx.getInt32(100, false), 50); // erster Satz beginnt bei Byte 100
  // dBASE: Kopf, ein Satz, UTF-8-Name
  const dbf = parts.dbf;
  assert.equal(dbf[0], 0x03);
  assert.equal(new DataView(dbf.buffer).getUint32(4, true), 1);
  assert.ok(new TextDecoder().decode(dbf).includes('Fläche «Süd»'));
  assert.match(new TextDecoder().decode(parts.prj), /CH1903\+_LV95/);
  assert.equal(new TextDecoder().decode(parts.cpg), 'UTF-8');
});

test('Shapefile mit Höhen: Z-Typen, sobald jeder Punkt eine Höhe hat', () => {
  const crs = { project: (x, y) => [x, y], prj: '' };
  const make = (kind, type, coordinates) => ({ kind, name: 'x', color: 'primary', geometry: { type, coordinates } });
  const face = make('polygon', 'Polygon', [[[0, 0, 5], [0, 10, 7], [10, 0, 6], [0, 0, 5]]]);
  const view = (list) => new DataView(writeShapefile(list, crs).shp.buffer);
  const poly = view([face]);
  assert.equal(poly.getInt32(32, true), 15);
  assert.equal(poly.byteLength, 100 + 8 + 48 + 4 * 16 + 16 + 4 * 8);
  assert.deepEqual([poly.getFloat64(68, true), poly.getFloat64(76, true)], [5, 7]);
  const heights = 100 + 8 + 48 + 4 * 16 + 16;
  assert.deepEqual([0, 1, 2, 3].map((i) => poly.getFloat64(heights + i * 8, true)), [5, 7, 6, 5]);
  assert.equal(view([make('line', 'LineString', [[0, 0, 1], [1, 1, 2]])]).getInt32(32, true), 13);
  const point = view([make('point', 'Point', [3, 4, 9])]);
  assert.equal(point.getInt32(32, true), 11);
  assert.equal(point.getFloat64(100 + 8 + 20, true), 9);
  // Fehlt eine Höhe, bleibt es beim 2D-Typ.
  assert.equal(view([face, make('polygon', 'Polygon', [[[0, 0], [0, 1], [1, 0], [0, 0]]])]).getInt32(32, true), 5);
});

test('Shapefile-Export trennt Flächen, Linien und Punkte', () => {
  const crs = exportCrsOptions([[8.53, 47.37]]).options[0];
  const names = shapefileFiles(drawnFeatures(marks), crs, 'test').map((file) => file.name);
  assert.equal(names.length, 15);
  assert.ok(names.includes('test_flaechen.shp'));
  assert.ok(names.includes('test_linien.dbf'));
  assert.ok(names.includes('test_punkte.prj'));
  const single = shapefileFiles(drawnFeatures(marks).slice(0, 1), crs, 'nur');
  assert.deepEqual(single.map((file) => file.name), [
    'nur.shp', 'nur.shx', 'nur.dbf', 'nur.prj', 'nur.cpg',
  ]);
});

test('KML: WGS 84, äusserer Ring gegen den Uhrzeigersinn, Namen maskiert', () => {
  const kml = toKml(drawnFeatures(marks), { name: 'A & B' });
  assert.match(kml, /<kml xmlns="http:\/\/www\.opengis\.net\/kml\/2\.2">/);
  assert.match(kml, /<name>A &amp; B<\/name>/);
  const ring = /<outerBoundaryIs><LinearRing><coordinates>([^<]+)</.exec(kml)[1]
    .trim()
    .split(' ')
    .map((pair) => pair.split(',').slice(0, 2).map(Number));
  assert.ok(signedArea2(ring) > 0);
  assert.match(kml, /<Point><coordinates>8\.53000000,47\.37000000,0<\/coordinates><\/Point>/);
});

test('ZIP: CRC-32 und Aufbau', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  const zip = zipStored([{ name: 'a.txt', bytes: new TextEncoder().encode('Hallo') }]);
  const view = new DataView(zip.buffer);
  assert.equal(view.getUint32(0, true), 0x04034b50);
  assert.equal(view.getUint32(zip.length - 22, true), 0x06054b50);
  assert.equal(view.getUint16(zip.length - 22 + 10, true), 1);
});
