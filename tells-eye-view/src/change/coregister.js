import { sampleGrid } from './gridMath.js';
import { median, nmad } from './robust.js';

/**
 * @file Co-Registrierung zweier Höhenmodelle auf stabilem Gelände nach Nuth &
 * Kääb (2011): Ist ein Modell um (sx, sy, sz) verschoben, so gilt für die
 * Höhendifferenz auf unverändertem Gelände
 *   dh = −sx · ∂z/∂x − sy · ∂z/∂y + sz,
 * gleichbedeutend mit dh / tan(Neigung) = a · cos(b − Exposition) + c. Die drei
 * Grössen folgen aus einer robusten Ausgleichung (Gewichte nach Tukey), das
 * Modell wird verschoben und die Rechnung wiederholt, bis sich nichts mehr
 * ändert. Verschoben wird immer das Original, nie ein schon interpoliertes Raster.
 *
 * Nuth, C. & Kääb, A. (2011): Co-registration and bias corrections of satellite
 * elevation data sets for quantifying glacier thickness change. The Cryosphere
 * 5, 271–290. https://doi.org/10.5194/tc-5-271-2011
 * @module change/coregister
 */

/** So viele Stellen genügen für die Ausgleichung (gleichmässig über das Raster). */
const MAX_SAMPLES = 400_000;
/** Flacher als das (tan) sagt eine Stelle nichts über die Lage; steiler als 60° stört. */
const MIN_TAN = Math.tan((3 * Math.PI) / 180);
const MAX_TAN = Math.tan((60 * Math.PI) / 180);
const MIN_POINTS = 100;

/** Lösung der symmetrischen Normalgleichungen (Gauss mit Pivot), oder null. */
export function solve(matrix, right) {
  const n = right.length;
  const a = matrix.map((row, i) => [...row, right[i]]);
  for (let i = 0; i < n; i += 1) {
    let pivot = i;
    for (let r = i + 1; r < n; r += 1) if (Math.abs(a[r][i]) > Math.abs(a[pivot][i])) pivot = r;
    if (Math.abs(a[pivot][i]) < 1e-12) return null;
    [a[i], a[pivot]] = [a[pivot], a[i]];
    for (let r = 0; r < n; r += 1) {
      if (r === i) continue;
      const f = a[r][i] / a[i][i];
      for (let c = i; c <= n; c += 1) a[r][c] -= f * a[i][c];
    }
  }
  return a.map((row, i) => row[n] / row[i]);
}

/** Robuste Ausgleichung dh ≈ Σ kₖ · fₖ mit Tukey-Gewichten. `rows`: Float64Array mit `width` Spalten, zuletzt dh. */
export function solveRobust(rows, count, width, start) {
  const n = width - 1;
  let k = start;
  const residuals = new Float64Array(count);
  for (let round = 0; round < 8; round += 1) {
    for (let i = 0; i < count; i += 1) {
      let v = rows[i * width + n];
      for (let c = 0; c < n; c += 1) v -= k[c] * rows[i * width + c];
      residuals[i] = v;
    }
    const middle = median(residuals);
    const limit = 4.685 * Math.max(1e-6, nmad(residuals, middle));
    const m = Array.from({ length: n }, () => new Array(n).fill(0));
    const b = new Array(n).fill(0);
    for (let i = 0; i < count; i += 1) {
      const u = (residuals[i] - (round ? 0 : middle)) / limit;
      if (Math.abs(u) >= 1) continue;
      const w = (1 - u * u) ** 2;
      const o = i * width;
      for (let r = 0; r < n; r += 1) {
        b[r] += w * rows[o + r] * rows[o + n];
        for (let c = r; c < n; c += 1) m[r][c] += w * rows[o + r] * rows[o + c];
      }
    }
    for (let r = 0; r < n; r += 1) for (let c = 0; c < r; c += 1) m[r][c] = m[c][r];
    const next = solve(m, b);
    if (!next) return null;
    const moved = Math.max(...next.map((value, c) => Math.abs(value - k[c])));
    k = next;
    if (moved < 1e-6) break;
  }
  return k;
}

