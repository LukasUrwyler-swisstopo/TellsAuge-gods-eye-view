import { coregister, shiftGrid } from '../change/coregister.js';
import { changeAreas } from '../change/changeAreas.js';
import { fillSmooth } from '../change/gridMath.js';
import { m3c2 } from '../change/m3c2.js';
import { surfaceQuality } from '../change/quality.js';
import { elevationBands } from '../change/massBalance.js';
import { Z95, errorOfDisc, errorOfMean, stableCells, stableError } from '../change/uncertainty.js';
import { VECTOR_TASKS } from '../features/vectorTasks.js';
import { classifyGround } from './groundFilter.js';
import { catchment, flow, snapOutlet, streams } from './hydrology.js';
import { calcGrid, compileCalc } from './rasterCalc.js';
import { maskGrid, rowMask } from './ringMask.js';
import { buildSplats } from './splatModel.js';
import { viewshed } from './viewshed.js';

/**
 * @file Die Rechnungen der Werkzeuge aus formTool.js, wie sie der Worker
 * (calc.worker.js) ausführt: reine Funktionen `(payload, onProgress) → Ergebnis`.
 * Raster sind {originX, originY, width, height, res, values}, Ringe Listen
 * [x, y] im selben Bezugssystem.
 * @module gisTools/calcTasks
 */

const frameOf = ({ originX, originY, width, height, res }) => ({ originX, originY, width, height, res });

/** Maske (1 = im Ring) eines Rasters. */
export function ringCells(grid, ring) {
  const { width, height, res, originX, originY } = grid;
  const mask = new Uint8Array(width * height);
  for (let row = 0; row < height; row += 1) {
    const inside = rowMask(ring, originY - (row + 0.5) * res);
    for (let col = 0; col < width; col += 1) if (inside(originX + (col + 0.5) * res)) mask[row * width + col] = 1;
  }
  return mask;
}

/**
 * Welche Zellen als unverändert gelten: im Ring (`inside`), ausserhalb
 * (`outside`) oder überall (`auto`; Ausreisser fallen in der Rechnung weg).
 */
function stableMask(grid, { mode = 'auto', ring = null } = {}) {
  if (mode === 'auto' || !ring) return null;
  const mask = ringCells(grid, ring);
  if (mode === 'outside') for (let i = 0; i < mask.length; i += 1) mask[i] = 1 - mask[i];
  return mask;
}
const testOf = (mask, width) => (mask ? (col, row) => mask[row * width + col] === 1 : () => true);

/** Co-Registrierung zweier Raster auf demselben Gitter; `dem` wird verschoben. */
function register({ reference, dem, stable, align }, onProgress) {
  const mask = stableMask(reference, stable);
  const { originX, originY, width, height, res } = reference;
  const test = mask
    ? (x, y) => {
        const [col, row] = [Math.floor((x - originX) / res), Math.floor((originY - y) / res)];
        return col >= 0 && row >= 0 && col < width && row < height && mask[row * width + col] === 1;
      }
    : () => true;
  return coregister(reference, dem, { stable: test, horizontal: align !== 'height', tilt: align === 'tilt', onProgress });
}

/** Differenz neuer − älter; auf Wunsch vorher das ältere Modell auf das neuere gelegt. */
function difference({ newer, older, stable, align = 'none' }, onProgress) {
  let [found, base] = [null, older];
  if (align !== 'none') {
    found = register({ reference: newer, dem: older, stable, align }, (value) => onProgress(0.9 * value));
    base = shiftGrid(older, found);
  }
  const values = new Float32Array(newer.values.length);
  for (let i = 0; i < values.length; i += 1) values[i] = newer.values[i] - base.values[i];
  if (found) delete found.samples;
  return { dh: { ...frameOf(newer), epsg: newer.epsg, values }, older: base, found };
}

/** Versatz, Streuung und Korrelation auf stabilem Gelände, ohne die Listen der Rechnung. */
const plainError = ({ bias, sigma, count, model, points }) => ({ bias, sigma, count, model, points });

/**
 * Volumen in einem Ring mit seinem Fehler. `bias`: den mittleren Versatz des stabilen Geländes abziehen.
 */
