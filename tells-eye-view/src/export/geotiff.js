/**
 * @file GeoTIFF / Cloud Optimized GeoTIFF (COG) schreiben, ohne
 * Zusatzbibliothek: ein Band Float32, LV95 (EPSG:2056), gekachelt,
 * Deflate mit Gleitkomma-Predictor (3).
 *
 * - COG: Übersichten (je halbiert, Mittel der gültigen Zellen) bis die
 *   kleinste in eine Kachel passt; alle IFDs vorne, danach die Kacheln der
 *   kleinsten Übersicht zuerst und der vollen Auflösung zuletzt (Aufbau wie
 *   GDAL `-of COG`, prüfbar mit `validate_cloud_optimized_geotiff.py`).
 * - TIFF: dasselbe ohne Übersichten; dazu ein World-File (.tfw).
 * Georeferenz: ModelPixelScale + ModelTiepoint, GeoKeys mit
 * ProjectedCSTypeGeoKey = 2056 (OGC GeoTIFF 1.1); NoData als GDAL_NODATA,
 * Beschreibung und Einheit als GDAL_METADATA.
 * @module export/geotiff
 */

const SHORT = 3;
const LONG = 4;
const DOUBLE = 12;
const ASCII = 2;

async function deflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Gleitkomma-Predictor (TIFF Tech Note 3): Bytes je Zeile umordnen, dann differenzieren. */
function predictFloatRows(tile, width, height) {
  const rowBytes = width * 4;
  const out = new Uint8Array(rowBytes * height);
  const view = new DataView(tile.buffer, tile.byteOffset, tile.byteLength);
  for (let y = 0; y < height; y += 1) {
    const base = y * rowBytes;
    for (let x = 0; x < width; x += 1) {
      const value = view.getUint32((y * width + x) * 4, false); // Big-Endian-Bytes
      out[base + x] = value >>> 24;
      out[base + width + x] = (value >>> 16) & 0xff;
      out[base + 2 * width + x] = (value >>> 8) & 0xff;
      out[base + 3 * width + x] = value & 0xff;
    }
    for (let i = rowBytes - 1; i > 0; i -= 1)
      out[base + i] = (out[base + i] - out[base + i - 1]) & 0xff;
  }
  return out;
}

/** Halbe Auflösung: Mittel der gültigen Werte je 2×2. */
export function halve(values, width, height) {
  const w = Math.ceil(width / 2);
  const h = Math.ceil(height / 2);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      let sum = 0;
      let n = 0;
      for (let dy = 0; dy < 2; dy += 1) {
        const sy = y * 2 + dy;
        if (sy >= height) continue;
        for (let dx = 0; dx < 2; dx += 1) {
          const sx = x * 2 + dx;
          if (sx >= width) continue;
          const value = values[sy * width + sx];
          if (value === value) {
            sum += value;
            n += 1;
          }
        }
      }
      out[y * w + x] = n ? sum / n : Number.NaN;
    }
  }
  return { values: out, width: w, height: h };
}

/** Kacheln eines Bildes: Float32 (NaN → noData), vorhergesagt, komprimiert. */
async function encodeTiles(image, tileSize, noData) {
  const across = Math.ceil(image.width / tileSize);
  const down = Math.ceil(image.height / tileSize);
  const tiles = [];
  for (let ty = 0; ty < down; ty += 1) {
    for (let tx = 0; tx < across; tx += 1) {
      const tile = new Float32Array(tileSize * tileSize).fill(noData);
      for (let y = 0; y < tileSize; y += 1) {
        const sy = ty * tileSize + y;
        if (sy >= image.height) break;
        for (let x = 0; x < tileSize; x += 1) {
          const sx = tx * tileSize + x;
          if (sx >= image.width) break;
          const value = image.values[sy * image.width + sx];
          tile[y * tileSize + x] = value === value ? value : noData;
        }
      }
      // Float32Array ist plattformabhängig (Little-Endian); predictFloatRows
      // liest die Bits als Big-Endian-Wort und schreibt die Ebenen MSB zuerst.
      const big = new Uint8Array(tile.length * 4);
      const view = new DataView(big.buffer);
      for (let i = 0; i < tile.length; i += 1) view.setFloat32(i * 4, tile[i], false);
      tiles.push(await deflate(predictFloatRows(big, tileSize, tileSize)));
    }
  }
  return tiles;
}

