import { snapGridOut } from '../data/rasterGrid.js';
import { maskGrid } from '../gisTools/ringMask.js';
import { ringBbox } from '../gisTools/zonal.js';
import { Z95, buildEpochs, meanUncertainty } from './cubeModel.js';
import { readEpochImage, readHeights } from './cubeSources.js';
import { CANDIDATES, Z95_VECTOR, WINDOW_PIXELS, centre, fieldScatter, medianOf, rejectOutliers, searchPlan } from './flowModel.js';
import { connectWorker, pooled } from './workerLink.js';

/**
 * @file Fliessgeschwindigkeit im Data Cube: für je zwei aufeinanderfolgende
 * Aufnahmen die Verschiebung an regelmässigen Messpunkten (flowModel.js), im
 * stabilen Gebiet um den gemeinsamen Versatz bereinigt, daraus m/Jahr mit
 * Nachweisgrenze. Gemessen wird nur die waagrechte Bewegung.
 * @module dataCube/flowRun
 */

/** Kürzere Abstände geben mehr Rauschen als Bewegung: dann zählt die nächste Aufnahme. */
const MIN_YEARS = 0.2;
/** Längster Suchweg in Bildpunkten. */
const MAX_REACH = 1200;
/** Kantenlänge eines Bildblocks samt Rand. */
const BLOCK_PIXELS = 1800;
export const MAX_FLOW_POINTS = 60_000;
/** Messpunkte im stabilen Gebiet: Ziel und Mindestzahl gefundener. */
const STABLE_POINTS = 300;
const STABLE_LEAST = 12;
/** Im stabilen Gebiet, oft klein, genügen weniger bestätigende Nachbarn. */
const STABLE_SUPPORT = 2;

/** Paare aufeinanderfolgender Aufnahmen mit genügend Zeit dazwischen. */
export function flowPairs(epochs) {
  const out = [];
  let from = 0;
  for (let k = 1; k < epochs.length; k += 1)
    if (epochs[k].year - epochs[from].year >= MIN_YEARS) {
      out.push({ from, to: k, years: epochs[k].year - epochs[from].year });
      from = k;
    }
  return out;
}

/** Bildpunkt der Suche: so fein wie die Aufnahme, höchstens WINDOW_PIXELS je Fenster. */
export const flowPixel = (native, window) => Math.max(native, window / WINDOW_PIXELS);

/** Regelmässige Messpunkte (Zellmitten) in einem Gebiet; `use`: 1 = messen. */
function pointGrid(bbox, spacing, ring, epsg) {
  const { originX, originY, width, height } = snapGridOut(bbox, spacing);
  const grid = { originX, originY, width, height, res: spacing, epsg };
  const inside = maskGrid({ ...grid, values: new Float32Array(width * height) }, { maskRing: ring }).values;
  return { ...grid, use: Uint8Array.from(inside, (value) => (value === value ? 1 : 0)) };
}

/** Punkte in Blöcke teilen, deren Bild samt Suchrand in den Speicher passt. */
function blocksOf(grid, pixel, margin) {
  const side = Math.max(1, Math.floor(((Math.max(BLOCK_PIXELS, 3 * margin) - 2 * margin) * pixel) / grid.res));
  const out = [];
  for (let r0 = 0; r0 < grid.height; r0 += side)
    for (let c0 = 0; c0 < grid.width; c0 += side) {
      const cells = [];
      for (let r = r0; r < Math.min(grid.height, r0 + side); r += 1) for (let c = c0; c < Math.min(grid.width, c0 + side); c += 1) if (grid.use[r * grid.width + c]) cells.push(r * grid.width + c);
      if (!cells.length) continue;
      const [cs, rs] = [cells.map((o) => o % grid.width), cells.map((o) => Math.floor(o / grid.width))];
      const [left, right, top, bottom] = [Math.min(...cs), Math.max(...cs), Math.min(...rs), Math.max(...rs)];
      // Rechteck der Messpunkte; der Rand kommt je Aufnahme dazu.
      const core = { originX: grid.originX + (left + 0.5) * grid.res, originY: grid.originY - (top + 0.5) * grid.res, width: Math.ceil(((right - left) * grid.res) / pixel), height: Math.ceil(((bottom - top) * grid.res) / pixel), res: pixel, epsg: grid.epsg };
      const points = new Float32Array(cells.length * 2);
      cells.forEach((_, i) => {
        points[2 * i] = ((cs[i] - left) * grid.res) / pixel;
        points[2 * i + 1] = ((rs[i] - top) * grid.res) / pixel;
      });
      out.push({ cells: Uint32Array.from(cells), core, points });
    }
  return out;
}
/** Bild eines Blocks mit einem Rand in Bildpunkten. */
const imageBox = ({ core }, margin) => ({ ...core, originX: core.originX - margin * core.res, originY: core.originY + margin * core.res, width: core.width + 2 * margin, height: core.height + 2 * margin });
/** Rundum `cut` Bildpunkte wegschneiden. */
function crop(values, { width, height }, cut) {
  if (!cut) return { values, width, height };
  const [w, h] = [width - 2 * cut, height - 2 * cut];
  const out = new Float32Array(w * h);
  for (let r = 0; r < h; r += 1) out.set(values.subarray((r + cut) * width + cut, (r + cut) * width + cut + w), r * w);
  return { values: out, width: w, height: h };
}

