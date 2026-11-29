/**
 * @file MeteoSchweiz-Niederschlagsradar (Open Data, Produkt PRECIP / "RZC"):
 * reine Funktionen ohne DOM und ohne Cesium.
 *
 * Datenquelle: STAC-Collection `ch.meteoschweiz.ogd-radar-precip` auf
 * data.geo.admin.ch (https://opendatadocs.meteoswiss.ch/de/d-radar-data).
 * Pro UTC-Tag gibt es ein Item `YYYYMMDD-ch`, dessen Assets ODIM-HDF5-Dateien
 * sind (`rzc<yy><ddd><HHMM><qq>.001.h5`, alle 5 Minuten).
 *
 * Raster laut Datei-Metadaten (ODIM `where`): 710 x 640 Zellen zu 1 km in
 * LV95 (schiefachsige Mercatorprojektion, Bessel 1841; entspricht EPSG:2056),
 * linke obere Ecke E 2'255'000 / N 1'480'000. Werte: Niederschlagsrate in
 * mm/h als Float64, NaN = keine Daten, 0 = kein Echo.
 * @module layers/meteoswissRadar/model
 */

import { wgs84ToLv95 } from '../../data/lv95.js';

export { wgs84ToLv95 };

const RAD = Math.PI / 180;

export const STAC_COLLECTION_URL =
  'https://data.geo.admin.ch/api/stac/v1/collections/ch.meteoschweiz.ogd-radar-precip';

/** Geometrie des Schweizer Radarkomposits (LV95, Meter). */
export const RADAR_GRID = Object.freeze({
  width: 710,
  height: 640,
  cellSize: 1000,
  eastMin: 2_255_000,
  northMax: 1_480_000,
});

/** Umschliessendes Rechteck des Rasters in WGS84 (Eckpunkte aus der Datei). */
export const RADAR_BOUNDS = Object.freeze({
  west: 2.6894,
  south: 43.619,
  east: 12.4623,
  north: 49.3744,
});

// ── ODIM-HDF5 lesen ─────────────────────────────────────────────────────────

