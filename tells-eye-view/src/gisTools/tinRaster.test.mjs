// TIN aus einem Höhenraster: VIP (lokale Regression), Z-Toleranz, Rand, Lücken.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createTinSession } from './tinSession.js';
import { createSampler } from './tinEdit.js';
import { gridDeviations, regressionWeights, vipPoints } from './vip.js';
import { buildTin } from './tin.js';
import { meshFaults } from './tinMesh.js';

const [E0, N0] = [2_600_000, 1_200_000];
const gridOf = (width, height, res, z) => ({ originX: E0, originY: N0 + height * res, width, height, res, values: Float32Array.from({ length: width * height }, (_, i) => z((i % width) + 0.5, height - Math.floor(i / width) - 0.5)) });
const hills = (x, y) => 1000 + 25 * Math.sin(x / 18) * Math.cos(y / 23) + 0.4 * x;

function run(grid, options, finish = {}, blocks = [[0, 0, grid.width, grid.height]]) {
  const session = createTinSession();
  const { values: _values, ...whole } = grid;
  session.run('raster:start', { whole, maxPoints: 1_500_000, ...options });
  for (const core of blocks) session.run('raster:block', { grid, core });
  return session.run('raster:finish', { ring: null, ...finish });
}

test('Regression: exakt auf Ebenen (Grad 1) und quadratischen Flächen (Grad 2)', () => {
  // Volles 3×3-Fenster, Ebene: die Schätzung ist das Mittel der acht Nachbarn.
  const ring = [-1, 0, 1].flatMap((y) => [-1, 0, 1].map((x) => [x, y])).filter(([x, y]) => x || y);
  for (const w of regressionWeights(ring, 1)) assert.ok(Math.abs(w - 1 / 8) < 1e-12);
  assert.equal(regressionWeights([[0, 1], [0, 2], [0, 3]], 1), null, 'auf einer Geraden');
  const plane = gridDeviations(gridOf(30, 20, 1, (x, y) => 500 + 0.7 * x - 0.3 * y), { window: 5, degree: 1 });
  assert.ok(plane.every((d) => d < 1e-3), String(Math.max(...plane)));
  const bowl = gridOf(30, 20, 1, (x, y) => 500 + 0.05 * x * x - 0.02 * x * y + 0.03 * y * y);
  assert.ok(gridDeviations(bowl, { window: 5, degree: 2 }).every((d) => d < 1e-3));
  assert.ok(gridDeviations(bowl, { window: 5, degree: 1 })[10 * 30 + 15] > 0.1);
});

test('VIP: Gipfel und Kante bleiben, der gleichmässige Hang nicht', () => {
  // Hang mit einer 3 m hohen Stufe bei x = 50 und einer einzelnen Spitze.
  const grid = gridOf(100, 80, 1, (x, y) => 700 + 0.5 * x + (x > 50 ? 3 : 0) + (x === 20.5 && y === 40.5 ? 5 : 0));
  const { tin, facts, fit, stats } = run(grid, { select: 'vip', threshold: 0.5 });
  assert.deepEqual(meshFaults(tin), []);
  assert.equal(facts.threshold, 0.5);
  assert.ok(stats.nodes < 800 && stats.nodes > 160, String(stats.nodes));
  assert.ok(fit.max < 0.51 && fit.rmse < 0.05, JSON.stringify(fit));
  assert.ok(Math.abs(createSampler(tin).at(E0 + 20.5, N0 + 40.5) - (700 + 10.25 + 5)) < 1e-3);
  // Von Zellmitte zu Zellmitte, bis in die Ecken.
  assert.ok(Math.abs(stats.area - 99 * 79) < 1e-6);
});

