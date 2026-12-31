import { crsSync, transformBox } from '../data/crsRegistry.js';
import { alignGrid } from '../export/exportDialog.js';
import { maskGrid } from '../gisTools/ringMask.js';
import { ringArea, ringBbox } from '../gisTools/zonal.js';
import { Z95, buildEpochs, coarsen, indexValues, meanUncertainty } from './cubeModel.js';
import { clearTileCache, readEpochImage, readHeights } from './cubeSources.js';
import { runFlow } from './flowRun.js';
import { connectWorker, pooled } from './workerLink.js';

/**
 * @file Ein Lauf des Data Cube: stabiles Gebiet (Versatz, Streuung), dann
 * blockweise lesen und im Worker rechnen; dabei entstehen die Zeitscheiben für
 * Karte und Würfel (gröber, wenn das Gebiet gross ist; ihre Zellgrösse steht
 * dabei), dann die Bilder und, wenn gewünscht, die Fliessgeschwindigkeit.
 * @module dataCube/cubeRun
 */

/** So viele Werte halten die Zeitscheiben höchstens im Speicher (alle zusammen). */
export const FRAME_VALUES = 40_000_000;
/** Grösste Kantenlänge einer Zeitscheibe (Textur). */
const FRAME_SIDE = 4096;
/** Werte je Block über alle Zeitpunkte. */
const BLOCK_VALUES = 40_000_000;
/** Zellen des stabilen Gebiets; darüber gröber. */
const STABLE_CELLS = 4_000_000;

/** Kleinster ganzer Faktor, mit dem `epochs` Scheiben in den Speicher passen. */
export function frameFactor(width, height, epochs, budget = FRAME_VALUES) {
  let k = Math.max(1, Math.ceil(Math.max(width, height) / FRAME_SIDE));
  while (Math.ceil(width / k) * Math.ceil(height / k) * epochs > budget) k += 1;
  return k;
}

/** z-Werte eines Zeitpunkts auf einem Gitter: Höhe (korrigiert) oder Bildindex. */
async function readZ(ctx, set, k, grid, signal) {
  const { align } = set;
  const values =
    set.z.kind === 'height'
      ? await readHeights(ctx, set.epochs[k], grid, set.area, { signal, shift: align?.[k]?.shift })
      : indexValues(await readEpochImage(ctx, set.epochs[k], grid, set.area.work, { nir: set.z.nir, signal }), set.z.id);
  const bias = align?.[k]?.bias;
  if (bias) for (let i = 0; i < values.length; i += 1) values[i] -= bias;
  return values;
}

/** Raster um Bruchteile von Zellen versetzt lesen (bilinear, NaN am Rand). */
function shifted(values, width, height, dc, dr) {
  const out = new Float32Array(values.length).fill(Number.NaN);
  const [c0, r0] = [Math.floor(dc), Math.floor(dr)];
  const [fc, fr] = [dc - c0, dr - r0];
  for (let row = Math.max(0, -r0); row < Math.min(height, height - r0 - 1); row += 1)
    for (let col = Math.max(0, -c0); col < Math.min(width, width - c0 - 1); col += 1) {
      const i = (row + r0) * width + col + c0;
      out[row * width + col] = (values[i] * (1 - fc) + values[i + 1] * fc) * (1 - fr) + (values[i + width] * (1 - fc) + values[i + width + 1] * fc) * fr;
    }
  return out;
}

/**
 * Versatz jedes Zeitpunkts gegen den Bezug und Streuung zwischen den
 * Zeitpunkten im stabilen Gebiet.
 * @returns {Promise<object>} `epochs[k]`: {bias, shift, n}; `pairs`, `since` (gegen den ersten), `total`: {median, nmad, n}
 */