/** XML in reinem ASCII (TIFF-Texttyp): Umlaute, °, © … als Zeichenverweis. */
const xmlEscape = (text) =>
  String(text)
    .replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c])
    .replace(/[^\n\r\t -~]/gu, (c) => (c.codePointAt(0) < 32 ? '' : `&#${c.codePointAt(0)};`));

/** GDAL_METADATA: Datensatz-Angaben, Bandbeschreibung und Einheit. */
function gdalMetadata(metadata = {}, description = '', unit = 'm') {
  const items = Object.entries(metadata).map(
    ([name, value]) => `<Item name="${xmlEscape(name)}">${xmlEscape(value)}</Item>`,
  );
  // Eine Liste: je Band ein Name (und die Einheit).
  const names = Array.isArray(description) ? description : [description];
  names.forEach((name, sample) => {
    if (name) items.push(`<Item name="DESCRIPTION" sample="${sample}" role="description">${xmlEscape(name)}</Item>`);
    if (unit) items.push(`<Item name="UNITTYPE" sample="${sample}" role="unittype">${xmlEscape(unit)}</Item>`);
  });
  return `<GDALMetadata>${items.join('')}</GDALMetadata>`;
}

/**
 * Ein einbandiges Float32-Raster als GeoTIFF bzw. COG.
 * @param {object} options
 * @param {Float32Array} options.values Zeilenweise von Norden (NaN = keine Daten).
 * @param {number} options.width
 * @param {number} options.height
 * @param {number} options.originX Linke Kante (LV95 E).
 * @param {number} options.originY Obere Kante (LV95 N).
 * @param {number} options.res Zellgrösse in m.
 * @param {boolean} [options.cog] COG mit Übersichten.
 * @param {number} [options.noData]
 * @param {number} [options.epsg]
 * @param {Record<string,string>} [options.metadata] GDAL-Metadaten.
 * @param {string} [options.description] Bandbeschreibung.
 * @returns {Promise<Uint8Array>}
 */
