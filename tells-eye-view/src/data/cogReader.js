/**
 * @file Schlanker Leser für Cloud Optimized GeoTIFFs (COG) über HTTP-Range,
 * ohne Zusatzbibliothek.
 *
 * Bewusst auf das Profil beschränkt, das swisstopo für die Raster der
 * Spezialbefliegungen ausliefert (per `gdalinfo` geprüft): gekachelt, 8 Bit,
 * JPEG-komprimiert (Grau, YCbCr oder 4 Bänder RGBN) mit gemeinsamen
 * JPEG-Tabellen, interne 1-Bit-Maske (DEFLATE) und Übersichten; klassisches
 * TIFF oder BigTIFF, beide Byte-Reihenfolgen. 1- und 3-Band-Kacheln dekodiert
 * der Browser; 4-Band-Kacheln (RGBN, ab 2026) `jpegDecoder.js`, weil der
 * Browser 4 Komponenten als CMYK liest.
 *
 * Verlustfrei komprimierte 8-Bit-Bilder (DEFLATE/LZW/keine, Predictor 1 oder
 * 2, 1/3/4 Bänder pixelweise verschachtelt) dekodiert `readCogTile` selbst;
 * so liefert swisstopo z.B. das Quick-DOP ram-2025-05-19t12570000 (Upload
 * 30.11.2026, DEFLATE + Predictor 2), und so stellt swisstopo ab Dezember
 * 2026 auch die 4-Band-Mosaike `…-rgbn-mosaic.tif` um (DEFLATE + Predictor 2
 * statt JPEG): verlustfrei, gut für die Darstellung NRG. Ohne interne Maske
 * gilt ein Pixel, dessen Bänder alle den NoData-Wert haben, als leer.
 *
 * 16-Bit-Bilder ebenso, gestreckt auf 8 Bit (Streckung je Band vom Aufrufer):
 * die DOP der ADS-Streifen `…-nrgb-16bit.tif` (GLAMOS, 4 × UInt16 NIR-R-G-B,
 * LZW, Predictor 1, interne Maske; per `gdalinfo` geprüft).
 *
 * Höhenraster (DSM-Raster: Float32, LZW, NoData −3.4e38; per Tag-Lesung
 * geprüft) liest `readCogRaster` als Werte statt als Bild: unkomprimiert,
 * LZW oder Deflate, Predictor 1, 2 oder 3, 8/16/32 Bit, ein Band.
 *
 * Alles andere (Streifen statt Kacheln, getrennte Bänder, viele Bänder, 64 Bit,
 * keine Übersichten …) liest `chunkTiff.js` und bietet es in derselben Form an:
 * Stufen mit `virtual`. Was auch dort nicht geht (ZSTD, LERC, gedrehte Bilder),
 * wird mit einer klaren Fehlermeldung abgelehnt statt falsch dargestellt.
 *
 * Georeferenz: ModelPixelScale + ModelTiepoint (achsparallel), wie GDAL sie
 * für projizierte Raster schreibt, oder eine achsparallele ModelTransformation;
 * ohne eigene Angabe ein World-File (worldFile.js).
 * @module data/cogReader
 */

import { decodeJpeg } from './jpegDecoder.js';
import { decodeTiffLzw } from './tiffLzw.js';
import { fetchRange, inflate, stripChunks, virtualLevels } from './chunkTiff.js';
import { worldFrame } from './worldFile.js';

/** Kompressionen, die `readCogRaster` liest (keine, LZW, Deflate). */
const VALUE_COMPRESSIONS = new Set([1, 5, 8, 32946]);
/** Gleitkommawerte ab diesem Betrag gelten als NoData (siehe readCogRaster). */
export const MAX_FLOAT_DATA = 1e30;

/** Plausible Geländehöhen in m (tiefster/höchster Punkt der Erde mit Reserve). */
export const PLAUSIBLE_HEIGHTS = Object.freeze([-1000, 10000]);

/**
 * Unplausible Höhen eines Höhenrasters als NoData (NaN) markieren, in place.
 * Fehlerhaft gerechnete Übersichten (NoData mitgemittelt) enthalten Werte wie
 * ±1e29, die kein Gelände sein können.
 * @param {Float32Array} values
 * @returns {Float32Array} dieselben Werte
 */
export function maskImplausibleHeights(values, [min, max] = PLAUSIBLE_HEIGHTS) {
  for (let i = 0; i < values.length; i += 1) {
    const value = values[i];
    if (value < min || value > max) values[i] = Number.NaN;
  }
  return values;
}

/**
 * Bandzuordnungen für 4-Band-COGs (R, G, B, NIR), je Bildkanal R, G, B.
 * `nrg` ist der Falschfarben-Infrarot-Standard: NIR → Rot, Rot → Grün,
 * Grün → Blau. 1- und 3-Band-COGs zeigen immer ihre eigenen Farben.
 */
export const COG_BAND_MAPS = Object.freeze({
  rgb: Object.freeze([0, 1, 2]),
  nrg: Object.freeze([3, 0, 1]),
});

/**
 * Dasselbe für 4-Band-COGs mit NIR als Band 1 (NRGB): die 16-Bit-DOP der
 * ADS-Streifen (`…-nrgb-16bit.tif`: NIR, Rot, Grün, Blau).
 */
export const COG_BAND_MAPS_NRGB = Object.freeze({
  rgb: Object.freeze([1, 2, 3]),
  nrg: Object.freeze([0, 1, 2]),
});