async function measureStable(ctx, set, link, { signal, onProgress }) {
  const n = set.epochs.length;
  const { ring } = set.stable;
  const box = ringBbox(ring);
  let { res } = set;
  while (((box[2] - box[0]) / res) * ((box[3] - box[1]) / res) > STABLE_CELLS) res *= 2;
  const grid = alignGrid(box, res, [set.grid.originX, set.grid.originY]);
  const read = async (k, align) => maskGrid({ ...grid, res, values: await readZ(ctx, { ...set, align }, k, { ...grid, res }, signal) }, { maskRing: ring }).values;
  let done = 0;
  const stacks = await pooled(n, 4, async (k) => {
    const values = await read(k, null);
    onProgress((0.6 * (done += 1)) / n);
    return values;
  });
  const counts = stacks.map((values) => values.reduce((sum, value) => sum + (value === value ? 1 : 0), 0));
  // Bezug: der Zeitpunkt mit den meisten Daten, bei Gleichstand der jüngste.
  let base = n - 1;
  for (let k = n - 1; k >= 0; k -= 1) if (counts[k] > counts[base]) base = k;
  const epochs = counts.map((count) => ({ bias: 0, shift: null, n: count, flat: false }));
  let aligned = 0;
  await pooled(n, 4, async (k) => {
    const entry = epochs[k];
    if (k === base || set.alignMode === 'none') return;
    if (set.alignMode === 'full' && set.z.kind === 'height') {
      const raw = stacks[k];
      const shift = [0, 0];
      for (let i = 0; i < 5; i += 1) {
        const step = await link.run('shift', { ref: stacks[base], moved: stacks[k], width: grid.width, height: grid.height, res });
        if (!step || Math.hypot(shift[0] + step.dx, shift[1] + step.dy) > 20 * res) {
          entry.flat = true;
          break;
        }
        shift[0] += step.dx;
        shift[1] += step.dy;
        // Während der Suche im Speicher verschieben, zum Schluss einmal genau lesen.
        stacks[k] = shifted(raw, grid.width, grid.height, shift[0] / res, -shift[1] / res);
        if (Math.hypot(step.dx, step.dy) < 0.02 * res) break;
      }
      if (entry.flat) stacks[k] = raw;
      else {
        entry.shift = shift;
        stacks[k] = await read(k, epochs.map((_, i) => (i === k ? { shift, bias: 0 } : null)));
      }
    }
    const { median, n: common } = await link.run('spread', { a: stacks[base], b: stacks[k] });
    if (common) {
      entry.bias = median;
      for (let i = 0; i < stacks[k].length; i += 1) stacks[k][i] -= median;
    }
    onProgress(0.6 + (0.4 * (aligned += 1)) / n);
  });
  const spread = (a, b) => link.run('spread', { a: stacks[a], b: stacks[b] });
  const since = [null];
  const pairs = [];
  for (let k = 1; k < n; k += 1) {
    pairs.push(await spread(k - 1, k));
    since.push(await spread(0, k));
  }
  const cells = Math.max(...counts);
  if (pairs.some((pair) => !(pair.n >= 30))) throw Object.assign(new Error('stable'), { code: 'stable-empty', epoch: set.epochs[counts.indexOf(Math.min(...counts))].label });
  return { epochs, pairs, since, total: since[n - 1], base, res, area: cells * res * res, ringArea: ringArea(ring), name: set.stable.name };
}

/**
 * @param {object} ctx Werkzeug-Kontext
 * @param {object} set
 * @param {object} set.area aus `environmentArea` (work, bbox, maskRing, valid …)
 * @param {number} set.res Zellgrösse der Rechnung (m)
 * @param {number[]} set.anchor Zellecke
 * @param {{kind: 'height'|'index', id?: string, nir?: boolean}} set.z
 * @param {object[]} set.items Assets mit z-Werten
 * @param {object[]} set.images Bild-Assets für die Darstellung
 * @param {object[]} set.relief Höhen-Assets für die Form, wenn z ein Bildindex ist
 * @param {'date'|'year'} set.merge
 * @param {{ring: number[][], name: string}|null} set.stable
 * @param {'none'|'vertical'|'full'} set.alignMode
 * @param {number} set.sigma Genauigkeit eines Höhenmodells (1 σ, m)
 * @param {number} set.correlation Korrelationslänge (m)
 * @param {number} set.imageRes feinste Bildpunktgrösse der Bilder (m)
 * @param {(text: string, share: number) => void} set.onStep `text`: 'stable'|'read'|'images'|'flow'
 * @param {object|null} set.flow Fliessgeschwindigkeit, siehe flowRun.js
 */
