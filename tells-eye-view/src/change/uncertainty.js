import { median, nmad, randomOf } from './robust.js';

/**
 * @file Unsicherheit eines Volumens aus zwei Höhenmodellen. Auf stabilem
 * Gelände müsste die Höhendifferenz null sein; was dort steht, ist Messfehler.
 * Daraus folgen Streuung (NMAD) und räumliche Korrelation (Variogramm, robust
 * nach Dowd 1984, Summe zweier sphärischer Modelle). Der Fehler des Mittels
 * einer Fläche ist grösser als bei unabhängigen Zellen, weil benachbarte
 * Fehler gleich gross sind:
 *   σ²(Mittel) = 1/A² ∬ C(|x − y|) dx dy.
 *
 * Rolstad, C., Haug, T. & Denby, B. (2009): Spatially integrated geodetic
 * glacier mass balance and its uncertainty based on geostatistical analysis.
 * J. Glaciol. 55(192), 666–680. https://doi.org/10.3189/002214309789470950
 * Hugonnet, R. et al. (2022): Uncertainty Analysis of Digital Elevation Models
 * by Spatial Inference From Stable Terrain. IEEE JSTARS 15, 6456–6472.
 * https://doi.org/10.1109/JSTARS.2022.3188922
 * @module change/uncertainty
 */

/** Mehrfaches der Standardabweichung für 95 % Vertrauen. */
export const Z95 = 1.96;
const MAX_VALUES = 200_000;
const BINS = 18;
const PAIRS_PER_BIN = 6000;

/** Zellen mit Wert, die `test(col, row)` erfüllen: Indizes, höchstens `MAX_VALUES` (gleichmässig verteilt). */
export function stableCells({ values, width, height }, test = () => true) {
  const list = [];
  const step = Math.max(1, Math.floor(Math.sqrt((width * height) / (MAX_VALUES * 4))));
  for (let row = 0; row < height; row += step) for (let col = 0; col < width; col += step) if (values[row * width + col] === values[row * width + col] && test(col, row)) list.push(row * width + col);
  return Int32Array.from(list);
}

/**
 * Empirisches Variogramm (robust): je Abstandsklasse der Median der Beträge.
 * @returns {{lag: number, gamma: number, count: number}[]}
 */
export function variogram({ values, width, height, res }, cells, { inside = null, seed = 7 } = {}) {
  const random = randomOf(seed);
  const has = inside ?? ((col, row) => values[row * width + col] === values[row * width + col]);
  const longest = 0.5 * Math.hypot(width, height) * res;
  if (!cells.length || longest <= res) return [];
  const ratio = (longest / res) ** (1 / BINS);
  const out = [];
  for (let b = 0; b < BINS; b += 1) {
    const [low, high] = [res * ratio ** b * 0.999, res * ratio ** (b + 1)];
    const away = [];
    let lags = 0;
    for (let attempt = 0; attempt < PAIRS_PER_BIN * 6 && away.length < PAIRS_PER_BIN; attempt += 1) {
      const i = cells[Math.floor(random() * cells.length)];
      const angle = random() * 2 * Math.PI;
      const d = low + random() * (high - low);
      const [col, row] = [(i % width) + Math.round((d * Math.cos(angle)) / res), Math.floor(i / width) + Math.round((d * Math.sin(angle)) / res)];
      if (col < 0 || row < 0 || col >= width || row >= height || !has(col, row)) continue;
      const v = values[row * width + col];
      const lag = Math.hypot(col - (i % width), row - Math.floor(i / width)) * res;
      if (v !== v || !lag) continue;
      away.push(Math.abs(v - values[i]));
      lags += lag;
    }
    if (away.length < 30) continue;
    // Dowd (1984): halbe quadrierte robuste Streuung der Differenzen.
    const lag = lags / away.length;
    if (out.length && lag < out.at(-1).lag * 1.02) continue;
    out.push({ lag, gamma: (1.4826 * median(away)) ** 2 / 2, count: away.length });
  }
  return out;
}

/** Sphärisches Modell, 0 … 1. */
const spherical = (d, range) => (d >= range ? 1 : 1.5 * (d / range) - 0.5 * (d / range) ** 3);

/**
 * Zwei sphärische Modelle (kurze und lange Reichweite) an das Variogramm
 * anpassen: alle Paare von Reichweiten probieren, die Anteile durch
 * Ausgleichung, nie negativ. Die Summe der Anteile ist die Varianz.
 * @returns {{variance: number, parts: {sill: number, range: number}[]}}
 */
