import { t } from '../i18n/index.js';
import { maskImplausibleHeights, readCogRaster } from '../data/cogReader.js';
import { bilinearAt, gridAnchor, sameRes, snapGridIn } from '../data/rasterGrid.js';
import { storedLevels } from '../data/cogBands.js';
import { chooseCogLevel } from '../layers/swissSpecialFlights/model.js';

/**
 * @file DSM-Differenz zweier Befliegungen (DoD, "DEM of Difference"):
 * DSM-1 minus DSM-2 auf einem gemeinsamen Raster in LV95 (EPSG:2056).
 *
 * Methode:
 *  - Gebiet: Überlappung der wahren Ausdehnungen beider COGs, auf Wunsch auf
 *    den Kartenausschnitt beschränkt.
 *  - Raster: Zellgrösse wählbar (Vorgabe: die feinste, die höchstens
 *    `MAX_DIFF_PIXELS` Zellen ergibt). In der Originalauflösung gilt das Gitter des DSM (es wird
 *    nichts interpoliert), sonst Vielfache der Zellgrösse; Ergebnisse
 *    verschiedener Läufe sind so deckungsgleich.
 *  - Abtastung: je COG die Übersichtsstufe passend zur Zellgrösse
 *    (`chooseCogLevel`), Werte bilinear in der Zellmitte; fehlt ein Nachbar
 *    (NoData), der nächste Wert.
 *  - Höhen beider Raster in LN02 (laut Asset-Beschreibung
 *    "SourceReferenceSystem: (EPSG:2056) CH1903+ / LV95_LN02"); das Werkzeug
 *    warnt, wenn sich die Angaben unterscheiden.
 * Unsicherheit (Level of Detection) ist hier nicht abgezogen; siehe
 * Wheaton et al. 2010, Earth Surf. Process. Landforms 35:136–156.
 * @module geoprocessing/dsmDiff
 */

/** Wählbare Zellgrössen in Metern. */
export const DIFF_RESOLUTIONS = Object.freeze([0.5, 1, 2, 5, 10, 20]);
/** Höchstens so viele Zellen (4 Byte je Zelle; bei 0.5 m rund 16 km²). */
export const MAX_DIFF_PIXELS = 64_000_000;
/** Zeilen je Streifen: nur dessen Kacheln liegen im Speicher. */
const STRIP_ROWS = 1024;
/** Gleichzeitige Kachelabrufe je COG. */
const PARALLEL_TILES = 6;

/** Ausdehnung eines COG: [Emin, Nmin, Emax, Nmax]. */
export function cogExtent(cog) {
  return [
    cog.originX,
    cog.originY - cog.height * cog.pixelSize,
    cog.originX + cog.width * cog.pixelSize,
    cog.originY,
  ];
}

/** Schnitt zweier Rechtecke, oder null. */
export function intersectBbox(a, b) {
  const box = [
    Math.max(a[0], b[0]),
    Math.max(a[1], b[1]),
    Math.min(a[2], b[2]),
    Math.min(a[3], b[3]),
  ];
  return box[0] < box[2] && box[1] < box[3] ? box : null;
}

/** Raster innerhalb von `bbox`, auf Vielfachen der Zellgrösse bzw. am Gitter mit der Zellecke `anchor`. */
export const alignedGrid = (bbox, res, anchor) => snapGridIn(bbox, res, anchor);

/**
 * Die feinste Zellgrösse ab `nativeRes`, die höchstens `maxPixels` ergibt.
 * @returns {number|null}
 */
export function autoResolution(bbox, nativeRes, maxPixels = MAX_DIFF_PIXELS) {
  for (const res of DIFF_RESOLUTIONS) {
    if (res < nativeRes - 1e-9) continue;
    const grid = alignedGrid(bbox, res);
    if (grid.width * grid.height <= maxPixels) return res;
  }
  return null;
}

/**
 * Werte eines COG an beliebigen LV95-Punkten, aus einer Stufe; die nötigen
 * Kacheln werden vorab geladen (`prefetch`).
 * `edge`: was gilt, wenn ein Nachbar der bilinearen Interpolation fehlt
 * (NoData, Rand) – 'nearest' (Profil) oder 'nan' (DSM-Differenz: sonst
 * mischt die Differenz Interpolation und nächsten Nachbarn und erzeugt am
 * Lückenrand künstliche Δh).
 */
