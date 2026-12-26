/**
 * @file Schlanker Baseline-JPEG-Decoder ohne Zusatzbibliothek, für
 * JPEG-Kacheln mit beliebig vielen Komponenten.
 *
 * Wozu: Die RGBN-Mosaike der Spezialbefliegungen (ab 2026) sind 4-Band-COGs
 * mit JPEG-Kompression (R, G, B, NIR; per `gdalinfo` geprüft: COMPRESSION=JPEG,
 * INTERLEAVE=PIXEL). Der Browser dekodiert 4-Komponenten-JPEG als CMYK und
 * verliert dabei den NIR-Kanal; 3-Band-Kacheln (YCbCr) dekodiert weiterhin
 * der Browser (`cogReader.js`).
 *
 * Umfang: sequentielles Baseline-/Extended-DCT mit Huffman-Codierung
 * (ITU-T T.81, SOF0/SOF1), 8 Bit, Restart-Intervalle, beliebige
 * Unterabtastung (nächster Nachbar), mehrere Scans. Die Komponenten werden
 * unverändert ausgegeben (keine Farbraum-Umrechnung): bei den RGBN-Kacheln
 * schreibt GDAL/libjpeg die Bänder ohne Transformation. Progressive JPEG,
 * arithmetische Codierung und 12 Bit werden mit einer klaren Meldung
 * abgelehnt.
 * @module data/jpegDecoder
 */

/** Zickzack-Reihenfolge → natürliche Position im 8x8-Block. */
const ZIGZAG = Uint8Array.from([
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40,
  48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29,
  22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54,
  47, 55, 62, 63,
]);

/** IDCT-Basis: COS[x * 8 + u] = C(u)/2 · cos((2x+1)uπ/16). */
const COS = (() => {
  const table = new Float64Array(64);
  for (let x = 0; x < 8; x += 1)
    for (let u = 0; u < 8; u += 1)
      table[x * 8 + u] =
        ((u === 0 ? Math.SQRT1_2 : 1) / 2) *
        Math.cos(((2 * x + 1) * u * Math.PI) / 16);
  return table;
})();

/** Huffman-Tabelle nach T.81 Anhang C/F.2.2.3 (mincode/maxcode/valptr). */
function buildHuffman(counts, symbols) {
  const maxcode = new Int32Array(18).fill(-1);
  const valptr = new Int32Array(17);
  const mincode = new Int32Array(17);
  let code = 0;
  let k = 0;
  for (let length = 1; length <= 16; length += 1) {
    const n = counts[length - 1];
    if (n) {
      valptr[length] = k;
      mincode[length] = code;
      code += n;
      k += n;
      maxcode[length] = code - 1;
    }
    code <<= 1;
  }
  maxcode[17] = 0x7fffffff;
  return { maxcode, valptr, mincode, symbols };
}

/** Der Bitstrom eines Scans (mit Byte-Stuffing FF00 und RST-Markern). */
function createBitReader(bytes, start) {
  let pos = start;
  let bitBuffer = 0;
  let bitCount = 0;
  let marker = 0; // ein erreichter Marker (ohne FF), 0 = keiner
  const fill = () => {
    while (bitCount <= 24) {
      let byte = 0;
      if (!marker && pos < bytes.length) {
        byte = bytes[pos];
        if (byte === 0xff) {
          const next = bytes[pos + 1];
          if (next === 0x00) pos += 2;
          else {
            // Marker: ab hier nur noch Nullbits (Pufferauffüllung).
            marker = next;
            byte = 0;
          }
        } else pos += 1;
      }
      bitBuffer = (bitBuffer << 8) | byte;
      bitCount += 8;
    }
  };
  return {
    bit() {
      if (!bitCount) fill();
      bitCount -= 1;
      return (bitBuffer >>> bitCount) & 1;
    },
    bits(n) {
      if (!n) return 0;
      if (bitCount < n) fill();
      bitCount -= n;
      return (bitBuffer >>> bitCount) & ((1 << n) - 1);
    },
    /** Zum nächsten RST-Marker springen (Bitpuffer verwerfen). */
    restart() {
      bitBuffer = 0;
      bitCount = 0;
      if (marker >= 0xd0 && marker <= 0xd7) {
        pos += 2;
        marker = 0;
        return;
      }
      // Marker noch nicht gesehen: bis zum nächsten RST vorspulen.
      while (pos + 1 < bytes.length) {
        if (bytes[pos] === 0xff && bytes[pos + 1] >= 0xd0 && bytes[pos + 1] <= 0xd7) {
          pos += 2;
          marker = 0;
          return;
        }
        pos += 1;
      }
    },
    /** Position nach dem Scan: der Marker, der ihn beendet. */
    end() {
      while (pos + 1 < bytes.length) {
        if (bytes[pos] === 0xff && bytes[pos + 1] !== 0x00 && !(bytes[pos + 1] >= 0xd0 && bytes[pos + 1] <= 0xd7))
          return pos;
        pos += 1;
      }
      return bytes.length;
    },
  };
}

