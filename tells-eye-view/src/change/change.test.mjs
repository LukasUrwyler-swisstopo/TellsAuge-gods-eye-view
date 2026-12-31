import assert from 'node:assert/strict';
import test from 'node:test';
import { changeAreas, labelRegions, traceRegion } from './changeAreas.js';
import { coregister, shiftGrid } from './coregister.js';
import { fillSmooth, sampleGrid, slopeGrid } from './gridMath.js';
import { m3c2 } from './m3c2.js';
import { elevationBands, massBalance } from './massBalance.js';
import { median, nmad, randomOf } from './robust.js';
import { covariance, errorOfMean, fitVariogram, stableError } from './uncertainty.js';

const random = randomOf(3);
const gauss = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
/** Hügeliges Gelände in alle Richtungen (m). */
const terrain = (x, y) => 40 * Math.sin(x / 60) * Math.cos(y / 75) + 25 * Math.sin((x + 2 * y) / 110) + 0.05 * x;
const grid = (width, height, res, z) => {
  const values = new Float32Array(width * height);
  for (let r = 0; r < height; r += 1) for (let c = 0; c < width; c += 1) values[r * width + c] = z((c + 0.5) * res, 1000 - (r + 0.5) * res, c, r);
  return { originX: 0, originY: 1000, width, height, res, values };
};

test('median and NMAD', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  const values = Float64Array.from({ length: 40_000 }, gauss);
  for (let i = 0; i < 400; i += 1) values[i] = 1000;
  assert.ok(Math.abs(nmad(values) - 1) < 0.03, 'outliers do not matter');
});

test('co-registration finds a known shift despite noise and real change', () => {
  const [sx, sy, sz] = [3.4, -2.2, 1.7];
  const reference = grid(400, 400, 2, (x, y) => terrain(x, y) + 0.15 * gauss());
  // Das zweite Modell liegt verschoben, ein Viertel des Gebiets hat sich gesenkt.
  const dem = grid(400, 400, 2, (x, y, c, r) => terrain(x - sx, y - sy) + sz + 0.15 * gauss() - (c < 200 && r < 200 ? 6 : 0));
  const found = coregister(reference, dem);
  assert.ok(found.converged);
  assert.ok(Math.abs(found.dx + sx) < 0.05 && Math.abs(found.dy + sy) < 0.05 && Math.abs(found.dz + sz) < 0.05, `${found.dx} ${found.dy} ${found.dz}`);
  // Mit der verschobenen Lage bleibt ausserhalb der Senkung nur das Rauschen.
  const moved = shiftGrid(dem, found);
  const rest = [];
  for (let r = 210; r < 390; r += 1) for (let c = 210; c < 390; c += 1) rest.push(moved.values[r * 400 + c] - reference.values[r * 400 + c]);
  assert.ok(nmad(rest) < 0.25 && Math.abs(median(rest)) < 0.03);
  assert.ok(found.after.nmad < found.before.nmad / 3);
});

test('co-registration: height only, tilt, and terrain without information', () => {
  const reference = grid(200, 200, 2, terrain);
  const up = coregister(reference, grid(200, 200, 2, (x, y) => terrain(x, y) + 2.5), { horizontal: false });
  assert.ok(Math.abs(up.dz + 2.5) < 1e-3 && up.dx === 0);
  const tilted = grid(200, 200, 2, (x, y) => terrain(x, y) + 0.004 * x + 1);
  const fixed = shiftGrid(tilted, coregister(reference, tilted, { tilt: true }));
  assert.ok(Math.abs(fixed.values[100 * 200 + 20] - reference.values[100 * 200 + 20]) < 0.05);
  assert.throws(() => coregister(grid(200, 200, 2, () => 5), grid(200, 200, 2, () => 6)), { code: 'flat' });
});

/** Zufallsfeld mit bekannter Korrelation: gleitendes Mittel über eine Scheibe (sphärisch ähnliche Kovarianz). */
function correlated(size, radius, sigma) {
  const pad = radius;
  const w = size + 2 * pad;
  const noise = Float64Array.from({ length: w * w }, gauss);
  const disc = [];
  for (let r = -radius; r <= radius; r += 1) for (let c = -radius; c <= radius; c += 1) if (r * r + c * c <= radius * radius) disc.push([c, r]);
  const values = new Float32Array(size * size);
  for (let r = 0; r < size; r += 1)
    for (let c = 0; c < size; c += 1) {
      let sum = 0;
      for (const [dc, dr] of disc) sum += noise[(r + pad + dr) * w + c + pad + dc];
      values[r * size + c] = (sigma * sum) / Math.sqrt(disc.length);
    }
  return { originX: 0, originY: size, width: size, height: size, res: 1, values };
}