function volume({ dh, ring, stable, bias = true, lod = 'auto' }, onProgress) {
  const { width, height, res } = dh;
  const inside = ringCells(dh, ring);
  // "Ausserhalb" heisst ausserhalb der ausgewerteten Fläche.
  const mask = stable.mode === 'polygon' ? ringCells(dh, stable.ring) : inside.map((v) => 1 - v);
  if (stable.mode === 'polygon') for (let i = 0; i < mask.length; i += 1) if (inside[i]) mask[i] = 0;
  const error = stableError(dh, testOf(mask, width));
  onProgress(0.4);
  const shift = bias ? error.bias : 0;
  const cell = res * res;
  const limit = lod === 'auto' ? Z95 * error.sigma : lod;
  const part = () => ({ sum: 0, n: 0, mask: new Uint8Array(width * height) });
  const [all, gain, loss] = [part(), part(), part()];
  let cells = 0;
  let [min, max] = [Infinity, -Infinity];
  for (let i = 0; i < inside.length; i += 1) {
    if (!inside[i]) continue;
    cells += 1;
    const v = dh.values[i] - shift;
    if (v !== v) continue;
    if (v < min) min = v;
    if (v > max) max = v;
    for (const entry of [all, v > limit ? gain : v < -limit ? loss : null]) {
      if (!entry) continue;
      entry.sum += v;
      entry.n += 1;
      entry.mask[i] = 1;
    }
  }
  if (!all.n) throw Object.assign(new Error('no data'), { code: 'no-data' });
  // Fehler des abgezogenen Versatzes: der des Mittels über das stabile Gelände.
  const stableArea = error.cells.length * cell * Math.max(1, stableStep(dh)) ** 2;
  const offset = bias ? errorOfMean(error.model, dh, error.cells, error.keep, stableArea) : Math.abs(error.bias);
  onProgress(0.6);
  const result = ({ sum, n, mask: own }, seed) => {
    const area = n * cell;
    if (!n) return { area: 0, volume: 0, mean: Number.NaN, sigma: 0 };
    const test = testOf(own, width);
    const mean = errorOfMean(error.model, dh, stableCells({ values: dh.values, width, height }, test), test, area, seed);
    return { area, volume: sum * cell, mean: sum / n, sigma: area * Math.hypot(mean, offset), meanSigma: Math.hypot(mean, offset) };
  };
  const out = { total: result(all, 11), gain: result(gain, 12), loss: result(loss, 13), min, max, lod: limit, offset, error: plainError(error), cells, empty: cells - all.n, polygonArea: cells * cell, stableArea };
  onProgress(1);
  if (shift) for (let i = 0; i < dh.values.length; i += 1) dh.values[i] -= shift;
  return { ...out, dh: maskGrid(dh, { maskRing: ring }) };
}
/** Schrittweite, mit der `stableCells` das Raster abtastet. */
const stableStep = ({ width, height }) => Math.floor(Math.sqrt((width * height) / 800_000));

/** Änderungsflächen mit Fehlern je Fläche. `threshold` null: 1.96 × Streuung auf stabilem Gelände. */
function areas({ dh, ring = null, stable, threshold = null, bias = false, ...options }, onProgress) {
  let error = null;
  if (threshold === null) {
    const { bias: shift, sigma, count, model, points } = stableError(dh, testOf(stableMask(dh, stable), dh.width));
    error = { bias: shift, sigma, count, model, points };
    if (bias) for (let i = 0; i < dh.values.length; i += 1) dh.values[i] -= shift;
  }
  onProgress(0.4);
  if (ring) maskGrid(dh, { maskRing: ring });
  const limit = threshold ?? Z95 * error.sigma;
  const found = changeAreas(dh, { threshold: limit, ...options });
  onProgress(0.95);
  const list = found.areas.map((area) => ({ ...area, sigma: error ? area.area * errorOfDisc(error.model, area.area) : null }));
  return { areas: list, dropped: found.dropped, cut: found.cut, threshold: limit, error, dh };
}

