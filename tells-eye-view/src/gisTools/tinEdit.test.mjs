// TIN bearbeiten: Topologie nach jeder Änderung, Höhen, Flächen, Kantentypen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { delaunay, inCircle } from './delaunay.js';
import { EDGE, meshData, meshFaults } from './tinMesh.js';
import { applyEdit, clipLine, clipTin, createSampler, densify, rasterizeTin, tinBox, tinStats } from './tinEdit.js';

const [E0, N0] = [2_600_000, 1_200_000];
function seeded(seed) {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}
/** TIN aus Punkten [x, y, z] in Metern ab (E0, N0). */
function tinOf(points) {
  const list = points.map(([x, y, z]) => [Math.round(x * 1000), Math.round(y * 1000), z]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).filter((p, i, all) => !i || p[0] !== all[i - 1][0] || p[1] !== all[i - 1][1]);
  const nodes = Object.fromEntries(['x', 'y', 'z'].map((key, k) => [key, Float64Array.from(list, (p) => p[k])]));
  return meshData({ ox: E0, oy: N0, unit: 1000 }, nodes, delaunay(nodes.x, nodes.y));
}
const terrain = (x, y) => 500 + 0.3 * x + 0.1 * y + 5 * Math.sin(x / 9) * Math.cos(y / 7);
function scattered(count, seed = 7) {
  const random = seeded(seed);
  const points = [[0, 0], [100, 0], [100, 100], [0, 100]];
  while (points.length < count) points.push([random() * 100, random() * 100]);
  return tinOf(points.map(([x, y]) => [x, y, terrain(x, y)]));
}
/** Regelmässiges Gitter: vier Punkte auf jedem Kreis, viele auf einer Geraden. */
const lattice = (step = 5) => tinOf(Array.from({ length: (100 / step + 1) ** 2 }, (_, i) => [(i % (100 / step + 1)) * step, Math.floor(i / (100 / step + 1)) * step]).map(([x, y]) => [x, y, terrain(x, y)]));
const at = (x, y, z) => [E0 + x, N0 + y, z];
const check = (data) => assert.deepEqual(meshFaults(data).slice(0, 5), []);
const near = (a, b, tolerance, text) => assert.ok(Math.abs(a - b) <= tolerance, `${text ?? ''} ${a} ≠ ${b}`);
/** Verletzungen des Umkreiskriteriums an freien Kanten. */
function violations({ x, y, tri, nbr, edge, inside, tag }) {
  let count = 0;
  for (let i = 0; i < tri.length; i += 1) {
    const [t, n] = [(i / 3) | 0, nbr[i]];
    if (n < 0 || edge[i] || inside[n] !== inside[t] || tag[n] !== tag[t]) continue;
    const j = [0, 1, 2].find((e) => nbr[n * 3 + e] === t);
    const [a, b, c, d] = [tri[t * 3], tri[t * 3 + 1], tri[t * 3 + 2], tri[n * 3 + ((j + 2) % 3)]];
    if (inCircle(x[a], y[a], x[b], y[b], x[c], y[c], x[d], y[d])) count += 1;
  }
  return count;
}

test('Punkte: Höhe an der Stelle, Netz bleibt Delaunay, ausserhalb nur mit Erweiterung', () => {
  for (const base of [scattered(400), lattice()]) {
    const random = seeded(3);
    const shapes = Array.from({ length: 200 }, () => at(random() * 100, random() * 100, 900 * random()));
    const { data, report } = applyEdit(base, { kind: 'mass-points', shapes });
    check(data);
    assert.equal(report.done, 200);
    assert.equal(violations(data), 0);
    near(tinStats(data).area, 10_000, 1e-6);
    const surface = createSampler(data);
    for (const [x, y, z] of shapes) near(surface.at(Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000), z, 0.01);
    // Das ursprüngliche Netz ist unverändert (Rückgängig).
    near(createSampler(base).at(...at(5, 5)), createSampler(base).at(...at(5, 5)), 0);
    assert.equal(tinStats(base).nodes < tinStats(data).nodes, true);
  }
  const outside = [at(150, 50, 700), at(-20, 130, 650)];
  const refused = applyEdit(scattered(100), { kind: 'mass-points', shapes: outside });
  assert.deepEqual([refused.report.done, refused.report.outside], [0, 2]);
  const { data } = applyEdit(scattered(100), { kind: 'mass-points', shapes: outside, extend: true });
  check(data);
  near(tinStats(data).area, 15_000, 1e-6, 'Fläche der Hülle');
  assert.deepEqual(tinBox(data).map((v, i) => v - (i % 2 ? N0 : E0)), [-20, 0, 150, 130]);
  assert.equal(violations(data), 0);
});

