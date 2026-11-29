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

const xmlEscape = (text) =>
  String(text).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);

/** GDAL_METADATA: Datensatz-Angaben, Bandbeschreibung und Einheit. */
function gdalMetadata(metadata = {}, description = '', unit = 'm') {
  const items = Object.entries(metadata).map(
    ([name, value]) => `<Item name="${xmlEscape(name)}">${xmlEscape(value)}</Item>`,
  );
  if (description)
    items.push(`<Item name="DESCRIPTION" sample="0" role="description">${xmlEscape(description)}</Item>`);
  if (unit) items.push(`<Item name="UNITTYPE" sample="0" role="unittype">${xmlEscape(unit)}</Item>`);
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