test('uncertainty: predicted error of a mean matches the spread of many simulated fields', () => {
  const [size, box] = [120, 40];
  const means = [];
  const predicted = [];
  const inside = (c, r) => c >= 40 && c < 40 + box && r >= 40 && r < 40 + box;
  const cells = Int32Array.from({ length: box * box }, (_, i) => (40 + Math.floor(i / box)) * size + 40 + (i % box));
  for (let run = 0; run < 60; run += 1) {
    const field = correlated(size, 5, 0.3);
    means.push(cells.reduce((sum, i) => sum + field.values[i], 0) / cells.length);
    if (run < 8) predicted.push(errorOfMean(stableError(field, (c, r) => !inside(c, r)).model, field, cells, inside, box * box));
  }
  const real = Math.sqrt(means.reduce((sum, v) => sum + v * v, 0) / means.length);
  const expected = predicted.reduce((sum, v) => sum + v, 0) / predicted.length;
  assert.ok(expected / real > 0.7 && expected / real < 1.4, `${expected} against ${real}`);
  // Unabhängig gerechnet wäre der Fehler viel zu klein.
  assert.ok(expected > (5 * 0.3) / box);
});

test('uncertainty: bias, sigma and the limits of the integral', () => {
  const field = grid(200, 200, 1, () => 0.4 + 0.2 * gauss());
  const error = stableError(field, () => true);
  assert.ok(Math.abs(error.bias - 0.4) < 0.01 && Math.abs(error.sigma - 0.2) < 0.01);
  // Voll korreliert (Reichweite viel grösser als die Fläche): der Fehler bleibt der einer Zelle.
  const cells = Int32Array.from({ length: 100 }, (_, i) => 10 * 200 + 10 + (i % 10) + 200 * Math.floor(i / 10));
  const inside = (c, r) => c >= 10 && c < 20 && r >= 10 && r < 20;
  const wide = errorOfMean({ variance: 0.04, parts: [{ sill: 0.04, range: 5000 }] }, field, cells, inside, 100);
  assert.ok(Math.abs(wide - 0.2) < 0.012, `${wide}`);
  const model = fitVariogram([{ lag: 1, gamma: 0.01 }, { lag: 5, gamma: 0.03 }, { lag: 20, gamma: 0.04 }, { lag: 60, gamma: 0.04 }], 0.04, 1);
  assert.ok(Math.abs(covariance(model, 0) - 0.04) < 1e-9 && covariance(model, 100) === 0);
});

test('change areas: polygons, areas, volumes, holes and small spots', () => {
  const change = grid(60, 40, 2, (_x, _y, c, r) => {
    if (c >= 5 && c < 15 && r >= 5 && r < 25) return c >= 9 && c < 11 && r >= 10 && r < 12 ? 0 : -3;
    if (c >= 30 && c < 50 && r >= 10 && r < 20) return 2;
    if (c === 55 && r === 35) return 9;
    return 0.05;
  });
  const { areas, dropped } = changeAreas(change, { threshold: 0.5, minArea: 20, smooth: false, tolerance: 0 });
  assert.deepEqual(areas.map(({ kind, area }) => [kind, area]), [['gain', 800], ['loss', 784]]);
  assert.equal(dropped, 1);
  assert.equal(areas[0].volume, 1600);
  assert.equal(areas[1].volume, -3 * 784);
  assert.equal(areas[1].rings.length, 2, 'the hole stays');
  assert.deepEqual(areas[0].rings, [[[60, 980], [100, 980], [100, 960], [60, 960]]]);
  // Loch füllen: Es zählt mit dem Mittel der Nachbarn nur, wenn es keinen Wert hat.
  const filled = changeAreas(change, { threshold: 0.5, minArea: 20, smooth: false, tolerance: 0, holes: 20 });
  assert.equal(filled.areas.find(({ kind }) => kind === 'loss').rings.length, 1);
  assert.ok(Math.abs(filled.areas.find(({ kind }) => kind === 'loss').volume + 3 * 784) < 1e-3);
  assert.equal(changeAreas(change, { threshold: 0.5, kinds: 'loss' }).areas.length, 1);
});

test('regions that touch only at a corner stay separate rings', () => {
  const classes = Int8Array.from([1, 1, 1, 1, 0, 1, 1, 1, 0]);
  const { labels, regions } = labelRegions(classes, 3, 3);
  assert.equal(regions.length, 1);
  const rings = traceRegion(labels, 3, 3, regions[0]);
  assert.equal(rings.length, 2);
  assert.equal(rings[1].length, 4);
  assert.equal(labelRegions(Int8Array.from([1, 0, 0, 1]), 2, 2).regions.length, 2);
});

