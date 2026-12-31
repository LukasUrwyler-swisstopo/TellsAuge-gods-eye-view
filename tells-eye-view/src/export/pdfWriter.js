/**
 * @file Kleiner PDF-Schreiber (PDF 1.4) ohne Abhängigkeiten: Seiten mit Text
 * (Helvetica, WinAnsi), Linien, Rechtecken und Bildern (JPEG oder RGB mit
 * Deflate). Genug für Berichtsseiten wie das Höhenprofil; Koordinaten in pt
 * mit Ursprung oben links (intern auf das PDF-System unten links umgerechnet).
 * Referenz: ISO 32000-1:2008 (PDF 1.7), Abschnitte 7.5 (Dateiaufbau),
 * 8.9 (Bilder), 9.6 (Standard-14-Schriften), Anhang D (WinAnsiEncoding).
 * @module export/pdfWriter
 */

/** A4 quer in pt (1 pt = 1/72 Zoll). */
export const A4_LANDSCAPE = Object.freeze({ width: 841.89, height: 595.28 });

// WinAnsiEncoding 0x80–0x9F (ISO 32000-1, Anhang D.2); 0xA0–0xFF = Latin-1.
const WIN_ANSI_HIGH = new Map([
  [0x20ac, 0x80], [0x201a, 0x82], [0x0192, 0x83], [0x201e, 0x84], [0x2026, 0x85],
  [0x2020, 0x86], [0x2021, 0x87], [0x02c6, 0x88], [0x2030, 0x89], [0x0160, 0x8a],
  [0x2039, 0x8b], [0x0152, 0x8c], [0x017d, 0x8e], [0x2018, 0x91], [0x2019, 0x92],
  [0x201c, 0x93], [0x201d, 0x94], [0x2022, 0x95], [0x2013, 0x96], [0x2014, 0x97],
  [0x02dc, 0x98], [0x2122, 0x99], [0x0161, 0x9a], [0x203a, 0x9b], [0x0153, 0x9c],
  [0x017e, 0x9e], [0x0178, 0x9f],
]);
// Zeichen ohne WinAnsi-Code: lesbarer Ersatz.
const FALLBACK = new Map([
  [0x2212, '-'], [0x2192, '->'], [0x2190, '<-'], [0x0394, 'D'], [0x2248, '~'],
  [0x2264, '<='], [0x2265, '>='], [0x2009, ' '], [0x202f, ' '], [0x2011, '-'],
  // Formelzeichen (Voellmy ξ, Dichte ρ, Strickler m^⅓/s).
  [0x03be, 'xi'], [0x03c1, 'rho'], [0x2153, '(1/3)'], [0x03c3, 'sigma'], [0x221a, 'sqrt'],
]);

/** Text als WinAnsi-Bytes (Helvetica der Standard-14-Schriften). */
export function winAnsiBytes(text) {
  const out = [];
  for (const char of String(text)) {
    const code = char.codePointAt(0);
    if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff)) out.push(code);
    else if (WIN_ANSI_HIGH.has(code)) out.push(WIN_ANSI_HIGH.get(code));
    else if (FALLBACK.has(code)) for (const c of FALLBACK.get(code)) out.push(c.charCodeAt(0));
    else if (code === 0x09 || code === 0x0a) out.push(0x20);
    else out.push(0x3f); // ?
  }
  return out;
}

/** PDF-Literalstring; Klammern, Backslash und Nicht-ASCII maskiert. */
function literal(bytes) {
  let out = '(';
  for (const b of bytes) {
    if (b === 0x28 || b === 0x29 || b === 0x5c) out += `\\${String.fromCharCode(b)}`;
    else if (b < 0x20 || b > 0x7e) out += `\\${b.toString(8).padStart(3, '0')}`;
    else out += String.fromCharCode(b);
  }
  return `${out})`;
}

/** Textstring für das Info-Wörterbuch (UTF-16BE mit BOM, falls nötig). */
function infoString(text) {
  const value = String(text);
  if (/^[\x20-\x7e]*$/.test(value)) return literal([...value].map((c) => c.charCodeAt(0)));
  let hex = 'FEFF';
  for (let i = 0; i < value.length; i += 1) hex += value.charCodeAt(i).toString(16).padStart(4, '0').toUpperCase();
  return `<${hex}>`;
}