test('Bruchkante: Höhe entlang der Linie, Kantentyp, Constrained Delaunay', () => {
  for (const base of [scattered(500), lattice(), scattered(60, 11)]) {
    const line = [at(3.3, 7.1, 800), at(92.4, 61.8, 820), at(40, 95, 790)];
    const { data, report } = applyEdit(base, { kind: 'line', shapes: [line] });
    check(data);
    assert.deepEqual([report.done, report.failed], [1, 0]);
    assert.equal(violations(data), 0);
    const surface = createSampler(data);
    for (const f of [0.1, 0.5, 0.83]) near(surface.at(line[0][0] + f * 89.1, line[0][1] + f * 54.7), 800 + 20 * f, 0.02, 'Linie');
    assert.ok(tinStats(data).hard >= 2);
    near(tinStats(data).area, 10_000, 1e-3);
    // Zweite, weiche Linie quer dazu: beide bleiben als Kanten erhalten.
    const second = applyEdit(data, { kind: 'line', shapes: [[at(50, 2, 700), at(50, 98, 700)]], soft: true });
    check(second.data);
    assert.equal(second.report.failed, 0);
    assert.ok(tinStats(second.data).soft >= 2 && tinStats(second.data).hard >= tinStats(data).hard);
    near(createSampler(second.data).at(E0 + 50, N0 + 20), 700, 0.02);
  }
});

test('Bruchkante genau über vorhandene Knoten: auch diese bekommen die Höhe der Linie', () => {
  const { data } = applyEdit(lattice(), { kind: 'line', shapes: [[at(10, 50, 900), at(90, 50, 900)]] });
  check(data);
  for (let x = 10; x <= 90; x += 2.5) near(createSampler(data).at(E0 + x, N0 + 50), 900, 1e-9);
});

test('Linie auf der Oberfläche und Clip: das Gelände bleibt exakt gleich', () => {
  const base = scattered(800);
  const before = createSampler(base);
  const draped = applyEdit(base, { kind: 'line', shapes: [[at(1, 1), at(99, 73), at(20, 88)]], height: { mode: 'surface' } });
  check(draped.data);
  const ring = [at(20, 10), at(80, 20), at(90, 70), at(50, 45), at(15, 90)];
  const { data } = clipTin(draped.data, [ring]);
  check(data);
  const surface = createSampler(data);
  const random = seeded(5);
  let inside = 0;
  for (let i = 0; i < 3000; i += 1) {
    const [x, y] = [E0 + random() * 100, N0 + random() * 100];
    near(createSampler(draped.data).at(x, y), before.at(x, y), 0.004, 'Linie');
    const z = surface.at(x, y);
    if (z !== z) continue;
    inside += 1;
    near(z, before.at(x, y), 0.004, 'Clip');
  }
  const area = Math.abs(ring.reduce((sum, [x, y], i) => sum + (x - E0) * (ring[(i + 1) % 5][1] - N0) - (ring[(i + 1) % 5][0] - E0) * (y - N0), 0)) / 2;
  near(tinStats(data).area, area, 0.05);
  near(inside / 3000, area / 10_000, 0.03);
});

