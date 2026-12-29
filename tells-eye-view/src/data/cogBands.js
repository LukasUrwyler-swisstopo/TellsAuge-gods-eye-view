import { maskImplausibleHeights, readCogRaster, readCogSamples, readCogTile } from './cogReader.js';
import { chooseCogLevel } from '../layers/swissSpecialFlights/model.js';
import { gridTransform, transformBox } from './crsRegistry.js';
import { bilinearAt, gridAnchor, snapGridOut } from './rasterGrid.js';

/**
 * @file Werte einzelner Bänder aus einem COG, für jede Art Raster:
 * einbandige Werte (Float32, Int/UInt 8/16/32 → `readCogRaster`), mehrbandige
 * verlustfreie Bilder (8/16 Bit → `readCogSamples`) und JPEG-Bilder (über
 * `readCogTile`, RGBN: Band 4 aus der Falschfarben-Zuordnung). NoData und
 * Maske werden NaN. Dazu Statistiken (Streckung) und das Rastern in ein
 * anderes Koordinatensystem (Werkzeuge, Export).
 * @module data/cogBands
 */

const PARALLEL = 6;

/** Zahl der Bänder eines COG. */
export const bandCount = (cog) => cog.samples || cog.levels?.[0]?.samples || 1;

/** Die Stufen für Berechnungen: ohne die gerechneten Übersichten (nur jede n-te Zelle, chunkTiff.js). */
export const storedLevels = (cog) => cog.levels.filter((level) => !level.decimated).map(({ pixelSize }) => ({ pixelSize }));

/** Natürlicher Wertebereich eines Bands nach Bittiefe (für "keine Streckung"). */
export function typeRange(cog) {
  if (cog.sampleFormat === 3) return null;
  if (cog.bits === 8) return cog.sampleFormat === 2 ? [-128, 127] : [0, 255];
  if (cog.bits === 16) return cog.sampleFormat === 2 ? [-32768, 32767] : [0, 65535];
  return null;
}

/**
 * Ein Band einer COG-Kachel als Float32Array (NaN = keine Daten), oder null
 * für eine leere Kachel.
 */
export async function readBandTile(cog, levelIndex, tileX, tileY, band = 0, { fetchImpl, signal } = {}) {
  const level = cog.levels[levelIndex];
  const pixels = level.tileWidth * level.tileHeight;
  if (level.compression === 7) {
    // JPEG: als RGBA; RGBN-Mosaike liefern NIR über die Zuordnung "nrg" (Rot-Kanal).
    const nir = level.samples === 4 && band === 3;
    const rgba = await readCogTile(cog, levelIndex, tileX, tileY, { fetchImpl, signal, bands: nir ? 'nrg' : 'rgb' });
    if (!rgba) return null;
    const channel = nir ? 0 : Math.min(band, 2);
    const out = new Float32Array(pixels);
    for (let i = 0; i < pixels; i += 1) out[i] = rgba[i * 4 + 3] ? rgba[i * 4 + channel] : Number.NaN;
    return out;
  }
  if (level.samples === 1) return readCogRaster(cog, levelIndex, tileX, tileY, { fetchImpl, signal });
  const result = await readCogSamples(cog, levelIndex, tileX, tileY, { fetchImpl, signal });
  if (!result) return null;
  const { values, valid } = result;
  const samples = level.samples;
  const out = new Float32Array(pixels);
  for (let i = 0; i < pixels; i += 1) out[i] = !valid || valid[i] ? values[i * samples + band] : Number.NaN;
  return out;
}

/**
 * Kacheln eines Bands einer Stufe, einmal geladen; Werte an beliebigen
 * Koordinaten im System des COG (bilinear, am Rand der Daten nächster Wert;
 * `edge: 'nan'`: dort keiner, für Differenzen).
 */