const num = (value) => {
  const rounded = Math.round(value * 1000) / 1000;
  return Object.is(rounded, -0) ? '0' : String(rounded);
};
const rgb = (color) => color.map((c) => num(c / 255)).join(' ');

/** Zeichenbreiten der Standard-14-Schriften (Adobe Font Metrics, 1/1000 em) für U+0020 … U+007E. */
const HELVETICA = '278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556 1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778 667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 333 556 556 500 556 556 278 556 556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 260 334 584'.split(' ').map(Number);
const HELVETICA_BOLD = '278 333 474 556 556 889 722 238 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 333 333 584 584 584 611 975 722 722 722 722 667 611 778 722 278 556 722 611 833 722 778 667 778 722 667 611 722 667 944 667 667 611 333 278 333 584 556 333 556 611 556 611 556 333 611 611 278 278 556 278 889 611 611 611 611 389 556 333 611 556 778 556 556 500 389 280 389 584'.split(' ').map(Number);
/** Übrige Zeichen aus WinAnsi; Buchstaben mit Akzent sind so breit wie ohne. */
const OTHER_WIDTHS = new Map([['²', 333], ['³', 333], ['·', 278], ['±', 584], ['×', 584], ['°', 400], ['…', 1000], ['—', 1000], ['’', 222], ['‘', 222], ['\u00a0', 278]]);

/** Textbreite in Helvetica: Rechtsbündige Zahlen stehen damit genau untereinander. */
export function approximateWidth(text, size, bold = false) {
  const widths = bold ? HELVETICA_BOLD : HELVETICA;
  let units = 0;
  for (const char of String(text)) {
    // Ersatzzeichen (−, ≤ …) so messen, wie sie gesetzt werden.
    for (const sign of FALLBACK.get(char.codePointAt(0)) ?? char)
      units += widths[sign.codePointAt(0) - 32] ?? OTHER_WIDTHS.get(sign) ?? widths[(sign.normalize('NFD').codePointAt(0) ?? 0) - 32] ?? 556;
  }
  return (units * size) / 1000;
}