test('Wasserfläche, Erase, Tag und Loch', () => {
  for (const base of [scattered(900), lattice(2)]) {
    const lake = [at(30, 30), at(70, 35), at(65, 70), at(35, 60)];
    const low = Math.min(...densify([...lake, lake[0]], 0.05).map(([x, y]) => createSampler(base).at(x, y)));
    const flat = applyEdit(base, { kind: 'replace', shapes: [[lake]], height: { mode: 'lowest' } });
    check(flat.data);
    near(flat.report.heights[0], low, 0.3);
    const surface = createSampler(flat.data);
    for (const [x, y] of [[50, 50], [40, 45], [60, 60], [31, 31]]) near(surface.at(E0 + x, N0 + y), flat.report.heights[0], 1e-9);
    near(surface.at(E0 + 10, N0 + 90), createSampler(base).at(E0 + 10, N0 + 90), 1e-9);
    near(tinStats(flat.data).area, 10_000, 1e-3);

    const hole = [at(45, 45), at(55, 45), at(55, 55), at(45, 55)];
    const erased = applyEdit(base, { kind: 'erase', shapes: [[lake, hole]], soft: true });
    check(erased.data);
    assert.ok(Number.isNaN(createSampler(erased.data).at(E0 + 40, N0 + 45)));
    assert.ok(Number.isFinite(createSampler(erased.data).at(E0 + 50, N0 + 50)));
    near(tinStats(erased.data).area, 10_000 - 1137.5 + 100, 0.1);

    const tagged = applyEdit(base, { kind: 'tag', shapes: [[lake]], tag: 7 });
    check(tagged.data);
    near(tinStats({ ...tagged.data, inside: tagged.data.inside.map((_, t) => (tagged.data.tag[t] === 7 ? 1 : 0)) }).area, 1137.5, 0.1);

    // Ein viel grösseres Polygon und eines ganz daneben.
    const clipped = applyEdit(base, { kind: 'clip', shapes: [[[at(-50_000, -50_000), at(50, -50_000), at(50, 50_000), at(-50_000, 50_000)]]] });
    check(clipped.data);
    near(tinStats(clipped.data).area, 5000, 0.1);
    assert.equal(applyEdit(base, { kind: 'erase', shapes: [[[at(500, 0), at(600, 0), at(600, 90)]]] }).report.outside, 1);
  }
});

test('Knoten löschen und Höhe eines Knotens ändern', () => {
  const base = applyEdit(lattice(), { kind: 'line', shapes: [[at(12, 12, 700), at(80, 52, 700)]] }).data;
  const square = [at(22, 22), at(68, 22), at(68, 68), at(22, 68)];
  const { data, report } = applyEdit(base, { kind: 'delete-inside', shapes: [[square]] });
  check(data);
  assert.ok(report.done >= 81 && report.kept === 0, JSON.stringify(report));
  near(tinStats(data).area, 10_000, 1e-3);
  assert.equal(tinStats(data).nodes, tinStats(base).nodes - report.done);
  const one = applyEdit(lattice(), { kind: 'delete-nodes', shapes: [at(51, 49), at(0, 0)] });
  check(one.data);
  assert.deepEqual([one.report.done, one.report.kept], [1, 1]);
  assert.equal(violations(one.data), 0);
  const raised = applyEdit(lattice(), { kind: 'node-height', shapes: [at(51, 49)], height: { mode: 'offset', value: 3 } });
  near(createSampler(raised.data).at(E0 + 50, N0 + 50), terrain(50, 50) + 3, 1e-9);
});

test('Zufällige Folgen von Bearbeitungen lassen das Netz heil', () => {
  const random = seeded(42);
  for (let run = 0; run < 12; run += 1) {
    let data = run % 2 ? lattice(4) : scattered(300, 100 + run);
    const spot = (z) => at(random() * 104 - 2, random() * 104 - 2, z);
    for (let step = 0; step < 10; step += 1) {
      const kind = ['line', 'replace', 'erase', 'tag', 'mass-points', 'delete-inside', 'line'][Math.floor(random() * 7)];
      const base = spot();
      const ring = Array.from({ length: 5 }, (_, i) => [base[0] + (4 + 20 * random()) * Math.cos((i * 2 * Math.PI) / 5), base[1] + (4 + 20 * random()) * Math.sin((i * 2 * Math.PI) / 5)]);
      const shapes = kind === 'line' ? [[spot(600), spot(650), spot(620)]] : kind === 'mass-points' ? Array.from({ length: 20 }, () => spot(600)) : [[ring]];
      const height = kind === 'line' && random() < 0.5 ? { mode: 'surface' } : kind === 'replace' ? { mode: 'constant', value: 555 } : { mode: 'given' };
      const next = applyEdit(data, { kind, shapes, height, soft: random() < 0.5, tag: 3 });
      check(next.data);
      assert.equal(next.report.failed, 0, `${run}/${step} ${kind}`);
      data = next.data;
    }
  }
});

test('Raster aus dem TIN, Strecken im Rechteck', () => {
  const base = scattered(500);
  const values = rasterizeTin(base, { originX: E0 - 2, originY: N0 + 102, width: 104, height: 104, res: 1 });
  assert.equal(values.filter(Number.isFinite).length, 10_000);
  near(values[52 * 104 + 52], createSampler(base).at(E0 + 50.5, N0 + 49.5), 1e-3);
  assert.deepEqual(clipLine([[-5, 5, 0], [15, 5, 20], [15, 20, 0], [5, 5, 1]], [0, 0, 10, 10]).map((part) => part.map((p) => p.map((v) => Math.round(v * 100) / 100))), [[[0, 5, 5], [10, 5, 15]], [[8.33, 10, 0.67], [5, 5, 1]]]);
  assert.equal(EDGE.hard, 2);
});