export function createBandSampler(cog, levelIndex, band = 0, { fetchImpl, signal, edge = 'nearest', heights = false } = {}) {
  const level = cog.levels[levelIndex];
  const across = Math.ceil(level.width / level.tileWidth);
  const down = Math.ceil(level.height / level.tileHeight);
  const tiles = new Map();
  const sx = level.pixelSize;
  const sy = level.pixelSizeY ?? level.pixelSize;

  async function prefetch(box, onTile = () => {}) {
    const tx0 = Math.max(0, Math.floor(((box[0] - cog.originX) / sx - 1) / level.tileWidth));
    const tx1 = Math.min(across - 1, Math.floor(((box[2] - cog.originX) / sx + 1) / level.tileWidth));
    const ty0 = Math.max(0, Math.floor(((cog.originY - box[3]) / sy - 1) / level.tileHeight));
    const ty1 = Math.min(down - 1, Math.floor(((cog.originY - box[1]) / sy + 1) / level.tileHeight));
    const queue = [];
    for (let ty = ty0; ty <= ty1; ty += 1)
      for (let tx = tx0; tx <= tx1; tx += 1) if (!tiles.has(ty * across + tx)) queue.push([tx, ty]);
    return load(queue, onTile);
  }

  /** Nur die Kacheln laden, in denen die Punkte [x, y] (und ihre Nachbarn) liegen. */
  async function prefetchAt(points, onTile = () => {}) {
    const wanted = new Set();
    for (const [x, y] of points) {
      const c = (x - cog.originX) / sx;
      const r = (cog.originY - y) / sy;
      for (const col of [Math.floor(c - 1), Math.floor(c + 1)])
        for (const row of [Math.floor(r - 1), Math.floor(r + 1)]) {
          if (col < 0 || row < 0 || col >= level.width || row >= level.height) continue;
          wanted.add(Math.floor(row / level.tileHeight) * across + Math.floor(col / level.tileWidth));
        }
    }
    return load([...wanted].filter((key) => !tiles.has(key)).map((key) => [key % across, Math.floor(key / across)]), onTile);
  }

  async function load(queue, onTile) {
    const total = queue.length;
    let done = 0;
    const worker = async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        const [tx, ty] = next;
        const tile = await readBandTile(cog, levelIndex, tx, ty, band, { fetchImpl, signal });
        tiles.set(ty * across + tx, tile && heights ? maskImplausibleHeights(tile) : tile);
        done += 1;
        onTile(done, total);
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, worker));
    return total;
  }

  function pixel(col, row) {
    if (col < 0 || row < 0 || col >= level.width || row >= level.height) return Number.NaN;
    const data = tiles.get(Math.floor(row / level.tileHeight) * across + Math.floor(col / level.tileWidth));
    if (!data) return Number.NaN;
    return data[(row % level.tileHeight) * level.tileWidth + (col % level.tileWidth)];
  }

  /** Bilinear an (x, y) im System des COG; fehlt ein Nachbar, der nächste Wert. */
  function sample(x, y) {
    return bilinearAt(pixel, (x - cog.originX) / sx - 0.5, (cog.originY - y) / sy - 0.5, edge !== 'nan');
  }

  /** Kacheln ausserhalb des Rechtecks vergessen (grosse Gebiete, streifenweise gelesen). */
  function release(box) {
    const rows = [Math.floor(((cog.originY - box[3]) / sy - 1) / level.tileHeight), Math.floor(((cog.originY - box[1]) / sy + 1) / level.tileHeight)];
    for (const key of tiles.keys()) if (Math.floor(key / across) < rows[0] || Math.floor(key / across) > rows[1]) tiles.delete(key);
  }

  return { level, prefetch, prefetchAt, pixel, sample, release };
}

/** Ausdehnung eines COG in seinem System [xmin, ymin, xmax, ymax]. */
export function cogBox(cog) {
  const sy = cog.levels?.[0]?.pixelSizeY ?? cog.pixelSize;
  return [cog.originX, cog.originY - cog.height * sy, cog.originX + cog.width * cog.pixelSize, cog.originY];
}

/**
 * Kennzahlen eines Bands (für die Streckung): aus einer groben Stufe mit
 * höchstens `maxTiles` Kacheln im Rechteck `box` (System des COG; ohne:
 * das ganze Raster). Perzentile über ein Histogramm. Hat selbst die gröbste
 * Stufe viel mehr Kacheln (Datei ohne Übersichtsstufen), eine gleichmässige
 * Stichprobe von `maxTiles` Kacheln statt der ganzen Datei.
 * @returns {Promise<{min, max, mean, std, p2, p98, count}|null>}
 */