/** Deflate (zlib, für /FlateDecode) über die Compression Streams API. */
export async function deflateBytes(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * Ein neues PDF-Dokument.
 * @param {{title?: string, subject?: string, measure?: (text: string, size: number, bold: boolean) => number}} [options]
 */
export function createPdfDocument({ title = '', subject = '', measure = approximateWidth } = {}) {
  const images = [];
  const pages = [];

  const textWidth = (text, size, bold = false) => measure(String(text), size, bold);

  /**
   * Ein Bild registrieren.
   * @param {{bytes: Uint8Array, width: number, height: number, filter: 'DCTDecode'|'FlateDecode'}} image
   *   JPEG-Bytes (DCTDecode) oder deflate-komprimierte RGB-Pixel (FlateDecode).
   * @returns {string} Name für `page.image`.
   */
  function addImage({ bytes, width, height, filter }) {
    if (!['DCTDecode', 'FlateDecode'].includes(filter)) throw new TypeError(`Unsupported image filter ${filter}`);
    const name = `Im${images.length + 1}`;
    images.push({ name, bytes, width, height, filter });
    return name;
  }

  function addPage({ width, height } = A4_LANDSCAPE) {
    const ops = [];
    const used = new Set();
    const Y = (y) => height - y;
    const page = {
      width,
      height,
      textWidth,
      /** Text auf der Grundlinie `y` (von oben); align: left | center | right. */
      text(value, x, y, { size = 10, bold = false, color = [0, 0, 0], align = 'left' } = {}) {
        const text = String(value ?? '');
        if (!text) return 0;
        const w = textWidth(text, size, bold);
        const left = align === 'right' ? x - w : align === 'center' ? x - w / 2 : x;
        ops.push(`BT /${bold ? 'F2' : 'F1'} ${num(size)} Tf ${rgb(color)} rg ${num(left)} ${num(Y(y))} Td ${literal(winAnsiBytes(text))} Tj ET`);
        return w;
      },
      /** Text auf höchstens `maxWidth` umbrechen; gibt die Zeilen zurück. */
      wrap(value, maxWidth, { size = 10, bold = false } = {}) {
        const lines = [];
        let line = '';
        for (const word of String(value ?? '').split(/\s+/).filter(Boolean)) {
          const next = line ? `${line} ${word}` : word;
          if (line && textWidth(next, size, bold) > maxWidth) {
            lines.push(line);
            line = word;
          } else line = next;
        }
        if (line) lines.push(line);
        return lines;
      },
      line(x1, y1, x2, y2, { width: lineWidth = 0.5, color = [0, 0, 0] } = {}) {
        ops.push(`${num(lineWidth)} w ${rgb(color)} RG ${num(x1)} ${num(Y(y1))} m ${num(x2)} ${num(Y(y2))} l S`);
      },
      rect(x, y, w, h, { fill = null, stroke = null, width: lineWidth = 0.5 } = {}) {
        const paint = fill && stroke ? 'B' : fill ? 'f' : 'S';
        ops.push(
          `${fill ? `${rgb(fill)} rg ` : ''}${stroke ? `${num(lineWidth)} w ${rgb(stroke)} RG ` : ''}${num(x)} ${num(Y(y + h))} ${num(w)} ${num(h)} re ${paint}`,
        );
      },
      /** Bild `name` in das Rechteck (x, y, w, h) zeichnen. */
      image(name, x, y, w, h) {
        if (!images.some((image) => image.name === name)) throw new Error(`Unknown image ${name}`);
        used.add(name);
        ops.push(`q ${num(w)} 0 0 ${num(h)} ${num(x)} ${num(Y(y + h))} cm /${name} Do Q`);
      },
    };
    pages.push({ page, ops, used });
    return page;
  }

  /** Das PDF als Bytes. */
  function toBytes() {
    const encoder = new TextEncoder();
    const chunks = [];
    const offsets = [];
    let length = 0;
    const push = (part) => {
      const bytes = typeof part === 'string' ? encoder.encode(part) : part;
      chunks.push(bytes);
      length += bytes.length;
    };
    const object = (id, body, stream = null) => {
      offsets[id] = length;
      push(`${id} 0 obj\n${body}\n`);
      if (stream) {
        push('stream\n');
        push(stream);
        push('\nendstream\n');
      }
      push('endobj\n');
    };

    // Nummern: 1 Katalog, 2 Seitenbaum, 3/4 Schriften, 5 Info, dann Bilder, dann Seiten.
    const imageIds = new Map(images.map((image, i) => [image.name, 6 + i]));
    const firstPageId = 6 + images.length;
    const pageIds = pages.map((_, i) => firstPageId + i * 2);

    push('%PDF-1.4\n');
    push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));
    object(1, '<< /Type /Catalog /Pages 2 0 R >>');
    object(2, `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`);
    object(3, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    object(4, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    const now = new Date();
    const stamp = `D:${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}${String(now.getUTCDate()).padStart(2, '0')}${String(now.getUTCHours()).padStart(2, '0')}${String(now.getUTCMinutes()).padStart(2, '0')}${String(now.getUTCSeconds()).padStart(2, '0')}Z`;
    object(
      5,
      `<< /Title ${infoString(title)} /Subject ${infoString(subject)} /Producer (Tell's Auge) /Creator (Tell's Auge) /CreationDate (${stamp}) >>`,
    );
    for (const image of images)
      object(
        imageIds.get(image.name),
        `<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /${image.filter} /Length ${image.bytes.length} >>`,
        image.bytes,
      );
    pages.forEach(({ page, ops, used }, i) => {
      const content = encoder.encode(ops.join('\n'));
      const xobjects = [...used].map((name) => `/${name} ${imageIds.get(name)} 0 R`).join(' ');
      object(
        pageIds[i],
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(page.width)} ${num(page.height)}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >>${xobjects ? ` /XObject << ${xobjects} >>` : ''} >> /Contents ${pageIds[i] + 1} 0 R >>`,
      );
      object(pageIds[i] + 1, `<< /Length ${content.length} >>`, content);
    });

    const size = firstPageId + pages.length * 2;
    const xref = length;
    let table = `xref\n0 ${size}\n0000000000 65535 f \n`;
    for (let id = 1; id < size; id += 1) table += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
    push(table);
    push(`trailer\n<< /Size ${size} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`);

    const out = new Uint8Array(length);
    let at = 0;
    for (const chunk of chunks) {
      out.set(chunk, at);
      at += chunk.length;
    }
    return out;
  }

  return { addImage, addPage, toBytes, textWidth };
}
