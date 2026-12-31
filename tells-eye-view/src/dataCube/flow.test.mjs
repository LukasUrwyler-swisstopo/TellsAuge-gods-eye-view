// Fliessgeschwindigkeit: bekannte Verschiebungen werden gefunden, Fehltreffer fallen weg.
import test from 'node:test';
import assert from 'node:assert/strict';
import { crsSync } from '../data/crsRegistry.js';
import { azimuthOf, flowArrows, flowAt, flowHigh, runFlow } from './flowRun.js';
import { inlineWorker } from './inlineWorker.mjs';
import { CANDIDATES, centre, chooseField, matchPoints, prepareImage, rejectOutliers, searchPlan } from './flowModel.js';

const near = (a, b, eps) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);

/** Glattes Zufallsmuster an beliebiger Stelle (Wertrauschen, mehrere Massstäbe). */
export function pattern(x, y) {
  let v = 0;
  for (const [size, weight] of [[3, 1], [7, 2], [23, 3]]) {
    const [a, b] = [x / size, y / size];
    const [i, j] = [Math.floor(a), Math.floor(b)];
    const [p, q] = [a - i, b - j].map((s) => s * s * (3 - 2 * s));
    const rand = (m, n) => { const s = Math.sin(m * 127.1 + n * 311.7 + size) * 43758.5453; return s - Math.floor(s); };
    v += weight * ((rand(i, j) * (1 - p) + rand(i + 1, j) * p) * (1 - q) + (rand(i, j + 1) * (1 - p) + rand(i + 1, j + 1) * p) * q);
  }
  return v;
}
const image = (width, height, at) => ({ width, height, values: Float32Array.from({ length: width * height }, (_, i) => at(i % width, Math.floor(i / width))) });
function measure(dx, dy, reach, extra = (v) => v) {
  const plan = searchPlan(32, reach);
  const a = prepareImage(image(420, 420, pattern), plan);
  const b = prepareImage(image(420, 420, (x, y) => extra(pattern(x - dx, y - dy), x, y)), plan);
  const points = Float32Array.from([170, 180, 205, 210, 240, 200, 210, 250].flat());
  const { dx: x, dy: y, corr } = matchPoints(a, b, points, plan);
  // Je Punkt der beste Kandidat.
  const first = (list) => list.filter((_, i) => i % CANDIDATES === 0);
  return { plan, dx: first(x), dy: first(y), corr: first(corr) };
}

test('Verschiebung auf Bruchteile eines Bildpunkts, direkt und über die grobe Stufe', () => {
  for (const [dx, dy, reach, coarse] of [[3.3, -5.7, 12, 1], [61.4, -38.2, 90, 4]]) {
    const found = measure(dx, dy, reach);
    assert.equal(found.plan.coarse, coarse);
    for (let i = 0; i < 4; i += 1) {
      assert.ok(Math.abs(found.dx[i] - dx) < 0.12 && Math.abs(found.dy[i] - dy) < 0.12, `${found.dx[i]} / ${found.dy[i]}`);
      assert.ok(found.corr[i] > 0.9);
    }
  }
});

test('anderes Licht stört nicht; zu kurzer Suchweg und Lücken geben kein Ergebnis', () => {
  const light = measure(8.5, 4.25, 20, (v, x) => 0.4 * v + 0.02 * x + 30);
  assert.ok(Math.abs(light.dx[1] - 8.5) < 0.15 && Math.abs(light.dy[1] - 4.25) < 0.15);
  assert.ok([...measure(25, 0, 10).corr].every((corr) => corr !== corr || corr < 0.6));
  assert.ok([...measure(2, 2, 10, () => Number.NaN).dx].every((v) => v !== v));
});

test('Nachbarn entscheiden: das wahre, aber schwächere Maximum gewinnt; Zufall findet keine Bestätigung', () => {
  const [w, h] = [9, 8];
  let seed = 7;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const make = (truth) => {
    const lists = [0, 1, 2].map(() => new Float32Array(w * h * CANDIDATES).fill(Number.NaN));
    for (let i = 0; i < w * h; i += 1)
      for (let c = 0; c < 4; c += 1) {
        const real = truth && c === 2;
        [real ? 20 + (i % w) : 400 * rand() - 200, real ? -10 : 400 * rand() - 200, 0.6 - 0.1 * c].forEach((value, k) => (lists[k][i * CANDIDATES + c] = value));
      }
    return { dx: lists[0], dy: lists[1], corr: lists[2] };
  };
  const options = { width: w, height: h, least: 0.25, loose: 2 };
  const field = chooseField(make(true), options);
  for (let i = 0; i < w * h; i += 1) assert.ok(Math.abs(field.dx[i] - 20 - (i % w)) < 1e-6 && field.dy[i] === -10, `${i}: ${field.dx[i]}`);
  assert.ok([...chooseField(make(false), options).dx].every((value) => value !== value));
});

