import { solveRobust } from './coregister.js';
import { sampleGrid, slopeGrid } from './gridMath.js';
import { median, nmad, selectKth } from './robust.js';
import { rowMask } from '../gisTools/ringMask.js';

/**
 * @file Genauigkeit eines Höhenmodells gegen eine Referenz, ohne es zu
 * verändern (Werkzeug "DSM-Qualität"): Kennzahlen der Höhendifferenz auf
 * Kontrollflächen, Lageversatz und Kippung nur gemessen, Eignung und Abweichung
 * von Kontrollpunkten. Reine Rechnung ohne Karte und Netz.
 *
 * Kennzahlen nach Höhle & Höhle (2009): neben Mittel, Standardabweichung und
 * RMSE die robusten Masse Median, NMAD und die Quantile 68.3 % und 95 % von |dh|,
 * weil Höhenfehler selten normalverteilt sind.
 * @module change/quality
 */

/** Offenes Gelände: Oberflächen- und Geländemodell gleich hoch (m) … */
export const OPEN_LIMIT = 0.2;
/** … auch in den Nachbarzellen bis zu diesem Abstand (Zellen): Kanten verschmieren in der Bildkorrelation. */
const OPEN_MARGIN = 2;
/** Automatische Kontrollflächen: weiter weg vom Median gilt als verändertes Gelände oder grober Fehler (× NMAD). */
export const OUTLIER = 5;
/** Hangneigung in Klassen (Grad). */
export const SLOPE_CLASSES = Object.freeze([0, 10, 20, 30, 40, 90]);
/** Rauer als das (m, Streuung um die Ebene der Zellen darum) taugt eine Stelle nicht als Kontrollpunkt. */
export const MAX_ROUGHNESS = 0.15;
const FIT_SAMPLES = 300_000;
const MIN_FIT = 100;
/** Mindestens so viele verglichene Zellen, damit der Median eines Stichprobenfelds zählt. */
const MIN_FIELD = 2000;
const MIN_TAN = Math.tan((3 * Math.PI) / 180);