const HEAD_BYTES = 192 * 1024;
const BLOCK_BYTES = 128 * 1024;
const TYPE_SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 16: 8, 17: 8, 18: 8 };

const TAG = Object.freeze({
  subfileType: 254,
  width: 256,
  height: 257,
  bitsPerSample: 258,
  compression: 259,
  photometric: 262,
  samplesPerPixel: 277,
  stripOffsets: 273,
  rowsPerStrip: 278,
  stripByteCounts: 279,
  colorMap: 320,
  extraSamples: 338,
  modelTransformation: 34264,
  tileWidth: 322,
  tileHeight: 323,
  tileOffsets: 324,
  tileByteCounts: 325,
  planar: 284,
  predictor: 317,
  jpegTables: 347,
  sampleFormat: 339,
  pixelScale: 33550,
  tiepoint: 33922,
  dateTime: 306,
  geoKeys: 34735,
  geoDoubles: 34736,
  geoAscii: 34737,
  gdalNoData: 42113,
});

/** GeoKey GTRasterType: 1 = PixelIsArea, 2 = PixelIsPoint. */
const RASTER_TYPE_KEY = 1025;
/** GeoKey: EPSG-Code des projizierten bzw. geografischen Systems. */
const PROJECTED_CS_KEY = 3072;
const GEOGRAPHIC_CS_KEY = 2048;

/**
 * EPSG-Code aus dem GeoKeyDirectory (GeoTIFF 1.1, OGC 19-008r4): das
 * projizierte System, sonst das geografische; null ohne Angabe (oder
 * "benutzerdefiniert", 32767).
 * @param {number[]|undefined} keys Werte des Tags 34735 (SHORT).
 */
export function epsgFromGeoKeys(keys) {
  if (!Array.isArray(keys) || keys.length < 4) return null;
  const count = keys[3];
  const found = {};
  for (let i = 0; i < count; i += 1) {
    const at = 4 + i * 4;
    if (at + 3 >= keys.length) break;
    const [id, location, , value] = keys.slice(at, at + 4);
    // Nur Werte direkt im Verzeichnis (Location 0); die EPSG-Codes stehen so.
    if (location === 0) found[id] = value;
  }
  const code = found[PROJECTED_CS_KEY] ?? found[GEOGRAPHIC_CS_KEY] ?? null;
  return code && code !== 32767 ? code : null;
}

/**
 * EPSG-Code auch für benutzerdefinierte Systeme (32767), wie sie Esri/FME
 * für LV95 oft schreiben: ohne Code, aber mit Zitat "CH1903+ / LV95" bzw.
 * mit den Parametern (Hotine Oblique Mercator, Falsch-Ost 2 600 000 /
 * Falsch-Nord 1 200 000). Erkannt werden LV95 (2056) und LV03 (21781);
 * sonst wie epsgFromGeoKeys.
 * @param {number[]|undefined} keys Tag 34735 (GeoKeyDirectory)
 * @param {number[]|undefined} doubles Tag 34736 (GeoDoubleParams)
 * @param {number[]|undefined} asciiBytes Tag 34737 (GeoAsciiParams, Bytes)
 */
export function epsgFromGeoTiff(keys, doubles = [], asciiBytes = []) {
  const direct = epsgFromGeoKeys(keys);
  if (direct || !Array.isArray(keys) || keys.length < 4) return direct;
  const entries = new Map();
  for (let i = 0; i < keys[3]; i += 1) {
    const at = 4 + i * 4;
    if (at + 3 >= keys.length) break;
    entries.set(keys[at], { location: keys[at + 1], count: keys[at + 2], value: keys[at + 3] });
  }
  const ascii = asciiBytes?.length ? String.fromCharCode(...Array.from(asciiBytes, Number)) : '';
  const text = (id) => {
    const entry = entries.get(id);
    return entry?.location === TAG.geoAscii ? ascii.slice(entry.value, entry.value + entry.count) : '';
  };
  const number = (id) => {
    const entry = entries.get(id);
    if (!entry) return Number.NaN;
    return entry.location === TAG.geoDoubles ? Number(doubles?.[entry.value]) : entry.location === 0 ? entry.value : Number.NaN;
  };
  // GTCitation (1026), PCSCitation (3073), GeogCitation (2049).
  const citation = `${text(1026)} ${text(3073)} ${text(2049)}`.toUpperCase();
  if (/LV95|EPSG\D{0,3}2056\b/.test(citation)) return 2056;
  if (/LV03|EPSG\D{0,3}21781\b/.test(citation)) return 21781;
  const near = (a, b, tolerance = 1) => Math.abs(a - b) < tolerance;
  // Falsch-Ost/-Nord (3082/3083), Zentrum Länge (3088, sonst Ursprung 3080).
  const east = number(3082);
  const north = number(3083);
  const lon = Number.isFinite(number(3088)) ? number(3088) : number(3080);
  if (near(east, 2600000) && near(north, 1200000)) return 2056;
  if (near(east, 600000) && near(north, 200000) && near(lon, 7.4395833, 0.001)) return 21781;
  return null;
}