test('Median-Test: einzelne Fehltreffer und einsame Vektoren fallen weg, das Muster bleibt', () => {
  const [w, h] = [12, 10];
  const u = Float32Array.from({ length: w * h }, (_, i) => 5 + 0.3 * (i % w));
  const v = new Float32Array(w * h).fill(-2);
  u[4 * w + 5] = 40;
  v[7 * w + 2] = 30;
  assert.equal(rejectOutliers(u, v, w, h, 0.2), 2);
  assert.ok(Number.isNaN(u[4 * w + 5]) && Number.isNaN(v[7 * w + 2]));
  const lone = new Float32Array(9).fill(Number.NaN);
  lone[4] = 1;
  assert.equal(rejectOutliers(lone, lone.slice(), 3, 3, 0.2), 1);
  assert.equal(centre([1, 2, Number.NaN, 3]).median, 2);
});

test('ein Lauf: Gletscher fliesst, Fels liefert Versatz und Nachweisgrenze', async () => {
  const [w, h, res] = [420, 260, 2];
  const [x0, y0] = [2_640_000, 1_150_000];
  const day = (text) => Date.parse(`${text}T10:00:00Z`);
  // Westen Fels, Osten Gletscher: 20 m/Jahr nach Osten, 10 m/Jahr nach Süden; die zweite Aufnahme liegt 3 m zu weit westlich.
  const items = ['2020-09-01', '2021-09-01', '2022-09-01'].map((date, k) => {
    const off = k === 1 ? -3 : 0;
    const values = Float32Array.from({ length: w * h }, (_, i) => {
      const [x, y] = [((i % w) + 0.5) * res - off, (Math.floor(i / w) + 0.5) * res];
      return 5 * (x > 330 ? pattern((x - 20 * k) / res + 900, (y - 10 * k) / res) : pattern(x / res, y / res)) + 0.2 * x;
    });
    return { id: `g${k}`, time: day(date), source: { id: `g${k}`, kind: 'grid', grid: { originX: x0, originY: y0, width: w, height: h, res, epsg: 2056, values } } };
  });
  const rect = (a, b, c, d) => [[x0 + a, y0 - b], [x0 + c, y0 - b], [x0 + c, y0 - d], [x0 + a, y0 - d]];
  const set = {
    area: { work: crsSync(2056), bbox: [x0 + 480, y0 - 360, x0 + 700, y0 - 140], maskRing: rect(480, 140, 700, 360), valid: null, resampling: 'bilinear' },
    merge: 'date', correlation: 50, onStep: () => {}, stable: { ring: rect(100, 140, 250, 380), name: 'Fels' },
    flow: { source: 'heights', items, native: res, spacing: 20, window: 64, speed: 40, corr: 0.6, sigma: 0.5 },
  };
  const options = async () => ({ signal: new AbortController().signal, createWorker: await inlineWorker() });
  const flow = await runFlow({}, set, await options());
  assert.equal(flow.pairs.length, 2);
  assert.ok(flow.share > 0.9, `${flow.share}`);
  near(flow.pairs[0].shift.dx, -3, 0.2);
  for (const pair of flow.pairs) {
    near(centre(pair.u).median, 20, 0.3);
    near(centre(pair.v).median, -10, 0.3);
    assert.ok(pair.lod < 2, `${pair.lod}`);
    assert.ok(pair.scatter < 0.8, `${pair.scatter}`);
  }
  near(flow.median, Math.hypot(20, 10), 0.3);
  near(azimuthOf(20, -10), 116.565, 0.01);
  const arrows = flowArrows({ ...flow, high: flowHigh(flow) });
  assert.equal(arrows.length, flow.n);
  assert.ok(arrows[0].to[0] > arrows[0].from[0] && arrows[0].to[1] < arrows[0].from[1]);
  assert.equal(flowAt(flow, day('2021-09-01')), 0);
  assert.equal(flowAt(flow, day('2022-01-01')), 1);
  // Ohne stabiles Gebiet bleibt der Versatz drin und die angenommene Genauigkeit gilt.
  const raw = await runFlow({}, { ...set, stable: null }, await options());
  near(centre(raw.pairs[0].u).median, 17, 0.3);
  near(raw.pairs[0].lod, 2.448 * Math.SQRT2 * 0.5, 0.01);
  await assert.rejects(async () => runFlow({}, { ...set, flow: { ...set.flow, speed: 5000 } }, await options()), { code: 'flow-far' });
});
