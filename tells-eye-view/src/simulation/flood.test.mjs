// Hochwassersimulation: Rechenkern gegen bekannte Lösungen (ruhender See,
// Dammbruch nach Ritter und Stoker, Normalabfluss nach Manning, Regen auf einer
// Ebene), Wasserbilanz und Ganglinien.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCpuSolver, INSIDE, OUTSIDE, WALL } from './shallowWater.js';
import { hydrograph, parseHydrograph, runFlood, shareAt, shareUntil } from './floodRun.js';

const G = 9.81;
/** Raster mit einem Rand aus einer Zelle; `edge` je Seite: Art der Randzellen. */
function model({ width, height, res, ground, manning = 0.03, source = () => 0, edge = () => WALL, wetFrom = 0.001 }) {
  const n = width * height;
  const out = { width, height, res, manning, wetFrom, z: new Float32Array(n), kind: new Uint8Array(n), source: new Float32Array(n) };
  for (let row = 0; row < height; row += 1)
    for (let col = 0; col < width; col += 1) {
      const i = row * width + col;
      const border = col === 0 || row === 0 || col === width - 1 || row === height - 1;
      out.z[i] = ground(col, row);
      out.kind[i] = border ? edge(col, row) : INSIDE;
      out.source[i] = border ? 0 : source(col, row);
    }
  return out;
}
/** Anfangswasser über die Quelle einfüllen (ein Schritt der Dauer 0). */
function filled(options, depth) {
  const solver = createCpuSolver(model({ ...options, source: depth }));
  solver.step(1e-9, { inflow: 1 });
  return solver;
}
function until(solver, time, res, water = () => ({})) {
  let t = 0;
  while (t < time) {
    const dt = Math.min(time - t, solver.speed() > 0 ? (0.4 * res) / solver.speed() : 0.05);
    t += dt;
    solver.step(dt, { time: t, ...water(dt) });
  }
}

test('Ruhender See über unebenem Grund mit Inseln bleibt in Ruhe', () => {
  const ground = (c, r) => 500 + 1.5 * Math.sin(c * 1.3) * Math.cos(r * 0.9);
  const solver = filled({ width: 40, height: 30, res: 1, ground }, (c, r) => Math.max(0, 500.4 - Math.fround(ground(c, r))));
  const before = solver.snapshot();
  until(solver, 30, 1);
  const after = solver.snapshot();
  assert.ok(Math.max(...after.depth.map((d, i) => Math.abs(d - before.depth[i]))) < 1e-5);
  assert.ok(Math.abs(after.stored - before.stored) < 1e-9 * before.stored);
});

/** Lösung nach Stoker (1957) bzw. Ritter (1892, trocken) an x zur Zeit t; Damm bei 0. */
function damBreak(x, t, hl, hr) {
  const cl = Math.sqrt(G * hl);
  if (hr <= 0) return x <= -cl * t ? hl : x >= 2 * cl * t ? 0 : (2 * cl - x / t) ** 2 / (9 * G);
  let [a, b] = [hr, hl];
  const flow = (h) => 2 * (cl - Math.sqrt(G * h)) - (h - hr) * Math.sqrt((G / 2) * (1 / h + 1 / hr));
  for (let k = 0; k < 80; k += 1) {
    const m = (a + b) / 2;
    if (flow(m) > 0) a = m;
    else b = m;
  }
  const u = 2 * (cl - Math.sqrt(G * a));
  const front = (a * u) / (a - hr);
  if (x <= -cl * t) return hl;
  if (x <= (u - Math.sqrt(G * a)) * t) return (2 * cl - x / t) ** 2 / (9 * G);
  return x <= front * t ? a : hr;
}
for (const [name, hr] of [['trockenes', 0], ['nasses', 0.5]])
  for (const axis of ['x', 'y'])
    test(`Dammbruch auf ${name} Bett (${axis})`, () => {
      const res = 0.5;
      const long = 402;
      const along = axis === 'x' ? (c) => c : (_c, r) => r;
      const solver = filled({ width: axis === 'x' ? long : 5, height: axis === 'x' ? 5 : long, res, manning: 0, ground: () => 0 }, (c, r) => (along(c, r) <= 200 ? 2 : hr));
      until(solver, 10, res);
      const { depth } = solver.snapshot();
      let error = 0;
      for (let k = 1; k <= 400; k += 1) error += Math.abs(depth[axis === 'x' ? 2 * long + k : k * 5 + 2] - damBreak((k - 200.5) * res, 10, 2, hr));
      assert.ok(error / 400 < 0.03, `mittlere Abweichung ${(error / 400).toFixed(4)} m`);
    });

for (const [slope, n, q] of [[0.002, 0.03, 2], [0.02, 0.05, 0.5], [0.06, 0.04, 0.2], [0.1, 0.03, 0.3], [0.3, 0.05, 0.02], [0.3, 0.05, 2]])
  test(`Normalabfluss nach Manning: Gefälle ${slope * 100} %, q = ${q} m²/s`, () => {
    const res = 2;
    const width = 160;
    const solver = createCpuSolver(model({ width, height: 5, res, manning: n, ground: (c) => 800 - c * res * slope, source: (c) => (c === 1 ? q / res : 0), edge: (c) => (c === width - 1 ? OUTSIDE : WALL) }));
    until(solver, 1500, res, (dt) => ({ inflow: dt }));
    const normal = ((q * n) / Math.sqrt(slope)) ** 0.6;
    const { depth } = solver.snapshot();
    // Mitte und letzte Zelle vor dem offenen Rand: kein Rückstau.
    for (const c of [100, width - 2]) assert.ok(Math.abs(depth[2 * width + c] - normal) < 0.03 * normal, `Zelle ${c}: ${depth[2 * width + c].toFixed(4)} statt ${normal.toFixed(4)} m`);
  });