function decodeHuffman(reader, table) {
  let code = reader.bit();
  let length = 1;
  while (code > table.maxcode[length]) {
    code = (code << 1) | reader.bit();
    length += 1;
    if (length > 16) throw new Error('JPEG: invalid Huffman code');
  }
  return table.symbols[table.valptr[length] + code - table.mincode[length]];
}

/** Wert mit Vorzeichen aus s Bits (T.81 F.2.2.1 EXTEND). */
function receiveExtend(reader, s) {
  if (!s) return 0;
  const value = reader.bits(s);
  return value < 1 << (s - 1) ? value - (1 << s) + 1 : value;
}

/** 8x8-Block dekodieren, invers transformieren und in die Ebene schreiben. */
function decodeBlock(reader, component, coefficients, out, stride, x0, y0) {
  coefficients.fill(0);
  const dcSize = decodeHuffman(reader, component.dc);
  component.pred += receiveExtend(reader, dcSize);
  const q = component.quant;
  coefficients[0] = component.pred * q[0];
  for (let k = 1; k < 64; ) {
    const rs = decodeHuffman(reader, component.ac);
    const r = rs >> 4;
    const s = rs & 15;
    if (!s) {
      if (r !== 15) break; // EOB
      k += 16;
      continue;
    }
    k += r;
    if (k > 63) break;
    coefficients[ZIGZAG[k]] = receiveExtend(reader, s) * q[k];
    k += 1;
  }
  // Zeilen, dann Spalten (separierbare IDCT).
  const temp = component.temp;
  for (let v = 0; v < 8; v += 1) {
    const row = v * 8;
    for (let x = 0; x < 8; x += 1) {
      let sum = 0;
      const basis = x * 8;
      for (let u = 0; u < 8; u += 1) sum += COS[basis + u] * coefficients[row + u];
      temp[row + x] = sum;
    }
  }
  for (let x = 0; x < 8; x += 1) {
    for (let y = 0; y < 8; y += 1) {
      let sum = 0;
      const basis = y * 8;
      for (let v = 0; v < 8; v += 1) sum += COS[basis + v] * temp[v * 8 + x];
      const value = Math.round(sum + 128);
      out[(y0 + y) * stride + x0 + x] = value < 0 ? 0 : value > 255 ? 255 : value;
    }
  }
}

/**
 * Ein (vollständiges) JPEG dekodieren.
 * @param {Uint8Array} bytes JPEG-Datenstrom (SOI … EOI).
 * @returns {{width:number, height:number, components:number, data:Uint8Array}}
 *   `data` mit den Komponenten pixelweise verschachtelt (width·height·components).
 */