/** Massenbilanz: Höhenstufen im Umriss, Fehler vom stabilen Gelände ausserhalb. */
function bands({ dh, heights, ring, stable, bias = true, step, outliers }, onProgress) {
  const { width, res } = dh;
  const inside = ringCells(dh, ring);
  // Lücken im älteren Modell: für die Zuteilung zur Stufe genügt eine geschätzte Höhe.
  fillSmooth(heights);
  const mask = stable.mode === 'polygon' ? ringCells(dh, stable.ring) : inside.map((v) => 1 - v);
  for (let i = 0; i < mask.length; i += 1) if (inside[i]) mask[i] = 0;
  const error = stableError(dh, testOf(mask, width));
  onProgress(0.4);
  const cell = res * res;
  if (bias) for (let i = 0; i < dh.values.length; i += 1) dh.values[i] -= error.bias;
  const [change, base] = [dh.values.slice(), heights.values];
  for (let i = 0; i < inside.length; i += 1) if (!inside[i]) [change[i], base[i]] = [Number.NaN, Number.NaN];
  const result = elevationBands(change, base, cell, { step, outliers });
  if (!result.measured) throw Object.assign(new Error('no data'), { code: 'no-data' });
  onProgress(0.7);
  const stableArea = error.cells.length * cell * Math.max(1, stableStep(dh)) ** 2;
  const offset = bias ? errorOfMean(error.model, dh, error.cells, error.keep, stableArea) : Math.abs(error.bias);
  const test = testOf(inside, width);
  const spread = errorOfMean(error.model, dh, stableCells({ values: base, width, height: dh.height }, test), test, result.area);
  // Nicht gemessene Teile: fünffacher Fehler (Berthier et al. 2014, The Cryosphere 8, 2275).
  const share = result.measured / result.area;
  const meanError = Math.hypot(spread, offset) * (share + 5 * (1 - share));
  onProgress(1);
  const bandErrors = result.bands.map((band) => Math.hypot(errorOfDisc(error.model, band.area), offset));
  return { ...result, bandErrors, meanError, offset, error: plainError(error), stableArea, dh: maskGrid(dh, { maskRing: ring }) };
}

/** Boden-Raster (und auf Wunsch Objekthöhen) aus einer Punktwolke. */
function ground({ points, frame, out, options, objects = false, reach = 3 }, onProgress) {
  const { ground: isGround, count, terrain } = classifyGround(points, frame, { ...options, onProgress: (value) => onProgress(0.8 * value) });
  const cells = out.width * out.height;
  const [sum, n] = [new Float64Array(cells), new Uint32Array(cells)];
  const top = objects ? new Float32Array(cells).fill(Number.NaN) : null;
  let near = new Uint8Array(cells);
  for (let i = 0; i < points.x.length; i += 1) {
    const col = Math.floor((points.x[i] - out.originX) / out.res);
    const row = Math.floor((out.originY - points.y[i]) / out.res);
    if (col < 0 || row < 0 || col >= out.width || row >= out.height) continue;
    const k = row * out.width + col;
    near[k] = 1;
    if (top && !(top[k] >= points.z[i])) top[k] = points.z[i];
    if (!isGround[i]) continue;
    sum[k] += points.z[i];
    n[k] += 1;
  }
  onProgress(0.86);
  const values = Float32Array.from(sum, (v, k) => (n[k] ? v / n[k] : Number.NaN));
  const measured = n.reduce((total, v) => total + (v ? 1 : 0), 0);
  // Lücken unter Bäumen und Gebäuden glatt schliessen; ausserhalb der Daten bleibt es leer.
  fillSmooth({ values, width: out.width, height: out.height });
  near = grow(near, out.width, out.height, Math.max(1, Math.round(reach / out.res)));
  for (let k = 0; k < cells; k += 1) if (!near[k]) values[k] = Number.NaN;
  onProgress(0.95);
  const heights = top?.map((v, k) => Math.max(0, v - values[k])) ?? null;
  return { count, measured, dtm: { ...out, values }, objects: heights && { ...out, values: heights }, terrain: terrain.width };
}

/**
 * M3C2 mit Farben (rot tiefer, blau höher, grau unter der Nachweisgrenze), als
 * Scheiben für die Karte und als Raster für den Bericht. Kernpunkte nur im `ring`.
 */