/** Eine Aufnahme als Graubild (Mittel der Kanäle) oder als Höhen; NaN = keine Daten. */
async function readGrey(ctx, flow, epoch, grid, area, signal) {
  if (flow.source === 'heights') return readHeights(ctx, epoch, grid, area, { signal });
  const rgba = await readEpochImage(ctx, epoch, grid, area.work, { signal });
  const out = new Float32Array(grid.width * grid.height);
  for (let i = 0, o = 0; i < out.length; i += 1, o += 4) out[i] = rgba[o + 3] ? (rgba[o] + rgba[o + 1] + rgba[o + 2]) / 3 : Number.NaN;
  return out;
}

/**
 * @param {object} set wie in cubeRun.js: `area`, `stable`, `correlation`, `merge`, `onStep`, dazu
 * @param {{source: 'images'|'heights', items: object[], native: number, spacing: number, window: number, speed: number, corr: number, sigma: number}} set.flow
 *   `spacing`, `window` in m, `speed` = höchste erwartete Geschwindigkeit (m/Jahr), `sigma` = angenommene Lagegenauigkeit (m) ohne stabiles Gebiet
 */
export async function runFlow(ctx, set, { signal, createWorker }) {
  const { flow, area, stable } = set;
  const epochs = buildEpochs(flow.items, set.merge);
  const pairs = flowPairs(epochs);
  if (!pairs.length) throw Object.assign(new Error('flow'), { code: 'flow-few' });
  const pixel = flowPixel(flow.native, flow.window);
  const plans = pairs.map(({ years }) => searchPlan(flow.window / pixel, (flow.speed * years) / pixel));
  const far = plans.findIndex((plan) => plan.reach > MAX_REACH);
  if (far >= 0) throw Object.assign(new Error('flow'), { code: 'flow-far', epoch: `${epochs[pairs[far].from].label} – ${epochs[pairs[far].to].label}`, speed: Math.floor((MAX_REACH * pixel) / pairs[far].years) });
  // Rand für Fenster und Suchweg je Zeitraum; die grobe Stufe braucht mehr (matchPoint).
  const margins = plans.map((plan) => plan.reach + Math.max(plan.window, 24 * plan.coarse) + 2 * plan.coarse);
  // Eine Aufnahme dient zwei Zeiträumen: gelesen mit dem grösseren Rand, gesucht im zugeschnittenen Bild.
  const marginOf = epochs.map((_, k) => Math.max(0, ...margins.filter((_margin, p) => pairs[p].from === k || pairs[p].to === k)));
  const grid = pointGrid(area.bbox, flow.spacing, area.maskRing, area.work.epsg);
  const stableGrid = stable ? pointGrid(ringBbox(stable.ring), Math.max(pixel * 8, Math.sqrt(ringBoxArea(stable.ring) / STABLE_POINTS)), stable.ring, area.work.epsg) : null;
  const parts = [grid, stableGrid].filter(Boolean).map((points) => ({ points, out: pairs.map(() => [0, 1, 2].map(() => new Float32Array(points.width * points.height * CANDIDATES).fill(Number.NaN))) }));
  const tasks = parts.flatMap(({ points, out }) => blocksOf(points, pixel, medianOf(margins)).flatMap((block) => {
    // Jede Aufnahme eines Blocks nur einmal lesen; nach dem letzten Gebrauch freigeben.
    const images = new Map();
    const uses = new Map();
    for (const { from, to } of pairs) for (const k of [from, to]) uses.set(k, (uses.get(k) ?? 0) + 1);
    const imageOf = (k) => images.get(k) ?? images.set(k, readGrey(ctx, flow, epochs[k], imageBox(block, marginOf[k]), area, signal)).get(k);
    const done = (k) => {
      uses.set(k, uses.get(k) - 1);
      if (!uses.get(k)) images.delete(k);
    };
    return pairs.map((pair, p) => ({ block, pair, p, out, imageOf, done }));
  }));

  const count = Math.max(1, Math.min(6, Math.floor((globalThis.navigator?.hardwareConcurrency ?? 4) / 2), tasks.length));
  const links = Array.from({ length: count }, () => connectWorker(createWorker, signal));
  const idle = [...links];
  let finished = 0;
  try {
    await pooled(tasks.length, count, async (i) => {
      const { block, pair, p, out, imageOf, done } = tasks[i];
      const [a, b] = await Promise.all([imageOf(pair.from), imageOf(pair.to)]);
      const link = idle.pop();
      try {
        const cut = (values, k) => crop(values, imageBox(block, marginOf[k]), marginOf[k] - margins[p]);
        const found = await link.run('flow', { a: cut(a, pair.from), b: cut(b, pair.to), points: block.points.map((value) => value + margins[p]), plan: plans[p] });
        block.cells.forEach((cell, n) => [found.dx, found.dy, found.corr].forEach((list, i) => out[p][i].set(list.subarray(n * CANDIDATES, (n + 1) * CANDIDATES), cell * CANDIDATES)));
      } finally {
        idle.push(link);
        done(pair.from);
        done(pair.to);
      }
      set.onStep('flow', (0.98 * (finished += 1)) / tasks.length);
    });
    // Je Punkt die Verschiebung, die von einander unabhängige Nachbarn bestätigen; ab hier in m, Norden positiv.
    await pooled(parts.length * pairs.length, count, async (i) => {
      const { points, out } = parts[i % parts.length];
      const p = Math.floor(i / parts.length);
      const [dx, dy, corr] = out[p];
      const options = { width: points.width, height: points.height, least: flow.corr, loose: 2, stride: Math.max(1, Math.ceil(flow.window / points.res - 0.01)), ...(i % parts.length ? { needed: STABLE_SUPPORT } : {}) };
      const link = idle.pop();
      const best = await link.run('choose', { found: { dx, dy, corr }, options }).finally(() => idle.push(link));
      out[p] = [best.dx.map((value) => value * pixel), best.dy.map((value) => -value * pixel), best.corr];
    });
  } finally {
    for (const link of links) link.close();
  }
  return summarize({ set, epochs, pairs, pixel, grid, plans, moves: parts[0].out, stableGrid, stableMoves: parts[1]?.out ?? null });
}
const ringBoxArea = (ring) => {
  const [x0, y0, x1, y1] = ringBbox(ring);
  return (x1 - x0) * (y1 - y0);
};