export function decodeJpeg(bytes) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error('JPEG: missing SOI');
  const quant = [];
  const dcTables = [];
  const acTables = [];
  let frame = null;
  let restartInterval = 0;
  let pos = 2;
  const u16 = (at) => (bytes[at] << 8) | bytes[at + 1];

  while (pos < bytes.length) {
    if (bytes[pos] !== 0xff) {
      pos += 1;
      continue;
    }
    const marker = bytes[pos + 1];
    pos += 2;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0xff) {
      if (marker === 0xff) pos -= 1;
      continue;
    }
    if (marker === 0xd9) break; // EOI
    const length = u16(pos);
    const segment = pos + 2;
    const segmentEnd = pos + length;
    if (marker === 0xdb) {
      // DQT
      for (let at = segment; at < segmentEnd; ) {
        const precision = bytes[at] >> 4;
        const id = bytes[at] & 15;
        at += 1;
        const table = new Float64Array(64);
        for (let k = 0; k < 64; k += 1) {
          table[k] = precision ? u16(at) : bytes[at];
          at += precision ? 2 : 1;
        }
        quant[id] = table;
      }
    } else if (marker === 0xc4) {
      // DHT
      for (let at = segment; at < segmentEnd; ) {
        const tableClass = bytes[at] >> 4;
        const id = bytes[at] & 15;
        const counts = bytes.subarray(at + 1, at + 17);
        const total = counts.reduce((sum, n) => sum + n, 0);
        const symbols = bytes.slice(at + 17, at + 17 + total);
        (tableClass ? acTables : dcTables)[id] = buildHuffman(counts, symbols);
        at += 17 + total;
      }
    } else if (marker === 0xdd) {
      restartInterval = u16(segment);
    } else if (marker === 0xc0 || marker === 0xc1) {
      if (bytes[segment] !== 8) throw new Error(`JPEG: ${bytes[segment]}-bit samples are not supported`);
      const height = u16(segment + 1);
      const width = u16(segment + 3);
      const count = bytes[segment + 5];
      const components = [];
      for (let i = 0; i < count; i += 1) {
        const at = segment + 6 + i * 3;
        components.push({
          id: bytes[at],
          h: bytes[at + 1] >> 4,
          v: bytes[at + 1] & 15,
          quantId: bytes[at + 2],
        });
      }
      const hMax = Math.max(...components.map((c) => c.h));
      const vMax = Math.max(...components.map((c) => c.v));
      const mcusX = Math.ceil(width / (8 * hMax));
      const mcusY = Math.ceil(height / (8 * vMax));
      for (const component of components) {
        component.blocksX = mcusX * component.h;
        component.blocksY = mcusY * component.v;
        component.stride = component.blocksX * 8;
        component.plane = new Uint8Array(component.stride * component.blocksY * 8);
        component.temp = new Float64Array(64);
        component.pred = 0;
        // Ohne Mehrfachscan nur so viele Blöcke, wie die Komponente füllt.
        component.ownBlocksX = Math.ceil(Math.ceil((width * component.h) / hMax) / 8);
        component.ownBlocksY = Math.ceil(Math.ceil((height * component.v) / vMax) / 8);
      }
      frame = { width, height, components, hMax, vMax, mcusX, mcusY };
    } else if (marker >= 0xc2 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      throw new Error('JPEG: only baseline sequential JPEG is supported');
    } else if (marker === 0xda) {
      // SOS
      if (!frame) throw new Error('JPEG: scan before frame header');
      const count = bytes[segment];
      const scan = [];
      for (let i = 0; i < count; i += 1) {
        const at = segment + 1 + i * 2;
        const component = frame.components.find((c) => c.id === bytes[at]);
        if (!component) throw new Error('JPEG: scan names an unknown component');
        component.dc = dcTables[bytes[at + 1] >> 4];
        component.ac = acTables[bytes[at + 1] & 15];
        component.quant = quant[component.quantId];
        if (!component.dc || !component.ac || !component.quant)
          throw new Error('JPEG: missing Huffman or quantisation table');
        component.pred = 0;
        scan.push(component);
      }
      const reader = createBitReader(bytes, segmentEnd);
      const coefficients = new Float64Array(64);
      const single = scan.length === 1;
      const units = single
        ? scan[0].ownBlocksX * scan[0].ownBlocksY
        : frame.mcusX * frame.mcusY;
      for (let n = 0; n < units; n += 1) {
        if (restartInterval && n && n % restartInterval === 0) {
          reader.restart();
          for (const component of scan) component.pred = 0;
        }
        if (single) {
          const c = scan[0];
          const bx = n % c.ownBlocksX;
          const by = Math.floor(n / c.ownBlocksX);
          decodeBlock(reader, c, coefficients, c.plane, c.stride, bx * 8, by * 8);
        } else {
          const mx = n % frame.mcusX;
          const my = Math.floor(n / frame.mcusX);
          for (const c of scan)
            for (let v = 0; v < c.v; v += 1)
              for (let h = 0; h < c.h; h += 1)
                decodeBlock(
                  reader,
                  c,
                  coefficients,
                  c.plane,
                  c.stride,
                  (mx * c.h + h) * 8,
                  (my * c.v + v) * 8,
                );
        }
      }
      pos = reader.end();
      continue;
    }
    pos = segmentEnd;
  }
  if (!frame) throw new Error('JPEG: no frame');

  const { width, height, components, hMax, vMax } = frame;
  const n = components.length;
  const data = new Uint8Array(width * height * n);
  components.forEach((c, index) => {
    const sx = c.h / hMax;
    const sy = c.v / vMax;
    for (let y = 0; y < height; y += 1) {
      const row = Math.floor(y * sy) * c.stride;
      let target = y * width * n + index;
      for (let x = 0; x < width; x += 1) {
        data[target] = c.plane[row + Math.floor(x * sx)];
        target += n;
      }
    }
  });
  return { width, height, components: n, data };
}
