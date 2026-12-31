// DSM-Qualität: Kennzahlen, Lageversatz, Punkte und CSV, je gegen bekannte Werte.
import test from 'node:test';
import assert from 'node:assert/strict';
import { wgs84ToLv95, lv95ToWgs84 } from '../data/lv95.js';
import { markReason, officialPoints, parsePointTable, decodeText } from './controlPoints.js';
import { errorStatistics, pointQuality, sampleFields, surfaceQuality } from './quality.js';

const near = (value, wanted, tolerance, text = '') => assert.ok(Math.abs(value - wanted) <= tolerance, `${text} ${value} statt ${wanted} ± ${tolerance}`);
let seed = 7;
const uniform = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const noise = (sigma) => sigma * Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform());
const [E, N, W, H, RES] = [2_640_000, 1_140_000, 400, 300, 0.5];
const ground = (x, y) => 1800 + 12 * Math.sin((x - E) / 17) + 10 * Math.cos((y - N) / 13) + 0.1 * (x - E);
const raster = (height, frame = {}) => {
  const grid = { originX: E, originY: N, width: W, height: H, res: RES, ...frame };
  const values = new Float32Array(grid.width * grid.height);
  for (let i = 0; i < values.length; i += 1) values[i] = height(grid.originX + ((i % grid.width) + 0.5) * grid.res, grid.originY - (Math.floor(i / grid.width) + 0.5) * grid.res);
  return { ...grid, values };
};

test('Kennzahlen: von Hand nachgerechnet und an einer Normalverteilung', () => {
  const small = errorStatistics([-0.3, -0.1, 0, 0.1, 0.8]);
  near(small.mean, 0.1, 1e-12);
  assert.equal(small.median, 0);
  near(small.rmse, Math.sqrt((0.09 + 0.01 + 0.01 + 0.64) / 5), 1e-12);
  near(small.sd, Math.sqrt((0.16 + 0.04 + 0.01 + 0 + 0.49) / 4), 1e-12);
  near(small.nmad, 1.4826 * 0.1, 1e-9);
  assert.equal(small.q95, 0.8);
  const normal = errorStatistics(Float64Array.from({ length: 200_000 }, () => noise(0.1)));
  near(normal.nmad, 0.1, 0.001, 'NMAD');
  near(normal.q68, 0.1, 0.001, '68.3 %');
  near(normal.q95, 0.196, 0.002, '95 %');
  assert.equal(errorStatistics([]).n, 0);
});

test('Fläche: Versatz in Lage und Höhe wird gemessen, das Modell bleibt', () => {
  // Das DSM liegt 0.3 m zu weit östlich, 0.2 m zu weit südlich und 0.15 m zu hoch.
  const dem = raster((x, y) => ground(x - 0.3, y + 0.2) + 0.15 + noise(0.05));
  const before = dem.values.slice();
  const ref = raster(ground).values;
  const found = surfaceQuality({ blocks: [{ zone: 0, dem, ref }], rings: [null], auto: false, open: false });
  near(found.offset.dx, 0.3, 0.02, 'Ost');
  near(found.offset.dy, -0.2, 0.02, 'Nord');
  near(found.offset.dz, 0.15, 0.01, 'Höhe');
  assert.ok(Math.hypot(...found.offset.tilt) < 0.1, `Kippung ${found.offset.tilt}`);
  assert.equal(found.result.n, W * H);
  assert.equal(found.outliers, 0);
  assert.deepEqual(dem.values, before);
  assert.deepEqual([found.dh.width, found.dh.height, found.dh.res], [W, H, RES]);
  near(found.histogram.measured.reduce((sum, { y }) => sum + y, 0), 100, 2);
});

test('Fläche: automatisch nur offenes Gelände, verändertes Gelände zählt getrennt', () => {
  const inside = (x, y, [x0, y0, x1, y1]) => x > x0 && x < x1 && y > y0 && y < y1;
  const wood = [E + 20, N - 60, E + 80, N - 20];
  const slide = [E + 120, N - 60, E + 130, N - 50];
  const surface = (x, y) => ground(x, y) + (inside(x, y, wood) ? 15 : 0);
  const dem = raster((x, y) => surface(x, y) + (inside(x, y, wood) ? noise(3) : 0) + (inside(x, y, slide) ? -4 : 0) + 0.05 + noise(0.05));
  const found = surfaceQuality({ blocks: [{ zone: 0, dem, ref: raster(surface).values, high: null, low: raster(ground).values }], rings: [null], auto: true, open: true, maxSlope: 60 });
  near(found.result.median, 0.05, 0.005, 'Median');
  near(found.result.nmad, 0.05, 0.005, 'NMAD');
  near(found.result.q95, 0.13, 0.01, '95 %');
  // 10 × 10 m Rutschung von rund 180 × 150 m ohne Wald.
  near(found.outliers * found.raw.n * RES * RES, 100, 3, 'Fläche der Ausreisser');
  assert.ok(found.raw.rmse > 2 * found.result.rmse);
  // Der Wald fehlt samt Rand von 1 m.
  near((W * H - found.raw.n) * RES * RES, 62 * 42, 40, 'Wald');
});