export async function runCube(ctx, input, { signal, createWorker }) {
  const { area, res, onStep } = input;
  const epochs = buildEpochs(input.items, input.merge);
  if (epochs.length < 2) throw Object.assign(new Error('epochs'), { code: 'too-few' });
  const n = epochs.length;
  const box = alignGrid(area.bbox, res, input.anchor);
  const grid = { originX: box.originX, originY: box.originY, width: box.width, height: box.height, res, epsg: area.work.epsg };
  if (!(grid.width > 1 && grid.height > 1)) throw Object.assign(new Error('small'), { code: 'too-small' });
  const set = { ...input, epochs, grid };
  const link = connectWorker(createWorker, signal);
  try {
    const stable = input.stable ? await measureStable(ctx, set, link, { signal, onProgress: (share) => onStep('stable', share) }) : null;
    set.align = stable?.epochs ?? null;
    const sigmaOf = (spread) => (stable ? spread.nmad : Math.SQRT2 * input.sigma);
    const sigmas = epochs.slice(1).map((_, k) => sigmaOf(stable?.pairs[k]));
    const since = epochs.map((_, k) => (k ? sigmaOf(stable?.since[k]) : 0));
    const lods = sigmas.map((sigma) => Z95 * sigma);
    const lod = Z95 * since[n - 1];

    const k = frameFactor(grid.width, grid.height, n, input.frameValues);
    const frame = { originX: grid.originX, originY: grid.originY, width: Math.ceil(grid.width / k), height: Math.ceil(grid.height / k), res: res * k, epsg: grid.epsg };
    const frames = epochs.map(() => new Float32Array(frame.width * frame.height).fill(Number.NaN));
    await link.run('start', { width: grid.width, height: grid.height, years: epochs.map((epoch) => epoch.year), lods, lod, want: input.want, common: input.common, threshold: input.threshold, band: input.z.kind === 'height' ? input.band : 0, alpha: input.alpha });
    const side = Math.max(1, Math.floor(Math.min(4096, Math.sqrt((input.blockValues ?? BLOCK_VALUES) / n)) / k)) * k;
    const [cols, rows] = [Math.ceil(grid.width / side), Math.ceil(grid.height / side)];
    let done = 0;
    const filled = epochs.map(() => 0);
    for (let b = 0; b < cols * rows; b += 1) {
      const [col, row] = [(b % cols) * side, Math.floor(b / cols) * side];
      const block = { originX: grid.originX + col * res, originY: grid.originY - row * res, width: Math.min(side, grid.width - col), height: Math.min(side, grid.height - row), res, epsg: grid.epsg };
      const stack = await pooled(n, 4, async (e) => {
        const values = maskGrid({ ...block, values: await readZ(ctx, set, e, block, signal) }, area).values;
        const small = coarsen(values, block.width, block.height, k);
        const w = Math.ceil(block.width / k);
        for (let r = 0; r * w < small.length; r += 1) frames[e].set(small.subarray(r * w, (r + 1) * w), (row / k + r) * frame.width + col / k);
        for (const value of values) if (value === value) filled[e] += 1;
        onStep('read', (done += 1) / (n * cols * rows));
        return values;
      });
      await link.run('block', { col, row, width: block.width, height: block.height, stack }, stack.map((values) => values.buffer));
    }
    const empty = filled.findIndex((count) => !count);
    if (empty >= 0) throw Object.assign(new Error('empty'), { code: 'empty-epoch', epoch: epochs[empty].label });
    const stats = await link.run('finish');

    // Form für die Bilder: Höhen neben dem Bildindex.
    let relief = input.z.kind === 'height' ? { grid: frame, epochs, frames } : null;
    if (!relief && input.relief.length) {
      const shapes = buildEpochs(input.relief, input.merge);
      relief = { grid: frame, epochs: shapes, frames: await pooled(shapes.length, 2, async (e) => maskGrid({ ...frame, values: await readHeights(ctx, shapes[e], frame, area, { signal }) }, area).values) };
    }
    const images = await readImages(ctx, set, signal);
    // Misslingt die Fliessgeschwindigkeit, bleibt der übrige Würfel gültig.
    let flow = null;
    let flowError = null;
    if (input.flow)
      try {
        flow = await runFlow(ctx, set, { signal, createWorker });
      } catch (error) {
        if (error?.name === 'AbortError') throw error;
        flowError = error;
      }

    const cell = res * res;
    const areaOf = (cells) => cells * cell;
    // Ohne stabiles Gebiet kann die ganze Genauigkeit ein gemeinsamer Versatz sein: der mittelt sich nicht aus.
    const uncertainty = (sigma, cells) => (stable ? meanUncertainty(sigma, areaOf(cells), input.correlation, stable.area) : Z95 * sigma);
    const span = epochs[n - 1].year - epochs[0].year;
    const describe = (pair, sigma, limit, from, to) => {
      const years = epochs[to].year - epochs[from].year;
      const mean = pair.n ? pair.sum / pair.n : Number.NaN;
      const error = uncertainty(sigma, pair.n);
      return { from, to, years, n: pair.n, area: areaOf(pair.n), mean, error, rate: mean / years, rateError: error / years, std: pair.n ? Math.sqrt(Math.max(0, pair.sq / pair.n - mean * mean)) : Number.NaN, volume: pair.sum * cell, volumeError: error * areaOf(pair.n), up: pair.up * cell, down: pair.down * cell, sigArea: areaOf(pair.sigN), sigUp: pair.sigUp * cell, sigDown: pair.sigDown * cell, lod: limit, min: pair.min, max: pair.max };
    };
    return {
      z: input.z,
      area: { ...area, name: area.name ?? '' },
      grid,
      frame: { ...frame, k },
      frames,
      relief,
      images,
      flow,
      flowError,
      epochs: epochs.map((epoch, e) => {
        const s = stats.epochs[e];
        const mean = s.n ? s.sum / s.n : Number.NaN;
        return { time: epoch.time, year: epoch.year, label: epoch.label, items: epoch.items, cells: filled[e], used: s.n, mean, std: s.n ? Math.sqrt(Math.max(0, s.sq / s.n - mean * mean)) : Number.NaN, min: s.min, max: s.max, above: areaOf(s.above), stable: stable?.epochs[e] ?? null };
      }),
      intervals: stats.pairs.map((pair, i) => describe(pair, sigmas[i], lods[i], i, i + 1)),
      total: describe(stats.total, since[n - 1], lod, 0, n - 1),
      since,
      stable,
      stats: { cells: stats.cells, bands: stats.bands, trend: stats.trend },
      layers: stats.layers,
      span,
      set: { common: input.common, threshold: input.threshold, sigma: input.sigma, correlation: input.correlation, alpha: input.alpha, alignMode: input.alignMode, merge: input.merge },
      source: set,
    };
  } finally {
    link.close();
    clearTileCache();
  }
}