export async function writeGeoTiff({
  values,
  width,
  height,
  originX,
  originY,
  res,
  cog = false,
  noData = -9999,
  epsg = 2056,
  tileSize = 256,
  metadata = {},
  description = '',
}) {
  const images = [{ values, width, height }];
  if (cog)
    while (Math.max(images.at(-1).width, images.at(-1).height) > tileSize)
      images.push(halve(images.at(-1).values, images.at(-1).width, images.at(-1).height));
  const encoded = [];
  for (const image of images) encoded.push(await encodeTiles(image, tileSize, noData));

  const noDataText = `${noData}\0`;
  const metadataText = `${gdalMetadata(metadata, description)}\0`;
  const geoKeys = [1, 1, 0, 4, 1024, 0, 1, 1, 1025, 0, 1, 1, 3072, 0, 1, epsg, 3076, 0, 1, 9001];

  // Einträge je IFD (aufsteigend nach Tag); Werte > 4 Byte folgen dem IFD.
  const entriesOf = (index) => {
    const image = images[index];
    const tiles = encoded[index].length;
    const list = [
      [254, LONG, [index ? 1 : 0]],
      [256, LONG, [image.width]],
      [257, LONG, [image.height]],
      [258, SHORT, [32]],
      [259, SHORT, [8]],
      [262, SHORT, [1]],
      [277, SHORT, [1]],
      [284, SHORT, [1]],
      [317, SHORT, [3]],
      [322, SHORT, [tileSize]],
      [323, SHORT, [tileSize]],
      [324, LONG, new Array(tiles).fill(0)],
      [325, LONG, encoded[index].map((tile) => tile.length)],
      [339, SHORT, [3]],
    ];
    if (index === 0)
      list.push(
        [33550, DOUBLE, [res, res, 0]],
        [33922, DOUBLE, [0, 0, 0, originX, originY, 0]],
        [34735, SHORT, geoKeys],
        [42112, ASCII, metadataText],
      );
    list.push([42113, ASCII, noDataText]);
    return list;
  };
  const sizeOf = (type, value) =>
    (type === ASCII ? value.length : value.length) * (type === SHORT ? 2 : type === DOUBLE ? 8 : type === ASCII ? 1 : 4);
  const ifds = images.map((_, index) => {
    const entries = entriesOf(index);
    const extra = entries.reduce((sum, [, type, value]) => {
      const size = sizeOf(type, value);
      return sum + (size > 4 ? size + (size % 2) : 0);
    }, 0);
    return { entries, size: 2 + entries.length * 12 + 4, extra };
  });

  // Lage: Kopf, alle IFDs samt Werten, dann Kacheln (kleinste Übersicht zuerst).
  let offset = 8;
  for (const ifd of ifds) {
    ifd.offset = offset;
    offset += ifd.size + ifd.extra;
  }
  const order = images.map((_, index) => index).reverse();
  const tileOffsets = images.map(() => []);
  for (const index of order)
    for (const tile of encoded[index]) {
      tileOffsets[index].push(offset);
      offset += tile.length;
    }
  for (const [index, ifd] of ifds.entries())
    ifd.entries.find(([tag]) => tag === 324)[2] = tileOffsets[index];

  const out = new Uint8Array(offset);
  const view = new DataView(out.buffer);
  out.set([0x49, 0x49]);
  view.setUint16(2, 42, true);
  view.setUint32(4, ifds[0].offset, true);
  const writeValues = (at, type, value) => {
    if (type === ASCII) {
      for (let i = 0; i < value.length; i += 1) out[at + i] = value.charCodeAt(i) & 0x7f;
      return;
    }
    value.forEach((number, i) => {
      if (type === SHORT) view.setUint16(at + i * 2, number, true);
      else if (type === DOUBLE) view.setFloat64(at + i * 8, number, true);
      else view.setUint32(at + i * 4, number, true);
    });
  };
  for (const [index, ifd] of ifds.entries()) {
    let at = ifd.offset;
    let extraAt = ifd.offset + ifd.size;
    view.setUint16(at, ifd.entries.length, true);
    at += 2;
    for (const [tag, type, value] of ifd.entries) {
      const count = value.length;
      view.setUint16(at, tag, true);
      view.setUint16(at + 2, type, true);
      view.setUint32(at + 4, count, true);
      const size = sizeOf(type, value);
      if (size <= 4) writeValues(at + 8, type, value);
      else {
        view.setUint32(at + 8, extraAt, true);
        writeValues(extraAt, type, value);
        extraAt += size + (size % 2);
      }
      at += 12;
    }
    view.setUint32(at, index + 1 < ifds.length ? ifds[index + 1].offset : 0, true);
  }
  for (const index of order)
    encoded[index].forEach((tile, i) => out.set(tile, tileOffsets[index][i]));
  return out;
}

/**
 * World-File (.tfw): Zellgrösse, Drehung, Mitte der linken oberen Zelle.
 * @returns {string}
 */
export function worldFile({ originX, originY, res }) {
  const lines = [res, 0, 0, -res, originX + res / 2, originY - res / 2];
  return `${lines.map((value) => value.toFixed(6)).join('\r\n')}\r\n`;
}