/** Bytes der Datei, blockweise nachgeladen und gemerkt (nur für den Kopf). */
function createByteSource(fetchImpl, url) {
  const blocks = []; // { start, bytes }
  async function read(offset, length, signal) {
    for (const block of blocks) {
      if (offset >= block.start && offset + length <= block.start + block.bytes.length)
        return block.bytes.subarray(offset - block.start, offset - block.start + length);
    }
    const want = Math.max(length, offset === 0 ? HEAD_BYTES : BLOCK_BYTES);
    const bytes = await fetchRange(fetchImpl, url, offset, want, signal);
    if (bytes.length < length) throw new Error('COG is truncated');
    // Ein Server ohne Teilabrufe hat schon die ganze Datei geschickt: behalten.
    if (offset === 0 && bytes.buffer.byteLength > want) read.whole = new Uint8Array(bytes.buffer);
    blocks.push({ start: offset, bytes: read.whole ?? bytes });
    return bytes.subarray(0, length);
  }
  read.whole = null;
  return read;
}

/** Ein Stück der geöffneten Datei. */
const bytesAt = (cog, fetchImpl, start, length, signal) =>
  cog.whole ? Promise.resolve(cog.whole.subarray(start, start + length)) : fetchRange(fetchImpl, cog.url, start, length, signal);

/** Ob die Kacheln dieses Bilds der direkte Weg unten liest (sonst chunkTiff.js). */
function isPlainCogImage({ tileWidth, offsets, counts, compression, bits, samples, planar, predictor, sampleFormat }) {
  if (!tileWidth || !offsets || !counts || (samples > 1 && planar !== 1)) return false;
  if (compression === 7) return bits === 8 && [1, 3, 4].includes(samples);
  if (!VALUE_COMPRESSIONS.has(compression)) return false;
  if (samples === 1) return [8, 16, 32].includes(bits) && !(bits === 16 && sampleFormat === 3) && !(bits === 32 && predictor === 2);
  return [3, 4].includes(samples) && (bits === 8 || (bits === 16 && sampleFormat === 1)) && predictor !== 3;
}

/** Ist auch die gröbste Stufe grösser, entstehen weitere (chunkTiff.js). */
const NO_OVERVIEW_PIXELS = 2048;
/** So viele Bytes darf die gröbste gerechnete Übersicht kosten (über das Netz). */
export const OVERVIEW_BYTES = 100 * 1024 * 1024;

/** Lage laut Datei: { scaleX, scaleY, originX, originY }, oder null ohne Angabe. */
function frameOf(tags, half) {
  const scale = tags.get(TAG.pixelScale);
  const tie = tags.get(TAG.tiepoint);
  const matrix = tags.get(TAG.modelTransformation);
  if (scale && tie?.length >= 6 && scale[0] > 0 && scale[1] > 0)
    return { scaleX: scale[0], scaleY: scale[1], originX: tie[3] - (tie[0] + half) * scale[0], originY: tie[4] + (tie[1] + half) * scale[1] };
  if (matrix?.length >= 8) {
    const [a, b, , c, d, e, , f] = matrix;
    if (a > 0 && e < 0 && Math.abs(b) <= a * 1e-6 && Math.abs(d) <= a * 1e-6) return { scaleX: a, scaleY: -e, originX: c - half * a, originY: f - half * e };
  }
  if (matrix || tie) throw Object.assign(new Error('COG has no axis-aligned georeference'), { code: 'rotated' });
  return null;
}

/** Farbtabelle (Tag 320, 16 Bit je Kanal) als r, g, b je Wert, oder null. */
function paletteOf(tags) {
  const map = tags.get(TAG.colorMap);
  if (tags.get(TAG.photometric)?.[0] !== 3 || !map?.length) return null;
  const size = map.length / 3;
  // Manche Programme schreiben nur 8 Bit.
  const shift = map.some((value) => value > 255) ? 8 : 0;
  return Uint8Array.from({ length: map.length }, (_, i) => map[(i % 3) * size + Math.floor(i / 3)] >> shift);
}

/**
 * Kopf eines COG lesen.
 * @param {string} url Adresse der Datei.
 * @param {{fetchImpl?: typeof fetch, signal?: AbortSignal, worldFile?: number[]|(() => Promise<number[]|null>)|null, overviewBytes?: number}} [options]
 *   `worldFile`: Lage für eine Datei ohne eigene (worldFile.js), nur dann gefragt
 * @returns {Promise<object>} Beschreibung mit `levels` (feinste zuerst).
 */
