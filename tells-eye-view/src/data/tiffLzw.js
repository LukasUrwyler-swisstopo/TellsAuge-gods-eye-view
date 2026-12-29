/**
 * @file LZW-Dekompression für TIFF (Compression = 5), ohne Zusatzbibliothek.
 *
 * TIFF 6.0, Abschnitt 13: Codes MSB-first, 9 bis 12 Bit, Clear = 256,
 * EOI = 257, Codebreite wächst eine Stelle früher ("early change", wie
 * libtiff). Gebraucht für die DSM-Raster der Spezialbefliegungen (Float32,
 * LZW; per Tag-Lesung geprüft).
 * @module data/tiffLzw
 */

const CLEAR = 256;
const EOI = 257;
/** Tabellen für alle Aufrufe (das Entpacken läuft in einem Zug). */
const starts = new Int32Array(4096);
const lengths = new Int32Array(4096);

/**
 * @param {Uint8Array} input LZW-Daten einer Kachel.
 * @param {number} [expected] Erwartete Ausgabelänge (Bytes), für den Puffer.
 * @returns {Uint8Array}
 */
export function decodeTiffLzw(input, expected = input.length * 4) {
  let out = new Uint8Array(Math.max(expected, 1024));
  let outLength = 0;
  const ensure = (extra) => {
    if (outLength + extra <= out.length) return;
    const next = new Uint8Array(Math.max(out.length * 2, outLength + extra));
    next.set(out.subarray(0, outLength));
    out = next;
  };

  // Tabelle: je Code Anfang und Länge in `out` (Einträge zeigen auf bereits
  // geschriebene Folgen; neue Einträge = vorherige Folge + 1 Byte).
  let next = 258;
  let width = 9;
  let previous = -1;

  let position = 0;
  let buffer = 0;
  let filled = 0;
  const read = () => {
    while (filled < width) {
      if (position >= input.length) return EOI;
      buffer = (buffer << 8) | input[position];
      position += 1;
      filled += 8;
    }
    filled -= width;
    return (buffer >>> filled) & ((1 << width) - 1);
  };

  for (;;) {
    const code = read();
    if (code === EOI) break;
    if (code === CLEAR) {
      next = 258;
      width = 9;
      previous = -1;
      continue;
    }
    if (previous < 0) {
      // Erster Code nach Clear: ein einzelnes Byte.
      ensure(1);
      starts[code] = outLength;
      lengths[code] = 1;
      out[outLength] = code;
      outLength += 1;
      previous = code;
      continue;
    }
    let start;
    let length;
    if (code < next) {
      // Bekannter Code: seine Folge ausgeben.
      if (code < 256) {
        ensure(1);
        start = outLength;
        length = 1;
        out[outLength] = code;
        outLength += 1;
      } else {
        length = lengths[code];
        ensure(length);
        start = outLength;
        out.copyWithin(outLength, starts[code], starts[code] + length);
        outLength += length;
      }
      // Neuer Eintrag: vorherige Folge + erstes Byte dieser Folge.
      if (next < 4096) {
        const prevLength = previous < 256 ? 1 : lengths[previous];
        starts[next] = start - prevLength;
        lengths[next] = prevLength + 1;
        // Die vorherige Folge steht direkt vor `start` in `out`.
        next += 1;
      }
    } else {
      // KwKwK: vorherige Folge + ihr erstes Byte.
      const prevStart = previous < 256 ? -1 : starts[previous];
      const prevLength = previous < 256 ? 1 : lengths[previous];
      ensure(prevLength + 1);
      start = outLength;
      if (previous < 256) out[outLength] = previous;
      else out.copyWithin(outLength, prevStart, prevStart + prevLength);
      out[outLength + prevLength] = out[outLength];
      outLength += prevLength + 1;
      if (next < 4096) {
        starts[next] = start;
        lengths[next] = prevLength + 1;
        next += 1;
      }
    }
    previous = code;
    // Early change: eine Stelle breiter, sobald der nächste Code sie braucht.
    if (next + 1 >= 1 << width && width < 12) width += 1;
  }
  return out.subarray(0, outLength);
}