test('Fläche: mehrere Kontrollflächen mit eigenen Kennzahlen und Lücken', () => {
  const ref = raster(ground).values;
  const box = (x0, y0, x1, y1) => [[E + x0, N - y0], [E + x1, N - y0], [E + x1, N - y1], [E + x0, N - y1]];
  const dem = raster((x, y) => (x > E + 60 && x < E + 70 ? Number.NaN : ground(x, y) + (x < E + 50 ? 0.1 : -0.3)));
  const found = surfaceQuality({ blocks: [{ zone: 0, dem, ref }, { zone: 1, dem: { ...dem }, ref }], rings: [box(10, 10, 40, 40), box(60, 10, 80, 30)], auto: false, open: false });
  near(found.zones[0].median, 0.1, 1e-3);
  near(found.zones[1].median, -0.3, 1e-3);
  assert.equal(found.zones[0].inside, 3600);
  near(found.zones[1].covered / found.zones[1].inside, 0.5, 0.01, 'Abdeckung');
  assert.throws(() => surfaceQuality({ blocks: [{ zone: 0, dem: raster(() => Number.NaN), ref }], rings: [null], auto: false, open: false }), { code: 'few-control' });
});

test('Punkte: Höhe, Neigung und Eignung der Stelle', () => {
  const plane = raster((x, y) => 500 + 0.1 * (x - E) - 0.05 * (y - N), { width: 11, height: 11 });
  const at = { e: E + 2.6, n: N - 2.7, h: 500 + 0.26 + 0.135 - 0.2 };
  const good = pointQuality(plane, at);
  near(good.dh, 0.2, 1e-3);
  near(good.slope, (Math.atan(Math.hypot(0.1, 0.05)) * 180) / Math.PI, 0.05, 'Neigung');
  assert.equal(good.reason, null);
  assert.equal(pointQuality(plane, at, { maxSlope: 5 }).reason, 'steep');
  const kerb = raster((x) => (x > E + 2.75 ? 501 : 500), { width: 11, height: 11 });
  assert.equal(pointQuality(kerb, { ...at, h: 500 }, { maxSlope: 60 }).reason, 'rough');
  assert.equal(pointQuality(plane, { e: E - 5, n: N, h: 500 }).reason, 'no-data');
  assert.equal(pointQuality(null, at).reason, 'no-data');
});

test('Fixpunkte: Zeichen an Mauern, Pfeiler und Türme sind keine Bodenpunkte', () => {
  for (const mark of ['Bolzen l+t, horizontal', 'Cheville cantonale, horizontale', 'Bolzen_horizontal', 'Bronzeplatte l+t']) assert.equal(markReason(mark), 'wall', mark);
  for (const mark of ['Turm', 'Granitpfeiler', 'Pilier béton', 'Pyramide']) assert.equal(markReason(mark), 'pillar', mark);
  for (const mark of ['Stein', 'Bolzen', 'Bolzen l+t, vertikal', 'Cheville s+t, verticale', 'Lochbolzen', 'Niete', '', null]) assert.equal(markReason(mark), null, String(mark));
});