/** Statistik von dh auf stabilem Gelände: {median, nmad, count}. */
const spread = (values) => {
  const middle = median(values);
  return { median: middle, nmad: nmad(values, middle), count: values.length };
};

/**
 * @param {{originX, originY, width, height, res, values}} reference bleibt, wo es ist
 * @param {object} dem wird verschoben (gleiches Bezugssystem, eigenes Gitter erlaubt)
 * @param {{stable?: (x: number, y: number) => boolean, horizontal?: boolean, tilt?: boolean, maxRounds?: number, onProgress?: Function}} [options]
 *   `stable`: zählt diese Stelle als unverändert; `horizontal: false`: nur die Höhe
 * @returns {{dx: number, dy: number, dz: number, plane: number[]|null, rounds: number, before: object, after: object, samples: {aspect: Float32Array, ratio: Float32Array}, converged: boolean}}
 *   (dx, dy, dz) und `plane` werden zum Modell addiert (`shiftGrid`), um es auf die Referenz zu bringen
 */
export function coregister(reference, dem, { stable = () => true, horizontal = true, tilt: wanted = false, maxRounds = 25, onProgress = () => {} } = {}) {
  const { width, height, res, originX, originY, values } = reference;
  const tilt = wanted && horizontal;
  // Stellen: auf stabilem Gelände mit vollständiger Nachbarschaft in der Referenz.
  const step = Math.max(1, Math.floor(Math.sqrt((width * height) / (MAX_SAMPLES * 2))));
  const [px, py, pz, gx, gy] = [[], [], [], [], []];
  for (let row = 1; row < height - 1; row += step)
    for (let col = 1; col < width - 1; col += step) {
      const i = row * width + col;
      const [a, b, c, d, f, g, h, k] = [values[i - width - 1], values[i - width], values[i - width + 1], values[i - 1], values[i + 1], values[i + width - 1], values[i + width], values[i + width + 1]];
      const sum = a + b + c + d + f + g + h + k + values[i];
      if (sum !== sum) continue;
      // Gefälle nach Horn (1981), nach Osten und Norden.
      const east = (c + 2 * f + k - (a + 2 * d + g)) / (8 * res);
      const north = (a + 2 * b + c - (g + 2 * h + k)) / (8 * res);
      if (Math.hypot(east, north) > MAX_TAN) continue;
      const x = originX + (col + 0.5) * res;
      const y = originY - (row + 0.5) * res;
      if (!stable(x, y)) continue;
      px.push(x);
      py.push(y);
      pz.push(values[i]);
      gx.push(east);
      gy.push(north);
    }
  const total = px.length;
  if (total < MIN_POINTS) throw Object.assign(new Error('too few stable cells'), { code: 'few-stable' });

  let shift = [0, 0, 0];
  /** Kippung über die Ausdehnung `span` (m), mit `tilt`; zusammen mit der Verschiebung ausgeglichen. */
  let plane = tilt ? [0, 0, 0] : null;
  const width6 = tilt ? 6 : 4;
  let before = null;
  let converged = false;
  let round = 0;
  const [cx, cy] = [originX + (width * res) / 2, originY - (height * res) / 2];
  const span = Math.max(width, height) * res;
  const differences = ([sx, sy, sz], tilted = null) => {
    const dh = new Float64Array(total);
    let count = 0;
    const from = new Int32Array(total);
    for (let i = 0; i < total; i += 1) {
      const z = sampleGrid(dem, px[i] - sx, py[i] - sy);
      if (z !== z) continue;
      from[count] = i;
      dh[count] = z + sz + (tilted ? tilted[0] + (tilted[1] * (px[i] - cx)) / span + (tilted[2] * (py[i] - cy)) / span : 0) - pz[i];
      count += 1;
    }
    return { dh: dh.subarray(0, count), from: from.subarray(0, count) };
  };
  for (; round < maxRounds; round += 1) {
    const { dh, from } = differences(shift, plane);
    if (dh.length < MIN_POINTS) throw Object.assign(new Error('too few common cells'), { code: 'few-stable' });
    before ??= spread(dh);
    if (!horizontal) {
      shift = [0, 0, -before.median];
      converged = true;
      round = 1;
      break;
    }
    const middle = median(dh);
    const limit = 5 * Math.max(1e-6, nmad(dh, middle));
    const rows = new Float64Array(dh.length * width6);
    let used = 0;
    let steep = 0;
    for (let k = 0; k < dh.length; k += 1) {
      if (Math.abs(dh[k] - middle) > limit) continue;
      const i = from[k];
      rows.set(tilt ? [-gx[i], -gy[i], 1, (px[i] - cx) / span, (py[i] - cy) / span, dh[k]] : [-gx[i], -gy[i], 1, dh[k]], used * width6);
      used += 1;
      if (Math.hypot(gx[i], gy[i]) > MIN_TAN) steep += 1;
    }
    if (steep < MIN_POINTS) throw Object.assign(new Error('terrain too flat'), { code: 'flat' });
    const found = solveRobust(rows, used, width6, tilt ? [0, 0, middle, 0, 0] : [0, 0, middle]);
    if (!found) throw Object.assign(new Error('terrain too flat'), { code: 'flat' });
    // Weiter als vier Zellen auf einmal gilt die lineare Näherung nicht mehr.
    const length = Math.hypot(found[0], found[1]);
    const damp = Math.min(1, (4 * res) / Math.max(1e-9, length));
    shift = [shift[0] - found[0] * damp, shift[1] - found[1] * damp, shift[2] - found[2]];
    if (plane) plane = [0, plane[1] - found[3], plane[2] - found[4]];
    onProgress((round + 1) / maxRounds);
    if (length < 0.005 * res && Math.abs(found[2]) < 0.002 && (!tilt || Math.hypot(found[3], found[4]) < 0.005)) {
      converged = true;
      round += 1;
      break;
    }
  }
  const { dh } = differences(shift, plane);
  // Für die Abbildung nach Nuth & Kääb: dh / tan(Neigung) gegen die Exposition vor der Korrektur.
  const first = differences([0, 0, 0]);
  const stride = Math.max(1, Math.floor(first.dh.length / 20_000));
  const [aspect, ratio] = [[], []];
  for (let k = 0; k < first.dh.length; k += stride) {
    const i = first.from[k];
    const slope = Math.hypot(gx[i], gy[i]);
    if (slope < 2 * MIN_TAN) continue;
    aspect.push(((Math.atan2(-gx[i], -gy[i]) * 180) / Math.PI + 360) % 360);
    ratio.push(first.dh[k] / slope);
  }
  return { dx: shift[0], dy: shift[1], dz: shift[2], plane, centre: [cx, cy], span, rounds: round, converged, before, after: spread(dh), samples: { aspect: Float32Array.from(aspect), ratio: Float32Array.from(ratio) } };
}

/** Das verschobene Modell auf dem Gitter `grid` (bilinear aus dem Original). */
export function shiftGrid(dem, { dx, dy, dz, plane = null, centre = [0, 0], span = 1 }, grid = dem) {
  const { width, height, res, originX, originY } = grid;
  const values = new Float32Array(width * height);
  for (let row = 0; row < height; row += 1) {
    const y = originY - (row + 0.5) * res;
    for (let col = 0; col < width; col += 1) {
      const x = originX + (col + 0.5) * res;
      const correction = plane ? plane[0] + (plane[1] * (x - centre[0])) / span + (plane[2] * (y - centre[1])) / span : 0;
      values[row * width + col] = sampleGrid(dem, x - dx, y - dy) + dz + correction;
    }
  }
  return { originX, originY, width, height, res, epsg: dem.epsg, values };
}