export function createRasterSampler(cog, levelIndex, { fetchImpl, signal, edge = 'nearest' } = {}) {
  const level = cog.levels[levelIndex];
  const tiles = new Map();
  const across = Math.ceil(level.width / level.tileWidth);
  const down = Math.ceil(level.height / level.tileHeight);

  /** Alle Kacheln laden, die `bbox` berühren. */
  async function prefetch(bbox, onTile = () => {}) {
    const col = (e) => Math.floor((e - cog.originX) / level.pixelSize);
    const row = (n) => Math.floor((cog.originY - n) / level.pixelSizeY);
    const tx0 = Math.max(0, Math.floor((col(bbox[0]) - 1) / level.tileWidth));
    const tx1 = Math.min(across - 1, Math.floor((col(bbox[2]) + 1) / level.tileWidth));
    const ty0 = Math.max(0, Math.floor((row(bbox[3]) - 1) / level.tileHeight));
    const ty1 = Math.min(down - 1, Math.floor((row(bbox[1]) + 1) / level.tileHeight));
    const queue = [];
    for (let ty = ty0; ty <= ty1; ty += 1)
      for (let tx = tx0; tx <= tx1; tx += 1)
        if (!tiles.has(`${tx}|${ty}`)) queue.push([tx, ty]);
    return load(queue, onTile);
  }

  /** Nur die Kacheln laden, in denen die Punkte (und ihre Nachbarn) liegen. */
  async function prefetchAt(points, onTile = () => {}) {
    const wanted = new Set();
    for (const { east, north } of points) {
      const col = (east - cog.originX) / level.pixelSize;
      const row = (cog.originY - north) / level.pixelSizeY;
      for (const c of [Math.floor(col - 1), Math.floor(col + 1)])
        for (const r of [Math.floor(row - 1), Math.floor(row + 1)]) {
          if (c < 0 || r < 0 || c >= level.width || r >= level.height) continue;
          wanted.add(`${Math.floor(c / level.tileWidth)}|${Math.floor(r / level.tileHeight)}`);
        }
    }
    const queue = [...wanted]
      .filter((key) => !tiles.has(key))
      .map((key) => key.split('|').map(Number));
    return load(queue, onTile);
  }

  async function load(queue, onTile) {
    const total = queue.length;
    let done = 0;
    const worker = async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        const [tx, ty] = next;
        // Höhenraster: unplausible Werte aus fehlerhaften Übersichten als NoData.
        tiles.set(`${tx}|${ty}`, maskImplausibleHeights(await readCogRaster(cog, levelIndex, tx, ty, { fetchImpl, signal })));
        done += 1;
        onTile(done, total);
      }
    };
    await Promise.all(Array.from({ length: PARALLEL_TILES }, worker));
    return total;
  }

  /** Wert des Pixels (Spalte, Zeile) dieser Stufe, oder NaN. */
  function pixel(col, row) {
    if (col < 0 || row < 0 || col >= level.width || row >= level.height) return Number.NaN;
    const tx = Math.floor(col / level.tileWidth);
    const ty = Math.floor(row / level.tileHeight);
    const data = tiles.get(`${tx}|${ty}`);
    if (!data) return Number.NaN;
    return data[(row - ty * level.tileHeight) * level.tileWidth + (col - tx * level.tileWidth)];
  }

  /** Bilinear an (E, N); fehlt ein Nachbar, der nächste gültige Wert. */
  function sample(east, north) {
    return bilinearAt(pixel, (east - cog.originX) / level.pixelSize - 0.5, (cog.originY - north) / level.pixelSizeY - 0.5, edge !== 'nan');
  }

  /** Kacheln vergessen, die ganz nördlich von `north` liegen (streifenweises Rechnen). */
  function releaseAbove(north) {
    const first = Math.floor((Math.floor((cog.originY - north) / level.pixelSizeY) - 1) / level.tileHeight);
    for (const key of tiles.keys()) if (Number(key.split('|')[1]) < first) tiles.delete(key);
  }

  return { level, prefetch, prefetchAt, releaseAbove, sample, pixelSize: level.pixelSize };
}