test('Fixpunkte: volle Antworten werden geviertelt, Punkte ohne Höhe gezählt', async () => {
  const all = Array.from({ length: 700 }, (_, i) => ({ e: 2_600_005 + (i % 28) * 35, n: 1_200_005 + Math.floor(i / 28) * 38, i }));
  let calls = 0;
  const fetchImpl = async (url) => {
    calls += 1;
    const query = new URL(url).searchParams;
    assert.equal(query.get('sr'), '2056');
    const [x0, y0, x1, y1] = query.get('geometry').split(',').map(Number);
    const hits = all.filter(({ e, n }) => e >= x0 && e <= x1 && n >= y0 && n <= y1).slice(0, 200);
    return { ok: true, json: async () => ({ results: hits.map(({ e, n, i }) => ({ id: `P${i}`, layerBodId: 'ch.swisstopo.fixpunkte-lfp2', geometry: { coordinates: [Math.round(e), Math.round(n)] }, properties: { koordinate: `${e}.123 / ${n}.456`, hoehe_geom_m: i % 7 ? 500 + i : null, punktzeichen: 'Stein', label: `P${i}` } })) }) };
  };
  const { points, without } = await officialPoints([2_600_000, 1_200_000, 2_601_000, 1_201_000], { fetchImpl });
  assert.equal(points.length + without, 700);
  assert.equal(without, 100);
  assert.ok(calls <= 21, `${calls} Anfragen`);
  near(points[0].e % 1, 0.123, 1e-6, 'Millimeter');
  await assert.rejects(officialPoints([0, 0, 1, 1], { fetchImpl: async () => ({ ok: false, status: 503 }) }), /503/);
});

test('CSV: Trennzeichen, Kopfzeile, vertauschte Achsen, WGS 84, Dezimalkomma', () => {
  const same = (text, wanted = [2_640_123.45, 1_140_678.9, 1812.34]) => {
    const { points } = parsePointTable(text);
    near(points[0].e, wanted[0], 0.02);
    near(points[0].n, wanted[1], 0.02);
    near(points[0].h, wanted[2], 1e-9);
    return points;
  };
  assert.equal(same('Punkt;E;N;H\nG1;2640123.45;1140678.90;1812.34\nG2;2640100;1140600;1800')[1].name, 'G2');
  same("\uFEFFNr;Y;X;Höhe LN02 (m);sH\r\n1;2'640'123,45;1'140'678,90;1'812,34;0,02\r\n");
  same('G1,2640123.45,1140678.90,1812.34');
  same('# Kommentar\nG1 2640123.45 1140678.90 1812.34 0.012 0.02');
  same('G1\t1140678.90\t2640123.45\t1812.34');
  // Zwei Höhen: LN02 gilt, nicht die ellipsoidische.
  same('id;east;north;h_ell;h_ln02\nG1;2640123.45;1140678.9;1862.9;1812.34');
  const [lon, lat] = lv95ToWgs84(2_640_123.45, 1_140_678.9);
  same(`name,lat,lon,h\nG1,${lat.toFixed(8)},${lon.toFixed(8)},1812.34`);
  near(wgs84ToLv95(lon, lat)[0], 2_640_123.45, 0.01);
  assert.equal(parsePointTable('a;E;N;H\n1;2640123;1140678;1812\n2;;;\n3;2640123;1140678;').skipped, 2);
});

test('CSV: verständliche Fehler statt falscher Punkte', () => {
  const code = (text) => {
    try {
      return parsePointTable(text) && 'kein Fehler';
    } catch (error) {
      return error.code;
    }
  };
  assert.equal(code(''), 'csv-empty');
  assert.equal(code('Name;E;N;H\n'), 'csv-empty');
  assert.equal(code('G1;640123.45;140678.90;1812.34'), 'csv-lv03');
  assert.equal(code('G1;2640123.45;1140678.90'), 'csv-height');
  assert.equal(code('id;E;N;h_ell\nG1;2640123.45;1140678.90;1862.9'), 'csv-ellipsoid');
  assert.equal(code('Das ist kein Punkt\nund das hier auch nicht'), 'csv-coordinates');
  assert.equal(decodeText(Uint8Array.from([72, 0xf6, 104, 101])), 'Höhe');
});

test('Stichprobenfelder: gleichmässig, nur mit Daten, höchstens so viele wie erlaubt', () => {
  const overview = raster((x) => (x > E + 5000 ? Number.NaN : 1), { width: 100, height: 80, res: 100 });
  const boxes = sampleFields([E, N - 8000, E + 10_000, N], 200, 49, overview);
  assert.ok(boxes.length > 25 && boxes.length <= 49, `${boxes.length} Felder`);
  assert.ok(boxes.every(([x0, y0, x1, y1]) => x1 <= E + 5200 && x1 - x0 === 200 && y1 - y0 === 200));
  const spread = [0, 1].map((axis) => Math.max(...boxes.map((box) => box[axis])) - Math.min(...boxes.map((box) => box[axis])));
  assert.ok(spread[0] > 3500 && spread[1] > 6000, String(spread));
  assert.deepEqual(sampleFields([E + 6000, N - 1000, E + 7000, N], 200, 9, overview), []);
});