/** Eine Bandkachel im Zieltyp (Little-Endian; Float mit Gleitkomma-Predictor). */
async function encodeBandTile(values, width, height, tx, ty, tileSize, dataType, noData) {
  const n = tileSize * tileSize;
  if (dataType === 'float32') {
    const big = new Uint8Array(n * 4);
    const view = new DataView(big.buffer);
    for (let y = 0; y < tileSize; y += 1)
      for (let x = 0; x < tileSize; x += 1) {
        const sx = tx * tileSize + x;
        const sy = ty * tileSize + y;
        const value = sx < width && sy < height ? values[sy * width + sx] : Number.NaN;
        view.setFloat32((y * tileSize + x) * 4, value === value ? value : noData, false);
      }
    return deflate(predictFloatRows(big, tileSize, tileSize));
  }
  const bytes = dataType === 'uint16' ? 2 : 1;
  const max = dataType === 'uint16' ? 65535 : 255;
  const out = new Uint8Array(n * bytes);
  const view = new DataView(out.buffer);
  for (let y = 0; y < tileSize; y += 1)
    for (let x = 0; x < tileSize; x += 1) {
      const sx = tx * tileSize + x;
      const sy = ty * tileSize + y;
      const raw = sx < width && sy < height ? values[sy * width + sx] : Number.NaN;
      const value = raw === raw ? Math.min(max, Math.max(0, Math.round(raw))) : noData;
      if (bytes === 2) view.setUint16((y * tileSize + x) * 2, value, true);
      else out[y * tileSize + x] = value;
    }
  return deflate(out);
}

/** Eine Kachel mehrerer Bänder, pixelweise verschachtelt (Little-Endian, ohne Predictor). */
async function encodeInterleavedTile(bands, width, height, tx, ty, tileSize, dataType, noData) {
  const count = bands.length;
  const bytes = dataType === 'float32' ? 4 : dataType === 'uint16' ? 2 : 1;
  const max = dataType === 'uint16' ? 65535 : 255;
  const out = new Uint8Array(tileSize * tileSize * count * bytes);
  const view = new DataView(out.buffer);
  for (let y = 0; y < tileSize; y += 1)
    for (let x = 0; x < tileSize; x += 1) {
      const sx = tx * tileSize + x;
      const sy = ty * tileSize + y;
      const inside = sx < width && sy < height;
      for (let k = 0; k < count; k += 1) {
        const raw = inside ? bands[k][sy * width + sx] : Number.NaN;
        const at = ((y * tileSize + x) * count + k) * bytes;
        if (dataType === 'float32') view.setFloat32(at, raw === raw ? raw : noData, true);
        else {
          const value = raw === raw ? Math.min(max, Math.max(0, Math.round(raw))) : noData;
          if (bytes === 2) view.setUint16(at, value, true);
          else out[at] = value;
        }
      }
    }
  return deflate(out);
}

/**
 * Ein Raster mit einem oder mehreren Bändern als GeoTIFF bzw. COG, in jedem
 * Koordinatensystem mit EPSG-Code (projiziert oder geografisch), als Float32,
 * UInt8 oder UInt16. Mehrere Bänder pixelweise verschachtelt
 * (PlanarConfiguration 1, wie GDAL INTERLEAVE=PIXEL), Deflate; 3 Bänder
 * UInt8/UInt16 als RGB.
 * @param {object} options
 * @param {Float32Array[]} options.bands je Band zeilenweise von Norden (NaN = keine Daten)
 * @param {number} options.width
 * @param {number} options.height
 * @param {number} options.originX linke Kante
 * @param {number} options.originY obere Kante
 * @param {number} options.res Zellgrösse (Einheit des Systems)
 * @param {number} [options.epsg]
 * @param {boolean} [options.geographic] Grad statt Meter
 * @param {'float32'|'uint8'|'uint16'} [options.dataType]
 * @param {number} [options.noData]
 * @param {boolean} [options.cog] mit Übersichten
 * @returns {Promise<Uint8Array>}
 */
