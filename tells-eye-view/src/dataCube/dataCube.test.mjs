// Data Cube: Rechenkern gegen bekannte Werte und ein ganzer Lauf ohne Netz.
import test from 'node:test';
import assert from 'node:assert/strict';
import { crsSync } from '../data/crsRegistry.js';
import { buildEpochs, coarsen, createCubeStats, fdrThreshold, kendallP, meanUncertainty, medianNmad, seasonSpread, shiftStep, smallestP, theilSen, yearOf } from './cubeModel.js';
import { frameFactor, runCube, seriesAt } from './cubeRun.js';
import { inlineWorker } from './inlineWorker.mjs';

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);
const day = (text) => Date.parse(`${text}T10:00:00Z`);

test('Zeitpunkte: gleicher Tag bzw. gleiches Jahr wird ein Zeitpunkt', () => {
  const items = [{ id: 'c', time: day('2023-09-02') }, { id: 'a', time: day('2021-08-20') }, { id: 'b', time: day('2021-09-10') }, { id: 'a2', time: day('2021-08-20') }];
  assert.deepEqual(buildEpochs(items).map((e) => [e.label, e.items.length]), [['2021-08-20', 2], ['2021-09-10', 1], ['2023-09-02', 1]]);
  assert.deepEqual(buildEpochs(items, 'year').map((e) => [e.label, e.items.length]), [['2021', 3], ['2023', 1]]);
  near(yearOf(Date.UTC(2021, 6, 2, 12)), 2021.5, 1e-9);
  // Auch zu Jahren zusammengefasst zählt die wahre Jahreszeit; Jahre ohne Datum nicht.
  assert.ok(seasonSpread(buildEpochs([{ id: 'x', time: day('2020-07-01') }, { id: 'y', time: day('2022-09-01') }], 'year')) > 55);
  assert.equal(seasonSpread(buildEpochs([{ id: 'x', time: day('2020-07-01') }, { id: 'y', time: day('2022-09-01'), yearOnly: true }], 'year')), 0);
  assert.equal(seasonSpread([{ time: day('2021-12-20'), label: '2021-12-20' }, { time: day('2023-01-10'), label: '2023-01-10' }]) < 25, true);
});

test('Mann-Kendall exakt (Kendall 1975, Tab. 1) und Normalnäherung', () => {
  near(smallestP(3), 2 / 6);
  near(smallestP(4), 2 / 24);
  near(smallestP(5), 2 / 120);
  // n = 5, S = 8: P(S ≥ 8) = 0.042 einseitig.
  near(kendallP([1, 2, 3, 5, 4]), 2 * (5 / 120), 1e-9);
  assert.equal(kendallP([1, 1, 1, 1]), 1);
  const long = Array.from({ length: 12 }, (_, i) => i + (i % 2));
  assert.ok(kendallP(long) < 0.001);
  // 0.0833 je Test: mit vier Zeitpunkten wird nichts unter 5 % signifikant.
  assert.ok(smallestP(4) > 0.05);
});

test('Theil-Sen: ein Ausreisser ändert die Steigung wenig', () => {
  const years = [2015, 2016, 2018, 2020, 2021];
  near(theilSen(years, years.map((y, i) => (i === 2 ? 99 : -2 * (y - 2015))), 5, new Float64Array(10)), -2, 1.5);
  near(theilSen(years, years.map((y) => 5 - 1.5 * (y - 2015)), 5, new Float64Array(10)), -1.5, 1e-9);
});

test('Benjamini-Hochberg stimmt mit der direkten Rechnung überein', () => {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const ps = Array.from({ length: 4000 }, (_, i) => (i < 400 ? random() ** 4 * 0.01 : random()));
  const bins = new Uint32Array(12000);
  for (const p of ps) bins[Math.min(11999, Math.floor(-Math.log10(p) * 1000))] += 1;
  const sorted = [...ps].sort((a, b) => a - b);
  let direct = 0;
  sorted.forEach((p, i) => {
    if (p <= ((i + 1) / ps.length) * 0.05) direct = i + 1;
  });
  const limit = fdrThreshold(bins, ps.length, 0.05);
  const found = ps.filter((p) => p <= limit).length;
  assert.ok(Math.abs(found - direct) <= 3, `${found} / ${direct}`);
});