test('VIP: automatischer Schwellenwert, Höchstzahl, Blöcke, Z-Faktor, Perimeter', () => {
  const grid = gridOf(300, 200, 1, hills);
  const auto = run(grid, { select: 'vip' });
  assert.ok(auto.stats.nodes < 0.13 * 60_000 && auto.stats.nodes > 0.05 * 60_000, String(auto.stats.nodes));
  const few = run(grid, { select: 'vip', threshold: 0, maxPoints: 3000 });
  assert.ok(few.stats.nodes <= 3000 && few.facts.capped && few.facts.threshold > 0);
  const blocks = run(grid, { select: 'vip' }, {}, [[0, 0, 150, 200], [150, 0, 300, 90], [150, 90, 300, 200]]);
  assert.equal(blocks.stats.nodes, auto.stats.nodes);
  const ring = [[E0 + 50, N0 + 50], [E0 + 150, N0 + 50], [E0 + 100, N0 + 150]];
  // Mit Z-Toleranz kommen dort Punkte dazu, wo das TIN zu weit weg ist.
  const refined = run(grid, { select: 'vip', tolerance: 0.2 });
  assert.ok(auto.fit.max > 1 && refined.fit.max < 0.21 && refined.stats.nodes < 2 * auto.stats.nodes, JSON.stringify([auto.fit, refined.fit, refined.stats.nodes]));
  const cut = run(grid, { select: 'vip', tolerance: 0.2 }, { ring, zFactor: 2 });
  assert.ok(Math.abs(cut.stats.area - 5000) < 0.3, String(cut.stats.area));
  assert.ok(Math.abs(createSampler(cut.tin).at(E0 + 100, N0 + 90) - 2 * hills(100, 90)) < 0.5);
});

test('Z-Toleranz: nirgends weiter weg als verlangt; Lücken bleiben leer', () => {
  const lake = (x, y) => Math.hypot(x - 100, y - 60) < 25;
  const grid = gridOf(200, 120, 1, (x, y) => (lake(x, y) ? Number.NaN : hills(x, y)));
  const { fit, stats, tin, facts } = run(grid, { select: 'tolerance', tolerance: 0.3 });
  assert.ok(fit.max <= 0.35 && facts.error <= 0.3, JSON.stringify([fit, facts]));
  assert.ok(stats.nodes < 6000, String(stats.nodes));
  assert.ok(Number.isNaN(createSampler(tin).at(E0 + 100, N0 + 60)));
  const filled = grid.values.filter(Number.isFinite).length;
  assert.ok(Math.abs(stats.area - filled) < 0.04 * filled, `${stats.area} ${filled}`);
  const capped = run(grid, { select: 'tolerance', tolerance: 0.001, maxPoints: 2000 });
  assert.ok(capped.stats.nodes <= 2000 && capped.facts.error > 0.001);
});

test('VIP mit Punktwolke: weniger Knoten, die Form bleibt', () => {
  let seed = 9;
  const next = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const list = Array.from({ length: 40_000 }, (_, i) => [E0 + (i % 200) + 0.9 * next(), N0 + Math.floor(i / 200) + 0.9 * next()]).map(([x, y]) => [x, y, 600 + 0.3 * (x - E0) + (x - E0 > 100 ? 8 : 0)]);
  const points = { x: Float64Array.from(list, (p) => p[0]), y: Float64Array.from(list, (p) => p[1]), z: Float64Array.from(list, (p) => p[2]) };
  const options = { ring: [[E0 + 10, N0 + 10], [E0 + 190, N0 + 10], [E0 + 190, N0 + 190], [E0 + 10, N0 + 190]], grid: { originX: E0 + 10, originY: N0 + 190, width: 180, height: 180, res: 1 } };
  const vip = { window: 3, degree: 1, threshold: 0.5, bbox: [E0, N0, E0 + 200, N0 + 200], spacing: 1 };
  assert.ok(vipPoints(points, vip).index.length < 6000);
  const [all, less] = [buildTin(points, options), buildTin(points, { ...options, vip })];
  assert.ok(less.stats.nodes < all.stats.nodes / 8, `${less.stats.nodes} ${all.stats.nodes}`);
  assert.ok(Math.abs(less.stats.area - all.stats.area) < 1e-3);
  // Entlang der Stufe selbst liegt die Kante zwischen anderen Punkten.
  less.values.forEach((v, i) => assert.ok(Math.abs((i % 180) - 89.5) < 3 || Math.abs(v - all.values[i]) < 0.6, `${i}: ${v} ${all.values[i]}`));
});