test('mass balance: gaps get the mean of their band, density and period', () => {
  const heights = Float32Array.from({ length: 400 }, (_, i) => 2000 + i);
  const dh = Float32Array.from({ length: 400 }, (_, i) => (i < 100 ? -4 : i < 200 ? -2 : i < 300 ? Number.NaN : 0));
  // In der untersten Stufe fehlt die Hälfte.
  for (let i = 0; i < 100; i += 2) dh[i] = Number.NaN;
  const result = elevationBands(dh, heights, 25, { step: 100 });
  assert.deepEqual(result.bands.map(({ mean }) => mean), [-4, -2, -1, 0]);
  assert.equal(result.bands[2].filled, true);
  assert.equal(result.volume, -7 * 100 * 25);
  assert.equal(result.measured, 250 * 25);
  const mass = massBalance(result, { years: 5, meanError: 0.1 });
  assert.ok(Math.abs(mass.specific + (7 / 4) * 0.85) < 1e-12);
  assert.ok(Math.abs(mass.rate - mass.specific / 5) < 1e-12);
  assert.ok(Math.abs(mass.mass + (17_500 * 850) / 1000) < 1e-9);
  assert.ok(Math.abs(mass.specificError - Math.hypot(0.1 * 0.85, 1.75 * 0.06)) < 1e-9);
});

/** Punkte auf einer schiefen Ebene mit der Normalen n, um `offset` entlang n verschoben. */
function planeCloud(n, offset, count, noise = 0) {
  const [nx, ny, nz] = n;
  const u = Math.abs(nz) > 0.9 ? [1, 0, 0] : [ny, -nx, 0].map((v) => v / Math.hypot(nx, ny));
  const w = [ny * u[2] - nz * u[1], nz * u[0] - nx * u[2], nx * u[1] - ny * u[0]];
  const cloud = { x: new Float64Array(count), y: new Float64Array(count), z: new Float64Array(count) };
  for (let i = 0; i < count; i += 1) {
    const [a, b, c] = [20 * random(), 20 * random(), offset + noise * gauss()];
    cloud.x[i] = 100 + a * u[0] + b * w[0] + c * nx;
    cloud.y[i] = 200 + a * u[1] + b * w[1] + c * ny;
    cloud.z[i] = 50 + a * u[2] + b * w[2] + c * nz;
  }
  return cloud;
}

test('M3C2 measures along the normal, also on a steep wall', () => {
  for (const normal of [[0, 0, 1], [0.8, 0, 0.6], [0.6, 0.78, 0.18]]) {
    const n = normal.map((v) => v / Math.hypot(...normal));
    const result = m3c2(planeCloud(n, 0, 20_000, 0.02), planeCloud(n, 0.5, 20_000, 0.02), { normal: 2, projection: 1, depth: 3, spacing: 1, registration: 0.01 });
    const distances = [...result.distance].filter(Number.isFinite);
    assert.ok(distances.length > 300);
    assert.ok(Math.abs(median(distances) - 0.5) < 0.01, `${n}: ${median(distances)}`);
    // LoD ≈ 1.96 · (√(2 · 0.02² / 39) + 0.01).
    assert.ok(Math.abs(median([...result.lod].filter(Number.isFinite)) - 0.0285) < 0.004);
    assert.ok(Math.abs(median([...result.nz]) - n[2]) < 0.01);
  }
  // Senkrecht gemessen ist derselbe Abstand an der steilen Wand viel grösser.
  const n = [0.8, 0, 0.6];
  const vertical = m3c2(planeCloud(n, 0, 20_000), planeCloud(n, 0.3, 20_000), { normal: 2, projection: 0.2, depth: 3, spacing: 1, vertical: true });
  assert.ok(Math.abs(median([...vertical.distance].filter(Number.isFinite)) - 0.5) < 0.02);
});

test('M3C2: no counterpart gives no distance, few points no detection limit', () => {
  const n = [0, 0, 1];
  const far = m3c2(planeCloud(n, 0, 5000), planeCloud(n, 10, 5000), { normal: 2, projection: 1, depth: 3, spacing: 2 });
  assert.ok([...far.distance].every(Number.isNaN));
  const thin = m3c2(planeCloud(n, 0, 5000), planeCloud(n, 1, 200), { normal: 2, projection: 1, depth: 3, spacing: 2 });
  assert.ok([...thin.distance].some(Number.isFinite) && [...thin.lod].some(Number.isNaN));
});

test('grid helpers: bilinear, slope and smooth filling', () => {
  const plane = grid(50, 50, 2, (x, y) => 0.5 * x + y);
  assert.ok(Math.abs(sampleGrid(plane, 31.3, 955.1) - (15.65 + 955.1)) < 1e-3);
  assert.ok(Number.isNaN(sampleGrid(plane, -5, 955)));
  assert.ok(Math.abs(slopeGrid(plane)[25 * 50 + 25] - (Math.atan(Math.hypot(0.5, 1)) * 180) / Math.PI) < 1e-3);
  const holed = { ...plane, values: plane.values.slice() };
  for (let r = 15; r < 30; r += 1) for (let c = 15; c < 30; c += 1) holed.values[r * 50 + c] = Number.NaN;
  assert.equal(fillSmooth(holed), 225);
  assert.ok(Math.abs(holed.values[22 * 50 + 22] - plane.values[22 * 50 + 22]) < 1.5);
  assert.equal(holed.values[0], plane.values[0]);
});
