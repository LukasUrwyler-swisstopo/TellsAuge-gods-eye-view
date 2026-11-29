import assert from 'node:assert/strict';
import test from 'node:test';
import {
  coordinateSections,
  describePoint,
  formatDegrees,
  formatMetres,
  formatUtc,
  stacCollectionBrowserUrl,
  stacItemApiUrl,
  stacItemBrowserUrl,
  stacItemsAtUrl,
} from './probeModel.js';

const t = (key, params = {}) =>
  key.replace(/\{(\w+)\}/g, (_, name) => String(params[name] ?? ''));

test('STAC-Verweise entsprechen dem Browser von geo.admin.ch', () => {
  const collection = 'ch.swisstopo.spezialbefliegungen';
  assert.equal(
    stacItemBrowserUrl(collection, 'kry-2019-08-25t10250000'),
    'https://data.geo.admin.ch/browser/index.html#/collections/ch.swisstopo.spezialbefliegungen/items/kry-2019-08-25t10250000',
  );
  assert.equal(
    stacCollectionBrowserUrl(collection),
    'https://data.geo.admin.ch/browser/index.html#/collections/ch.swisstopo.spezialbefliegungen?.language=en',
  );
  assert.equal(
    stacItemApiUrl(collection, 'kry-2019-08-25t10250000'),
    'https://data.geo.admin.ch/api/stac/v1/collections/ch.swisstopo.spezialbefliegungen/items/kry-2019-08-25t10250000',
  );
  assert.match(
    stacItemsAtUrl('ch.swisstopo.swissalti3d', 8.39, 46.55),
    /items\?bbox=8\.39,46\.55,8\.39,46\.55&limit=20$/,
  );
});

test('Zahlen und Zeiten sind lesbar formatiert', () => {
  assert.equal(formatMetres(2683197.824), '2 683 197.82');
  assert.equal(formatMetres(-0.04, 1), '0.0'); // keine "−0.0"
  assert.equal(formatMetres(-3.26, 1), '−3.3');
  assert.equal(formatMetres(NaN), '–');
  assert.equal(formatDegrees(8.5403), '8.5403000°');
  assert.equal(formatUtc(Date.UTC(2019, 7, 25, 10, 25)), '25.08.2019 10:25 UTC');
});

test('ein Punkt in der Schweiz erhält LV95 und LN02', () => {
  // Zürich HB, 408 m LN02 (REFRAME: 8.540338370 / 47.377582081 / 455.48 m
  // auf Bessel-Höhe 408; 408 m LN02 liegen 0.26 m tiefer).
  const point = describePoint({ lon: 8.540338370, lat: 47.377582081, height: 455.22 });
  assert.ok(Math.abs(point.swiss.east - 2683200) < 0.02);
  assert.ok(Math.abs(point.swiss.north - 1248000) < 0.02);
  assert.ok(Math.abs(point.swiss.ln02 - 408) < 0.05);
  assert.ok(Math.abs(point.swiss.offset - 47.22) < 0.06);
});

test('ausserhalb der Schweiz gibt es nur WGS 84', () => {
  const paris = describePoint({ lon: 2.3522, lat: 48.8566, height: 80 });
  assert.equal(paris.swiss, null);
  const sections = coordinateSections(paris, {
    t,
    target: 'Google 3D',
    heightSource: 'Quelle',
  });
  assert.deepEqual(
    sections.map((section) => section.title),
    ['WGS 84', 'Height source'],
  );
  assert.equal(sections[0].copy, '2.3522000\t48.8566000\t80.00');
});

test('Schema Punktwolke: Z reframed, swissALTI3D original, Differenz, Zuschlag', () => {
  const point = describePoint({ lon: 8.540338370, lat: 47.377582081, height: 456.22 });
  const [swiss, world] = coordinateSections(point, {
    t,
    target: 'PointCloud',
    targetHint: 'GLAMOS · kry-2015-08-05t09230000',
    heightSource: 'Quelle',
    terrainLn02: 408.2,
  });
  assert.equal(swiss.title, 'CH1903+ / LV95 · LN02');
  assert.deepEqual(
    swiss.rows.map((row) => row.label),
    [
      'E',
      'N',
      'PointCloud Z in LN02 [reframed – ellipsoid]',
      'swissALTI3D Z in LN02 [original Z LN02]',
      'Difference swissALTI3D to PointCloud',
      'LN02 to ellipsoidal',
    ],
  );
  assert.deepEqual(
    swiss.rows.map((row) => row.crs ?? null),
    ['EPSG:2056', 'EPSG:2056', 'EPSG:5728', 'EPSG:5728', null, null],
  );
  // Differenz = PointCloud − swissALTI3D, mit Vorzeichen.
  assert.equal(swiss.rows[4].hint, 'PointCloud − swissALTI3D');
  assert.equal(swiss.rows[4].value, '+0.8 m');
  assert.equal(swiss.rows[5].hint, 'REFRAME (HTRANS + CHGeo2004)');
  assert.match(swiss.copy, /^2683200\.\d\d\t1248000\.\d\d\t408\.\d\d$/);
  assert.deepEqual(
    world.rows.map((row) => row.crs),
    ['EPSG:4326', 'EPSG:4326', 'EPSG:4979'],
  );
});

test('ohne Höhendienst entfallen Original und Differenz, nicht aber der Zuschlag', () => {
  const point = describePoint({ lon: 8.54, lat: 47.37, height: 455 });
  const [swiss] = coordinateSections(point, {
    t,
    target: 'Google 3D',
    heightSource: '',
  });
  assert.deepEqual(
    swiss.rows.map((row) => row.label),
    ['E', 'N', 'Google 3D Z in LN02 [reframed – ellipsoid]', 'LN02 to ellipsoidal'],
  );
});

test('ohne Höhe bleiben die Höhenfelder leer statt falsch', () => {
  const point = describePoint({ lon: 8.54, lat: 47.37, height: null });
  assert.equal(point.swiss.ln02, null);
  const [swiss, world] = coordinateSections(point, {
    t,
    target: 'Google 3D',
    heightSource: '',
    terrainLn02: 410,
  });
  assert.equal(swiss.rows[2].value, '–');
  assert.equal(world.rows[2].value, '–');
});
