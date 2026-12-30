import { rowMask } from '../gisTools/rasterSources.js';
import { GRAVITY, INSIDE, OUTSIDE } from './shallowWater.js';
import { SPEED_BIN, SPEED_BINS, binShare } from './slideRun.js';

/**
 * @file Vom Geländeraster zum Rechenmodell des Bergsturzes: Abbruchmasse aus
 * dem gezeichneten Abbruchgebiet, Perimeter aus der Energielinie, Hangneigung;
 * dazu Ergebnisraster, Reichweite und Fahrböschung.
 * @module simulation/slideModel
 */

/** Über so viele Meter wird die Hangneigung bestimmt (einzelne Blöcke und Bäume zählen nicht). */
const SLOPE_SPAN = 10;

/**
 * Sturzmassen mit ihren Reibungswerten nach Voellmy (µ, ξ in m/s²).
 * - rock: 23 Bergstürze, Reichweite in 70 % der Fälle auf 10 % genau (Hungr & Evans 1996).
 * - ice: an Blatten geeicht (28.05.2025, 9.3 Mio. m³): Ablagerung aus Orthofoto und DSM von
 *   swisstopo (30.05.2025), auf swissALTI3D 2024 mit 5 und 10 m gerechnet. Überdeckung 0.70,
 *   Auslauf talabwärts auf 80–140 m genau, Gegenhang bis 1717–1740 m (beobachtet rund 1740 m),
 *   Front nach 50 s im Talboden (Seismik: rund 51 s). Bergstürze auf Gletscher sonst
 *   µ 0.03–0.10, ξ 1000–2000 (Sosio et al. 2012).
 * - dry: µ 0.35–0.45 auf Felsuntergrund (Aaron & McDougall 2019); ξ wie bei "rock" angenommen.
 * `bulking`: Auflockerung beim Zerbrechen (%), `tint`: Eisanteil der Farbe in der Animation.
 */
export const MASSES = Object.freeze({
  rock: { mu: 0.1, xi: 500, bulking: 25, density: 2000, tint: 0 },
  ice: { mu: 0.12, xi: 2000, bulking: 10, density: 1500, tint: 0.55 },
  dry: { mu: 0.4, xi: 500, bulking: 25, density: 2000, tint: 0 },
});

/** Fahrböschung H/L nach Scheidegger (1973) für ein Volumen in m³. */
export const scheidegger = (volume) => 10 ** (-0.15666 * Math.log10(volume) + 0.62419);

/** Abstand eines Punkts vom Rand eines Rings. */
function ringDistance(ring, x, y) {
  let best = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [ax, ay] = ring[j];
    const [dx, dy] = [ring[i][0] - ax, ring[i][1] - ay];
    const length = dx * dx + dy * dy;
    const f = length ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / length)) : 0;
    const d = Math.hypot(ax + f * dx - x, ay + f * dy - y);
    if (d < best) best = d;
  }
  return best;
}

/** Jede Zelle im Ring: `visit(Zelle, x, y)`. */
function eachInside({ originX, originY, width, height, res }, ring, visit) {
  for (let row = 0; row < height; row += 1) {
    const y = originY - (row + 0.5) * res;
    const inside = rowMask(ring, y);
    for (let col = 0; col < width; col += 1) {
      const x = originX + (col + 0.5) * res;
      if (inside(x)) visit(row * width + col, x, y);
    }
  }
}

/**
 * Mächtigkeit der Abbruchmasse je Zelle: am Rand 0, zur Mitte hin gewölbt,
 * im Mittel über die Fläche `mean` Meter.
 */
export function releaseThickness(grid, ring, mean) {
  const thickness = new Float32Array(grid.width * grid.height);
  const own = [];
  let most = 0;
  let top = null;
  let empty = 0;
  eachInside(grid, ring, (i, x, y) => {
    if (!Number.isFinite(grid.values[i])) {
      empty += 1;
      return;
    }
    const distance = ringDistance(ring, x, y);
    own.push([i, distance]);
    if (distance > most) most = distance;
    if (!top || grid.values[i] > top.z) top = { x, y, z: grid.values[i] };
  });
  let sum = 0;
  for (const [i, distance] of own) {
    thickness[i] = 1 - (1 - distance / most) ** 2;
    sum += thickness[i];
  }
  const factor = sum ? (mean * own.length) / sum : 0;
  let greatest = 0;
  for (const [i] of own) {
    thickness[i] *= factor;
    if (thickness[i] > greatest) greatest = thickness[i];
  }
  const cell = grid.res * grid.res;
  return { thickness, cells: own.length, area: own.length * cell, volume: sum * factor * cell, greatest, top, gap: empty / Math.max(1, empty + own.length) };
}