export async function openCog(url, { fetchImpl = (...a) => globalThis.fetch(...a), signal, worldFile = null, overviewBytes = OVERVIEW_BYTES } = {}) {
  const read = createByteSource(fetchImpl, url);
  const head = await read(0, 16, signal);
  const little = head[0] === 0x49 && head[1] === 0x49;
  if (!little && !(head[0] === 0x4d && head[1] === 0x4d))
    throw new Error('Not a TIFF file');
  const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view(head).getUint16(2, little);
  const big = magic === 43;
  if (!big && magic !== 42) throw new Error('Not a TIFF file');
  const u64 = (dv, at) => Number(dv.getBigUint64(at, little));
  let next = big ? u64(view(head), 8) : view(head).getUint32(4, little);

  const readValues = async (type, count, valueField, valueOffset) => {
    const size = (TYPE_SIZE[type] || 0) * count;
    if (!size) return [];
    const inline = size <= (big ? 8 : 4);
    const dv = view(inline ? valueField : await read(valueOffset, size, signal));
    const out = new Array(count);
    for (let i = 0; i < count; i += 1) {
      const at = i * TYPE_SIZE[type];
      if (type === 3) out[i] = dv.getUint16(at, little);
      else if (type === 4) out[i] = dv.getUint32(at, little);
      else if (type === 16) out[i] = u64(dv, at);
      else if (type === 12) out[i] = dv.getFloat64(at, little);
      else out[i] = dv.getUint8(at);
    }
    return out;
  };

  const directories = [];
  for (let guard = 0; next && guard < 64; guard += 1) {
    const countBytes = big ? 8 : 2;
    const entrySize = big ? 20 : 12;
    const count = big
      ? u64(view(await read(next, 8, signal)), 0)
      : view(await read(next, 2, signal)).getUint16(0, little);
    const table = await read(next + countBytes, count * entrySize + (big ? 8 : 4), signal);
    const dv = view(table);
    const tags = new Map();
    for (let i = 0; i < count; i += 1) {
      const at = i * entrySize;
      const tag = dv.getUint16(at, little);
      if (!Object.values(TAG).includes(tag)) continue;
      const type = dv.getUint16(at + 2, little);
      const n = big ? u64(dv, at + 4) : dv.getUint32(at + 4, little);
      const fieldAt = at + (big ? 12 : 8);
      const field = table.subarray(fieldAt, fieldAt + (big ? 8 : 4));
      const offset = big ? u64(dv, fieldAt) : dv.getUint32(fieldAt, little);
      // Die JPEG-Tabellen bleiben Bytes; alles andere sind Zahlen.
      tags.set(
        tag,
        tag === TAG.jpegTables
          ? Uint8Array.from(await readValues(7, n, field, offset))
          : await readValues(type, n, field, offset),
      );
    }
    directories.push(tags);
    next = big
      ? u64(dv, count * entrySize)
      : dv.getUint32(count * entrySize, little);
  }
  if (!directories.length) throw new Error('COG has no image');

  const describe = (tags) => ({
    width: tags.get(TAG.width)?.[0],
    height: tags.get(TAG.height)?.[0],
    tileWidth: tags.get(TAG.tileWidth)?.[0],
    tileHeight: tags.get(TAG.tileHeight)?.[0],
    offsets: tags.get(TAG.tileOffsets),
    counts: tags.get(TAG.tileByteCounts),
    compression: tags.get(TAG.compression)?.[0] ?? 1,
    bits: tags.get(TAG.bitsPerSample)?.[0] ?? 1,
    samples: tags.get(TAG.samplesPerPixel)?.[0] ?? 1,
    predictor: tags.get(TAG.predictor)?.[0] ?? 1,
    planar: tags.get(TAG.planar)?.[0] ?? 1,
    sampleFormat: tags.get(TAG.sampleFormat)?.[0] ?? 1,
    jpegTables: tags.get(TAG.jpegTables) || null,
    isMask: ((tags.get(TAG.subfileType)?.[0] ?? 0) & 4) !== 0,
    isReduced: ((tags.get(TAG.subfileType)?.[0] ?? 0) & 1) !== 0,
    photometric: tags.get(TAG.photometric)?.[0] ?? 1,
    // 1 und 2: Deckkraft; 0 (z.B. NIR) sagt nichts.
    alpha: [1, 2].includes(tags.get(TAG.extraSamples)?.at(-1)),
    stripOffsets: tags.get(TAG.stripOffsets),
    stripCounts: tags.get(TAG.stripByteCounts),
    rowsPerStrip: tags.get(TAG.rowsPerStrip)?.[0],
  });
  const chunksOf = (image) => (image.tileWidth ? { ...image, chunkWidth: image.tileWidth, chunkHeight: image.tileHeight } : stripChunks(image));
  const all = directories.map(describe);
  // Weitere Seiten eines mehrseitigen TIFF sind keine Übersichten.
  const first = all.find((entry) => !entry.isMask);
  const isOverview = (entry) => entry.isReduced || (entry.width < first.width && Math.abs(entry.width / entry.height / (first.width / first.height) - 1) < 0.05);
  const images = all.filter((entry) => !entry.isMask && (entry === first || isOverview(entry)));
  const masks = all.filter((entry) => entry.isMask);
  for (const image of images) {
    if (!isPlainCogImage(image)) continue;
    image.mask =
      masks.find(
        (mask) =>
          mask.width === image.width &&
          mask.height === image.height &&
          mask.tileWidth === image.tileWidth &&
          mask.offsets &&
          (mask.compression === 8 || mask.compression === 32946) &&
          mask.bits === 1,
      ) || null;
  }
  images.sort((left, right) => right.width - left.width);

  const full = images[0];
  // PixelIsPoint (z.B. Copernicus DEM): der Bezugspunkt ist die Zellmitte,
  // nicht die Ecke – wie GDAL um eine halbe Zelle versetzen.
  const geoKeys = directories[0].get(TAG.geoKeys);
  let half = 0;
  for (let i = 4; geoKeys && i + 3 < geoKeys.length; i += 4)
    if (geoKeys[i] === RASTER_TYPE_KEY && geoKeys[i + 1] === 0 && geoKeys[i + 3] === 2) half = 0.5;
  let frame = frameOf(directories[0], half);
  let world = null;
  if (!frame) {
    world = typeof worldFile === 'function' ? await worldFile() : worldFile;
    if (!world) throw Object.assign(new Error('COG has no axis-aligned georeference'), { code: 'no-georeference' });
    frame = worldFrame(world);
    if (!frame) throw Object.assign(new Error('COG has no axis-aligned georeference'), { code: 'rotated' });
  }
  // GDAL_NODATA ist Text (ASCII-Bytes).
  const noDataBytes = directories[0].get(TAG.gdalNoData);
  const noDataText = noDataBytes
    ? String.fromCharCode(...noDataBytes.filter((byte) => byte !== 0)).trim()
    : '';
  const noDataNumber = noDataText === '' ? null : Number(noDataText);
  const noData = Number.isFinite(noDataNumber) ? noDataNumber : null;
  const file = { url, little, noData, whole: read.whole };
  const maskOf = (image) => {
    const mask = masks.find((entry) => entry.width === image.width && entry.height === image.height);
    return mask && mask.bits === 1 && [1, 5, 8, 32946, 32773].includes(mask.compression) ? chunksOf(mask) : null;
  };
  const levels = images.flatMap((image) => (isPlainCogImage(image) ? [image] : virtualLevels(chunksOf(image), file, { mask: maskOf(image) })));
  const coarsest = images.at(-1);
  if (Math.max(coarsest.width, coarsest.height) > NO_OVERVIEW_PIXELS)
    levels.push(...virtualLevels(chunksOf(coarsest), file, { mask: maskOf(coarsest), own: false, overviews: overviewBytes }));
  return {
    url,
    little,
    whole: read.whole,
    layout: full.tileWidth ? 'tiles' : 'strips',
    worldFile: world,
    palette: paletteOf(directories[0]),
    width: full.width,
    height: full.height,
    // Linke obere Ecke des Pixels (0,0) und Pixelgrösse in Karteneinheiten.
    originX: frame.originX,
    originY: frame.originY,
    pixelSize: frame.scaleX,
    samples: full.samples,
    bits: levels[0].bits,
    sampleFormat: full.sampleFormat,
    compression: full.compression,
    noData,
    // Koordinatensystem laut GeoKeys (z.B. 2056 für LV95), null ohne Angabe.
    // TIFF-Tag DateTime "YYYY:MM:DD HH:MM:SS" (falls geschrieben), sonst null.
    dateTime: directories[0].get(TAG.dateTime) ? String.fromCharCode(...Array.from(directories[0].get(TAG.dateTime), Number).filter((byte) => byte !== 0)).trim() || null : null,
    epsg: epsgFromGeoTiff(directories[0].get(TAG.geoKeys), directories[0].get(TAG.geoDoubles), directories[0].get(TAG.geoAscii)),
    levels: levels.map((image) => ({
      ...image,
      // Pixelgrösse dieser Stufe (Übersichten sind gerundet verkleinert).
      pixelSize: (frame.scaleX * full.width) / image.width,
      pixelSizeY: (frame.scaleY * full.height) / image.height,
    })),
  };
}

