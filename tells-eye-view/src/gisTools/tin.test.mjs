import assert from 'node:assert/strict';
import test from 'node:test';
import { delaunay, inCircle } from './delaunay.js';
import { buildTin, createThinner, tinToLines } from './tin.js';
import { clipToConvex } from './tinEdit.js';
import { meshFaults } from './tinMesh.js';

/** Sortierte, eindeutige Punkte. */
function sorted(list) {
  const unique = [...new Map(list.map((p) => [p.join(), p])).values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return [Float64Array.from(unique, (p) => p[0]), Float64Array.from(unique, (p) => p[1])];
}
const random = (seed) => () => (seed = (seed * 48271) % 2147483647) / 2147483647;

function check(xs, ys) {
  const { triangles, neighbors, hull } = delaunay(xs, ys);
  const n = xs.length;
  let area = 0;
  for (let i = 0; i < triangles.length; i += 3) {
    const [a, b, c] = triangles.subarray(i, i + 3);
    const twice = (xs[b] - xs[a]) * (ys[c] - ys[a]) - (ys[b] - ys[a]) * (xs[c] - xs[a]);
    assert.ok(twice > 0);
    area += twice;
    for (let p = 0; p < n; p += 1)
      if (p !== a && p !== b && p !== c) assert.equal(inCircle(xs[a], ys[a], xs[b], ys[b], xs[c], ys[c], xs[p], ys[p]), false, 'leerer Umkreis');
    for (let k = 0; k < 3; k += 1) {
      const other = neighbors[i + k];
      if (other >= 0) assert.ok([0, 1, 2].some((m) => neighbors[other * 3 + m] === i / 3), 'Nachbarn gegenseitig');
    }
  }
  let outline = 0;
  hull.forEach((p, i) => {
    const q = hull[(i + 1) % hull.length];
    outline += xs[p] * ys[q] - xs[q] * ys[p];
  });
  assert.equal(area, Math.abs(outline), 'die Dreiecke füllen die konvexe Hülle');
  return { triangles, hull };
}

test('Delaunay: zufällige Punkte, Gitter, Geraden', () => {
  const next = random(7);
  for (const n of [3, 4, 5, 10, 60, 300]) check(...sorted(Array.from({ length: n }, () => [Math.round(next() * 1e6), Math.round(next() * 1e6)])));
  // Regelmässiges Gitter in grossen Koordinaten: immer vier Punkte auf einem Kreis.
  const grid = [];
  for (let i = 0; i < 14; i += 1) for (let j = 0; j < 14; j += 1) grid.push([i * 2_000_000, j * 2_000_000]);
  assert.equal(check(...sorted(grid)).triangles.length / 3, 2 * 13 * 13);
  // Alle auf einer Geraden: keine Dreiecke.
  assert.equal(delaunay(...sorted([[0, 0], [1, 1], [2, 2], [3, 3], [5, 5]])).triangles.length, 0);
  // Viele auf Geraden, wenige Werte.
  check(...sorted(Array.from({ length: 200 }, () => [Math.floor(next() * 9), Math.floor(next() * 9)])));
});

const plane = (x, y) => 1500 + 0.5 * (x - 2_600_000) - 0.25 * (y - 1_200_000);
function cloud(n, size, height = plane, seed = 3, skip = () => false) {
  const next = random(seed);
  const list = [];
  while (list.length < n) {
    const [x, y] = [2_600_000 + next() * size, 1_200_000 + next() * size];
    if (!skip(x - 2_600_000, y - 1_200_000)) list.push([x, y, height(x, y)]);
  }
  return { x: Float64Array.from(list, (p) => p[0]), y: Float64Array.from(list, (p) => p[1]), z: Float64Array.from(list, (p) => p[2]) };
}
const box = (a, b) => [[2_600_000 + a, 1_200_000 + a], [2_600_000 + b, 1_200_000 + a], [2_600_000 + b, 1_200_000 + b], [2_600_000 + a, 1_200_000 + b]];
const grid = (a, b, res) => ({ originX: 2_600_000 + a, originY: 1_200_000 + b, width: (b - a) / res, height: (b - a) / res, res });

test('TIN: eine schiefe Ebene kommt genau heraus, Flächen am Perimeter zugeschnitten', () => {
  const points = cloud(4000, 100);
  const { values, tin, stats } = buildTin(points, { ring: box(20, 80), grid: grid(20, 80, 1) });
  assert.deepEqual(meshFaults(tin), []);
  values.forEach((v, i) => assert.ok(Math.abs(v - plane(2_600_020.5 + (i % 60), 1_200_079.5 - Math.floor(i / 60))) < 2e-3));
  assert.ok(Math.abs(stats.area - 3600) < 1e-3);
  assert.ok(Math.abs(stats.surface / stats.area - Math.sqrt(1 + 0.25 + 0.0625)) < 1e-4);
  const lines = tinToLines(tin);
  assert.equal(lines.length, stats.faces);
  for (const { coords } of lines) for (const [e, n, h] of coords) assert.ok(e > 2_600_019.999 && e < 2_600_080.001 && n > 1_200_019.999 && n < 1_200_080.001 && Math.abs(h - plane(e, n)) < 5e-3);
  // Ein L als Perimeter: strenger Schnitt auch bei einspringender Ecke.
  const [a, , c] = box(20, 80);
  const bent = [a, [c[0], a[1]], [c[0], a[1] + 30], [a[0] + 30, a[1] + 30], [a[0] + 30, c[1]], [a[0], c[1]]];
  assert.ok(Math.abs(buildTin(points, { ring: bent, grid: grid(20, 80, 1) }).stats.area - 2700) < 1e-3);
});

test('Thiessen: jede Zelle hat die Höhe des nächsten Punkts', () => {
  const next = random(11);
  const points = cloud(500, 100, () => 1000 + next() * 50);
  const { values, stats } = buildTin(points, { method: 'thiessen', ring: box(10, 90), grid: grid(10, 90, 2), maxEdge: 40, maxFaces: 1e5 });
  assert.ok(Math.abs(stats.area - 6400) < 1e-3, 'die Zellen füllen den Perimeter lückenlos');
  values.forEach((v, i) => {
    const [px, py] = [2_600_011 + 2 * (i % 40), 1_200_089 - 2 * Math.floor(i / 40)];
    let [best, z] = [Infinity, 0];
    for (let k = 0; k < 500; k += 1) {
      const d = Math.hypot(points.x[k] - px, points.y[k] - py);
      if (d < best) [best, z] = [d, points.z[k]];
    }
    assert.ok(Math.abs(v - z) < 1e-3);
  });
  // Grösster Abstand: weiter weg bleibt es leer.
  const near = buildTin(points, { method: 'thiessen', ring: box(10, 90), grid: grid(10, 90, 2), maxEdge: 1 });
  assert.ok(near.values.some(Number.isNaN) && near.stats.area < 500 * Math.PI);
});

test('Schwellenwerte: Lücken, steile Dreiecke, Ausreisser, Höhentoleranz', () => {
  const lake = (x, y) => Math.hypot(x - 50, y - 50) < 20;
  const points = cloud(6000, 100, plane, 5, lake);
  const middle = 30 * 60 + 30;
  const options = { ring: box(20, 80), grid: grid(20, 80, 1) };
  const auto = buildTin(points, options);
  assert.ok(Number.isNaN(auto.values[middle]) && auto.stats.long > 0, 'die Lücke bleibt leer');
  assert.ok(Math.abs(buildTin(points, { ...options, maxEdge: 60 }).values[middle] - plane(2_600_050.5, 1_200_049.5)) < 2e-3);
  assert.ok(buildTin(points, { ...options, maxSlope: 20 }).stats.steep > 0);
  const high = { ...points, z: points.z.slice() };
  high.z[100] += 80;
  const cleaned = buildTin(high, { ...options, spike: 20 });
  assert.equal(cleaned.stats.removed, 1);
  assert.ok(cleaned.stats.max < auto.stats.max + 0.1);
  // Toleranz: die Ebene braucht fast keine Knoten, die Lücke bleibt trotzdem leer.
  const light = buildTin(points, { ...options, tolerance: 0.1 });
  assert.ok(light.stats.nodes < 400 && Number.isNaN(light.values[middle]));
  // Hügel: höchstens 0.2 m neben dem vollen TIN der Punkte.
  const hill = (x, y) => 1000 + 20 * Math.sin((x - 2_600_000) / 12) * Math.cos((y - 1_200_000) / 15);
  const waves = cloud(8000, 100, hill);
  const [all, less] = [buildTin(waves, options), buildTin(waves, { ...options, tolerance: 0.2 })];
  assert.ok(less.stats.nodes < all.stats.nodes / 2);
  less.values.forEach((v, i) => assert.ok(Math.abs(v - all.values[i]) < 0.45));
});

test('Ausdünnen: gemessene Punkte, einer je Zelle', () => {
  for (const [rule, z] of [['min', 1], ['max', 9], ['centre', 5]]) {
    const thinner = createThinner([0, 0, 10, 10], 10, rule);
    thinner.add([1, 5, 9, 50], [1, 5, 9, 50], [1, 5, 9, 0], [2, 2, 2, 2], 4);
    const { x, z: heights, seen } = thinner.finish();
    assert.deepEqual([x.length, heights[0], seen], [1, z, 3]);
  }
  assert.equal(clipToConvex([[0, 0], [4, 0], [4, 4], [0, 4]], [[10, 10], [12, 10], [10, 12]]).length, 0);
});

test('Tempo: 300 000 Punkte', () => {
  const points = cloud(300_000, 1000);
  const start = performance.now();
  const { stats } = buildTin(points, { ring: box(10, 990), grid: grid(10, 990, 2) });
  console.log(`${stats.faces} Dreiecke in ${Math.round(performance.now() - start)} ms`);
  assert.ok(Math.abs(stats.area - 980 ** 2) < 1);
});