function cloudDistance({ first, second, ring = null, options, colors }, onProgress) {
  let y0 = Number.NaN;
  let row = null;
  const inside = ring
    ? (x, y) => {
        if (y !== y0) [y0, row] = [y, rowMask(ring, y)];
        return row(x);
      }
    : null;
  const all = m3c2(first, second, { ...options, inside, onProgress: (value) => onProgress(0.8 * value) });
  const keep = [];
  for (let i = 0; i < all.count; i += 1) if (all.distance[i] === all.distance[i]) keep.push(i);
  if (keep.length < 4) throw Object.assign(new Error('no pairs'), { code: 'no-points' });
  const sorted = Float32Array.from(keep, (i) => Math.abs(all.distance[i])).sort();
  const span = Math.max(0.1, sorted[Math.floor(0.98 * (sorted.length - 1))]);
  const pick = (list) => list.constructor.from(keep, (i) => list[i]);
  const out = { count: keep.length, lonely: all.count - keep.length };
  for (const key of ['x', 'y', 'z', 'nx', 'ny', 'nz', 'distance', 'lod', 'n1', 'n2']) out[key] = pick(all[key]);
  const rgb = new Uint8Array(out.count * 3);
  let [west, south, east, north] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < out.count; i += 1) {
    const clear = Math.abs(out.distance[i]) > out.lod[i];
    const share = Math.min(1, Math.max(-1, out.distance[i] / span));
    // `colors`: 101 Stufen von −span bis +span; Grau: nicht gesichert.
    rgb.set(clear ? colors.subarray(Math.round((share + 1) * 50) * 3, Math.round((share + 1) * 50) * 3 + 3) : [150, 150, 150], i * 3);
    [west, east] = [Math.min(west, out.x[i]), Math.max(east, out.x[i])];
    [south, north] = [Math.min(south, out.y[i]), Math.max(north, out.y[i])];
  }
  const res = Math.max(options.spacing, Math.max(east - west, north - south) / 1500);
  const [width, height] = [Math.floor((east - west) / res) + 1, Math.floor((north - south) / res) + 1];
  const [sum, n] = [new Float64Array(width * height), new Uint32Array(width * height)];
  for (let i = 0; i < out.count; i += 1) {
    const k = Math.min(height - 1, Math.floor((north - out.y[i]) / res)) * width + Math.floor((out.x[i] - west) / res);
    sum[k] += out.distance[i];
    n[k] += 1;
  }
  const map = { originX: west, originY: north, width, height, res, values: Float32Array.from(sum, (v, k) => (n[k] ? v / n[k] : Number.NaN)) };
  const model = buildSplats({ x: out.x, y: out.y, z: out.z, rgb }, { neighbours: 8, onProgress: (value) => onProgress(0.8 + 0.2 * value) });
  return { ...out, span, map, model };
}

/** Zellen, die höchstens `rounds` Zellen (Quadrat) neben einer belegten liegen. */
function grow(mask, width, height, rounds) {
  const pass = (from, stride, length, lines, jump) => {
    const to = new Uint8Array(from.length);
    for (let line = 0; line < lines; line += 1) {
      let last = -Infinity;
      for (let i = 0; i < length; i += 1) {
        if (from[line * jump + i * stride]) last = i;
        if (i - last <= rounds) to[line * jump + i * stride] = 1;
      }
      last = Infinity;
      for (let i = length - 1; i >= 0; i -= 1) {
        if (from[line * jump + i * stride]) last = i;
        if (last - i <= rounds) to[line * jump + i * stride] = 1;
      }
    }
    return to;
  };
  return pass(pass(mask, 1, width, height, width), width, height, width, 1);
}

/** Sichtbarkeit von einem oder mehreren Standorten: Zahl der Standorte, die eine Zelle sehen. */
function visible({ grid, observers, options }, onProgress) {
  const values = new Float32Array(grid.values.length).fill(Number.NaN);
  const results = observers.map((point, i) => {
    const result = viewshed(grid, point, options);
    if (result)
      for (let k = 0; k < values.length; k += 1)
        if (result.state[k] && grid.values[k] === grid.values[k]) values[k] = (values[k] === values[k] ? values[k] : 0) + result.seen[k];
    onProgress((i + 1) / observers.length);
    return result && { seen: result.count, tested: result.tested, eye: result.eye };
  });
  let [any, tested] = [0, 0];
  for (const v of values) if (v === v) [tested, any] = [tested + 1, any + (v ? 1 : 0)];
  return { grid: { ...frameOf(grid), epsg: grid.epsg, values }, results, any, tested };
}