/** g·cos²φ je Zelle (m/s²) aus der Neigung des Geländes. */
export function slopeGravity({ width, height, res, values }) {
  const n = Math.max(1, Math.round(SLOPE_SPAN / res));
  const out = new Float32Array(width * height).fill(GRAVITY);
  /** Gefälle in einer Richtung; am Rand und neben Lücken einseitig. */
  const fall = (i, before, after, stride) => {
    const a = before >= n ? values[i - n * stride] : Number.NaN;
    const b = after >= n ? values[i + n * stride] : Number.NaN;
    if (a === a && b === b) return (b - a) / (2 * n * res);
    if (a === a) return (values[i] - a) / (n * res);
    return b === b ? (b - values[i]) / (n * res) : 0;
  };
  for (let row = 0; row < height; row += 1)
    for (let col = 0; col < width; col += 1) {
      const i = row * width + col;
      if (values[i] !== values[i]) continue;
      const x = fall(i, col, width - 1 - col, 1);
      const y = fall(i, row, height - 1 - row, width);
      out[i] = GRAVITY / (1 + x * x + y * y);
    }
  return out;
}

/**
 * `gap`, `release.gap`: Anteil ohne Höhe im Perimeter und im Abbruchgebiet.
 * @param {object} options
 * @param {object} options.grid Gelände vor dem Abbruch, mit Rand um den Perimeter
 * @param {number[][]} options.ring Perimeter im System des Rasters
 * @param {number[][]} options.release Abbruchgebiet
 * @param {number} options.thickness mittlere Mächtigkeit (m)
 * @param {number} options.bulking Auflockerung (Anteil)
 * @param {number} options.mu
 * @param {number} options.xi (m/s²)
 * @param {number} options.wetFrom (m)
 */
export function buildSlideModel({ grid, ring, release, thickness, bulking, mu, xi, wetFrom }) {
  const { width, height, res, values } = grid;
  const kind = new Uint8Array(width * height).fill(OUTSIDE);
  let cells = 0;
  let empty = 0;
  eachInside(grid, ring, (i) => {
    const row = Math.floor(i / width);
    const col = i - row * width;
    if (!Number.isFinite(values[i])) empty += 1;
    // Der Rand des Rasters bleibt draussen; Zellen ohne Höhe lassen die Masse hinaus.
    if (!row || !col || row === height - 1 || col === width - 1 || !Number.isFinite(values[i])) return;
    kind[i] = INSIDE;
    cells += 1;
  });
  const mass = releaseThickness(grid, release, thickness);
  const bed = Float32Array.from(values);
  const source = new Float32Array(width * height);
  let cut = 0;
  for (let i = 0; i < source.length; i += 1) {
    if (!mass.thickness[i]) continue;
    if (kind[i] !== INSIDE) {
      cut += 1;
      mass.thickness[i] = 0;
      continue;
    }
    bed[i] -= mass.thickness[i];
    source[i] = mass.thickness[i] * (1 + bulking);
  }
  const gravity = slopeGravity({ width, height, res, values: bed });
  return { model: { width, height, res, z: bed, kind, source, wetFrom, voellmy: { mu, xi }, gravity }, area: cells * res * res, cells, cut, gap: empty / Math.max(1, empty + cells), release: mass };
}

/**
 * Perimeter ohne Zeichnung: alles, was vom Abbruchgebiet aus unter der
 * Energielinie mit dem Gefälle `fall` liegt und zusammenhängt (grobes Gelände
 * genügt; gerechnet wird danach auf den Quellhöhen).
 * @returns {{bbox: number[], full: boolean}|null} `full`: reicht bis an den Rand des groben Rasters
 */