export function fitVariogram(points, variance, res) {
  if (points.length < 3 || !(variance > 0)) return { variance, parts: [{ sill: variance, range: res }] };
  const longest = points.at(-1).lag;
  const ranges = Array.from({ length: 28 }, (_, i) => res * (longest / res) ** (i / 27));
  let best = null;
  const weights = points.map(({ lag }) => 1 / Math.sqrt(lag));
  for (let a = 0; a < ranges.length; a += 1)
    for (let b = a; b < ranges.length; b += 1) {
      // Anteil `share` der kurzen Reichweite; die Summe ist fest, also eine Unbekannte.
      let [top, bottom] = [0, 0];
      points.forEach(({ lag, gamma }, i) => {
        const far = variance * spherical(lag, ranges[b]);
        const step = variance * spherical(lag, ranges[a]) - far;
        top += weights[i] * step * (gamma - far);
        bottom += weights[i] * step * step;
      });
      const share = bottom > 0 ? Math.min(1, Math.max(0, top / bottom)) : 1;
      let miss = 0;
      points.forEach(({ lag, gamma }, i) => {
        miss += weights[i] * (gamma - variance * (share * spherical(lag, ranges[a]) + (1 - share) * spherical(lag, ranges[b]))) ** 2;
      });
      if (!best || miss < best.miss) best = { miss, share, near: ranges[a], far: ranges[b] };
    }
  const parts = [{ sill: variance * best.share, range: best.near }, { sill: variance * (1 - best.share), range: best.far }].filter(({ sill }) => sill > variance * 1e-3);
  return { variance, parts };
}

/** Kovarianz C(d) des Modells. */
export const covariance = ({ parts }, d) => parts.reduce((sum, { sill, range }) => sum + sill * (1 - spherical(d, range)), 0);

/**
 * Standardabweichung des Mittels über die Zellen, die `inside(col, row)` erfüllen:
 * das Doppelintegral, von zufälligen Mittelpunkten aus ringweise gerechnet. So gilt es für jede Form.
 * @param {Int32Array} cells Zellen der Fläche (gleichmässige Auswahl genügt)
 * @param {number} area Fläche in m²
 */
export function errorOfMean(model, { width, height, res }, cells, inside, area, seed = 11) {
  if (!cells.length || !(area > 0)) return Number.NaN;
  const random = randomOf(seed);
  const reach = Math.max(...model.parts.map(({ range }) => range), res);
  const RINGS = 48;
  const CENTRES = 500;
  const ANGLES = 6;
  // Innerhalb der eigenen Zelle: voll korreliert.
  const own = res / Math.sqrt(Math.PI);
  const ratio = Math.max(1, reach / own) ** (1 / RINGS);
  let sum = 0;
  for (let k = 0; k < CENTRES; k += 1) {
    const i = cells[Math.floor(random() * cells.length)];
    const [x, y] = [(i % width) + random(), Math.floor(i / width) + random()];
    let own2 = Math.PI * own * own * covariance(model, 0);
    for (let r = 0; r < RINGS && ratio > 1; r += 1) {
      const [low, high] = [own * ratio ** r, own * ratio ** (r + 1)];
      const c = covariance(model, Math.sqrt((low * low + high * high) / 2));
      if (!c) continue;
      let hit = 0;
      const turn = random() * 2 * Math.PI;
      for (let a = 0; a < ANGLES; a += 1) {
        const d = Math.sqrt(low * low + random() * (high * high - low * low)) / res;
        const angle = turn + (a * 2 * Math.PI) / ANGLES;
        const [col, row] = [Math.floor(x + d * Math.cos(angle)), Math.floor(y + d * Math.sin(angle))];
        if (col >= 0 && row >= 0 && col < width && row < height && inside(col, row)) hit += 1;
      }
      own2 += (c * Math.PI * (high * high - low * low) * hit) / ANGLES;
    }
    sum += own2;
  }
  // Nie mehr als eine einzelne Zelle (Rundung bei sehr kleinen Flächen).
  return Math.sqrt(Math.min(model.variance, sum / CENTRES / area));
}

/**
 * Der Fehler auf stabilem Gelände: Versatz, Streuung und Korrelation.
 * Ausreisser über 5 × NMAD (Veränderungen, die niemand ausgeschlossen hat) fallen weg.
 * @returns {{bias: number, sigma: number, count: number, model: object, points: object[], cells: Int32Array, keep: (col: number, row: number) => boolean}}
 */
export function stableError(grid, stable) {
  const all = stableCells(grid, stable);
  const { values, width } = grid;
  const pick = (cells) => Float64Array.from(cells, (i) => values[i]);
  if (all.length < 100) throw Object.assign(new Error('too few stable cells'), { code: 'few-stable' });
  const first = pick(all);
  const middle = median(first);
  const limit = 5 * Math.max(1e-4, nmad(first, middle));
  const cells = all.filter((i) => Math.abs(values[i] - middle) <= limit);
  const kept = pick(cells);
  const bias = median(kept);
  const sigma = nmad(kept, bias);
  const keep = (col, row) => Math.abs(values[row * width + col] - middle) <= limit && stable(col, row);
  const points = variogram(grid, cells, { inside: keep });
  return { bias, sigma, count: cells.length, model: fitVariogram(points, sigma * sigma, grid.res), points, cells, keep };
}

/**
 * Standardabweichung des Mittels über eine kompakte Fläche (m²), als Kreis
 * gerechnet (Rolstad et al. 2009, Gl. 9 und 10): schnell genug für sehr viele Flächen.
 */
export function errorOfDisc({ parts }, area) {
  const length = Math.sqrt(area / Math.PI);
  return Math.sqrt(parts.reduce((sum, { sill, range }) => sum + sill * (length > range ? range ** 2 / (5 * length ** 2) : 1 - length / range + (length / range) ** 3 / 5), 0));
}