export async function bandStats(cog, band = 0, { box = null, fetchImpl, signal, maxTiles = 16 } = {}) {
  const area = box || cogBox(cog);
  let levelIndex = cog.levels.length - 1;
  for (let i = 0; i < cog.levels.length; i += 1) {
    const level = cog.levels[i];
    const sy = level.pixelSizeY ?? level.pixelSize;
    const cols = Math.ceil((area[2] - area[0]) / level.pixelSize / level.tileWidth) + 1;
    const rows = Math.ceil((area[3] - area[1]) / sy / level.tileHeight) + 1;
    if (cols * rows <= maxTiles) {
      levelIndex = i;
      break;
    }
  }
  const sampler = createBandSampler(cog, levelIndex, band, { fetchImpl, signal });
  const level = sampler.level;
  const sy = level.pixelSizeY ?? level.pixelSize;
  const c0 = Math.max(0, Math.floor((area[0] - cog.originX) / level.pixelSize));
  const c1 = Math.min(level.width, Math.ceil((area[2] - cog.originX) / level.pixelSize));
  const r0 = Math.max(0, Math.floor((cog.originY - area[3]) / sy));
  const r1 = Math.min(level.height, Math.ceil((cog.originY - area[1]) / sy));
  const values = [];
  const collect = (rowFrom, rowTo, colFrom, colTo) => {
    for (let r = rowFrom; r < rowTo; r += 1)
      for (let c = colFrom; c < colTo; c += 1) {
        const v = sampler.pixel(c, r);
        if (Number.isFinite(v) && (cog.noData == null || v !== cog.noData)) values.push(v);
      }
  };
  const [w, h] = [level.tileWidth, level.tileHeight];
  const [tx0, tx1, ty0, ty1] = [Math.floor(c0 / w), Math.ceil(c1 / w), Math.floor(r0 / h), Math.ceil(r1 / h)];
  if ((tx1 - tx0) * (ty1 - ty0) <= maxTiles * 4) {
    await sampler.prefetch(area);
    collect(r0, r1, c0, c1);
    return summarize(values);
  }
  const side = Math.max(1, Math.floor(Math.sqrt(maxTiles)));
  const picks = (from, to) => [...new Set(Array.from({ length: side }, (_, i) => Math.floor(from + ((i + 0.5) / side) * (to - from))))];
  const chosen = picks(ty0, ty1).flatMap((ty) => picks(tx0, tx1).map((tx) => [tx, ty]));
  await sampler.prefetchAt(chosen.map(([tx, ty]) => [cog.originX + (tx + 0.5) * w * level.pixelSize, cog.originY - (ty + 0.5) * h * sy]));
  for (const [tx, ty] of chosen) collect(Math.max(r0, ty * h), Math.min(r1, (ty + 1) * h), Math.max(c0, tx * w), Math.min(c1, (tx + 1) * w));
  return summarize(values);
}

/** Kennzahlen einer Wertliste (NaN schon entfernt). */
export function summarize(values) {
  const n = values.length;
  if (!n) return null;
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  let sumSq = 0;
  for (const v of values) {
    if (v < min) min = v;
    if (v > max) max = v;
    sum += v;
    sumSq += v * v;
  }
  const mean = sum / n;
  const std = Math.sqrt(Math.max(0, sumSq / n - mean * mean));
  // Perzentile über 1024 Klassen (genau genug für die Streckung).
  const bins = new Uint32Array(1024);
  const span = max - min || 1;
  for (const v of values) bins[Math.min(1023, Math.floor(((v - min) / span) * 1024))] += 1;
  const at = (share) => {
    let seen = 0;
    for (let i = 0; i < 1024; i += 1) {
      seen += bins[i];
      if (seen >= share * n) return min + ((i + 0.5) / 1024) * span;
    }
    return max;
  };
  return { min, max, mean, std, p2: at(0.02), p98: at(0.98), count: n };
}

/**
 * Ein Band eines COG als Raster im Rechensystem `work` (Rechteck `bbox` und
 * Zellgrösse `res` in `work`), bilinear an den Zellmitten, umprojiziert über
 * `gridTransform`. Lücken bleiben NaN.
 *
 * `native`: Quellwerte statt gerechneter Werte – jede Zelle erhält den Wert
 * der Originalzelle, in der ihre Mitte liegt, auch bei gröberem `res`. Die
 * Übersichtsstufen (Pyramiden) bleiben aussen vor: Je nach Datei sind sie
 * gemittelt (swissSURFACE3D) oder stammen aus der Zellecke (swissALTI3D).
 * Einzige Ausnahme: `cog.nestedLevels` und ein Gitter, dessen Mitten genau auf
 * den Zellen liegen, welche die Stufe unverändert enthält (`nestedLevel`).
 * @param {object} source `{cog, crs, band}`
 * @returns {Promise<{originX, originY, width, height, res, epsg, values: Float32Array}>}
 */