export function reachBox(grid, release, fall, pad = 120) {
  const { originX, originY, width, height, res, values } = grid;
  const { top, thickness } = releaseThickness(grid, release, 1);
  if (!top) return null;
  const seen = new Uint8Array(width * height);
  const queue = [];
  for (let i = 0; i < seen.length; i += 1)
    if (thickness[i] > 0) {
      seen[i] = 1;
      queue.push(i);
    }
  let [c0, r0, c1, r1] = [width, height, -1, -1];
  while (queue.length) {
    const i = queue.pop();
    const row = Math.floor(i / width);
    const col = i - row * width;
    [c0, r0, c1, r1] = [Math.min(c0, col), Math.min(r0, row), Math.max(c1, col), Math.max(r1, row)];
    for (let dr = -1; dr <= 1; dr += 1)
      for (let dc = -1; dc <= 1; dc += 1) {
        const [r, c] = [row + dr, col + dc];
        if (r < 0 || c < 0 || r >= height || c >= width) continue;
        const j = r * width + c;
        if (seen[j] || !Number.isFinite(values[j])) continue;
        const distance = Math.hypot(originX + (c + 0.5) * res - top.x, originY - (r + 0.5) * res - top.y);
        if (values[j] > top.z - fall * distance) continue;
        seen[j] = 1;
        queue.push(j);
      }
  }
  if (c1 < 0) return null;
  const xs = release.map((p) => p[0]);
  const ys = release.map((p) => p[1]);
  return {
    bbox: [
      Math.min(originX + c0 * res, ...xs) - pad,
      Math.min(originY - (r1 + 1) * res, ...ys) - pad,
      Math.max(originX + (c1 + 1) * res, ...xs) + pad,
      Math.max(originY - r0 * res, ...ys) + pad,
    ],
    full: !c0 || !r0 || c1 === width - 1 || r1 === height - 1,
  };
}

/** Ein Rechteck als Ring. */
export const boxRing = ([x0, y0, x1, y1]) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

/** Mächtigkeit eines Zeitbilds (m) auf dem ganzen Gitter; unter `wetFrom` NaN. */
export function frameThickness({ box: [c0, r0, w, h], depth }, width, height, wetFrom) {
  const out = new Float32Array(width * height).fill(Number.NaN);
  const least = Math.max(1, Math.round(wetFrom * 100));
  for (let row = 0; row < h; row += 1)
    for (let col = 0; col < w; col += 1) {
      const value = depth[row * w + col];
      if (value >= least) out[(r0 + row) * width + c0 + col] = value / 100;
    }
  return out;
}

/**
 * Ergebnisraster (NaN = nicht erreicht) und Kennzahlen.
 * @param {object} result Maxima der Rechnung
 * @param {object} last letztes Zeitbild (Ablagerung)
 * @param {object} box Gitter {originX, originY, width, height, res}
 * @param {object} built aus `buildSlideModel`
 */
export function slideResults({ maxDepth, maxSpeed, arrival }, last, box, { model, release }) {
  const { width, height, res, originX, originY } = box;
  const n = width * height;
  const cell = res * res;
  const thickness = new Float32Array(n).fill(Number.NaN);
  const speed = new Float32Array(n).fill(Number.NaN);
  const seconds = new Float32Array(n).fill(Number.NaN);
  const deposit = frameThickness(last, width, height, model.wetFrom);
  let [reached, topThickness, topDeposit, depositArea] = [0, 0, 0, 0];
  const speeds = new Float64Array(SPEED_BINS);
  let toe = null;
  for (let i = 0; i < n; i += 1) {
    if (deposit[i] === deposit[i]) {
      depositArea += cell;
      if (deposit[i] > topDeposit) topDeposit = deposit[i];
      const row = Math.floor(i / width);
      const x = originX + (i - row * width + 0.5) * res;
      const y = originY - (row + 0.5) * res;
      const distance = Math.hypot(x - release.top.x, y - release.top.y);
      if (!toe || distance > toe.distance) toe = { x, y, z: model.z[i] + deposit[i], distance };
    }
    if (arrival[i] < 0) continue;
    reached += cell;
    thickness[i] = maxDepth[i];
    speed[i] = maxSpeed[i];
    seconds[i] = arrival[i];
    if (maxDepth[i] > topThickness) topThickness = maxDepth[i];
    speeds[Math.min(SPEED_BINS - 1, Math.floor(maxSpeed[i] / SPEED_BIN))] += 1;
  }
  // Auf 99 % der Fläche war die Masse langsamer (einzelne Zellen in Felswänden zählen nicht).
  const topSpeed = binShare(speeds, 0.99);
  const drop = toe ? release.top.z - toe.z : 0;
  return { thickness, speed, seconds, deposit, reached, topThickness, topSpeed, topDeposit, depositArea, toe, drop, reach: toe?.distance ?? 0 };
}