/** Bits der Maske einer Kachel (1 = gültig), oder null ohne Maske. */
async function readMaskBits(cog, level, index, fetchImpl, signal) {
  const size = level.mask?.counts[index] || 0;
  if (!level.mask) return null;
  if (!size) return new Uint8Array(0); // Maske leer: nichts gültig
  const bytes = await bytesAt(cog, fetchImpl, level.mask.offsets[index], size, signal);
  return inflate(bytes);
}

/** Predictor 3 (Gleitkomma) rückgängig machen; Ergebnis in Big-Endian. */
function undoFloatPredictor(bytes, width, height, bytesPerSample) {
  const rowBytes = width * bytesPerSample;
  const out = new Uint8Array(bytes.length);
  for (let y = 0; y < height; y += 1) {
    const row = bytes.subarray(y * rowBytes, (y + 1) * rowBytes);
    for (let i = 1; i < rowBytes; i += 1) row[i] = (row[i] + row[i - 1]) & 0xff;
    for (let x = 0; x < width; x += 1)
      for (let b = 0; b < bytesPerSample; b += 1)
        out[y * rowBytes + x * bytesPerSample + b] = row[b * width + x];
  }
  return out;
}

/**
 * Eine Kachel eines einbandigen Werte-Rasters (z.B. DSM, Float32) lesen.
 * NoData und Maske werden NaN.
 * @param {object} cog Ergebnis von `openCog`.
 * @param {number} levelIndex Stufe (0 = volle Auflösung).
 * @returns {Promise<Float32Array|null>} tileWidth x tileHeight Werte, oder
 *   null für eine leere (nicht gespeicherte) Kachel.
 */