async function inflate(bytes) {
  const stream = new Blob([bytes])
    .stream()
    .pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function indexOfBytes(haystack, needle, from = 0) {
  outer: for (let i = from; i <= haystack.length - needle.length; i += 1) {
    for (let j = 0; j < needle.length; j += 1)
      if (haystack[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

/**
 * Das Datenfeld aus einer MeteoSchweiz-ODIM-Datei holen, ohne HDF5-Bibliothek.
 *
 * Die Dateien legen `/dataset1/data1/data` als EINEN DEFLATE-komprimierten
 * Chunk ab (HDF5-Superblock v0, B-Baum v1). Statt den ganzen Objektbaum zu
 * lesen, wird der zlib-Strom gesucht und über den B-Baum-Eintrag abgesichert,
 * der auf ihn zeigt: dort stehen Chunk-Grösse (4 Byte), Filtermaske (4 Byte),
 * drei Chunk-Offsets (je 8 Byte) und dann die Adresse. Akzeptiert wird nur
 * ein Strom, der sich auf genau width x height Float64-Werte entpackt; alles
 * andere ist ein Fehler, kein stilles Raten.
 * @param {ArrayBuffer|Uint8Array} input Dateiinhalt.
 * @returns {Promise<Float64Array>} Zeilenweise von Nord nach Süd.
 */
export async function readOdimRainRate(input, grid = RADAR_GRID) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const signature = [0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 512 || signature.some((value, i) => bytes[i] !== value))
    throw new Error('Radar file is not HDF5');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const expected = grid.width * grid.height * 8;
  for (let offset = 0; offset < bytes.length - 2; offset += 1) {
    // zlib-Kopf: 0x78 gefolgt von einer der vier üblichen Stufen.
    if (bytes[offset] !== 0x78) continue;
    const level = bytes[offset + 1];
    if (level !== 0x01 && level !== 0x5e && level !== 0x9c && level !== 0xda)
      continue;
    const pointer = new Uint8Array(8);
    new DataView(pointer.buffer).setBigUint64(0, BigInt(offset), true);
    for (
      let at = indexOfBytes(bytes, pointer);
      at >= 32;
      at = indexOfBytes(bytes, pointer, at + 1)
    ) {
      const size = view.getUint32(at - 32, true);
      const filterMask = view.getUint32(at - 28, true);
      if (size < 16 || filterMask !== 0 || offset + size > bytes.length)
        continue;
      let raw;
      try {
        raw = await inflate(bytes.subarray(offset, offset + size));
      } catch {
        continue;
      }
      if (raw.length !== expected) continue;
      return decodeFloat64(raw, grid.width * grid.height);
    }
  }
  throw new Error('Radar file has an unexpected layout');
}

/**
 * Float64-Feld dekodieren. MeteoSchweiz schreibt Big-Endian; weil der
 * HDF5-Datentyp hier nicht gelesen wird, entscheidet die Plausibilität:
 * eine Niederschlagsrate ist 0, NaN oder liegt zwischen 0.001 und 10'000 mm/h.
 * Falsch herum gelesen entstehen Denormalzahlen um 1e-312.
 */
function decodeFloat64(raw, count) {
  const data = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const read = (littleEndian) => {
    const values = new Float64Array(count);
    let implausible = 0;
    for (let i = 0; i < count; i += 1) {
      const value = data.getFloat64(i * 8, littleEndian);
      values[i] = value;
      if (value !== 0 && !Number.isNaN(value) && !(value >= 1e-3 && value <= 1e4))
        implausible += 1;
    }
    return { values, implausible };
  };
  const big = read(false);
  if (big.implausible === 0) return big.values;
  const little = read(true);
  if (little.implausible === 0) return little.values;
  throw new Error('Radar values are out of range');
}

// ── Darstellung ─────────────────────────────────────────────────────────────

/** Klassen der Niederschlagsrate (mm/h), aufsteigend; darunter transparent. */
export const RAIN_CLASSES = Object.freeze([
  Object.freeze({ min: 0.1, rgb: [158, 202, 240], label: '0.1' }),
  Object.freeze({ min: 0.5, rgb: [104, 160, 235], label: '0.5' }),
  Object.freeze({ min: 1, rgb: [44, 104, 222], label: '1' }),
  Object.freeze({ min: 2, rgb: [28, 160, 96], label: '2' }),
  Object.freeze({ min: 4, rgb: [124, 206, 64], label: '4' }),
  Object.freeze({ min: 6, rgb: [246, 232, 62], label: '6' }),
  Object.freeze({ min: 10, rgb: [250, 176, 44], label: '10' }),
  Object.freeze({ min: 20, rgb: [240, 96, 36], label: '20' }),
  Object.freeze({ min: 40, rgb: [218, 34, 44], label: '40' }),
  Object.freeze({ min: 60, rgb: [176, 36, 150], label: '60' }),
  Object.freeze({ min: 100, rgb: [248, 236, 250], label: '100' }),
]);

/** Index der Klasse für einen Wert, -1 = trocken oder keine Daten. */
export function rainClassIndex(value) {
  if (!(value >= RAIN_CLASSES[0].min)) return -1; // fängt auch NaN ab
  let index = 0;
  while (
    index + 1 < RAIN_CLASSES.length &&
    value >= RAIN_CLASSES[index + 1].min
  )
    index += 1;
  return index;
}

/** Anzahl nasser Zellen (≈ km²) und höchste Rate eines Komposits. */
export function rainStats(values) {
  let wetCells = 0;
  let maxRate = 0;
  for (let i = 0; i < values.length; i += 1) {
    const value = values[i];
    if (value >= RAIN_CLASSES[0].min) {
      wetCells += 1;
      if (value > maxRate) maxRate = value;
    }
  }
  return { wetCells, maxRate };
}

/**
 * Eine Web-Mercator-Kachel (XYZ, y = 0 im Norden) aus dem Radarraster malen.
 *
 * Je Pixel: Kachelkoordinate -> WGS84 -> LV95 -> Rasterzelle (nächster
 * Nachbar, die 1-km-Zellen bleiben erkennbar). Ab Stufe 4 wird die Projektion
 * nur auf einem 8-Pixel-Gitter streng gerechnet und dazwischen bilinear
 * interpoliert; der Fehler liegt dort weit unter einer Zelle.
 * @returns {Uint8ClampedArray|null} RGBA, oder null für eine leere Kachel.
 */
export function paintRainTile(values, x, y, level, size = 256, grid = RADAR_GRID) {
  const n = 2 ** level;
  const lonAt = (px) => ((x + px / size) / n) * 360 - 180;
  const latAt = (py) =>
    Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + py / size)) / n))) / RAD;
  const step = level >= 4 ? 8 : 1;
  const nodes = Math.ceil(size / step) + 1;
  const eastAt = new Float64Array(nodes * nodes);
  const northAt = new Float64Array(nodes * nodes);
  let touches = false;
  const eastMax = grid.eastMin + grid.width * grid.cellSize;
  const northMin = grid.northMax - grid.height * grid.cellSize;
  for (let r = 0; r < nodes; r += 1) {
    const lat = latAt(r * step + 0.5);
    for (let c = 0; c < nodes; c += 1) {
      const [east, north] = wgs84ToLv95(lonAt(c * step + 0.5), lat);
      eastAt[r * nodes + c] = east;
      northAt[r * nodes + c] = north;
      if (
        east >= grid.eastMin - grid.cellSize * step &&
        east <= eastMax + grid.cellSize * step &&
        north >= northMin - grid.cellSize * step &&
        north <= grid.northMax + grid.cellSize * step
      )
        touches = true;
    }
  }
  if (!touches && level >= 4) return null;
  const rgba = new Uint8ClampedArray(size * size * 4);
  let painted = false;
  for (let py = 0; py < size; py += 1) {
    const r = Math.floor(py / step);
    const fy = (py - r * step) / step;
    for (let px = 0; px < size; px += 1) {
      const c = Math.floor(px / step);
      const fx = (px - c * step) / step;
      const i00 = r * nodes + c;
      const i10 = i00 + 1;
      const i01 = i00 + nodes;
      const i11 = i01 + 1;
      const east =
        (eastAt[i00] * (1 - fx) + eastAt[i10] * fx) * (1 - fy) +
        (eastAt[i01] * (1 - fx) + eastAt[i11] * fx) * fy;
      const north =
        (northAt[i00] * (1 - fx) + northAt[i10] * fx) * (1 - fy) +
        (northAt[i01] * (1 - fx) + northAt[i11] * fx) * fy;
      const col = Math.floor((east - grid.eastMin) / grid.cellSize);
      const row = Math.floor((grid.northMax - north) / grid.cellSize);
      if (col < 0 || col >= grid.width || row < 0 || row >= grid.height)
        continue;
      const index = rainClassIndex(values[row * grid.width + col]);
      if (index < 0) continue;
      const [red, green, blue] = RAIN_CLASSES[index].rgb;
      const o = (py * size + px) * 4;
      rgba[o] = red;
      rgba[o + 1] = green;
      rgba[o + 2] = blue;
      rgba[o + 3] = 235;
      painted = true;
    }
  }
  return painted ? rgba : null;
}

