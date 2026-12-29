import { rowMask } from '../gisTools/rasterSources.js';
import { INSIDE, OUTSIDE, WALL } from './shallowWater.js';

/**
 * @file Vom Geländeraster zum Rechenmodell der Hochwassersimulation: Perimeter,
 * Rand, Wasserquellen, Durchlässe; dazu die Intensität nach den Schweizer
 * Empfehlungen und die Kennzahlen des Ergebnisses.
 * @module simulation/floodModel
 */

/** Zufluss einer Quelle je m² (m/s): bestimmt, auf welche Fläche er sich verteilt. */
const SOURCE_RATE = 0.5;
/** Zellen einer Quelle liegen höchstens so viel höher als der angeklickte Punkt (m). */
const SOURCE_STEP = 0.5;

/**
 * Rauheit nach Strickler (kSt, m^⅓/s; n = 1/kSt), gerundet nach den mittleren
 * Werten von Chow (1959), "Open-Channel Hydraulics", Tab. 5-6.
 */
export const ROUGHNESS = Object.freeze({ mixed: 25, concrete: 70, settlement: 40, river: 30, torrent: 20, meadow: 30, field: 25, forest: 10 });

/** Abstand eines Punkts von einer Linie und die Länge bis zum Fusspunkt. */
function alongPath(path, x, y) {
  let best = { distance: Infinity, at: 0 };
  let before = 0;
  for (let i = 1; i < path.length; i += 1) {
    const [ax, ay] = path[i - 1];
    const [dx, dy] = [path[i][0] - ax, path[i][1] - ay];
    const length = Math.hypot(dx, dy);
    const f = length ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (length * length))) : 0;
    const distance = Math.hypot(ax + f * dx - x, ay + f * dy - y);
    if (distance < best.distance) best = { distance, at: before + f * length };
    before += length;
  }
  return { ...best, length: before };
}

/** Zelle an (x, y), oder −1. */
export function cellAt({ originX, originY, width, height, res }, x, y) {
  const col = Math.floor((x - originX) / res);
  const row = Math.floor((originY - y) / res);
  return col < 0 || row < 0 || col >= width || row >= height ? -1 : row * width + col;
}

/**
 * Durchlass oder Brücke öffnen: entlang der Linie liegt das Gelände höchstens
 * auf der Geraden zwischen ihren beiden Enden.
 * @returns {number} abgesenkte Zellen
 */
export function openCulvert(grid, path, widthM) {
  const { originX, originY, width, height, res, values } = grid;
  const ends = [path[0], path.at(-1)].map(([x, y]) => values[cellAt(grid, x, y)]);
  if (!ends.every(Number.isFinite)) return 0;
  const half = Math.max(widthM, res) / 2;
  const xs = path.map((p) => p[0]);
  const ys = path.map((p) => p[1]);
  const col0 = Math.max(0, Math.floor((Math.min(...xs) - half - originX) / res));
  const col1 = Math.min(width - 1, Math.floor((Math.max(...xs) + half - originX) / res));
  const row0 = Math.max(0, Math.floor((originY - Math.max(...ys) - half) / res));
  const row1 = Math.min(height - 1, Math.floor((originY - Math.min(...ys) + half) / res));
  let lowered = 0;
  for (let row = row0; row <= row1; row += 1)
    for (let col = col0; col <= col1; col += 1) {
      const { distance, at, length } = alongPath(path, originX + (col + 0.5) * res, originY - (row + 0.5) * res);
      // Über die beiden Enden hinaus bleibt das Bachbett, wie es ist.
      if (distance > half || ((at <= 0 || at >= length) && distance > res * Math.SQRT1_2)) continue;
      const level = ends[0] + ((ends[1] - ends[0]) * at) / (length || 1);
      const i = row * width + col;
      if (values[i] <= level + 1e-3) continue;
      values[i] = level;
      lowered += 1;
    }
  return lowered;
}

/**
 * @param {object} options
 * @param {object} options.grid Gelände {originX, originY, width, height, res, values}, mit Rand um den Perimeter
 * @param {number[][]} options.ring Perimeter im System des Rasters
 * @param {boolean} options.closed Wasser bleibt am Perimeterrand stehen
 * @param {number} options.strickler
 * @param {number} options.wetFrom (m)
 * @param {Array<{x: number, y: number, flow: number}>} options.sources `flow` in m³/s
 * @returns {{model: import('./shallowWater.js').FloodModel, area: number, cells: number, holes: number, spots: number[]}}
 *   `spots`: Zellen je Quelle (0 = ausserhalb), `holes`: Zellen ohne Höhe im Perimeter
 */
