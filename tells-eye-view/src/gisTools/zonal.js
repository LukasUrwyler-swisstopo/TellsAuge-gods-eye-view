/**
 * @file Zonenstatistik und Trend, wie "Zonal Statistics" und "Temporal
 * trends" in RustGIS (crates/analysis/src/rasterops.rs, trend.rs; Apache-2.0,
 * hier neu geschrieben).
 *
 * - `zonalStatistics`: Kennzahlen der Rasterzellen, deren Mitte in einem
 *   Polygon (LV95) liegt; Fläche aus der Zellgrösse, Volumen über einer
 *   Bezugshöhe; für ein Differenzraster Auftrag, Abtrag und Bilanz.
 * - `senSlope` / `mannKendall`: robuste Steigung (Median aller paarweisen
 *   Steigungen) und ihr Signifikanztest.
 *   Quellen: Sen (1968), JASA 63(324); Mann (1945), Econometrica 13;
 *   Kendall (1975): Rank Correlation Methods.
 * @module gisTools/zonal
 */

/** Ob ein Punkt in einem Ring liegt (Strahlverfahren, Rand zählt halb). */
export function pointInRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Umschliessendes Rechteck [Emin, Nmin, Emax, Nmax] eines Rings. */
export function ringBbox(ring) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of ring) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return [minX, minY, maxX, maxY];
}

/** Fläche eines Rings (Gauss'sche Trapezformel, m²). */
export function ringArea(ring) {
  let sum = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) sum += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  return Math.abs(sum) / 2;
}

/**
 * Kennzahlen eines Rasters in einem Polygon.
 * @param {{originX: number, originY: number, width: number, height: number, res: number, values: ArrayLike<number>}} grid
 * @param {number[][]} ring Polygon in LV95 (geschlossen oder offen).
 * @param {{reference?: number|null, difference?: boolean}} [options]
 *   `reference`: Bezugshöhe für das Volumen (Vorgabe: tiefster Wert);
 *   `difference`: Werte sind Höhenänderungen (Auftrag/Abtrag statt Volumen über Bezug).
 */
export function zonalStatistics(grid, ring, { reference = null, difference = false } = {}) {
  const { originX, originY, width, height, res, values } = grid;
  const [minX, minY, maxX, maxY] = ringBbox(ring);
  const col0 = Math.max(0, Math.floor((minX - originX) / res));
  const col1 = Math.min(width - 1, Math.ceil((maxX - originX) / res));
  const row0 = Math.max(0, Math.floor((originY - maxY) / res));
  const row1 = Math.min(height - 1, Math.ceil((originY - minY) / res));
  const cellArea = res * res;
  let count = 0;
  let empty = 0;
  let sum = 0;
  let sumSq = 0;
  let min = Infinity;
  let max = -Infinity;
  let gain = 0;
  let loss = 0;
  const inside = [];
  for (let row = row0; row <= row1; row += 1) {
    const y = originY - (row + 0.5) * res;
    for (let col = col0; col <= col1; col += 1) {
      const x = originX + (col + 0.5) * res;
      if (!pointInRing(x, y, ring)) continue;
      const v = values[row * width + col];
      if (v !== v) {
        empty += 1;
        continue;
      }
      count += 1;
      sum += v;
      sumSq += v * v;
      if (v < min) min = v;
      if (v > max) max = v;
      if (v > 0) gain += v * cellArea;
      else loss += v * cellArea;
      inside.push(v);
    }
  }
  if (!count) return { count: 0, empty, area: 0, polygonArea: ringArea(ring) };
  const mean = sum / count;
  const std = Math.sqrt(Math.max(0, sumSq / count - mean * mean));
  inside.sort((a, b) => a - b);
  const median = inside.length % 2 ? inside[(inside.length - 1) / 2] : (inside[inside.length / 2 - 1] + inside[inside.length / 2]) / 2;
  const result = {
    count,
    empty,
    area: count * cellArea,
    polygonArea: ringArea(ring),
    cell: res,
    min,
    max,
    mean,
    median,
    std,
  };
  if (difference) Object.assign(result, { gain, loss, net: gain + loss });
  else {
    const base = Number.isFinite(reference) ? reference : min;
    result.reference = base;
    // Volumen über der Bezugshöhe (nur Zellen darüber zählen).
    let above = 0;
    for (const v of inside) if (v > base) above += (v - base) * cellArea;
    result.volume = above;
  }
  return result;
}

/**
 * Zonenstatistik blockweise (beliebig grosse Gebiete in voller Auflösung):
 * Summen, Min/Max und ein Histogramm in 1-cm-Klassen (−1000 … 10000 m) für
 * den Median, ohne alle Werte zu behalten. Volumen über der Bezugshöhe: mit
 * fester Bezugshöhe direkt, ohne (tiefster Wert) aus Σz − min · n.
 */