/** Aus Verschiebungen in m: Versatz weg, Fehltreffer weg, Geschwindigkeit, Nachweisgrenze, Mediane. */
function summarize({ set, epochs, pairs, pixel, grid, plans, moves, stableGrid, stableMoves }) {
  const { flow } = set;
  const noise = 0.2 * pixel;
  const cells = grid.width * grid.height;
  const asked = grid.use.reduce((sum, value) => sum + value, 0);
  const area = (n) => n * grid.res ** 2;
  const list = pairs.map((pair, p) => {
    const [u, v, corr] = moves[p];
    let shift = null;
    if (stableMoves) {
      const [su, sv] = stableMoves[p];
      rejectOutliers(su, sv, stableGrid.width, stableGrid.height, noise);
      const [x, y] = [centre(su), centre(sv)];
      if (x.n >= STABLE_LEAST) shift = { dx: x.median, dy: y.median, sigma: Math.max(0.1 * pixel, Math.hypot(x.nmad, y.nmad) / Math.SQRT2), n: x.n };
    }
    if (shift)
      for (let i = 0; i < cells; i += 1) {
        u[i] -= shift.dx;
        v[i] -= shift.dy;
      }
    const matched = u.reduce((sum, value) => sum + (value === value), 0);
    const rejected = rejectOutliers(u, v, grid.width, grid.height, noise);
    // Fels zeigt sein Muster besser als Eis: es gilt die grössere der beiden Streuungen.
    const scatter = fieldScatter(u, v, grid.width, grid.height, Math.max(1, Math.ceil(flow.window / grid.res - 0.01)));
    const sigma = Math.max(shift ? shift.sigma : Math.SQRT2 * flow.sigma, scatter || 0) / pair.years;
    const speed = new Float32Array(cells);
    for (let i = 0; i < cells; i += 1) {
      u[i] /= pair.years;
      v[i] /= pair.years;
      speed[i] = Math.hypot(u[i], v[i]);
      if (speed[i] !== speed[i]) corr[i] = Number.NaN;
    }
    const lod = Z95_VECTOR * sigma;
    const sorted = Float32Array.from(speed).filter((value) => value === value).sort();
    const n = sorted.length;
    return {
      ...pair, u, v, speed, corr, shift, scatter, sigma, lod, n, rejected, matched,
      share: n / Math.max(1, asked),
      median: medianOf(sorted),
      high: n ? sorted[Math.floor(0.95 * (n - 1))] : Number.NaN,
      max: n ? sorted[n - 1] : Number.NaN,
      proven: sorted.reduce((sum, value) => sum + (value > lod), 0) / Math.max(1, n),
      // Gemeinsamer Fehler des Gebiets: mit stabilem Gebiet gemittelt, sonst voll.
      error: shift ? meanUncertainty(sigma, area(n), set.correlation, stableGrid.use.reduce((sum, value) => sum + value, 0) * stableGrid.res ** 2) : Z95 * sigma,
      reach: plans[pairs.indexOf(pair)].reach * pixel,
    };
  });
  const found = list.filter((pair) => pair.n);
  if (!found.length) throw Object.assign(new Error('flow'), { code: 'flow-none' });
  // Median über die Zeiträume je Zelle; Vergleich der Zeiträume nur auf gemeinsamen Zellen.
  const [u, v, speed, count] = [0, 1, 2, 3].map(() => new Float32Array(cells).fill(Number.NaN));
  const shared = [];
  for (let i = 0; i < cells; i += 1) {
    const own = found.filter((pair) => pair.speed[i] === pair.speed[i]);
    if (!own.length) continue;
    u[i] = medianOf(own.map((pair) => pair.u[i]));
    v[i] = medianOf(own.map((pair) => pair.v[i]));
    speed[i] = Math.hypot(u[i], v[i]);
    count[i] = own.length;
    if (own.length === found.length) shared.push(i);
  }
  const same = shared.length >= 20;
  for (const pair of list) pair.common = !pair.n ? Number.NaN : same ? medianOf(shared.map((i) => pair.speed[i])) : pair.median;
  const n = speed.reduce((sum, value) => sum + (value === value), 0);
  return {
    source: flow.source,
    epochs: epochs.map(({ time, year, label, items }) => ({ time, year, label, items })),
    grid: { originX: grid.originX, originY: grid.originY, width: grid.width, height: grid.height, res: grid.res, epsg: grid.epsg },
    pairs: list,
    u, v, speed, count,
    lod: medianOf(found.map((pair) => pair.lod)),
    median: medianOf(speed),
    n,
    share: n / Math.max(1, asked),
    same: same ? shared.length : 0,
    pixel,
    set: { window: flow.window, spacing: flow.spacing, speed: flow.speed, corr: flow.corr, sigma: flow.sigma },
    stable: list.some((pair) => pair.shift),
    yearOnly: epochs.some((epoch) => epoch.items.some((item) => item.yearOnly)),
  };
}