test('Regen auf einer Ebene: im Gleichgewicht fliesst ab, was fällt', async () => {
  const res = 2;
  const [width, height] = [52, 7];
  const solver = createCpuSolver(model({ width, height, res, manning: 0.03, ground: (c) => 100 - c * res * 0.05, edge: (c) => (c === width - 1 ? OUTSIDE : WALL) }));
  const area = 50 * 5 * res * res;
  const rainRate = 60 / 3.6e6;
  const frames = [];
  await runFlood(solver, { res, duration: 1800, frames: 6, rain: [[0, 1], [1800, 1]], rainRate, area }, { onFrame: (frame) => frames.push(frame) });
  const last = frames.at(-1);
  const rate = (last.outflow - frames.at(-2).outflow) / 300;
  assert.ok(Math.abs(rate / (rainRate * area) - 1) < 0.01, `Abfluss ${rate}`);
  assert.ok(Math.abs(last.inflow - last.stored - last.outflow) < 1e-6 * last.inflow);
  // Tiefe am unteren Ende: Normalabfluss für q = i · L.
  const normal = ((rainRate * 99 * 0.03) / Math.sqrt(0.05)) ** 0.6;
  assert.ok(Math.abs(last.depth[3 * width + 49] / normal - 1) < 0.05);
});

test('Quelle in rauem Gelände: Wasserbilanz schliesst, Regen und Versickerung zählen', async () => {
  const ground = (c, r) => 1200 - c * 0.4 + 2.5 * Math.sin(c * 0.5) * Math.sin(r * 0.6) + ((c * 7919 + r * 104729) % 97) / 60;
  const spec = model({ width: 60, height: 50, res: 2, ground, source: (c, r) => (c === 8 && Math.abs(r - 25) < 2 ? 3 / 12 : 0), edge: () => OUTSIDE });
  const solver = createCpuSolver(spec);
  const frames = [];
  const result = await runFlood(
    solver,
    { res: 2, duration: 900, frames: 5, inflow: hydrograph({ shape: 'triangle', duration: 600, peak: 0.25 }), discharge: 3, rain: [[0, 1], [600, 1]], rainRate: 40 / 3.6e6, area: 58 * 48 * 4, infiltration: 10 / 3.6e6 },
    { onFrame: (frame) => frames.push(frame) },
  );
  const last = frames.at(-1);
  assert.ok(Math.abs(last.inflow - (900 + ((40 / 3.6e6) * 58 * 48 * 4) * 600)) < 1e-6);
  assert.ok(last.outflow > 0 && last.infiltrated > 0);
  assert.ok(Math.abs(last.inflow - last.stored - last.outflow - last.infiltrated) < 1e-3 * last.inflow);
  assert.equal(result.arrival[25 * 60 + 8] >= 0, true);
  assert.ok(result.maxDepth.every((d, i) => d >= last.depth[i] - 1e-6 || last.depth[i] < 0.001));
});

test('Geschlossener Rand hält alles zurück; vorzeitiges Ende behält den Stand', async () => {
  const spec = model({ width: 20, height: 20, res: 1, ground: (c) => 10 - c * 0.1, source: (c, r) => (c === 3 && r === 10 ? 0.2 : 0) });
  const frames = [];
  let calls = 0;
  const result = await runFlood(createCpuSolver(spec), { res: 1, duration: 600, frames: 10, inflow: [[0, 1], [600, 1]], discharge: 0.2 }, { onFrame: (frame) => frames.push(frame), pause: async () => (calls += 1) > 400 });
  assert.equal(result.stopped, true);
  assert.ok(result.time < 600);
  assert.equal(frames.at(-1).time, result.time);
  assert.equal(frames.at(-1).outflow, 0);
  assert.ok(Math.abs(frames.at(-1).stored - 0.2 * result.time) < 1e-6);
});

test('Ganglinien: Form, Integral und eigene Angabe', () => {
  const triangle = hydrograph({ shape: 'triangle', duration: 100, peak: 0.25 });
  assert.equal(shareAt(triangle, 25), 1);
  assert.equal(shareAt(triangle, 101), 0);
  assert.equal(shareUntil(triangle, 100), 50);
  assert.equal(shareUntil(triangle, 25), 12.5);
  assert.equal(shareUntil(hydrograph({ shape: 'constant', duration: 60 }), 90), 60);
  assert.deepEqual(parseHydrograph('0:0; 20:100; 60,5:40 %'), [[0, 0], [1200, 1], [3630, 0.4]]);
  for (const bad of ['', '5', '0:0; x:3', '10:5; 5:5', '0:0; 10:0']) assert.equal(parseHydrograph(bad), null, bad);
});