/** Kennzahlen einer Liste von Differenzen (NaN-frei). */
export function errorStatistics(values) {
  const n = values.length;
  if (!n) return { n: 0, mean: Number.NaN, median: Number.NaN, sd: Number.NaN, rmse: Number.NaN, nmad: Number.NaN, q68: Number.NaN, q95: Number.NaN, min: Number.NaN, max: Number.NaN };
  let [sum, squares, min, max] = [0, 0, Infinity, -Infinity];
  for (const v of values) {
    sum += v;
    squares += v * v;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const mean = sum / n;
  const middle = median(values);
  const size = Float64Array.from(values, Math.abs);
  const quantile = (share) => selectKth(size, Math.max(0, Math.ceil(share * n) - 1));
  return { n, mean, median: middle, sd: n > 1 ? Math.sqrt(Math.max(0, (squares - n * mean * mean) / (n - 1))) : Number.NaN, rmse: Math.sqrt(squares / n), nmad: nmad(values, middle), q68: quantile(0.683), q95: quantile(0.95), min, max };
}

/** Zellen mit offenem Gelände (1), samt Abstand zu Bäumen, Häusern und Lücken. */
function openCells(high, low, width, height) {
  const closed = new Uint8Array(width * height);
  for (let i = 0; i < closed.length; i += 1) if (!(Math.abs(high[i] - low[i]) <= OPEN_LIMIT)) closed[i] = 1;
  // Zuerst waagrecht, dann senkrecht ausdehnen.
  const spread = (from, step, count, lines, jump) => {
    const out = new Uint8Array(from.length);
    for (let line = 0; line < lines; line += 1) {
      let left = 0;
      for (let k = -OPEN_MARGIN; k < count; k += 1) {
        const ahead = k + OPEN_MARGIN;
        if (ahead < count && from[line * jump + ahead * step]) left = 2 * OPEN_MARGIN + 1;
        if (k >= 0 && left > 0) out[line * jump + k * step] = 1;
        left -= 1;
      }
    }
    return out;
  };
  const wide = spread(closed, 1, width, height, width);
  return spread(wide, width, height, width, 1).map((v) => 1 - v);
}

/** Häufigkeit in 60 Klassen um den Median mit der passenden Normalverteilung, in % je Klasse. */
function histogram(values, { median: middle, nmad: sigma }) {
  const span = Math.max(5 * sigma, 0.02);
  const step = span / 30;
  const bins = new Array(60).fill(0);
  for (const v of values) {
    const k = Math.floor((v - middle + span) / step);
    if (k >= 0 && k < 60) bins[k] += 1;
  }
  const at = (k) => middle - span + (k + 0.5) * step;
  return {
    measured: bins.map((n, k) => ({ x: at(k), y: (100 * n) / values.length })),
    normal: bins.map((_, k) => ({ x: at(k), y: sigma > 0 ? (100 * step * Math.exp(-0.5 * ((at(k) - middle) / sigma) ** 2)) / (sigma * Math.sqrt(2 * Math.PI)) : 0 })),
  };
}

/**
 * Lageversatz, Höhenversatz und Kippung des Modells gegen die Referenz in einer
 * robusten Ausgleichung (Nuth & Kääb 2011, erster Schritt): dh = −sx·∂z/∂x − sy·∂z/∂y + sz + a·x + b·y.
 * @returns {{dx, dy, dz, tilt: number[], span: number}|null} Kippung in m/km, `span` Ausdehnung (m); null: Gelände zu flach
 */
function fitOffset(samples, count) {
  let steep = 0;
  let box = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < count; i += 1) {
    const [gx, gy, x, y] = [samples[i * 5], samples[i * 5 + 1], samples[i * 5 + 2], samples[i * 5 + 3]];
    if (Math.hypot(gx, gy) > MIN_TAN) steep += 1;
    box = [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)];
  }
  if (steep < MIN_FIT) return null;
  const [cx, cy] = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
  const rows = new Float64Array(count * 6);
  for (let i = 0; i < count; i += 1) {
    const at = i * 5;
    rows.set([-samples[at], -samples[at + 1], 1, (samples[at + 2] - cx) / 1000, (samples[at + 3] - cy) / 1000, samples[at + 4]], i * 6);
  }
  const middle = median(Float64Array.from({ length: count }, (_, i) => rows[i * 6 + 5]));
  const found = solveRobust(rows, count, 6, [0, 0, middle, 0, 0]);
  return found && { dx: found[0], dy: found[1], dz: found[2], tilt: [found[3], found[4]], span: Math.max(box[2] - box[0], box[3] - box[1]) };
}

/**
 * Karte der Stichprobenfelder: je Feld ein Quadrat mit seinem Median, vergrössert
 * auf den Abstand der Felder (massstäblich wären sie im Bericht nicht zu sehen).
 */
export function fieldMap(fields) {
  let gap = Infinity;
  for (const a of fields) for (const b of fields) if (a !== b) gap = Math.min(gap, Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)));
  const half = Math.max(fields[0].side, 0.8 * gap) / 2;
  const [x0, x1] = [Math.min(...fields.map(({ x }) => x)) - half, Math.max(...fields.map(({ x }) => x)) + half];
  const [y0, y1] = [Math.min(...fields.map(({ y }) => y)) - half, Math.max(...fields.map(({ y }) => y)) + half];
  const res = Math.max(half / 8, (x1 - x0) / 1000, (y1 - y0) / 1000);
  const [width, height] = [Math.ceil((x1 - x0) / res), Math.ceil((y1 - y0) / res)];
  const values = new Float32Array(width * height).fill(Number.NaN);
  for (let row = 0; row < height; row += 1)
    for (let col = 0; col < width; col += 1) {
      const [x, y] = [x0 + (col + 0.5) * res, y1 - (row + 0.5) * res];
      const field = fields.find((entry) => Math.abs(entry.x - x) <= half && Math.abs(entry.y - y) <= half);
      if (field) values[row * width + col] = field.median;
    }
  return { originX: x0, originY: y1, width, height, res, values };
}