/** Die Bilder der Zeitpunkte über dasselbe Gebiet, so fein der Speicher es zulässt. */
async function readImages(ctx, set, signal) {
  if (!set.images.length) return null;
  const epochs = buildEpochs(set.images, set.merge);
  const { grid, res, area } = set;
  const budget = Math.max(1, set.frameValues ?? FRAME_VALUES);
  const fits = (cell) => {
    const [w, h] = [Math.ceil((grid.width * res) / cell), Math.ceil((grid.height * res) / cell)];
    return w <= FRAME_SIDE && h <= FRAME_SIDE && w * h * epochs.length <= budget;
  };
  // Vielfache oder Teiler der Zellgrösse, nie feiner als das feinste Bild.
  let cell = res;
  if (fits(res)) while (cell / 2 >= set.imageRes * 0.99 && fits(cell / 2)) cell /= 2;
  else while (!fits(cell)) cell += res;
  const own = { originX: grid.originX, originY: grid.originY, width: Math.ceil((grid.width * res) / cell), height: Math.ceil((grid.height * res) / cell), res: cell, epsg: grid.epsg };
  let done = 0;
  const frames = await pooled(epochs.length, 2, async (e) => {
    const rgba = await readEpochImage(ctx, epochs[e], own, area.work, { signal });
    if (area.maskRing) {
      const inside = maskGrid({ ...own, values: new Float32Array(own.width * own.height) }, { maskRing: area.maskRing }).values;
      for (let i = 0; i < inside.length; i += 1) if (inside[i] !== inside[i]) rgba[i * 4 + 3] = 0;
    }
    set.onStep('images', (done += 1) / epochs.length);
    return rgba;
  });
  const kept = epochs.map((epoch, e) => ({ epoch, rgba: frames[e] })).filter(({ rgba }) => rgba.some((value, i) => i % 4 === 3 && value));
  return kept.length ? { grid: own, epochs: kept.map(({ epoch }) => ({ time: epoch.time, year: epoch.year, label: epoch.label, items: epoch.items })), frames: kept.map(({ rgba }) => rgba) } : null;
}

/** z an einem Ort zu jedem Zeitpunkt, in der Zellgrösse der Rechnung (nicht jener der Zeitscheiben). */
export async function seriesAt(ctx, cube, x, y, signal) {
  const { originX, originY, res, width, height, epsg } = cube.grid;
  const [col, row] = [Math.floor((x - originX) / res), Math.floor((originY - y) / res)];
  if (col < 0 || row < 0 || col >= width || row >= height) return null;
  const cell = { originX: originX + col * res, originY: originY - row * res, width: 1, height: 1, res, epsg };
  const values = await pooled(cube.epochs.length, 6, async (e) => (await readZ(ctx, cube.source, e, cell, signal))[0]);
  const { valid } = cube.area;
  return { x: cell.originX + res / 2, y: cell.originY - res / 2, values: values.map((value) => (valid && (value < valid[0] || value > valid[1]) ? Number.NaN : value)) };
}

/** Ausdehnung des Würfels in Grad [W, S, O, N]. */
export const cubeBbox = ({ grid }) => transformBox([grid.originX, grid.originY - grid.height * grid.res, grid.originX + grid.width * grid.res, grid.originY], crsSync(grid.epsg), crsSync(4326));

/** z-Werte eines Blocks zu einem Zeitpunkt, korrigiert und zugeschnitten (Export). */
export async function epochBlock(ctx, cube, k, block, signal) {
  const { grid, frame, frames } = cube;
  if (frame.k === 1 && block.width === grid.width) {
    const row = Math.round((grid.originY - block.originY) / grid.res);
    return frames[k].subarray(row * grid.width, (row + block.height) * grid.width);
  }
  return maskGrid({ ...block, values: await readZ(ctx, cube.source, k, block, signal) }, cube.area).values;
}