test('Versatz nach Nuth & Kääb: Lage und Höhe werden gefunden', () => {
  const [w, h, res] = [200, 200, 2];
  const z = (x, y) => 30 * Math.sin(x / 40) + 25 * Math.cos(y / 30) + 0.1 * x;
  const grid = (dx, dy, dz) => Float32Array.from({ length: w * h }, (_, i) => z((i % w) * res - dx, -Math.floor(i / w) * res - dy) + dz);
  const step = shiftStep(grid(0, 0, 0), grid(1.2, -0.8, 0.5), w, h, res);
  near(step.dx, 1.2, 0.05);
  near(step.dy, -0.8, 0.05);
  near(step.dz, 0.5, 0.05);
  // Ebene: der Versatz ist nicht bestimmbar.
  assert.equal(shiftStep(new Float32Array(w * h), new Float32Array(w * h).fill(1), w, h, res), null);
  const { median, nmad } = medianNmad(Float32Array.from([1, 2, 3, 4, 100]));
  near(median, 3);
  near(nmad, 1.4826, 1e-4);
});

test('Unsicherheit des Mittels sinkt erst ab der Korrelationslänge', () => {
  near(meanUncertainty(0.5, 1000, 200), 1.96 * 0.5);
  near(meanUncertainty(0.5, 1e7, 200), 1.96 * 0.5 * Math.sqrt((Math.PI * 4e4) / 5e7));
  assert.ok(meanUncertainty(0.5, 1e7, 200, 1e6) > meanUncertainty(0.5, 1e7, 200));
});

test('Statistik je Zelle, Zeitraum und Höhenstufe; Lücken und gemeinsame Zellen', () => {
  const years = [2015, 2017, 2018, 2020, 2021];
  const N = Number.NaN;
  // Zelle 0 sinkt 2 m/Jahr, Zelle 1 bleibt, Zelle 2 hat eine Lücke.
  const stack = years.map((y, k) => Float32Array.from([1000 - 2 * (y - 2015), 1100, k === 1 ? N : 1200 + k]));
  const run = (common) => {
    const stats = createCubeStats({ width: 3, height: 1, years, lods: [1, 1, 1, 1], lod: 1, want: ['change', 'sigChange', 'rate', 'trend', 'p', 'std', 'range', 'when', 'mean', 'median', 'count'], common, threshold: 1100, band: 100, alpha: 0.05 });
    stats.add({ col: 0, row: 0, width: 3, height: 1, stack });
    return stats.finish();
  };
  const open = run(false);
  assert.deepEqual([...open.layers.change], [-12, 0, 4]);
  assert.deepEqual([...open.layers.sigChange].map((v) => (Number.isNaN(v) ? null : v)), [-12, null, 4]);
  assert.deepEqual([...open.layers.count], [5, 5, 4]);
  near(open.layers.trend[0], -2);
  near(open.layers.p[0], 2 / 120, 1e-6);
  near(open.layers.when[0], 2016, 1e-3);
  assert.equal(open.total.n, 3);
  near(open.total.sum, -8);
  assert.equal(open.total.sigN, 2);
  assert.equal(open.epochs[1].n, 2);
  assert.equal(open.epochs[0].above, 2);
  assert.deepEqual(open.bands.map(({ from, n, mean }) => [from, n, mean]), [[1000, 1, -12], [1100, 1, 0], [1200, 1, 4]]);
  const common = run(true);
  assert.equal(common.total.n, 2);
  assert.ok(Number.isNaN(common.layers.change[2]));
  assert.deepEqual([common.cells.any, common.cells.all], [3, 2]);
});

test('Zeitscheiben: Flächenmittel ohne Lücken, Faktor nach Speicher', () => {
  assert.deepEqual([...coarsen(Float32Array.from([1, 3, 5, Number.NaN, 5, 7, 7, Number.NaN]), 4, 2, 2)], [4, 6]);
  assert.equal(frameFactor(1000, 1000, 4, 4_000_000), 1);
  assert.equal(frameFactor(1000, 1000, 4, 1_000_000), 2);
});