export async function readCogRaster(cog, levelIndex, tileX, tileY, { fetchImpl = (...a) => globalThis.fetch(...a), signal } = {}) {
  const level = cog.levels[levelIndex];
  if (!VALUE_COMPRESSIONS.has(level.compression) || level.samples !== 1)
    throw new Error(`COG is not a single-band value raster (compression ${level.compression}, ${level.samples} bands)`);
  if (level.virtual) {
    const { values, valid } = await level.virtual.read(tileX, tileY, { fetchImpl, signal });
    const isNoData = noDataTest(cog.noData, level.sampleFormat);
    return Float32Array.from(values, (value, i) => (valid[i] && !isNoData(value) ? value : Number.NaN));
  }
  const across = Math.ceil(level.width / level.tileWidth);
  const index = tileY * across + tileX;
  const size = level.counts[index];
  if (!size) return null;
  const pixels = level.tileWidth * level.tileHeight;
  const bytesPerSample = level.bits / 8;
  const [raw, maskBits] = await Promise.all([
    bytesAt(cog, fetchImpl, level.offsets[index], size, signal),
    readMaskBits(cog, level, index, fetchImpl, signal),
  ]);
  let bytes =
    level.compression === 5
      ? decodeTiffLzw(raw, pixels * bytesPerSample)
      : level.compression === 1
        ? raw
        : await inflate(raw);
  if (bytes.length < pixels * bytesPerSample)
    throw new Error('COG tile is truncated');
  let little = cog.little;
  if (level.predictor === 3) {
    bytes = undoFloatPredictor(
      Uint8Array.from(bytes.subarray(0, pixels * bytesPerSample)),
      level.tileWidth,
      level.tileHeight,
      bytesPerSample,
    );
    little = false;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, pixels * bytesPerSample);
  const values = new Float32Array(pixels);
  const read =
    level.sampleFormat === 3 && level.bits === 32
      ? (at) => view.getFloat32(at, little)
      : level.sampleFormat === 3 && level.bits === 64
        ? (at) => view.getFloat64(at, little)
        : level.bits === 16
          ? level.sampleFormat === 2
            ? (at) => view.getInt16(at, little)
            : (at) => view.getUint16(at, little)
          : level.bits === 32
            ? level.sampleFormat === 2
              ? (at) => view.getInt32(at, little)
              : (at) => view.getUint32(at, little)
            : (at) => view.getUint8(at);
  for (let i = 0; i < pixels; i += 1) values[i] = read(i * bytesPerSample);
  if (level.predictor === 2) {
    // Waagrechte Differenzen (Ganzzahlen): je Zeile aufsummieren, bei 8 und
    // 16 Bit mit Überlauf im Zahlentyp (−1 steht in UInt16 als 65535).
    const signed = level.sampleFormat === 2;
    const wrap = level.bits === 16 ? (signed ? (v) => (v << 16) >> 16 : (v) => v & 0xffff) : level.bits === 8 ? (signed ? (v) => (v << 24) >> 24 : (v) => v & 0xff) : (v) => v;
    for (let y = 0; y < level.tileHeight; y += 1)
      for (let x = 1; x < level.tileWidth; x += 1)
        values[y * level.tileWidth + x] = wrap(values[y * level.tileWidth + x] + values[y * level.tileWidth + x - 1]);
  }
  const isNoData = noDataTest(cog.noData, level.sampleFormat);
  const rowBytes = Math.ceil(level.tileWidth / 8);
  for (let y = 0; y < level.tileHeight; y += 1) {
    for (let x = 0; x < level.tileWidth; x += 1) {
      const i = y * level.tileWidth + x;
      const masked =
        maskBits &&
        !(maskBits.length && (maskBits[y * rowBytes + (x >> 3)] >> (7 - (x & 7))) & 1);
      if (masked || !Number.isFinite(values[i]) || isNoData(values[i]))
        values[i] = Number.NaN;
    }
  }
  return values;
}

/** Prüft einen Wert auf NoData, laut Datei und bei Gleitkomma nach Betrag. */
function noDataTest(noData, sampleFormat) {
  // Als Float32 gespeichert ist auch ein NoData wie −9999.9 gerundet.
  const stored = noData === null ? null : Math.fround(noData);
  // Float32-NoData (−3.4e38) relativ vergleichen; Ganzzahlen exakt.
  const isDeclared =
    noData === null
      ? () => false
      : Math.abs(noData) > 1e30
        ? (value) => Math.abs(value - noData) <= Math.abs(noData) * 1e-6
        : (value) => value === noData || value === stored;
  // Gleitkomma-Raster: Beträge ab 1e30 sind nie Messwerte. Sie entstehen in
  // Übersichten, die NoData (−3.4e38) mitgemittelt haben (z.B. −1.3e38,
  // +2.8e37 in einzelnen GLAMOS-DSM 2026), und gelten deshalb als NoData.
  return sampleFormat === 3 ? (value) => isDeclared(value) || Math.abs(value) >= MAX_FLOAT_DATA : isDeclared;
}

/** Eine Kachel aus chunkTiff.js: Werte und Gültigkeit (Bild, Maske, NoData in allen Bändern). */
async function readVirtualSamples(cog, level, tileX, tileY, options) {
  const { values, valid } = await level.virtual.read(tileX, tileY, options);
  const present = noDataValidity(values, level.samples, cog.noData);
  if (present) for (let i = 0; i < valid.length; i += 1) valid[i] &= present[i];
  return { values, valid };
}

/** 4-Band-Kachel mit dem eigenen Decoder: gewählte Bänder → RGB, Alpha 255. */
function decodeFourBandTile(parts, level, bands) {
  const stream = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    stream.set(part, at);
    at += part.length;
  }
  const decoded = decodeJpeg(stream);
  if (decoded.components !== 4)
    throw new Error(`Unsupported COG tile (${decoded.components} JPEG components)`);
  const [r, g, b] = COG_BAND_MAPS[bands] || COG_BAND_MAPS.rgb;
  const rgba = new Uint8ClampedArray(level.tileWidth * level.tileHeight * 4);
  const width = Math.min(decoded.width, level.tileWidth);
  const height = Math.min(decoded.height, level.tileHeight);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const source = (y * decoded.width + x) * 4;
      const target = (y * level.tileWidth + x) * 4;
      rgba[target] = decoded.data[source + r];
      rgba[target + 1] = decoded.data[source + g];
      rgba[target + 2] = decoded.data[source + b];
      rgba[target + 3] = 255;
    }
  }
  return rgba;
}

/** Quellbänder für Rot, Grün, Blau je Bandzahl, Bandwahl und Bandfolge. */
function bandMap(samples, bands, order) {
  if (samples < 3) return [0, 0, 0];
  if (samples !== 4) return COG_BAND_MAPS.rgb;
  const maps = order === 'nrgb' ? COG_BAND_MAPS_NRGB : COG_BAND_MAPS;
  return maps[bands] || maps.rgb;
}

