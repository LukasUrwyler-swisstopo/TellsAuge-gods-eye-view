import { fillSmooth } from '../change/gridMath.js';

/**
 * @file Bodenfilter für Punktwolken (SMRF): Ein Raster der tiefsten Punkte wird
 * mit wachsendem Fenster morphologisch geöffnet. Was dabei stärker absinkt, als
 * die Geländeneigung erlaubt, ist Baum oder Gebäude. Boden sind danach die
 * Punkte nahe am verbleibenden Gelände.
 *
 * Pingel, T. J., Clarke, K. C. & McBride, W. A. (2013): An improved simple
 * morphological filter for the terrain classification of airborne LIDAR data.
 * ISPRS J. Photogramm. Remote Sens. 77, 21–30.
 * https://doi.org/10.1016/j.isprsjprs.2012.12.002
 * Ablauf und Vorgaben wie `filters.smrf` in PDAL. Rein, läuft im Worker.
 * @module gisTools/groundFilter
 */

/** Vorgaben wie PDAL: Neigung 0.15, Fenster 18 m, Schwelle 0.5 m, Zuschlag 1.25 × Neigung. */
export const GROUND_DEFAULTS = Object.freeze({ slope: 0.15, window: 18, threshold: 0.5, scalar: 1.25 });

/** Tiefster bzw. höchster Wert der Raute mit `rounds` Zellen Radius (NaN zählt nicht). */
function diamond(values, width, height, rounds, lowest) {
  let from = values;
  for (let k = 0; k < rounds; k += 1) {
    const to = new Float32Array(from.length);
    for (let r = 0; r < height; r += 1)
      for (let c = 0; c < width; c += 1) {
        const i = r * width + c;
        let v = from[i];
        const see = (w) => {
          if (w === w && (v !== v || (lowest ? w < v : w > v))) v = w;
        };
        if (c) see(from[i - 1]);
        if (c < width - 1) see(from[i + 1]);
        if (r) see(from[i - width]);
        if (r < height - 1) see(from[i + width]);
        to[i] = v;
      }
    from = to;
  }
  return from;
}

/** Zellen, die über das Gelände hinausragen: 1 = Objekt. Das Fenster wächst Zelle um Zelle bis `window` m. */
export function objectMask(surface, width, height, { cell, slope, window, onProgress = () => {} }) {
  const mask = new Uint8Array(surface.length);
  const radius = Math.max(1, Math.ceil(window / cell));
  let eroded = surface;
  let before = surface;
  for (let k = 1; k <= radius; k += 1) {
    eroded = diamond(eroded, width, height, 1, true);
    const opened = diamond(eroded, width, height, k, false);
    const limit = slope * cell * k;
    for (let i = 0; i < mask.length; i += 1) if (before[i] - opened[i] > limit) mask[i] = 1;
    before = opened;
    // Der Aufwand wächst mit dem Quadrat des Fensters.
    onProgress((k * k) / (radius * radius));
  }
  return mask;
}

/** Bilinear zwischen Zellmitten, am Rand der nächste Wert. */
function heightAt({ values, width, height }, col, row) {
  const c = Math.min(width - 1, Math.max(0, col));
  const r = Math.min(height - 1, Math.max(0, row));
  const [c0, r0] = [Math.floor(c), Math.floor(r)];
  const [c1, r1] = [Math.min(width - 1, c0 + 1), Math.min(height - 1, r0 + 1)];
  const [fx, fy] = [c - c0, r - r0];
  return (values[r0 * width + c0] * (1 - fx) + values[r0 * width + c1] * fx) * (1 - fy) + (values[r1 * width + c0] * (1 - fx) + values[r1 * width + c1] * fx) * fy;
}

/**
 * @param {{x: Float64Array, y: Float64Array, z: Float64Array}} points
 * @param {{originX, originY, width, height, res}} frame Gitter der Filterung (meist 1 m)
 * @param {{slope?: number, window?: number, threshold?: number, scalar?: number, onProgress?: Function}} [options]
 * @returns {{ground: Uint8Array, count: number, terrain: object}} `ground`: 1 = Bodenpunkt; `terrain`: vorläufiges Gelände ohne Lücken
 */
export function classifyGround({ x, y, z }, frame, options = {}) {
  const { slope, window, threshold, scalar, onProgress = () => {} } = { ...GROUND_DEFAULTS, ...options };
  const { originX, originY, width, height, res } = frame;
  const lowest = new Float32Array(width * height).fill(Number.NaN);
  const cellOf = (i) => {
    const c = Math.floor((x[i] - originX) / res);
    const r = Math.floor((originY - y[i]) / res);
    return c < 0 || r < 0 || c >= width || r >= height ? -1 : r * width + c;
  };
  for (let i = 0; i < x.length; i += 1) {
    const k = cellOf(i);
    if (k >= 0 && !(lowest[k] <= z[i])) lowest[k] = z[i];
  }
  const surface = { ...frame, values: lowest.slice() };
  fillSmooth(surface);
  onProgress(0.1);
  // Einzelne viel zu tiefe Punkte (Mehrwegreflexe): dieselbe Prüfung auf dem Kopf.
  const low = objectMask(surface.values.map((v) => -v), width, height, { cell: res, slope: 5, window: res });
  const objects = objectMask(surface.values, width, height, { cell: res, slope, window, onProgress: (share) => onProgress(0.1 + 0.6 * share) });
  const terrain = { ...frame, values: lowest.slice() };
  for (let i = 0; i < low.length; i += 1) if (low[i] || objects[i]) terrain.values[i] = Number.NaN;
  fillSmooth(terrain);
  // Steile Stellen dürfen weiter vom Gelände abweichen.
  const steep = new Float32Array(width * height);
  for (let r = 0; r < height; r += 1)
    for (let c = 0; c < width; c += 1) {
      const at = (col, row) => terrain.values[Math.min(height - 1, Math.max(0, row)) * width + Math.min(width - 1, Math.max(0, col))];
      const spanX = Math.min(width - 1, c + 1) - Math.max(0, c - 1) || 1;
      const spanY = Math.min(height - 1, r + 1) - Math.max(0, r - 1) || 1;
      steep[r * width + c] = Math.hypot((at(c + 1, r) - at(c - 1, r)) / (spanX * res), (at(c, r + 1) - at(c, r - 1)) / (spanY * res));
    }
  onProgress(0.85);
  const ground = new Uint8Array(x.length);
  const inclination = { width, height, values: steep };
  let count = 0;
  for (let i = 0; i < x.length; i += 1) {
    if (cellOf(i) < 0) continue;
    const [c, r] = [(x[i] - originX) / res - 0.5, (originY - y[i]) / res - 0.5];
    if (Math.abs(z[i] - heightAt(terrain, c, r)) > threshold + scalar * heightAt(inclination, c, r)) continue;
    ground[i] = 1;
    count += 1;
  }
  onProgress(1);
  return { ground, count, terrain };
}