/** Kennzahlen eines Differenzrasters (Werte in m, Zellen in m²). */
export function diffStatistics(values, res) {
  let count = 0;
  let sum = 0;
  let sumSq = 0;
  let min = Infinity;
  let max = -Infinity;
  let gain = 0;
  let loss = 0;
  for (const value of values) {
    if (value !== value) continue;
    count += 1;
    sum += value;
    sumSq += value * value;
    if (value < min) min = value;
    if (value > max) max = value;
    if (value > 0) gain += value;
    else loss += value;
  }
  const cell = res * res;
  const mean = count ? sum / count : Number.NaN;
  // 98. Perzentil von |Δh| über ein Histogramm (für die Farbskala).
  let p98 = Number.NaN;
  if (count) {
    const top = Math.max(Math.abs(min), Math.abs(max)) || 1;
    const bins = new Uint32Array(4096);
    for (const value of values)
      if (value === value)
        bins[Math.min(4095, Math.floor((Math.abs(value) / top) * 4095))] += 1;
    const wanted = count * 0.98;
    let seen = 0;
    for (let i = 0; i < bins.length; i += 1) {
      seen += bins[i];
      if (seen >= wanted) {
        p98 = ((i + 1) / 4095) * top;
        break;
      }
    }
  }
  return {
    count,
    area: count * cell,
    mean,
    std: count > 1 ? Math.sqrt(Math.max(0, sumSq / count - mean * mean)) : Number.NaN,
    min: count ? min : Number.NaN,
    max: count ? max : Number.NaN,
    volumeGain: gain * cell,
    volumeLoss: loss * cell,
    volumeNet: (gain + loss) * cell,
    p98,
  };
}

/** Gut lesbare Obergrenze der Farbskala (1, 2, 5 × 10^n m). */
export function niceRange(value) {
  if (!(value > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 5, 10].find((factor) => factor * power >= value);
  return step * power;
}

/**
 * DSM-1 minus DSM-2 rechnen.
 * @param {object} options
 * @param {object} options.cogA DSM-1 (`openCog`).
 * @param {object} options.cogB DSM-2.
 * @param {number[]} options.bbox Gebiet [Emin, Nmin, Emax, Nmax] in LV95.
 * @param {number} options.res Zellgrösse in m.
 * @param {(share: number, text: string) => void} [options.onProgress]
 * @returns {Promise<{originX:number, originY:number, width:number,
 *   height:number, res:number, values:Float32Array, stats:object}>}
 */
export async function computeDsmDiff({
  cogA,
  cogB,
  bbox,
  res,
  fetchImpl,
  signal,
  onProgress = () => {},
}) {
  const own = [cogA, cogB].find((cog) => sameRes(cog.pixelSize, res));
  const grid = alignedGrid(bbox, res, own ? gridAnchor(own, own.pixelSize, res) : undefined);
  if (!grid.width || !grid.height) throw new Error(t('The two DSMs do not overlap here'));
  if (grid.width * grid.height > MAX_DIFF_PIXELS)
    throw new Error(t('The area is too large. Zoom in or choose a larger cell size.'));
  const levelOf = (cog) =>
    chooseCogLevel(storedLevels(cog), res);
  const samplers = [cogA, cogB].map((cog) =>
    createRasterSampler(cog, levelOf(cog), { fetchImpl, signal, edge: 'nan' }),
  );
  const values = new Float32Array(grid.width * grid.height);
  const [a, b] = samplers;
  // Streifenweise von Norden nach Süden; je Streifen Laden 0–70 %, Rechnen 70–100 %.
  for (let row0 = 0; row0 < grid.height; row0 += STRIP_ROWS) {
    const row1 = Math.min(grid.height, row0 + STRIP_ROWS);
    const share = (part) => (row0 + part * (row1 - row0)) / grid.height;
    const north0 = grid.originY - row0 * res;
    const box = [grid.originX, grid.originY - row1 * res, grid.originX + grid.width * res, north0];
    const loaded = [0, 0];
    const totals = [1, 1];
    await Promise.all(
      samplers.map((sampler, index) => {
        sampler.releaseAbove(north0);
        return sampler.prefetch(box, (done, total) => {
          loaded[index] = done;
          totals[index] = total;
          onProgress(share(0.7 * ((loaded[0] + loaded[1]) / (totals[0] + totals[1]))), 'load');
        });
      }),
    );
    for (let row = row0; row < row1; row += 1) {
      const north = grid.originY - (row + 0.5) * res;
      const offset = row * grid.width;
      for (let col = 0; col < grid.width; col += 1) {
        const east = grid.originX + (col + 0.5) * res;
        values[offset + col] = a.sample(east, north) - b.sample(east, north);
      }
      // Die Oberfläche zwischendurch atmen lassen.
      if (row % 256 === 255) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        onProgress(share(0.7 + 0.3 * ((row - row0) / (row1 - row0))), 'compute');
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }
  }
  onProgress(1, 'done');
  return {
    ...grid,
    values,
    stats: diffStatistics(values, res),
    levels: samplers.map((sampler) => sampler.pixelSize),
  };
}