/**
 * Kachel ohne JPEG (keine, LZW, Deflate; Predictor 1 oder 2; 1, 3 oder 4
 * Bänder pixelweise verschachtelt) als Abtastwerte: 8 Bit als Uint8Array,
 * 16 Bit (vorzeichenlos) als Uint16Array.
 */
async function decodeLosslessSamples(raw, level, little) {
  const { samples, tileWidth, tileHeight, bits } = level;
  if (
    !(bits === 8 || (bits === 16 && level.sampleFormat === 1)) ||
    ![1, 3, 4].includes(samples) ||
    (samples > 1 && level.planar !== 1)
  )
    throw new Error(
      `Unsupported COG tile (${samples} × ${bits} bit, planar ${level.planar})`,
    );
  if (level.predictor !== 1 && level.predictor !== 2)
    throw new Error(`Unsupported COG tile (predictor ${level.predictor})`);
  const count = tileWidth * tileHeight * samples;
  const length = (count * bits) / 8;
  const bytes =
    level.compression === 5
      ? decodeTiffLzw(raw, length)
      : level.compression === 1
        ? raw
        : await inflate(raw);
  if (bytes.length < length) throw new Error('COG tile is truncated');
  let values = bytes;
  if (bits === 16) {
    values = new Uint16Array(count);
    const view = new DataView(bytes.buffer, bytes.byteOffset, length);
    for (let i = 0; i < count; i += 1) values[i] = view.getUint16(i * 2, little);
  }
  if (level.predictor === 2) {
    // Waagrechte Differenzen je Band (Abstand = Anzahl Bänder); das
    // Typed Array rechnet modulo 2^8 bzw. 2^16.
    const rowLength = tileWidth * samples;
    for (let y = 0; y < tileHeight; y += 1) {
      const end = (y + 1) * rowLength;
      for (let i = y * rowLength + samples; i < end; i += 1)
        values[i] += values[i - samples];
    }
  }
  return values;
}

/**
 * Leere Pixel nach NoData (ohne Maske): 1 = gültig, 0 = alle Bänder haben
 * den NoData-Wert. null, wenn kein NoData gilt.
 */
function noDataValidity(values, samples, noData) {
  if (!Number.isFinite(noData)) return null;
  const pixels = values.length / samples;
  const valid = new Uint8Array(pixels);
  for (let p = 0, s = 0; p < pixels; p += 1, s += samples) {
    let empty = true;
    for (let band = 0; band < samples && empty; band += 1)
      empty = values[s + band] === noData;
    valid[p] = empty ? 0 : 1;
  }
  return valid;
}

/**
 * Kachel ohne JPEG → RGBA, Alpha 255 (0 bei NoData in allen Bändern, wenn
 * `noData` gesetzt ist). 16-Bit-Werte werden je Quellband linear von
 * [low, high] auf 0…255 gestreckt (`stretch`, ohne Angabe der ganze
 * Wertebereich).
 */
async function decodeLosslessTile(raw, level, { bands, order, stretch, little, noData = null }) {
  const values = await decodeLosslessSamples(raw, level, little);
  const rgba = losslessRgba(values, level, { bands, order, stretch });
  const valid = noDataValidity(values, level.samples, noData);
  if (valid)
    for (let p = 0; p < valid.length; p += 1) if (!valid[p]) rgba[p * 4 + 3] = 0;
  return rgba;
}

/** Abtastwerte einer Kachel → RGBA (Bandwahl, Streckung), Alpha 255. */
function losslessRgba(values, level, { bands, order, stretch }) {
  const pixels = level.tileWidth * level.tileHeight;
  const { samples } = level;
  const [r, g, b] = bandMap(samples, bands, order);
  const rgba = new Uint8ClampedArray(pixels * 4);
  if (level.bits === 8) {
    for (let p = 0, s = 0, o = 0; p < pixels; p += 1, s += samples, o += 4) {
      rgba[o] = values[s + r];
      rgba[o + 1] = values[s + g];
      rgba[o + 2] = values[s + b];
      rgba[o + 3] = 255;
    }
    return rgba;
  }
  const low = stretch?.low ?? new Array(samples).fill(0);
  const high = stretch?.high ?? new Array(samples).fill(65535);
  const factor = (band) => 255 / Math.max(1, high[band] - low[band]);
  const [lr, lg, lb] = [low[r], low[g], low[b]];
  const [fr, fg, fb] = [factor(r), factor(g), factor(b)];
  // Uint8ClampedArray kappt auf 0…255 und rundet.
  for (let p = 0, s = 0, o = 0; p < pixels; p += 1, s += samples, o += 4) {
    rgba[o] = (values[s + r] - lr) * fr;
    rgba[o + 1] = (values[s + g] - lg) * fg;
    rgba[o + 2] = (values[s + b] - lb) * fb;
    rgba[o + 3] = 255;
  }
  return rgba;
}

/**
 * Die Abtastwerte einer Bildkachel ohne JPEG lesen, z.B. für eine Streckung.
 * @returns {Promise<{values: Uint8Array|Uint16Array, valid: Uint8Array|null}|null>}
 *   `values` pixelweise verschachtelt, `valid` je Pixel 1/0 aus der Maske,
 *   ohne Maske aus dem NoData-Wert (alle Bänder) bzw. null; null für eine
 *   leere (nicht gespeicherte) Kachel.
 */
