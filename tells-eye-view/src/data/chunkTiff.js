import { decodeJpeg } from './jpegDecoder.js';
import { decodeTiffLzw } from './tiffLzw.js';

/**
 * @file Gewöhnliche GeoTIFF (TIFF 6.0) wie ein COG lesen: Streifen statt
 * Kacheln, getrennte Bänder (PlanarConfiguration 2), beliebig viele Bänder,
 * 1 bis 64 Bit, PackBits, und Dateien ohne Übersichten.
 *
 * Eine Stufe bekommt gedachte Kacheln (`virtual.read`): Gelesen werden nur die
 * Streifen, die eine Kachelzeile braucht, benachbarte in einem Teilabruf.
 * Fehlen Übersichten, entstehen gröbere Stufen aus jeder n-ten Zeile und
 * Spalte (nächster Nachbar um die Zellmitte, wie GDAL ohne Übersichten).
 * Sie tragen `decimated`: für die Anzeige, nicht für Berechnungen.
 * @module data/chunkTiff
 */

const TILE = 512;
const TILE_ROWS = 256;
/** Höchstens so viele Bytes belegt eine Kachelzeile über die ganze Breite. */
const BLOCK_BYTES = 16 * 1024 * 1024;
const CACHE_BYTES = 192 * 1024 * 1024;
const BLOCKS_PARALLEL = 3;
const RANGES_PARALLEL = 8;
/** Kleinere Lücken zwischen zwei Streifen werden mitgelesen statt neu abgerufen. */
const GAP_BYTES = 32 * 1024;
const RANGE_BYTES = 8 * 1024 * 1024;
/** Unkomprimierte Streifen lassen sich in so kleinen Stücken lesen. */
const RAW_CHUNK_BYTES = 64 * 1024;
const MAX_CHUNK_BYTES = 512 * 1024 * 1024;
/** Die gröbste gerechnete Übersicht misst höchstens so viele Pixel. */
const OVERVIEW_PIXELS = 1024;

const JPEG = 7;
const PACKBITS = 32773;
const COMPRESSIONS = new Set([1, 5, 8, 32946, PACKBITS, JPEG]);
const NAMES = { 2: 'CCITT', 3: 'CCITT G3', 4: 'CCITT G4', 6: 'JPEG (old)', 34712: 'JPEG 2000', 34887: 'LERC', 34925: 'LZMA', 50000: 'ZSTD', 50001: 'WebP', 50002: 'JPEG XL' };