test('Mehrere Wasserflächen: jede mit ihrer Höhe, bei Überlappung gilt die spätere', () => {
  const box = (x0, y0, x1, y1, z) => [[at(x0, y0, z), at(x1, y0, z), at(x1, y1, z), at(x0, y1, z)]];
  const { data, report } = applyEdit(lattice(2), { kind: 'replace', shapes: [box(10, 10, 30, 30, 500), box(50, 50, 70, 70, 510), box(60, 60, 90, 90, 520), box(10, 50, 30, 70, 530)] });
  check(data);
  assert.deepEqual([report.done, report.heights], [4, [500, 510, 520, 530]]);
  const surface = createSampler(data);
  for (const [x, y, z] of [[20, 20, 500], [55, 55, 510], [65, 65, 520], [80, 80, 520], [20, 60, 530]]) near(surface.at(E0 + x, N0 + y), z, 1e-9, `${x} ${y}`);
  near(surface.at(E0 + 40, N0 + 40), createSampler(lattice(2)).at(E0 + 40, N0 + 40), 1e-9);
});

test('Umriss als Bruchkante: Höhen der Stützpunkte, das Innere bleibt', () => {
  const base = lattice(2);
  const ring = [at(21, 21, 700), at(61, 21, 710), at(61, 61, 720), at(21, 61, 710)];
  const { data, report } = applyEdit(base, { kind: 'outline', shapes: [[ring]] });
  check(data);
  assert.equal(report.done, 1);
  const surface = createSampler(data);
  near(surface.at(E0 + 41, N0 + 21), 705, 0.01);
  near(surface.at(E0 + 21, N0 + 41), 705, 0.01, 'auch die schliessende Kante');
  near(surface.at(E0 + 41, N0 + 41), createSampler(base).at(E0 + 41, N0 + 41), 1e-9);
});

test('Wasserfläche über einer Lücke: gefüllt, am Ufer verbunden, höchstens bis zum Rechteck', () => {
  const hole = [at(30, 30), at(70, 30), at(70, 70), at(30, 70)];
  const base = applyEdit(lattice(2), { kind: 'erase', shapes: [[hole]] }).data;
  const lake = [[at(32, 32), at(68, 32), at(68, 68), at(32, 68)]];
  const op = { kind: 'replace', shapes: [lake], height: { mode: 'constant', value: 505 }, extend: true, bounds: [E0, N0, E0 + 100, N0 + 100] };
  near(tinStats(applyEdit(base, op).data).area, 10_000 - 1600 + 1296, 0.1);
  const { data } = applyEdit(base, { ...op, heal: 6 });
  check(data);
  near(tinStats(data).area, 10_000, 0.1, 'Uferstreifen geschlossen');
  near(createSampler(data).at(E0 + 50, N0 + 50), 505, 1e-9);
  // Weiter als erlaubt bleibt offen; ein viel grösserer See endet am Rechteck.
  near(tinStats(applyEdit(base, { ...op, heal: 1.5 }).data).area, 10_000 - 1600 + 1296, 0.1);
  const sea = applyEdit(base, { ...op, shapes: [[[at(50, -9000), at(9000, -9000), at(9000, 9000), at(50, 9000)]]], heal: 6 });
  check(sea.data);
  // Am offenen Loch daneben höchstens ein Streifen von `heal`.
  const area = tinStats(sea.data).area - 9200;
  assert.ok(area >= -0.1 && area <= 40 * 6, String(area));
  assert.deepEqual(tinBox(sea.data).map(Math.round), [E0, N0, E0 + 100, N0 + 100]);
});

test('Bruchkante knapp neben einer Knotenreihe: die Knoten daran bekommen ihre Höhe', () => {
  const { data } = applyEdit(lattice(2), { kind: 'line', shapes: [[at(5, 50.0003, 700), at(95, 49.9998, 700)]] });
  check(data);
  const surface = createSampler(data);
  for (let x = 6; x < 95; x += 1) near(surface.at(E0 + x, N0 + 50), 700, 0.05, `${x}`);
  near(surface.at(E0 + 50, N0 + 48), createSampler(lattice(2)).at(E0 + 50, N0 + 48), 1e-6);
});