export async function writeGeoTiffBands({
  bands,
  width,
  height,
  originX,
  originY,
  res,
  epsg = 2056,
  geographic = false,
  dataType = 'float32',
  noData = dataType === 'float32' ? -9999 : 0,
  cog = false,
  tileSize = 256,
  metadata = {},
  description = '',
  unit = '',
}) {
  const count = bands.length;
  const levels = [{ bands, width, height }];
  if (cog)
    while (Math.max(levels.at(-1).width, levels.at(-1).height) > tileSize) {
      const last = levels.at(-1);
      const halves = last.bands.map((values) => halve(values, last.width, last.height));
      levels.push({ bands: halves.map((h) => h.values), width: halves[0].width, height: halves[0].height });
    }
  const encoded = [];
  for (const level of levels) {
    const across = Math.ceil(level.width / tileSize);
    const down = Math.ceil(level.height / tileSize);
    const tiles = [];
    for (let ty = 0; ty < down; ty += 1)
      for (let tx = 0; tx < across; tx += 1)
        tiles.push(
          count > 1
            ? await encodeInterleavedTile(level.bands, level.width, level.height, tx, ty, tileSize, dataType, noData)
            : await encodeBandTile(level.bands[0], level.width, level.height, tx, ty, tileSize, dataType, noData),
        );
    encoded.push(tiles);
  }
  const bits = dataType === 'float32' ? 32 : dataType === 'uint16' ? 16 : 8;
  const format = dataType === 'float32' ? 3 : 1;
  const rgb = count >= 3 && dataType !== 'float32';
  const extra = rgb ? count - 3 : count - 1;
  const geoKeys = geographic
    ? [1, 1, 0, 3, 1024, 0, 1, 2, 1025, 0, 1, 1, 2048, 0, 1, epsg]
    : [1, 1, 0, 4, 1024, 0, 1, 1, 1025, 0, 1, 1, 3072, 0, 1, epsg, 3076, 0, 1, 9001];
  const metadataText = `${gdalMetadata(metadata, description, unit)}\0`;
  const noDataText = `${noData}\0`;
  const entriesOf = (index) => {
    const level = levels[index];
    const list = [
      [254, LONG, [index ? 1 : 0]],
      [256, LONG, [level.width]],
      [257, LONG, [level.height]],
      [258, SHORT, new Array(count).fill(bits)],
      [259, SHORT, [8]],
      [262, SHORT, [rgb ? 2 : 1]],
      [277, SHORT, [count]],
      [284, SHORT, [1]],
      [317, SHORT, [dataType === 'float32' && count === 1 ? 3 : 1]],
      [322, SHORT, [tileSize]],
      [323, SHORT, [tileSize]],
      [324, LONG, new Array(encoded[index].length).fill(0)],
      [325, LONG, encoded[index].map((tile) => tile.length)],
    ];
    if (extra > 0) list.push([338, SHORT, new Array(extra).fill(0)]);
    list.push([339, SHORT, new Array(count).fill(format)]);
    if (index === 0)
      list.push(
        [33550, DOUBLE, [res, res, 0]],
        [33922, DOUBLE, [0, 0, 0, originX, originY, 0]],
        [34735, SHORT, geoKeys],
        [42112, ASCII, metadataText],
      );
    list.push([42113, ASCII, noDataText]);
    return list;
  };
  const sizeOf = (type, value) => value.length * (type === SHORT ? 2 : type === DOUBLE ? 8 : type === ASCII ? 1 : 4);
  const ifds = levels.map((_, index) => {
    const entries = entriesOf(index);
    const more = entries.reduce((sum, [, type, value]) => {
      const size = sizeOf(type, value);
      return sum + (size > 4 ? size + (size % 2) : 0);
    }, 0);
    return { entries, size: 2 + entries.length * 12 + 4, extra: more };
  });
  let offset = 8;
  for (const ifd of ifds) {
    ifd.offset = offset;
    offset += ifd.size + ifd.extra;
  }
  const order = levels.map((_, index) => index).reverse();
  const tileOffsets = levels.map(() => []);
  for (const index of order)
    for (const tile of encoded[index]) {
      tileOffsets[index].push(offset);
      offset += tile.length;
    }
  for (const [index, ifd] of ifds.entries()) ifd.entries.find(([tag]) => tag === 324)[2] = tileOffsets[index];
  const out = new Uint8Array(offset);
  const view = new DataView(out.buffer);
  out.set([0x49, 0x49]);
  view.setUint16(2, 42, true);
  view.setUint32(4, ifds[0].offset, true);
  const writeValues = (at, type, value) => {
    if (type === ASCII) {
      for (let i = 0; i < value.length; i += 1) out[at + i] = value.charCodeAt(i) & 0x7f;
      return;
    }
    value.forEach((number, i) => {
      if (type === SHORT) view.setUint16(at + i * 2, number, true);
      else if (type === DOUBLE) view.setFloat64(at + i * 8, number, true);
      else view.setUint32(at + i * 4, number, true);
    });
  };
  for (const [index, ifd] of ifds.entries()) {
    let at = ifd.offset;
    let extraAt = ifd.offset + ifd.size;
    view.setUint16(at, ifd.entries.length, true);
    at += 2;
    for (const [tag, type, value] of ifd.entries) {
      view.setUint16(at, tag, true);
      view.setUint16(at + 2, type, true);
      view.setUint32(at + 4, value.length, true);
      const size = sizeOf(type, value);
      if (size <= 4) writeValues(at + 8, type, value);
      else {
        view.setUint32(at + 8, extraAt, true);
        writeValues(extraAt, type, value);
        extraAt += size + (size % 2);
      }
      at += 12;
    }
    view.setUint32(at, index + 1 < ifds.length ? ifds[index + 1].offset : 0, true);
  }
  for (const index of order) encoded[index].forEach((tile, i) => out.set(tile, tileOffsets[index][i]));
  return out;
}