export async function fetchRange(fetchImpl, url, start, length, signal) {
  const response = await fetchImpl(url, {
    headers: { Range: `bytes=${start}-${start + length - 1}` },
    // Am HTTP-Cache vorbei: Chrome bricht parallele Teilabrufe derselben
    // Datei sonst mit ERR_CACHE_OPERATION_NOT_SUPPORTED ab.
    cache: 'no-store',
    signal,
  });
  if (!response.ok) throw new Error(`COG request failed (${response.status})`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  // Ein Server ohne Range-Unterstützung schickt die ganze Datei (200).
  return response.status === 206 || start === 0 ? bytes.subarray(0, length) : bytes.subarray(start, start + length);
}

export async function inflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** PackBits (TIFF 6.0, Abschnitt 9). */
export function decodePackBits(input, expected) {
  const out = new Uint8Array(expected);
  let at = 0;
  for (let i = 0; i < input.length && at < expected; ) {
    const n = (input[i++] << 24) >> 24;
    if (n >= 0) {
      const run = input.subarray(i, i + n + 1).subarray(0, expected - at);
      out.set(run, at);
      at += run.length;
      i += n + 1;
    } else if (n !== -128) {
      out.fill(input[i++], at, at + 1 - n);
      at += 1 - n;
    }
  }
  return out.subarray(0, Math.min(at, expected));
}

const TYPES = { 1: { 8: Uint8Array, 16: Uint16Array, 32: Uint32Array }, 2: { 8: Int8Array, 16: Int16Array, 32: Int32Array }, 3: { 16: Float32Array, 32: Float32Array, 64: Float64Array } };
const RAW_TYPES = { 1: Uint8Array, 2: Uint16Array, 4: Uint32Array, 8: BigUint64Array };
const formatOf = (image) => (image.sampleFormat === 4 ? 1 : image.sampleFormat);
/** Bittiefe der gelesenen Werte: 1, 2 und 4 Bit werden zu Bytes. */
export const valueBits = (image) => Math.max(8, image.bits);

/** Prüfen, ob sich eine Aufteilung lesen lässt. @throws {Error} */
export function checkChunks(image) {
  const { bits, compression, samples, planar, predictor } = image;
  const packed = [1, 2, 4].includes(bits) && formatOf(image) === 1 && (samples === 1 || planar === 2);
  const known = packed || TYPES[formatOf(image)]?.[bits];
  const jpeg = compression !== JPEG || (bits === 8 && planar === 1 && [1, 3, 4].includes(samples));
  if (!COMPRESSIONS.has(compression) || !known || !jpeg || ![1, 2, 3].includes(predictor) || (packed && predictor !== 1))
    throw Object.assign(new Error(`Unsupported COG encoding (compression ${compression}, ${bits} bit)`), { code: 'encoding', compression: NAMES[compression] ?? null });
  if (!image.offsets?.length || !image.width || !image.height) throw new Error('COG has no image');
}

/** Streifen (Tags 273, 278, 279) als Stücke über die ganze Breite. */
export function stripChunks(image) {
  const { width, height, samples, bits, planar, compression } = image;
  const rowBytes = Math.ceil((width * bits * (planar === 2 ? 1 : samples)) / 8);
  let rows = Math.min(height, image.rowsPerStrip || height);
  let offsets = image.stripOffsets;
  let counts = image.stripCounts;
  const strips = Math.ceil(height / rows);
  // Alte Dateien ohne StripByteCounts: unkomprimiert sind die Längen bekannt.
  if (compression === 1) counts = offsets?.map((_, i) => rowBytes * Math.min(rows, height - (i % strips) * rows));
  let fine = Math.min(rows, Math.max(1, Math.floor(RAW_CHUNK_BYTES / rowBytes)));
  // Ein Stück darf nicht über einen Streifen hinausgehen.
  if (strips > 1) while (rows % fine) fine -= 1;
  if (compression === 1 && offsets && rows > fine) {
    const cut = { offsets: [], counts: [] };
    for (let plane = 0; plane < offsets.length / strips; plane += 1)
      for (let row = 0; row < height; row += fine) {
        const strip = Math.floor(row / rows);
        cut.offsets.push(offsets[plane * strips + strip] + (row - strip * rows) * rowBytes);
        cut.counts.push(rowBytes * Math.min(fine, height - row));
      }
    ({ offsets, counts } = cut);
    rows = fine;
  }
  return { ...image, chunkWidth: width, chunkHeight: rows, offsets, counts, strips: true };
}

/** Predictor 3 (Gleitkomma): Differenzen aufsummieren, Byte-Ebenen zusammensetzen. */
function undoFloatPredictor(bytes, rowValues, size, stride) {
  const rowBytes = rowValues * size;
  const out = new Uint8Array(bytes.length);
  for (let start = 0; start + rowBytes <= bytes.length; start += rowBytes) {
    for (let i = start + stride; i < start + rowBytes; i += 1) bytes[i] += bytes[i - stride];
    // Die Ebenen beginnen mit dem höchsten Byte; hier entsteht Little-Endian.
    for (let x = 0; x < rowValues; x += 1) for (let b = 0; b < size; b += 1) out[start + x * size + b] = bytes[start + (size - 1 - b) * rowValues + x];
  }
  return out;
}

function halfToFloat(half) {
  const out = new Float32Array(half.length);
  for (let i = 0; i < half.length; i += 1) {
    const exponent = (half[i] >> 10) & 31;
    const fraction = half[i] & 1023;
    const size = exponent === 31 ? (fraction ? Number.NaN : Infinity) : exponent ? (1 + fraction / 1024) * 2 ** (exponent - 15) : fraction * 2 ** -24;
    out[i] = half[i] & 0x8000 ? -size : size;
  }
  return out;
}

/** 1, 2 oder 4 Bit je Pixel → Bytes; Schwarzweiss ohne Farbtabelle als 0/255. */
function unpackBits(bytes, image, rows) {
  const { bits, chunkWidth: width, photometric } = image;
  const out = new Uint8Array(width * rows);
  const rowBytes = Math.ceil((width * bits) / 8);
  const top = (1 << bits) - 1;
  const scale = photometric === 0 || photometric === 1 ? 255 / top : 1;
  for (let y = 0; y < rows; y += 1)
    for (let x = 0; x < width; x += 1) {
      const bit = x * bits;
      const v = (bytes[y * rowBytes + (bit >> 3)] >> (8 - bits - (bit & 7))) & top;
      out[y * width + x] = (photometric === 0 ? top - v : v) * scale;
    }
  return out;
}

async function decodeJpegChunk(raw, image, rows) {
  const tables = image.jpegTables;
  const parts = tables ? [tables.subarray(0, tables.length - 2), raw.subarray(2)] : [raw];
  const { samples, chunkWidth: width } = image;
  const out = new Uint8Array(width * rows * samples);
  if (samples === 4) {
    const decoded = decodeJpeg(new Uint8Array(await new Blob(parts).arrayBuffer()));
    if (decoded.components !== 4) throw new Error(`Unsupported COG tile (${decoded.components} JPEG components)`);
    for (let y = 0; y < Math.min(rows, decoded.height); y += 1) out.set(decoded.data.subarray(y * decoded.width * 4, (y * decoded.width + Math.min(width, decoded.width)) * 4), y * width * 4);
    return out;
  }
  const bitmap = await createImageBitmap(new Blob(parts, { type: 'image/jpeg' }));
  const context = new OffscreenCanvas(width, rows).getContext('2d', { willReadFrequently: true });
  context.drawImage(bitmap, 0, 0);
  bitmap.close?.();
  const { data } = context.getImageData(0, 0, width, rows);
  for (let p = 0; p < width * rows; p += 1) for (let s = 0; s < samples; s += 1) out[p * samples + s] = data[p * 4 + s];
  return out;
}

/** Ein Stück (Streifen oder Kachel) als Werte, Bänder pixelweise verschachtelt. */
async function decodeChunk(raw, image, rows, little) {
  if (image.compression === JPEG) return decodeJpegChunk(raw, image, rows);
  const perPixel = image.planar === 2 ? 1 : image.samples;
  const rowValues = image.chunkWidth * perPixel;
  const length = Math.ceil((rowValues * image.bits) / 8) * rows;
  let bytes;
  if (image.compression === 1) bytes = raw;
  else if (image.compression === 5) bytes = decodeTiffLzw(raw, length);
  else if (image.compression === PACKBITS) bytes = decodePackBits(raw, length);
  else bytes = await inflate(raw);
  if (bytes.length < length) throw new Error('COG tile is truncated');
  // Eigener, ausgerichteter Puffer: Typed Arrays brauchen Vielfache ihrer Grösse.
  bytes = bytes.slice(0, length);
  if (image.bits < 8) return unpackBits(bytes, image, rows);
  const size = image.bits / 8;
  if (image.predictor === 3) bytes = undoFloatPredictor(bytes, rowValues, size, perPixel);
  else if (!little && size > 1) for (let i = 0; i < length; i += size) bytes.subarray(i, i + size).reverse();
  const integers = new RAW_TYPES[size](bytes.buffer);
  // Predictor 2 rechnet auch bei Gleitkomma mit den Bits als Ganzzahl (modulo).
  if (image.predictor === 2) for (let y = 0; y < rows; y += 1) for (let i = y * rowValues + perPixel; i < (y + 1) * rowValues; i += 1) integers[i] += integers[i - perPixel];
  const format = formatOf(image);
  return format === 3 && image.bits === 16 ? halfToFloat(integers) : new TYPES[format][image.bits](bytes.buffer);
}

/** `limit` Aufgaben gleichzeitig. */
function limiter(limit) {
  let running = 0;
  const waiting = [];
  return async (task) => {
    if (running >= limit) await new Promise((resolve) => waiting.push(resolve));
    running += 1;
    try {
      return await task();
    } finally {
      running -= 1;
      waiting.shift()?.();
    }
  };
}

const uniqueChunks = (positions, size) => [...new Set(Array.from(positions, (p) => Math.floor(p / size)))];

/**
 * Liest beliebige Zeilen und Spalten eines Bilds.
 * @param {object} image aus `stripChunks`, oder Kacheln mit chunkWidth/-Height
 * @param {{url: string, little: boolean, noData: number|null, whole: Uint8Array|null}} file
 */
function createWindowReader(image, { url, little, noData, whole }) {
  const across = Math.ceil(image.width / image.chunkWidth);
  const down = Math.ceil(image.height / image.chunkHeight);
  const planes = image.planar === 2 ? image.samples : 1;
  const perPixel = image.planar === 2 ? 1 : image.samples;
  const Values = image.compression === JPEG || image.bits < 8 ? Uint8Array : TYPES[formatOf(image)][image.bits];
  const ranges = limiter(RANGES_PARALLEL);
  const chunksOf = (cols, rows) => {
    const list = [];
    for (let plane = 0; plane < planes; plane += 1) for (const cy of uniqueChunks(rows, image.chunkHeight)) for (const cx of uniqueChunks(cols, image.chunkWidth)) list.push({ plane, cx, cy, index: (plane * down + cy) * across + cx });
    return list.filter(({ index }) => image.counts[index]);
  };

  async function read(cols, rows, fetchImpl) {
    const width = cols.length;
    const out = new Values(width * rows.length * image.samples);
    // Nicht gespeicherte Stücke (SPARSE_OK) haben den NoData-Wert.
    if (noData) out.fill(noData);
    const wanted = chunksOf(cols, rows).sort((a, b) => image.offsets[a.index] - image.offsets[b.index]);
    const groups = [];
    for (const chunk of wanted) {
      const start = image.offsets[chunk.index];
      const end = start + image.counts[chunk.index];
      const group = groups.at(-1);
      if (group && start - group.end <= GAP_BYTES && end - group.start <= RANGE_BYTES) {
        group.end = Math.max(group.end, end);
        group.chunks.push(chunk);
      } else groups.push({ start, end, chunks: [chunk] });
    }
    const rowsOf = new Map();
    rows.forEach((row, y) => {
      const cy = Math.floor(row / image.chunkHeight);
      if (!rowsOf.has(cy)) rowsOf.set(cy, []);
      rowsOf.get(cy).push([y, row - cy * image.chunkHeight]);
    });
    const place = (values, { plane, cx, cy }) => {
      const left = cx * image.chunkWidth;
      const from = cols.findIndex((c) => c >= left);
      let to = from;
      while (to < width && cols[to] < left + image.chunkWidth) to += 1;
      const dense = perPixel === image.samples && cols[to - 1] - cols[from] === to - from - 1;
      for (const [y, line] of rowsOf.get(cy)) {
        const source = line * image.chunkWidth - left;
        const target = y * width;
        if (dense) out.set(values.subarray((source + cols[from]) * perPixel, (source + cols[to - 1] + 1) * perPixel), (target + from) * perPixel);
        else for (let x = from; x < to; x += 1) for (let s = 0; s < perPixel; s += 1) out[(target + x) * image.samples + plane + s] = values[(source + cols[x]) * perPixel + s];
      }
    };
    await Promise.all(
      groups.map((group) =>
        ranges(async () => {
          const bytes = whole ? whole.subarray(group.start, group.end) : await fetchRange(fetchImpl, url, group.start, group.end - group.start);
          for (const chunk of group.chunks) {
            const at = image.offsets[chunk.index] - group.start;
            // Letzter Streifen: nur die restlichen Zeilen; Kacheln sind immer voll.
            const lines = image.strips ? Math.min(image.chunkHeight, image.height - chunk.cy * image.chunkHeight) : image.chunkHeight;
            place(await decodeChunk(bytes.subarray(at, at + image.counts[chunk.index]), image, lines, little), chunk);
          }
        }),
      ),
    );
    return out;
  }
  const bytesOf = (cols, rows) => chunksOf(cols, rows).reduce((sum, { index }) => sum + image.counts[index], 0);
  return { read, bytesOf, valueBytes: Values.BYTES_PER_ELEMENT };
}

const range = (from, to) => Array.from({ length: Math.max(0, to - from) }, (_, i) => from + i);

/** Zuletzt gelesene Kachelzeilen (über alle Stufen einer Datei). */
function createBlockCache() {
  const blocks = new Map();
  const queue = limiter(BLOCKS_PARALLEL);
  let total = 0;
  const drop = (key) => {
    total -= blocks.get(key)?.bytes ?? 0;
    blocks.delete(key);
  };
  return (key, bytes, load) => {
    const hit = blocks.get(key);
    if (hit) {
      blocks.delete(key);
      blocks.set(key, hit);
      return hit.pending;
    }
    const pending = queue(load);
    blocks.set(key, { pending, bytes });
    total += bytes;
    for (const old of blocks.keys()) {
      if (total <= CACHE_BYTES || old === key) break;
      drop(old);
    }
    pending.catch(() => blocks.get(key)?.pending === pending && drop(key));
    return pending;
  };
}

/**
 * Stufen eines Bilds mit gedachten Kacheln.
 * @param {object} image wie `createWindowReader`
 * @param {object} file Datei (url, little, noData, whole)
 * @param {{mask?: object|null, own?: boolean, overviews?: number}} options
 *   `own`: auch die volle Auflösung (sonst nur Übersichten); `overviews`: so
 *   viele Bytes darf die gröbste gerechnete Übersicht kosten, 0 = keine
 */
export function virtualLevels(image, file, { mask = null, own = true, overviews = 0 } = {}) {
  checkChunks(image);
  if (image.compression !== 1 && image.chunkWidth * image.chunkHeight * (image.planar === 2 ? 1 : image.samples) * Math.ceil(image.bits / 8) > MAX_CHUNK_BYTES)
    throw Object.assign(new Error('The TIFF is stored in one piece and too large'), { code: 'one-piece' });
  const reader = createWindowReader(image, file);
  const masks = mask && createWindowReader(mask, { ...file, noData: null });
  const cached = createBlockCache();
  const { width: fullWidth, height: fullHeight, samples } = image;

  function level(factor) {
    const width = Math.ceil(fullWidth / factor);
    const height = Math.ceil(fullHeight / factor);
    const at = (size, full) => (i) => Math.min(full - 1, Math.floor(((i + 0.5) * full) / size));
    const [colAt, rowAt] = [at(width, fullWidth), at(height, fullHeight)];
    // Kacheln der Datei behalten ihre Teilung; sonst liest eine Kachelzeile die ganze Breite.
    const tiled = !image.strips && factor === 1;
    const tileWidth = tiled ? image.chunkWidth : TILE;
    const fit = Math.max(32, Math.min(TILE_ROWS, Math.floor(BLOCK_BYTES / (width * samples * reader.valueBytes))));
    const step = factor === 1 && image.chunkHeight <= fit ? image.chunkHeight : 1;
    const tileHeight = tiled ? image.chunkHeight : Math.floor(fit / step) * step;
    const blockWidth = tiled ? tileWidth : width;

    function block(bx, ty, fetchImpl) {
      const cols = range(bx * blockWidth, Math.min(width, (bx + 1) * blockWidth)).map(colAt);
      const rows = range(ty * tileHeight, Math.min(height, (ty + 1) * tileHeight)).map(rowAt);
      return cached(`${factor}|${bx}|${ty}`, cols.length * rows.length * samples * reader.valueBytes, async () => {
        const [values, valid] = await Promise.all([reader.read(cols, rows, fetchImpl), masks?.read(cols, rows, fetchImpl) ?? null]);
        return { values, valid, cols: cols.length, rows: rows.length };
      });
    }

    /** Eine Kachel: Werte (verschachtelt) und je Pixel, ob er im Bild und gültig ist. */
    async function read(tx, ty, { fetchImpl, signal } = {}) {
      signal?.throwIfAborted();
      const source = await block(tiled ? tx : 0, ty, fetchImpl);
      signal?.throwIfAborted();
      const left = tiled ? 0 : tx * tileWidth;
      const cols = Math.min(tileWidth, source.cols - left);
      const values = new source.values.constructor(tileWidth * tileHeight * samples);
      const valid = new Uint8Array(tileWidth * tileHeight);
      for (let y = 0; y < source.rows && cols > 0; y += 1) {
        const from = y * source.cols + left;
        values.set(source.values.subarray(from * samples, (from + cols) * samples), y * tileWidth * samples);
        for (let x = 0; x < cols; x += 1) valid[y * tileWidth + x] = !source.valid || source.valid[from + x] ? 1 : 0;
      }
      if (image.alpha) for (let p = 0; p < valid.length; p += 1) if (!values[p * samples + samples - 1]) valid[p] = 0;
      return { values, valid };
    }
    return {
      width, height, tileWidth, tileHeight, samples, planar: 1, predictor: 1, compression: 1, jpegTables: null, mask: null,
      bits: valueBits(image), sampleFormat: formatOf(image),
      rowsPerStrip: image.strips ? image.rowsPerStrip : null,
      decimated: factor > 1,
      virtual: { read },
    };
  }

  const levels = own ? [level(1)] : [];
  let coarsest = 1;
  while (Math.max(fullWidth, fullHeight) / coarsest > OVERVIEW_PIXELS) coarsest *= 2;
  if (coarsest > 1 && overviews > 0) {
    const rows = range(0, Math.ceil(fullHeight / coarsest)).map((y) => Math.min(fullHeight - 1, Math.floor((y + 0.5) * coarsest)));
    // Ist die gröbste bezahlbar, lohnen sich auch die feineren: Sie sparen gegenüber der vollen Auflösung.
    if (reader.bytesOf(range(0, fullWidth), rows) <= overviews) for (let factor = 2; factor <= coarsest; factor *= 2) levels.push(level(factor));
  }
  return levels;
}