// ── STAC ────────────────────────────────────────────────────────────────────

/** Item-ID der Collection für einen UTC-Tag: `YYYYMMDD-ch`. */
export function stacItemId(date) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}-ch`;
}

const RZC_NAME = /^rzc(\d{2})(\d{3})(\d{2})(\d{2})[a-z0-9]{2}\.001\.h5$/i;

/** Messzeit (Ende des 5-Minuten-Intervalls, UTC) aus dem Dateinamen. */
export function rzcTime(name) {
  const match = RZC_NAME.exec(String(name));
  if (!match) return null;
  const [, yy, doy, hh, mm] = match.map(Number);
  if (doy < 1 || doy > 366 || hh > 23 || mm > 59) return null;
  return new Date(Date.UTC(2000 + yy, 0, doy, hh, mm));
}

/**
 * Alle PRECIP-Assets eines STAC-Items, nach Messzeit aufsteigend.
 * @returns {Array<{name: string, href: string, time: Date}>}
 */
export function rzcAssets(item) {
  const assets = [];
  for (const [name, asset] of Object.entries(item?.assets || {})) {
    const time = rzcTime(name);
    if (time && typeof asset?.href === 'string')
      assets.push({ name, href: asset.href, time });
  }
  return assets.sort((left, right) => left.time - right.time);
}

/** Das jüngste PRECIP-Asset eines STAC-Items, oder null. */
export function latestRzcAsset(item) {
  return rzcAssets(item).at(-1) ?? null;
}

/**
 * Der Eintrag, dessen Zeit `ms` am nächsten liegt (Einträge mit `time`).
 * @returns {object|null} null bei leerer Liste.
 */
export function nearestByTime(entries, ms) {
  let best = null;
  let bestGap = Infinity;
  for (const entry of entries || []) {
    const gap = Math.abs(entry.time - ms);
    if (gap < bestGap) {
      best = entry;
      bestGap = gap;
    }
  }
  return best;
}

/** STAC hält die Radardaten als rollendes Fenster von 14 Tagen vor. */
export const RADAR_ARCHIVE_MS = 14 * 86_400_000;
/** Ein Komposit gilt für einen Zeitpunkt, wenn es höchstens so weit entfernt ist. */
export const RADAR_MAX_GAP_MS = 20 * 60_000;