export function buildFloodModel({ grid, ring, closed, strickler, wetFrom, sources }) {
  const { originX, originY, width, height, res, values } = grid;
  const total = width * height;
  const kind = new Uint8Array(total).fill(closed ? WALL : OUTSIDE);
  let cells = 0;
  let holes = 0;
  for (let row = 1; row < height - 1; row += 1) {
    const inside = rowMask(ring, originY - (row + 0.5) * res);
    for (let col = 1; col < width - 1; col += 1) {
      if (!inside(originX + (col + 0.5) * res)) continue;
      const i = row * width + col;
      const known = Number.isFinite(values[i]);
      kind[i] = known ? INSIDE : WALL;
      if (known) cells += 1;
      else holes += 1;
    }
  }
  const source = new Float32Array(total);
  const spots = sources.map(({ x, y, flow }) => {
    const centre = cellAt(grid, x, y);
    if (centre < 0 || kind[centre] !== INSIDE) return 0;
    const reach = Math.ceil(Math.sqrt(flow / SOURCE_RATE / Math.PI) / res);
    const own = [];
    const [c0, r0] = [centre % width, Math.floor(centre / width)];
    for (let row = Math.max(0, r0 - reach); row <= Math.min(height - 1, r0 + reach); row += 1)
      for (let col = Math.max(0, c0 - reach); col <= Math.min(width - 1, c0 + reach); col += 1) {
        const i = row * width + col;
        if (kind[i] === INSIDE && Math.hypot(col - c0, row - r0) <= reach && values[i] <= values[centre] + SOURCE_STEP) own.push(i);
      }
    for (const i of own) source[i] += flow / (own.length * res * res);
    return own.length;
  });
  return {
    model: { width, height, res, z: values, kind, source, manning: 1 / strickler, wetFrom },
    area: cells * res * res,
    cells,
    holes,
    spots,
  };
}

/**
 * Intensität von Überschwemmungen (1 schwach, 2 mittel, 3 stark) nach BWW, BRP
 * und BUWAL (1997), "Berücksichtigung der Hochwassergefahren bei raumwirksamen
 * Tätigkeiten": Grenzen 0.5 und 2 für die Tiefe (m) bzw. Tiefe mal
 * Geschwindigkeit (m²/s), das Höhere zählt.
 */
export const intensityClass = (depth, flow) => {
  const value = Math.max(depth, flow);
  return value > 2 ? 3 : value > 0.5 ? 2 : 1;
};

/** Ergebnisraster (NaN = trocken) und Kennzahlen aus den Maxima der Rechnung. */
export function floodResults({ maxDepth, maxSpeed, maxFlow, arrival }, res) {
  const n = maxDepth.length;
  const intensity = new Float32Array(n).fill(Number.NaN);
  const minutes = new Float32Array(n).fill(Number.NaN);
  const depth = new Float32Array(n).fill(Number.NaN);
  const speed = new Float32Array(n).fill(Number.NaN);
  const areas = [0, 0, 0, 0];
  let [topDepth, topSpeed] = [0, 0];
  for (let i = 0; i < n; i += 1) {
    if (arrival[i] < 0) continue;
    depth[i] = maxDepth[i];
    speed[i] = maxSpeed[i];
    minutes[i] = arrival[i] / 60;
    intensity[i] = intensityClass(maxDepth[i], maxFlow[i]);
    areas[intensity[i]] += res * res;
    if (maxDepth[i] > topDepth) topDepth = maxDepth[i];
    if (maxSpeed[i] > topSpeed) topSpeed = maxSpeed[i];
  }
  return { depth, speed, minutes, intensity, areas, flooded: areas[1] + areas[2] + areas[3], topDepth, topSpeed };
}

/** Runde obere Grenze der Farbskala: Wert, unter dem 98 % der Zellen liegen. */
export function scaleTop(values, least = 0.5) {
  const sample = [];
  const step = Math.max(1, Math.floor(values.length / 400_000));
  for (let i = 0; i < values.length; i += step) if (values[i] === values[i]) sample.push(values[i]);
  if (!sample.length) return least;
  sample.sort((a, b) => a - b);
  const top = Math.max(least, sample[Math.floor(0.98 * (sample.length - 1))]);
  const unit = 10 ** Math.floor(Math.log10(top));
  return [1, 1.5, 2, 3, 5, 7.5, 10].map((k) => k * unit).find((v) => v >= top - 1e-9);
}