test('Thiessen aus einem Raster: Zellen decken genau die Daten, Lücken bleiben leer', () => {
  const lake = (x, y) => Math.hypot(x - 60, y - 40) < 15 || x + y < 25;
  const grid = gridOf(120, 80, 1, (x, y) => (lake(x, y) ? Number.NaN : hills(x, y)));
  const out = { originX: E0, originY: N0 + 80, width: 120, height: 80, res: 1 };
  const filled = grid.values.filter(Number.isFinite).length;
  // Jede Zelle ein Punkt: das Raster kommt unverändert heraus.
  const all = run(grid, { select: 'all' }, { method: 'thiessen', grid: out, maxFaces: 1e6 });
  assert.equal(all.stats.faces, filled);
  assert.deepEqual([all.fit.max, all.tin], [0, null]);
  assert.ok(Math.abs(all.stats.area - filled) < 0.01 * filled, `${all.stats.area} ${filled}`);
  const vip = run(grid, { select: 'vip' }, { method: 'thiessen', grid: out, maxFaces: 1e6 });
  assert.ok(vip.stats.nodes < filled / 4);
  vip.values.forEach((v, i) => assert.equal(Number.isFinite(v), Number.isFinite(grid.values[i]), String(i)));
  assert.ok(Math.abs(vip.stats.area - filled) < 0.06 * filled, `${vip.stats.area} ${filled}`);
  // Die gemeldete Abweichung gegen das Raster selbst nachgerechnet (Ausgabe auf denselben Zellen).
  const off = [...vip.values].map((v, i) => v - grid.values[i]).filter(Number.isFinite);
  const rmse = Math.sqrt(off.reduce((sum, v) => sum + v * v, 0) / off.length);
  assert.ok(Math.abs(vip.fit.rmse - rmse) < 1e-3 * rmse, `${vip.fit.rmse} ${rmse}`);
  assert.ok(Math.abs(vip.fit.max - Math.max(...off.map(Math.abs))) < 1e-3);
  const ring = [[E0 + 70, N0 + 10], [E0 + 110, N0 + 10], [E0 + 110, N0 + 30], [E0 + 70, N0 + 30]];
  assert.ok(Math.abs(run(grid, { select: 'vip' }, { method: 'thiessen', ring, grid: out }).stats.area - 670) < 131);
});

test('Alle Zellen und Ausreisser: Spitze durch den Median der Nachbarn ersetzt, Höchstzahl gemeldet', () => {
  const plane = (x, y) => 500 + 0.2 * x + 0.1 * y;
  const grid = gridOf(60, 40, 1, (x, y) => plane(x, y) + (x === 20.5 && y === 20.5 ? 50 : 0));
  const { stats, facts, tin } = run(grid, { select: 'all', spike: 5 });
  assert.deepEqual([stats.nodes, facts.removed], [2400, 1]);
  assert.ok(Math.abs(createSampler(tin).at(E0 + 20.5, N0 + 20.5) - plane(20.5, 20.5)) < 0.2);
  assert.throws(() => run(grid, { select: 'all', maxPoints: 2000 }), { code: 'too-many-cells' });
});

test('Tempo: 9 Mio. Zellen', () => {
  const grid = gridOf(3000, 3000, 0.5, (x, y) => hills(x, y) + Math.sin(x * 1.7) * Math.cos(y * 2.3) * 0.2);
  const start = performance.now();
  const { stats, fit } = run(grid, { select: 'vip' });
  console.log(`VIP: ${stats.nodes} Knoten in ${Math.round(performance.now() - start)} ms, RMSE ${fit.rmse.toFixed(3)} m`);
  assert.ok(stats.nodes > 100_000);
});