export function createZonalAccumulator({ reference = null, difference = false } = {}) {
  const LOW = -1000;
  const STEP = 0.01;
  const bins = new Uint32Array(Math.round((10000 - LOW) / STEP) + 1);
  const state = { count: 0, empty: 0, sum: 0, sumSq: 0, min: Infinity, max: -Infinity, gain: 0, loss: 0, above: 0, area: 0, cell: 0 };
  return {
    /** Ein Raster (Block) in der Fläche `ring` (gleiches System) hinzunehmen. */
    add(grid, ring) {
      const { originX, originY, width, height, res, values } = grid;
      const cellArea = res * res;
      state.cell = res;
      const [minX, minY, maxX, maxY] = ringBbox(ring);
      const col0 = Math.max(0, Math.floor((minX - originX) / res));
      const col1 = Math.min(width - 1, Math.ceil((maxX - originX) / res));
      const row0 = Math.max(0, Math.floor((originY - maxY) / res));
      const row1 = Math.min(height - 1, Math.ceil((originY - minY) / res));
      for (let row = row0; row <= row1; row += 1) {
        const y = originY - (row + 0.5) * res;
        for (let col = col0; col <= col1; col += 1) {
          if (!pointInRing(originX + (col + 0.5) * res, y, ring)) continue;
          const v = values[row * width + col];
          if (v !== v) {
            state.empty += 1;
            continue;
          }
          state.count += 1;
          state.area += cellArea;
          state.sum += v;
          state.sumSq += v * v;
          if (v < state.min) state.min = v;
          if (v > state.max) state.max = v;
          if (v > 0) state.gain += v * cellArea;
          else state.loss += v * cellArea;
          if (Number.isFinite(reference) && v > reference) state.above += (v - reference) * cellArea;
          bins[Math.max(0, Math.min(bins.length - 1, Math.round((v - LOW) / STEP)))] += 1;
        }
      }
    },
    /** Die Kennzahlen wie `zonalStatistics`. */
    result(ring) {
      const { count, empty, sum, sumSq, min, max, gain, loss, area, cell } = state;
      if (!count) return { count: 0, empty, area: 0, polygonArea: ringArea(ring) };
      const mean = sum / count;
      const at = (rank) => {
        let seen = 0;
        for (let i = 0; i < bins.length; i += 1) {
          seen += bins[i];
          if (seen > rank) return LOW + i * STEP;
        }
        return max;
      };
      const median = count % 2 ? at((count - 1) / 2) : (at(count / 2 - 1) + at(count / 2)) / 2;
      const within = (value) => Math.min(max, Math.max(min, value));
      const share = (p) => within(at(Math.round(p * (count - 1))));
      // NMAD (Höhle & Höhle 2009): vom Median aus nach beiden Seiten zählen, bis die Hälfte der Zellen erreicht ist.
      const middle = Math.round((median - LOW) / STEP);
      let away = 0;
      for (let seen = bins[middle] ?? 0; seen < count / 2 && away < bins.length; ) {
        away += 1;
        seen += (bins[middle - away] ?? 0) + (bins[middle + away] ?? 0);
      }
      // Die Verteilung in 1-cm-Klassen zwischen Min und Max (für Histogramm und Höhenklassen im Bericht).
      const lowBin = Math.max(0, Math.round((min - LOW) / STEP));
      const highBin = Math.min(bins.length - 1, Math.round((max - LOW) / STEP));
      const result = {
        count,
        empty,
        area,
        polygonArea: ringArea(ring),
        cell,
        min,
        max,
        mean,
        median: within(median),
        std: Math.sqrt(Math.max(0, sumSq / count - mean * mean)),
        nmad: 1.4826 * away * STEP,
        percentiles: { p5: share(0.05), p25: share(0.25), p75: share(0.75), p95: share(0.95) },
        distribution: { first: LOW + lowBin * STEP, step: STEP, counts: bins.slice(lowBin, highBin + 1) },
      };
      if (difference) Object.assign(result, { gain, loss, net: gain + loss });
      else {
        const base = Number.isFinite(reference) ? reference : min;
        result.reference = base;
        result.volume = Number.isFinite(reference) ? state.above : (sum - min * count) * cell * cell;
      }
      return result;
    },
  };
}

/**
 * Sen-Steigung: Median aller paarweisen Steigungen (Einheit von y je Einheit von x).
 * @param {Array<[number, number]>} points [x, y]
 */
export function senSlope(points) {
  const slopes = [];
  for (let i = 0; i < points.length; i += 1)
    for (let j = i + 1; j < points.length; j += 1) {
      const dx = points[j][0] - points[i][0];
      if (dx !== 0) slopes.push((points[j][1] - points[i][1]) / dx);
    }
  if (!slopes.length) return null;
  slopes.sort((a, b) => a - b);
  const m = slopes.length;
  return m % 2 ? slopes[(m - 1) / 2] : (slopes[m / 2 - 1] + slopes[m / 2]) / 2;
}

/**
 * Mann-Kendall-Test auf einen monotonen Trend (ohne Bindungskorrektur ausser
 * gleicher Werte). `p`: zweiseitig, Normalnäherung; ab n ≥ 3 sinnvoll.
 * @param {number[]} values in zeitlicher Reihenfolge
 */
export function mannKendall(values) {
  const n = values.length;
  if (n < 3) return null;
  let s = 0;
  for (let i = 0; i < n - 1; i += 1)
    for (let j = i + 1; j < n; j += 1) s += Math.sign(values[j] - values[i]);
  // Varianz mit Korrektur für gleiche Werte.
  const ties = new Map();
  for (const v of values) ties.set(v, (ties.get(v) || 0) + 1);
  let tieTerm = 0;
  for (const t of ties.values()) if (t > 1) tieTerm += t * (t - 1) * (2 * t + 5);
  const variance = (n * (n - 1) * (2 * n + 5) - tieTerm) / 18;
  const z = s > 0 ? (s - 1) / Math.sqrt(variance) : s < 0 ? (s + 1) / Math.sqrt(variance) : 0;
  const p = 2 * (1 - normalCdf(Math.abs(z)));
  return { s, z, p };
}

/** Verteilungsfunktion der Standardnormalverteilung (Abramowitz & Stegun 7.1.26). */
export function normalCdf(z) {
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const poly = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  const erf = 1 - poly * Math.exp(-(z * z) / 2);
  return z >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}