/** Alle Differenzen in einem Raster über `box`, höchstens `most` Zellen (Mittel je Zelle). */
function mosaicOf(blocks, most) {
  const { res } = blocks[0].dem;
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { dem } of blocks) {
    box[0] = Math.min(box[0], dem.originX);
    box[1] = Math.min(box[1], dem.originY - dem.height * res);
    box[2] = Math.max(box[2], dem.originX + dem.width * res);
    box[3] = Math.max(box[3], dem.originY);
  }
  const [cols, rows] = [Math.round((box[2] - box[0]) / res), Math.round((box[3] - box[1]) / res)];
  let k = 1;
  while (Math.ceil(cols / k) * Math.ceil(rows / k) > most) k += 1;
  const [width, height] = [Math.ceil(cols / k), Math.ceil(rows / k)];
  const sum = new Float32Array(width * height);
  const n = new Uint32Array(width * height);
  for (const { dem, dh } of blocks) {
    const [c0, r0] = [Math.round((dem.originX - box[0]) / res), Math.round((box[3] - dem.originY) / res)];
    for (let row = 0; row < dem.height; row += 1)
      for (let col = 0; col < dem.width; col += 1) {
        const v = dh[row * dem.width + col];
        if (v !== v) continue;
        const i = Math.floor((r0 + row) / k) * width + Math.floor((c0 + col) / k);
        sum[i] += v;
        n[i] += 1;
      }
  }
  for (let i = 0; i < sum.length; i += 1) sum[i] = n[i] ? sum[i] / n[i] : Number.NaN;
  return { originX: box[0], originY: box[3], width, height, res: res * k, values: sum };
}

/**
 * @param {object} job
 * @param {Array<{zone: number, dem: object, ref: Float32Array, high: Float32Array|null, low: Float32Array|null}>} job.blocks
 *   Ausschnitte auf demselben Gitter, nach `zone` geordnet; `high`/`low`: Oberflächen- und
 *   Geländemodell für offenes Gelände (null: die Referenz selbst)
 * @param {Array<Array<number[]>|null>} job.rings Ring je Kontrollfläche
 * @param {number[][]|null} job.clip Ring des ganzen Gebiets
 * @param {boolean} job.auto Kontrollflächen automatisch (offenes Gelände, ohne Ausreisser)
 * @param {boolean} job.open nur offenes Gelände (`high`/`low`), auch in eigenen Polygonen
 * @param {number} job.maxSlope Grad, nur mit `auto`
 * @param {number} job.most Zellen des Bilds der Differenz
 */