/**
 * Ein grosses einbandiges Raster als gekacheltes GeoTIFF, Kachelzeile für
 * Kachelzeile gerechnet (`rows`) und gleich kodiert: es liegt nie ganz im
 * Speicher. Übersichten aus mitlaufenden Mittelwerten (Faktoren 2, 4, 8 …,
 * soweit je höchstens 16 Mio. Zellen; bei sehr grossen Rastern ab 1/8).
 * Die IFDs stehen am Ende der Datei (gültiges TIFF; GDAL liest es).
 * @param {object} options
 * @param {(row0: number, count: number) => Promise<Float32Array>} options.rows Zeilen row0 … row0+count−1
 * @returns {Promise<Blob>}
 */
export async function writeGeoTiffStreamed({
  width,
  height,
  originX,
  originY,
  res,
  epsg = 2056,
  geographic = false,
  dataType = 'float32',
  noData = dataType === 'float32' ? -9999 : 0,
  tileSize = 256,
  metadata = {},
  description = '',
  unit = '',
  rows,
  onProgress = () => {},
  signal,
}) {
  const parts = [new Uint8Array(8)];
  let offset = 8;
  const levels = [{ width, height, offsets: [], counts: [] }];
  const factors = [];
  for (let f = 2; Math.max(width, height) / f >= tileSize / 2; f *= 2) if ((width / f) * (height / f) <= 16_000_000) factors.push(f);
  const accumulators = factors.map((f) => {
    const w = Math.ceil(width / f);
    const h = Math.ceil(height / f);
    return { f, w, h, sum: new Float64Array(w * h), count: new Uint32Array(w * h) };
  });
  const push = (level, tile) => {
    parts.push(tile);
    level.offsets.push(offset);
    level.counts.push(tile.length);
    offset += tile.length;
  };
  const down = Math.ceil(height / tileSize);
  const across = Math.ceil(width / tileSize);
  for (let ty = 0; ty < down; ty += 1) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const row0 = ty * tileSize;
    const count = Math.min(tileSize, height - row0);
    const block = await rows(row0, count);
    for (let tx = 0; tx < across; tx += 1) push(levels[0], await encodeBandTile(block, width, count, tx, 0, tileSize, dataType, noData));
    for (const acc of accumulators)
      for (let r = 0; r < count; r += 1) {
        const base = Math.floor((row0 + r) / acc.f) * acc.w;
        for (let c = 0; c < width; c += 1) {
          const v = block[r * width + c];
          if (v === v) {
            const k = base + Math.floor(c / acc.f);
            acc.sum[k] += v;
            acc.count[k] += 1;
          }
        }
      }
    onProgress((ty + 1) / down);
  }
  for (const acc of accumulators) {
    const values = new Float32Array(acc.w * acc.h);
    for (let i = 0; i < values.length; i += 1) values[i] = acc.count[i] ? acc.sum[i] / acc.count[i] : Number.NaN;
    const level = { width: acc.w, height: acc.h, offsets: [], counts: [] };
    for (let ty = 0; ty < Math.ceil(acc.h / tileSize); ty += 1)
      for (let tx = 0; tx < Math.ceil(acc.w / tileSize); tx += 1) push(level, await encodeBandTile(values, acc.w, acc.h, tx, ty, tileSize, dataType, noData));
    levels.push(level);
  }
  const bits = dataType === 'float32' ? 32 : dataType === 'uint16' ? 16 : 8;
  const geoKeys = geographic
    ? [1, 1, 0, 3, 1024, 0, 1, 2, 1025, 0, 1, 1, 2048, 0, 1, epsg]
    : [1, 1, 0, 4, 1024, 0, 1, 1, 1025, 0, 1, 1, 3072, 0, 1, epsg, 3076, 0, 1, 9001];
  const metadataText = `${gdalMetadata(metadata, description, unit)}\0`;
  const noDataText = `${noData}\0`;
  const sizeOf = (type, value) => value.length * (type === SHORT ? 2 : type === DOUBLE ? 8 : type === ASCII ? 1 : 4);
  const ifds = levels.map((level, index) => {
    const entries = [
      [254, LONG, [index ? 1 : 0]],
      [256, LONG, [level.width]],
      [257, LONG, [level.height]],
      [258, SHORT, [bits]],
      [259, SHORT, [8]],
      [262, SHORT, [1]],
      [277, SHORT, [1]],
      [284, SHORT, [1]],
      [317, SHORT, [dataType === 'float32' ? 3 : 1]],
      [322, SHORT, [tileSize]],
      [323, SHORT, [tileSize]],
      [324, LONG, level.offsets],
      [325, LONG, level.counts],
      [339, SHORT, [dataType === 'float32' ? 3 : 1]],
    ];
    if (index === 0) entries.push([33550, DOUBLE, [res, res, 0]], [33922, DOUBLE, [0, 0, 0, originX, originY, 0]], [34735, SHORT, geoKeys], [42112, ASCII, metadataText]);
    entries.push([42113, ASCII, noDataText]);
    const extra = entries.reduce((sum, [, type, value]) => {
      const size = sizeOf(type, value);
      return sum + (size > 4 ? size + (size % 2) : 0);
    }, 0);
    return { entries, size: 2 + entries.length * 12 + 4, extra };
  });
  if (offset % 2) {
    parts.push(new Uint8Array(1));
    offset += 1;
  }
  let at = offset;
  for (const ifd of ifds) {
    ifd.offset = at;
    at += ifd.size + ifd.extra;
  }
  const tail = new Uint8Array(at - offset);
  const view = new DataView(tail.buffer);
  const writeValues = (pos, type, value) => {
    if (type === ASCII) {
      for (let i = 0; i < value.length; i += 1) tail[pos + i] = value.charCodeAt(i) & 0x7f;
      return;
    }
    value.forEach((number, i) => {
      if (type === SHORT) view.setUint16(pos + i * 2, number, true);
      else if (type === DOUBLE) view.setFloat64(pos + i * 8, number, true);
      else view.setUint32(pos + i * 4, number, true);
    });
  };
  for (const [index, ifd] of ifds.entries()) {
    let pos = ifd.offset - offset;
    let extraAt = pos + ifd.size;
    view.setUint16(pos, ifd.entries.length, true);
    pos += 2;
    for (const [tag, type, value] of ifd.entries) {
      view.setUint16(pos, tag, true);
      view.setUint16(pos + 2, type, true);
      view.setUint32(pos + 4, value.length, true);
      const size = sizeOf(type, value);
      if (size <= 4) writeValues(pos + 8, type, value);
      else {
        view.setUint32(pos + 8, extraAt + offset, true);
        writeValues(extraAt, type, value);
        extraAt += size + (size % 2);
      }
      pos += 12;
    }
    view.setUint32(pos, index + 1 < ifds.length ? ifds[index + 1].offset : 0, true);
  }
  parts.push(tail);
  const head = new DataView(parts[0].buffer);
  parts[0][0] = 0x49;
  parts[0][1] = 0x49;
  head.setUint16(2, 42, true);
  head.setUint32(4, ifds[0].offset, true);
  return new Blob(parts, { type: 'image/tiff' });
}