test('ein Lauf: Gletscher sinkt, stabiles Gebiet liefert Versatz und Nachweisgrenze', async () => {
  const [w, h, res] = [120, 90, 2];
  const [x0, y0] = [2_640_000, 1_150_000];
  const ground = (x, y) => 2000 + 40 * Math.sin((x - x0) / 30) + 30 * Math.cos((y - y0) / 25);
  let seed = 3;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.2;
  const dates = ['2016-09-01', '2018-09-01', '2020-09-01', '2022-09-01', '2024-09-01'];
  const items = dates.map((date, k) => {
    // Ab 2020 liegt das Modell 1.5 m zu hoch; Osthälfte (Gletscher) sinkt 1 m/Jahr.
    const bias = k >= 2 ? 1.5 : 0;
    const values = Float32Array.from({ length: w * h }, (_, i) => {
      const [x, y] = [x0 + ((i % w) + 0.5) * res, y0 - (Math.floor(i / w) + 0.5) * res];
      return ground(x, y) + bias + noise() - (i % w >= 60 ? 2 * k : 0);
    });
    return { id: `g${k}`, time: day(date), source: { id: `g${k}`, kind: 'grid', grid: { originX: x0, originY: y0, width: w, height: h, res, epsg: 2056, values } } };
  });
  const work = crsSync(2056);
  const east = [[x0 + 124, y0 - 4], [x0 + 236, y0 - 4], [x0 + 236, y0 - 176], [x0 + 124, y0 - 176]];
  const west = [[x0 + 4, y0 - 4], [x0 + 110, y0 - 4], [x0 + 110, y0 - 176], [x0 + 4, y0 - 176]];
  const bbox = [x0 + 124, y0 - 176, x0 + 236, y0 - 4];
  const steps = new Set();
  const input = {
    area: { work, bbox, maskRing: east, ring: east, resampling: 'bilinear', valid: null, name: 'Gletscher' },
    res, anchor: [x0, y0], z: { kind: 'height' }, items, images: [], relief: [], merge: 'date',
    stable: { ring: west, name: 'Fels' }, alignMode: 'vertical', sigma: 0.3, correlation: 50, want: ['change', 'sigTrend', 'p'], common: true, threshold: null, band: 20, alpha: 0.05, imageRes: 1,
    blockValues: 5000, onStep: (step) => steps.add(step),
  };
  const cube = await runCube({}, input, { signal: new AbortController().signal, createWorker: await inlineWorker() });
  assert.equal(cube.epochs.length, 5);
  near(cube.total.mean, -8, 0.05);
  near(cube.intervals[1].mean, -2, 0.05);
  near(cube.epochs[0].stable.bias - cube.epochs[4].stable.bias, -1.5, 0.05);
  assert.ok(cube.total.lod > 0.05 && cube.total.lod < 0.4, `${cube.total.lod}`);
  near(cube.total.volume, cube.total.mean * cube.total.area, 1e-3 * Math.abs(cube.total.volume));
  assert.equal(cube.stats.trend.significant, cube.stats.trend.tests);
  assert.deepEqual([...steps], ['stable', 'read']);
  const point = await seriesAt({}, cube, x0 + 181, y0 - 81);
  near(point.values[4] - point.values[0], -8, 0.3);
  // Ohne stabiles Gebiet gilt die angegebene Genauigkeit, der Versatz bleibt drin.
  const raw = await runCube({}, { ...input, stable: null, alignMode: 'none' }, { signal: new AbortController().signal, createWorker: await inlineWorker() });
  near(raw.total.mean, -6.5, 0.05);
  near(raw.total.lod, 1.96 * Math.SQRT2 * 0.3, 1e-9);
  // Ein unbekannter Versatz mittelt sich nicht aus: das Gebietsmittel trägt die volle Genauigkeit.
  near(raw.total.error, raw.total.lod, 1e-9);
  assert.ok(cube.total.error < cube.total.lod);
});