export async function gridFromBand({ cog, crs, band = 0 }, work, bbox, res, { fetchImpl, signal, onProgress = () => {}, maxCells = 9_000_000, resampling = 'bilinear', edge = 'nearest', grid: fixedGrid = null, heights = false, native = false } = {}) {
  const sourceBox = cogBox(cog);
  const inWork = crs.epsg === work.epsg ? sourceBox : transformBox(sourceBox, crs, work);
  const box = inWork && intersect(inWork, bbox);
  if (!box) throw Object.assign(new Error('The raster has no data in this area.'), { code: 'no-data' });
  // Ohne festes Gitter: am Eingang bzw. an der Zellgrösse ausgerichtet.
  const { originX, originY, width, height } = fixedGrid ?? snapGridOut(box, res, gridAnchor(cog, cog.pixelSize, res, crs.epsg === work.epsg));
  if (!width || !height) throw Object.assign(new Error('The area is smaller than one cell.'), { code: 'too-small' });
  if (width * height > maxCells) throw Object.assign(new Error('The area is too large for this cell size.'), { code: 'too-large' });
  const grid = { originX, originY, width, height, res, epsg: work.epsg };
  // Zellgrösse im System des COG (Grad bei geografischen Rastern).
  const cogArea = crs.epsg === work.epsg ? [originX, originY - height * res, originX + width * res, originY] : transformBox([originX, originY - height * res, originX + width * res, originY], work, crs);
  const cogRes = ((cogArea[2] - cogArea[0]) / width + (cogArea[3] - cogArea[1]) / height) / 2;
  if (native) {
    const at = gridTransform(grid, work, crs);
    const samplerOf = (index) => createBandSampler(cog, index, band, { fetchImpl, signal, edge, heights });
    const nested = crs.epsg === work.epsg ? nestedLevel(cog, grid) : 0;
    const usable = nested > 0 && (await sameValues(samplerOf(0), samplerOf(nested), cog, grid, at));
    return { ...grid, values: await readNative(samplerOf(usable ? nested : 0), cog, grid, work, crs, at, { signal, onProgress }) };
  }
  const levelIndex = chooseCogLevel(storedLevels(cog), cogRes);
  const sampler = createBandSampler(cog, levelIndex, band, { fetchImpl, signal, edge, heights });
  const at = gridTransform(grid, work, crs);
  await sampler.prefetch(cogArea, (done, total) => onProgress(0.8 * (done / Math.max(1, total))));
  // Farbtabelle: die Werte sind Nummern von Farben, dazwischen gibt es nichts.
  const nearest = resampling === 'nearest' || Boolean(cog.palette);
  const values = new Float32Array(width * height);
  for (let row = 0; row < height; row += 1) {
    for (let col = 0; col < width; col += 1) {
      const [x, y] = at(col, row);
      values[row * width + col] = nearest
        ? sampler.pixel(Math.floor((x - cog.originX) / sampler.level.pixelSize), Math.floor((cog.originY - y) / (sampler.level.pixelSizeY ?? sampler.level.pixelSize)))
        : sampler.sample(x, y);
    }
    if (row % 256 === 255) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      onProgress(0.8 + 0.2 * (row / height));
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
  return { ...grid, values };
}

/**
 * Die gröbste Stufe, die alle Quellzellen unter den Zellmitten von `grid`
 * unverändert enthält, oder 0. Bei `cog.nestedLevels` trägt eine Zelle der
 * Stufe den Wert der Quellzelle in ihrer Nordwestecke (Unterabtastung ohne
 * Mittelung, z.B. swissALTI3D): Spalte c der Stufe mit Faktor f = Quellspalte c·f.
 */
export function nestedLevel(cog, { originX, originY, res }) {
  if (!cog.nestedLevels) return 0;
  const cell = cog.pixelSize;
  const whole = (value) => (Math.abs(value - Math.round(value)) < 1e-6 ? Math.round(value) : null);
  const step = whole(res / cell);
  const col = whole((originX + res / 2 - cog.originX) / cell - 0.5);
  const row = whole((cog.originY - originY + res / 2) / cell - 0.5);
  if (!step || col === null || row === null) return 0;
  let best = 0;
  cog.levels.forEach((level, i) => {
    const factor = whole(level.pixelSize / cell);
    if (factor > 1 && step % factor === 0 && col % factor === 0 && row % factor === 0 && level.pixelSize > cog.levels[best].pixelSize) best = i;
  });
  return best;
}

/** Stichprobe an fünf Stellen: Stimmt die Stufe Zelle für Zelle mit den Quellwerten überein? */
async function sameValues(source, nested, cog, { width, height }, at) {
  const points = [[0.5, 0.5], [0.2, 0.25], [0.8, 0.3], [0.25, 0.8], [0.75, 0.7]].map(([x, y]) => at(Math.floor(x * width), Math.floor(y * height)));
  await Promise.all([source.prefetchAt(points), nested.prefetchAt(points)]);
  const value = ({ pixel, level }, [x, y]) => pixel(Math.floor((x - cog.originX) / level.pixelSize + 1e-6), Math.floor((cog.originY - y) / level.pixelSize + 1e-6));
  const same = points.every((point) => Object.is(value(source, point), value(nested, point)));
  if (!same) console.warn('[COG] overview differs from the source cells, reading full resolution:', cog.url);
  return same;
}

/** Zeilen eines Streifens beim Lesen der Quellwerte. */
const STRIP = 256;

/** Die Originalzelle unter jeder Zellmitte; streifenweise, damit grosse Gebiete in den Speicher passen. */
async function readNative(sampler, cog, { originX, originY, width, height, res }, work, crs, at, { signal, onProgress }) {
  const [sx, sy] = [sampler.level.pixelSize, sampler.level.pixelSizeY ?? sampler.level.pixelSize];
  const values = new Float32Array(width * height);
  for (let from = 0; from < height; from += STRIP) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const to = Math.min(height, from + STRIP);
    const box = [originX, originY - to * res, originX + width * res, originY - from * res];
    const inCog = crs.epsg === work.epsg ? box : transformBox(box, work, crs);
    sampler.release(inCog);
    await sampler.prefetch(inCog, (done, total) => onProgress((from + (to - from) * (done / Math.max(1, total))) / height));
    for (let row = from; row < to; row += 1)
      for (let col = 0; col < width; col += 1) {
        const [x, y] = at(col, row);
        // Liegt die Mitte genau auf einer Zellgrenze, zählt immer die Zelle im Südosten.
        values[row * width + col] = sampler.pixel(Math.floor((x - cog.originX) / sx + 1e-6), Math.floor((cog.originY - y) / sy + 1e-6));
      }
  }
  return values;
}