/** Fliesswege: Bäche ab `least` m², Einzugsgebiet des Auslasses, Abfluss-Raster. */
function water({ grid, least, outlets = [], snap = 0, accumulation = false }, onProgress) {
  const { width, height, res, originX, originY } = grid;
  const cell = res * res;
  const result = flow(grid, { onProgress: (value) => onProgress(0.8 * value) });
  const at = (i) => [originX + ((i % width) + 0.5) * res, originY - (Math.floor(i / width) + 0.5) * res];
  const basins = outlets.map(([x, y]) => {
    const [col, row] = [Math.floor((x - originX) / res), Math.floor((originY - y) / res)];
    const i = snapOutlet(result, width, height, col, row, Math.max(0, snap / res));
    if (i < 0) return null;
    const { inside, count, atEdge } = catchment(result, width, i);
    let [low, high, total] = [Infinity, -Infinity, 0];
    for (let k = 0; k < inside.length; k += 1) {
      if (!inside[k]) continue;
      const z = grid.values[k];
      if (z < low) low = z;
      if (z > high) high = z;
      total += z;
    }
    const outline = changeAreas({ ...frameOf(grid), values: Float32Array.from(inside, (v) => (v ? 1 : Number.NaN)) }, { threshold: 0.5, smooth: false, tolerance: 0.75, most: 1 }).areas[0];
    return { outlet: at(i), area: count * cell, atEdge, low, high, mean: total / count, inside, rings: outline?.rings ?? [] };
  });
  onProgress(0.9);
  // Mit Auslass nur die Bäche im Einzugsgebiet.
  const known = basins.filter(Boolean);
  const lines = streams(result, width, Math.max(1, least / cell))
    .filter(({ path }) => !outlets.length || known.some(({ inside }) => inside[path[0]]))
    .map(({ path, order, cells }) => ({ order, area: cells * cell, points: smoothPath(Array.from(path, at)), length: path.reduce((sum, i, k) => (k ? sum + Math.hypot(...at(i).map((v, axis) => v - at(path[k - 1])[axis])) : 0), 0) }));
  const values = accumulation ? Float32Array.from(result.cells, (v, i) => (grid.values[i] === grid.values[i] ? Math.log10(v * cell) : Number.NaN)) : null;
  return { lines, basins: basins.map((basin) => basin && (({ inside: _inside, ...rest }) => rest)(basin)), sinks: result.sinks, deepest: result.deepest, accumulation: values && { ...frameOf(grid), epsg: grid.epsg, values } };
}
/** Treppen der D8-Richtungen mildern: gleitendes Mittel, Anfang und Ende bleiben. */
const smoothPath = (points) => points.map((p, i) => (i && i < points.length - 1 ? [0, 1].map((axis) => (points[i - 1][axis] + 2 * p[axis] + points[i + 1][axis]) / 4) : p));

export const CALC_TASKS = Object.freeze({
  ...VECTOR_TASKS,
  coregister({ reference, dem, stable, align }, onProgress) {
    const found = register({ reference, dem, stable, align }, (value) => onProgress(0.9 * value));
    const aligned = shiftGrid(dem, found);
    const dh = { ...frameOf(reference), epsg: reference.epsg, values: aligned.values.map((v, i) => v - reference.values[i]) };
    return { found, aligned: { ...aligned, epsg: reference.epsg }, dh };
  },
  difference,
  quality: surfaceQuality,
  volume,
  areas,
  bands,
  m3c2: cloudDistance,
  ground,
  visible,
  water,
  calc({ expression, rasters, frame, epsg }) {
    const values = calcGrid(compileCalc(expression), rasters, frame.width * frame.height);
    return { ...frame, epsg, values };
  },
});