export function surfaceQuality({ blocks, rings, clip = null, auto, open, maxSlope = 40, most = 4_000_000 }, onProgress = () => {}) {
  const total = blocks.reduce((sum, { dem }) => sum + dem.values.length, 0);
  const all = new Float32Array(total);
  const slopes = new Float32Array(total);
  const zones = rings.map(() => ({ from: -1, to: -1, inside: 0, covered: 0 }));
  const fields = [];
  const stride = Math.max(1, Math.ceil(total / FIT_SAMPLES / 2));
  const samples = [];
  let [count, tick] = [0, 0];
  blocks.forEach((block, b) => {
    const { dem, ref, zone } = block;
    const { width, height, res, originX, originY } = dem;
    const slope = slopeGrid({ width, height, res, values: ref });
    const free = open ? openCells(block.high ?? ref, block.low ?? ref, width, height) : null;
    const dh = (block.dh = new Float32Array(width * height).fill(Number.NaN));
    const own = zones[zone];
    if (own.from < 0) own.from = count;
    const start = count;
    for (let row = 0; row < height; row += 1) {
      const y = originY - (row + 0.5) * res;
      const inZone = rings[zone] ? rowMask(rings[zone], y) : null;
      const inClip = clip && clip !== rings[zone] ? rowMask(clip, y) : null;
      for (let col = 0; col < width; col += 1) {
        const x = originX + (col + 0.5) * res;
        if ((inZone && !inZone(x)) || (inClip && !inClip(x))) continue;
        const i = row * width + col;
        own.inside += 1;
        const v = dem.values[i] - ref[i];
        if (v !== v) continue;
        own.covered += 1;
        if ((free && !free[i]) || (auto && slope[i] > maxSlope)) continue;
        dh[i] = v;
        slopes[count] = slope[i];
        all[count++] = v;
        tick += 1;
        if (tick % stride || !row || !col || row === height - 1 || col === width - 1) continue;
        // Gefälle nach Horn (1981), wie in coregister.js.
        const [a, c, d, f, g, k] = [ref[i - width - 1], ref[i - width + 1], ref[i - 1], ref[i + 1], ref[i + width - 1], ref[i + width + 1]];
        const east = (c + 2 * f + k - a - 2 * d - g) / (8 * res);
        const north = (a + 2 * ref[i - width] + c - g - 2 * ref[i + width] - k) / (8 * res);
        if (east === east && north === north && slope[i] < 60) samples.push(east, north, x, y, v);
      }
    }
    own.to = count;
    if (count - start >= MIN_FIELD) fields.push({ x: originX + (width * res) / 2, y: originY - (height * res) / 2, side: width * res, median: median(all.subarray(start, count)) });
    onProgress((0.6 * (b + 1)) / blocks.length);
  });
  if (count < 100) throw Object.assign(new Error('too few cells'), { code: 'few-control' });

  // Automatisch: verändertes Gelände und grobe Fehler von den Kennzahlen trennen, aber nennen.
  const raw = errorStatistics(all.subarray(0, count));
  const limit = auto ? OUTLIER * Math.max(raw.nmad, 0.01) : Infinity;
  const keeps = (v) => Math.abs(v - raw.median) <= limit;
  const kept = auto ? all.subarray(0, count).filter(keeps) : all.subarray(0, count);
  const result = auto ? errorStatistics(kept) : raw;
  onProgress(0.75);
  const classes = SLOPE_CLASSES.slice(1).map((to, k) => {
    const from = SLOPE_CLASSES[k];
    const list = [];
    for (let i = 0; i < count; i += 1) if (slopes[i] >= from && slopes[i] < to && (!auto || keeps(all[i]))) list.push(all[i]);
    return { from, to, ...errorStatistics(Float32Array.from(list)) };
  });
  onProgress(0.85);
  const used = [];
  for (let i = 0; i < samples.length; i += 5) if (Math.abs(samples[i + 4] - raw.median) <= OUTLIER * Math.max(raw.nmad, 0.01)) used.push(samples[i], samples[i + 1], samples[i + 2], samples[i + 3], samples[i + 4]);
  const offset = used.length / 5 >= MIN_FIT ? fitOffset(used, used.length / 5) : null;
  return {
    result,
    raw,
    outliers: 1 - kept.length / count,
    limit: auto ? limit : null,
    zones: zones.map(({ from, to, inside, covered }) => ({ inside, covered, ...errorStatistics(from < 0 ? [] : all.subarray(from, to)) })),
    classes: classes.filter(({ n }) => n >= 100),
    fields: fields.length > 1 ? fields : null,
    offset,
    histogram: histogram(kept, result),
    dh: mosaicOf(blocks, most),
  };
}

/** Halbe Breite des Fensters in Zellen: Bei groben Zellen zählte sonst die Geländeform als Unebenheit. */
export const windowReach = (res) => (res > 1 ? 1 : 2);

/**
 * Ein Kontrollpunkt auf dem Höhenmodell: Höhe bilinear, Eignung der Stelle aus
 * der Ebene durch die 5 × 5 Zellen darum (über 1 m Zellgrösse: 3 × 3).
 * @param {object} grid Ausschnitt in Originalauflösung
 * @returns {{dsm: number, dh: number, slope: number, rough: number, reason: string|null}}
 *   `reason`: 'no-data', 'steep', 'rough' oder null (geeignet)
 */