function intersect(a, b) {
  const box = [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
  return box[0] < box[2] && box[1] < box[3] ? box : null;
}

/**
 * Die Werte aller Bänder der Zelle an (x, y) im System des COG, in voller
 * Auflösung (Info-XYZ); NaN = keine Daten, null = ausserhalb.
 * @returns {Promise<number[]|null>}
 */
export async function pixelValues(cog, x, y, { fetchImpl, signal } = {}) {
  const level = cog.levels[0];
  const sy = level.pixelSizeY ?? level.pixelSize;
  const col = Math.floor((x - cog.originX) / level.pixelSize);
  const row = Math.floor((cog.originY - y) / sy);
  if (col < 0 || row < 0 || col >= level.width || row >= level.height) return null;
  const tx = Math.floor(col / level.tileWidth);
  const ty = Math.floor(row / level.tileHeight);
  const offset = (row - ty * level.tileHeight) * level.tileWidth + (col - tx * level.tileWidth);
  const values = [];
  for (let band = 0; band < bandCount(cog); band += 1) {
    const tile = await readBandTile(cog, 0, tx, ty, band, { fetchImpl, signal });
    const v = tile ? tile[offset] : Number.NaN;
    values.push(Number.isFinite(v) && !(cog.noData != null && v === cog.noData) ? v : Number.NaN);
  }
  return values;
}

/** Pixeltyp als Text ("8 Bit unsigned", "32 Bit float"). */
export const dataTypeName = ({ bits, sampleFormat }) => `${bits} Bit ${{ 2: 'signed', 3: 'float' }[sampleFormat] ?? 'unsigned'}`;