/** Zeitraum, der zu einem Zeitpunkt gehört: jener, der dort endet oder ihn enthält. */
export function flowAt(flow, time) {
  const k = flow.pairs.findIndex((pair) => flow.epochs[pair.to].time >= time - 1);
  return k < 0 ? flow.pairs.length - 1 : k;
}
export const flowSpan = (flow, pair) => `${flow.epochs[pair.from].label} – ${flow.epochs[pair.to].label}`;
/** Richtung der Bewegung in Grad (0 = Norden, im Uhrzeigersinn). */
export const azimuthOf = (u, v) => ((Math.atan2(u, v) * 180) / Math.PI + 360) % 360;

/**
 * Pfeile der Bewegung über der Nachweisgrenze: Schaft ab der Zellmitte in
 * Fliessrichtung, Länge nach der Geschwindigkeit (die grösste, 98 %, ist
 * `size` Zellen lang).
 * @returns {Array<{from: number[], to: number[], left: number[], right: number[], speed: number, azimuth: number, cell: number}>}
 */
export function flowArrows({ grid, u, v, speed, lod, high }, { size = 1.6, stride = 1 } = {}) {
  const out = [];
  const scale = (size * stride * grid.res) / Math.max(high, 1e-6);
  for (let r = Math.floor(stride / 2); r < grid.height; r += stride)
    for (let c = Math.floor(stride / 2); c < grid.width; c += stride) {
      const i = r * grid.width + c;
      if (!(speed[i] > lod)) continue;
      const [x, y] = [grid.originX + (c + 0.5) * grid.res, grid.originY - (r + 0.5) * grid.res];
      const k = Math.min(scale, (size * 1.25 * stride * grid.res) / speed[i]);
      const [dx, dy] = [u[i] * k, v[i] * k];
      const barb = (s) => [x + dx * 0.68 - s * dy * 0.2, y + dy * 0.68 + s * dx * 0.2];
      out.push({ from: [x, y], to: [x + dx, y + dy], left: barb(1), right: barb(-1), speed: speed[i], azimuth: azimuthOf(u[i], v[i]), cell: i });
    }
  return out;
}
/** 98-%-Wert der Geschwindigkeit (Farben, Pfeillängen). */
export const flowHigh = (flow) => (flow.high ??= (() => {
  const all = [flow.speed, ...flow.pairs.map((pair) => pair.speed)].flatMap((list) => Array.from(list).filter((value) => value === value)).sort((a, b) => a - b);
  return all[Math.floor(0.98 * (all.length - 1))] || 1;
})());