export function pointQuality(grid, { e, n, h }, { maxSlope = 20 } = {}) {
  const none = { dsm: Number.NaN, dh: Number.NaN, slope: Number.NaN, rough: Number.NaN, reason: 'no-data' };
  if (!grid) return none;
  const dsm = sampleGrid(grid, e, n);
  if (dsm !== dsm) return none;
  const { originX, originY, width, height, res, values } = grid;
  const [c, r] = [Math.floor((e - originX) / res), Math.floor((originY - n) / res)];
  // Ausgleichende Ebene: im symmetrischen Fenster einzeln lösbar.
  const reach = windowReach(res);
  let [sum, sx, sy] = [0, 0, 0];
  const window = [];
  for (let dr = -reach; dr <= reach; dr += 1)
    for (let dc = -reach; dc <= reach; dc += 1) {
      const z = c + dc < 0 || r + dr < 0 || c + dc >= width || r + dr >= height ? Number.NaN : values[(r + dr) * width + c + dc];
      if (z !== z) return { ...none, dsm, dh: dsm - h };
      window.push([dc, dr, z]);
      sum += z;
      sx += dc * z;
      sy += dr * z;
    }
  const cells = window.length;
  const spread = reach === 1 ? 6 : 50; // Σ dc² über das Fenster
  const [mean, gx, gy] = [sum / cells, sx / spread, sy / spread];
  const rough = Math.sqrt(window.reduce((total, [dc, dr, z]) => total + (z - mean - gx * dc - gy * dr) ** 2, 0) / (cells - 3));
  const slope = (Math.atan(Math.hypot(gx, gy) / res) * 180) / Math.PI;
  return { dsm, dh: dsm - h, slope, rough, reason: slope > maxSlope ? 'steep' : rough > MAX_ROUGHNESS ? 'rough' : null };
}

/**
 * Stichprobenfelder für grosse Gebiete: ein regelmässiges Muster von Quadraten
 * der Seite `side` (m), nur wo das grobe Raster `overview` Daten hat.
 * @returns {number[][]} höchstens `most` Rechtecke
 */
export function sampleFields([x0, y0, x1, y1], side, most, overview, ring = null) {
  const cols = Math.max(1, Math.floor((x1 - x0) / side));
  const rows = Math.max(1, Math.floor((y1 - y0) / side));
  const [left, top] = [x0 + (x1 - x0 - cols * side) / 2, y1 - (y1 - y0 - rows * side) / 2];
  const filled = (col, row) => {
    const { originX, originY, width, height, res, values } = overview;
    let [n, valid] = [0, 0];
    for (let i = 1; i < 8; i += 2)
      for (let k = 1; k < 8; k += 2) {
        const [x, y] = [left + (col + i / 8) * side, top - (row + k / 8) * side];
        const [c, r] = [Math.floor((x - originX) / res), Math.floor((originY - y) / res)];
        n += 1;
        if (c >= 0 && r >= 0 && c < width && r < height && values[r * width + c] === values[r * width + c]) valid += 1;
      }
    return valid / n >= 0.5;
  };
  const found = [];
  for (let row = 0; row < rows; row += 1) {
    const inside = ring ? rowMask(ring, top - (row + 0.5) * side) : () => true;
    for (let col = 0; col < cols; col += 1) if (inside(left + (col + 0.5) * side) && filled(col, row)) found.push([col, row]);
  }
  const box = ([col, row]) => [left + col * side, top - (row + 1) * side, left + (col + 1) * side, top - row * side];
  for (let step = 1; ; step += 1) {
    // Versetzt, damit das Muster nicht am Rand beginnt.
    const start = Math.floor((step - 1) / 2);
    const chosen = found.filter(([col, row]) => col % step === start && row % step === start);
    if (chosen.length <= most && (chosen.length || !found.length)) return chosen.map(box);
    if (step > Math.max(cols, rows)) return found.slice(0, most).map(box);
  }
}