export async function readCogSamples(cog, levelIndex, tileX, tileY, { fetchImpl = (...a) => globalThis.fetch(...a), signal } = {}) {
  const level = cog.levels[levelIndex];
  if (level.virtual) return readVirtualSamples(cog, level, tileX, tileY, { fetchImpl, signal });
  if (level.compression === 7) throw new Error('JPEG-compressed COG tiles have no raw samples');
  const across = Math.ceil(level.width / level.tileWidth);
  const index = tileY * across + tileX;
  const size = level.counts[index];
  if (!size) return null;
  const [raw, maskBits] = await Promise.all([
    bytesAt(cog, fetchImpl, level.offsets[index], size, signal),
    readMaskBits(cog, level, index, fetchImpl, signal),
  ]);
  const values = await decodeLosslessSamples(raw, level, cog.little);
  let valid = level.mask ? null : noDataValidity(values, level.samples, cog.noData);
  if (maskBits) {
    valid = new Uint8Array(level.tileWidth * level.tileHeight);
    const rowBytes = Math.ceil(level.tileWidth / 8);
    if (maskBits.length)
      for (let y = 0; y < level.tileHeight; y += 1)
        for (let x = 0; x < level.tileWidth; x += 1)
          valid[y * level.tileWidth + x] = (maskBits[y * rowBytes + (x >> 3)] >> (7 - (x & 7))) & 1;
  }
  return { values, valid };
}

/** 1-/3-Band-Kachel über den JPEG-Decoder des Browsers. */
async function decodeBrowserTile(parts, level) {
  const bitmap = await createImageBitmap(new Blob(parts, { type: 'image/jpeg' }));
  const canvas = new OffscreenCanvas(level.tileWidth, level.tileHeight);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(bitmap, 0, 0);
  bitmap.close?.();
  return context.getImageData(0, 0, level.tileWidth, level.tileHeight).data;
}

/**
 * Eine Kachel einer Stufe laden und als RGBA dekodieren (Alpha aus der Maske).
 * JPEG: 1- und 3-Band-Kacheln brauchen `createImageBitmap` und
 * `OffscreenCanvas` (Browser); 4-Band-Kacheln (RGBN) dekodiert
 * `jpegDecoder.js`. Verlustfreie 8- und 16-Bit-Kacheln: `decodeLosslessTile`.
 * @param {object} [options]
 * @param {'rgb'|'nrg'} [options.bands] Bandzuordnung für 4-Band-COGs
 *   (`COG_BAND_MAPS`); ohne Wirkung bei 1- und 3-Band-COGs.
 * @param {'rgbn'|'nrgb'} [options.order] Bandfolge eines 4-Band-COGs:
 *   RGBN (Mosaike) oder NRGB (16-Bit-DOP der ADS-Streifen).
 * @param {{low: number[], high: number[]}|null} [options.stretch] Streckung
 *   je Quellband für 16-Bit-Bilder.
 * @returns {Promise<Uint8ClampedArray|null>} tileWidth x tileHeight x 4, oder
 *   null für eine leere (nicht gespeicherte) Kachel.
 */
export async function readCogTile(
  cog,
  levelIndex,
  tileX,
  tileY,
  { fetchImpl = (...a) => globalThis.fetch(...a), signal, bands = 'rgb', order = 'rgbn', stretch = null } = {},
) {
  const level = cog.levels[levelIndex];
  if (level.virtual) {
    const { values, valid } = await readVirtualSamples(cog, level, tileX, tileY, { fetchImpl, signal });
    const rgba = losslessRgba(values, level, { bands, order, stretch });
    for (let p = 0; p < valid.length; p += 1) if (!valid[p]) rgba[p * 4 + 3] = 0;
    return rgba;
  }
  const across = Math.ceil(level.width / level.tileWidth);
  const index = tileY * across + tileX;
  const offset = level.offsets[index];
  const size = level.counts[index];
  if (!size) return null;
  const maskSize = level.mask?.counts[index] || 0;
  const [tile, maskBytes] = await Promise.all([
    bytesAt(cog, fetchImpl, offset, size, signal),
    maskSize
      ? bytesAt(cog, fetchImpl, level.mask.offsets[index], maskSize, signal)
      : null,
  ]);
  let rgba;
  if (level.compression !== 7)
    rgba = await decodeLosslessTile(tile, level, {
      bands,
      order,
      stretch,
      little: cog.little,
      // Ohne Maske: Pixel mit NoData in allen Bändern sind leer.
      noData: level.mask ? null : cog.noData,
    });
  else {
    // Abgekürzte JPEG-Ströme: Tabellen (ohne ihr EOI) vor die Kachel (ohne SOI).
    const tables = level.jpegTables;
    const parts = tables
      ? [tables.subarray(0, tables.length - 2), tile.subarray(2)]
      : [tile];
    rgba =
      level.samples === 4
        ? decodeFourBandTile(parts, level, bands)
        : await decodeBrowserTile(parts, level);
  }
  if (maskBytes) {
    const bits = await inflate(maskBytes);
    const rowBytes = Math.ceil(level.tileWidth / 8);
    for (let y = 0; y < level.tileHeight; y += 1) {
      for (let x = 0; x < level.tileWidth; x += 1) {
        const valid = (bits[y * rowBytes + (x >> 3)] >> (7 - (x & 7))) & 1;
        if (!valid) rgba[(y * level.tileWidth + x) * 4 + 3] = 0;
      }
    }
  } else if (level.mask) {
    // Maske vorhanden, aber für diese Kachel leer: nichts gültig.
    for (let i = 3; i < rgba.length; i += 4) rgba[i] = 0;
  }
  return rgba;
}
