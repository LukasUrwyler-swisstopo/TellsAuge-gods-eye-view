import { lv95ToWgs84 } from '../data/lv95.js';
import { signedArea2 } from '../export/features.js';

/**
 * @file Shapefile-Leser (ESRI Shapefile Technical Description, 1998) ohne
 * Zusatzbibliothek: .shp und .dbf zu GeoJSON in WGS 84. Z-Werte bleiben als
 * dritte Koordinate, M-Werte fallen weg. Gegenstück: export/shapefile.js.
 * @module import/shapefileReader
 */

/** 1 Punkt, 3 Linie, 5 Polygon, 8 Mehrfachpunkt; +10 mit Z, +20 mit M. */
const baseType = (type) => type % 10;
const hasZ = (type) => type > 10 && type < 20;

/** Datensätze einer .shp: Typ, Lage im Puffer, Rechteck und Umfang, noch ohne Koordinaten. */
export function shapeRecords(shp) {
  const view = new DataView(shp.buffer, shp.byteOffset, shp.byteLength);
  if (shp.length < 100 || view.getInt32(0, false) !== 9994) throw new Error('Not a shapefile');
  const records = [];
  let at = 100;
  let index = 0;
  while (at + 12 <= shp.length) {
    const end = at + 8 + view.getInt32(at + 4, false) * 2;
    const start = at + 8;
    if (end > shp.length || end <= start) break;
    const type = view.getInt32(start, true);
    const base = baseType(type);
    const f64 = (offset) => view.getFloat64(start + offset, true);
    if (type && base === 1) {
      const [x, y] = [f64(4), f64(12)];
      records.push({ index, base, start, box: [x, y, x, y], parts: 1, points: 1, z: hasZ(type) && start + 28 <= end ? 20 : null });
    } else if (type && [3, 5, 8].includes(base)) {
      const multi = base === 8;
      const parts = multi ? 1 : view.getInt32(start + 36, true);
      const points = view.getInt32(start + (multi ? 36 : 40), true);
      if (parts < 0 || points < 0 || start + (multi ? 40 : 44 + 4 * parts) + 16 * points > end) throw new Error('Damaged shapefile');
      // Nach den Lagen: tiefste und höchste Höhe, dann je Punkt eine.
      const z = (multi ? 40 : 44 + 4 * parts) + 16 * points + 16;
      if (points) records.push({ index, base, start, box: [f64(4), f64(12), f64(20), f64(28)], parts: multi ? points : parts, points, z: hasZ(type) && start + z + 8 * points <= end ? z : null });
    }
    at = end;
    index += 1;
  }
  return records;
}

const inRing = ([x, y], ring) => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

/** Ringe zu Polygonen: Aussenringe im Uhrzeigersinn, Löcher in ihren Aussenring. */
function polygons(rings) {
  const outer = [];
  const holes = [];
  for (const ring of rings) if (ring.length > 3) (signedArea2(ring) <= 0 ? outer : holes).push(ring);
  // Manche Programme schreiben alles umgekehrt: dann sind es keine Löcher.
  if (!outer.length) return holes.map((ring) => [ring]);
  const out = outer.map((ring) => [ring]);
  for (const hole of holes) {
    const home = out.length === 1 ? out[0] : out.find(([ring]) => inRing(hole[0], ring));
    if (home) home.push(hole);
    else out.push([hole]);
  }
  return out;
}

/** Die Geometrie eines Datensatzes, Koordinaten mit `project` nach [Länge, Breite]. */
export function shapeGeometry(shp, record, project) {
  const view = new DataView(shp.buffer, shp.byteOffset, shp.byteLength);
  const { base, start, points, z = null } = record;
  const read = (offset, count) =>
    Array.from({ length: count }, (_, i) => {
      const at = [view.getFloat64(start + offset + i * 16, true), view.getFloat64(start + offset + i * 16 + 8, true)];
      const height = z === null ? Number.NaN : view.getFloat64(start + z + i * 8, true);
      // Kleiner als -10^38 heisst in Shapefiles "kein Wert".
      return Number.isFinite(height) && Math.abs(height) <= 1_000_000 ? [...at, height] : at;
    });
  const place = ([x, y, ...height]) => [...project(x, y), ...height];
  if (base === 1) return { type: 'Point', coordinates: place(read(4, 1)[0]) };
  const map = (list) => list.map(place);
  if (base === 8) return { type: 'MultiPoint', coordinates: map(read(40, points)) };
  const from = Array.from({ length: record.parts }, (_, i) => view.getInt32(start + 44 + 4 * i, true));
  const all = read(44 + 4 * record.parts, points);
  const parts = from.map((first, i) => all.slice(first, from[i + 1] ?? points));
  if (base === 3) {
    const lines = parts.filter((part) => part.length > 1).map(map);
    if (!lines.length) return null;
    return lines.length === 1 ? { type: 'LineString', coordinates: lines[0] } : { type: 'MultiLineString', coordinates: lines };
  }
  // Drehrichtung und Löcher in den Originalkoordinaten bestimmen.
  const list = polygons(parts).map((rings) => rings.map(map));
  if (!list.length) return null;
  return list.length === 1 ? { type: 'Polygon', coordinates: list[0] } : { type: 'MultiPolygon', coordinates: list };
}

/** Zeichensatz aus der .cpg ("UTF-8", "1252", "ANSI 1252"), sonst Windows-1252. */
function decoderFor(cpg) {
  const text = cpg ? new TextDecoder().decode(cpg).trim() : '';
  const page = /^(?:ansi\s*|cp|windows-)?(125\d)$/i.exec(text)?.[1];
  const iso = /^(?:iso[- ]?)?8859[- ]?(\d+)$|^88591$/i.exec(text);
  try {
    return new TextDecoder(page ? `windows-${page}` : iso ? `iso-8859-${iso[1] || 1}` : text || 'windows-1252');
  } catch {
    return new TextDecoder('windows-1252');
  }
}

/** Attribute einer .dbf: `row(i)` gibt ein Objekt, null für gelöschte Datensätze. */
export function dbfTable(dbf, cpg = null) {
  if (!dbf || dbf.length < 33) return { row: () => ({}) };
  const view = new DataView(dbf.buffer, dbf.byteOffset, dbf.byteLength);
  const decoder = decoderFor(cpg);
  const headerLength = view.getUint16(8, true);
  const recordLength = view.getUint16(10, true);
  const fields = [];
  let offset = 1;
  for (let at = 32; at + 32 <= headerLength && dbf[at] !== 0x0d; at += 32) {
    const raw = dbf.subarray(at, at + 11);
    const zero = raw.indexOf(0);
    const type = String.fromCharCode(dbf[at + 11]);
    // C-Felder über 255 Zeichen: das obere Byte steht bei den Nachkommastellen.
    const length = dbf[at + 16] + (type === 'C' ? dbf[at + 17] * 256 : 0);
    fields.push({ name: decoder.decode(zero < 0 ? raw : raw.subarray(0, zero)).trim(), type, length, offset });
    offset += length;
  }
  const value = (at, { type, length }) => {
    const text = decoder.decode(dbf.subarray(at, at + length)).replace(/\0+$/, '').trim();
    if (type === 'N' || type === 'F') return text && !text.includes('*') && Number.isFinite(Number(text)) ? Number(text) : null;
    if (type === 'I') return view.getInt32(at, true);
    if (type === 'L') return /^[YyTt]$/.test(text) ? true : /^[NnFf]$/.test(text) ? false : null;
    if (type === 'D') return /^\d{8}$/.test(text) ? `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6)}` : null;
    return text || null;
  };
  return {
    row(index) {
      const at = headerLength + index * recordLength;
      if (at + recordLength > dbf.length) return {};
      if (dbf[at] === 0x2a) return null;
      return Object.fromEntries(fields.map((field) => [field.name, value(at + field.offset, field)]));
    },
  };
}

/**
 * Der EPSG-Code einer .prj: aus AUTHORITY, sonst die Schweizer Systeme und
 * WGS 84 am Namen (ESRI-WKT nennt keinen Code). null, wenn unklar.
 */
export function epsgOfPrj(prj) {
  const text = String(prj || '');
  const code = /AUTHORITY\["EPSG","?(\d+)"?\]\]\s*$/i.exec(text)?.[1];
  if (code) return Number(code);
  if (/^\s*PROJCS\["[^"]*(LV95|2056)/i.test(text)) return 2056;
  if (/^\s*PROJCS\["[^"]*(LV03|21781)/i.test(text)) return 21781;
  const utm = /^\s*PROJCS\["(WGS_1984|ETRS_1989)_UTM_Zone_(\d+)([NS])"/i.exec(text);
  if (utm) return (utm[1].startsWith('E') ? 25800 : /S/i.test(utm[3]) ? 32700 : 32600) + Number(utm[2]);
  if (/^\s*PROJCS\["WGS_1984_Web_Mercator/i.test(text)) return 3857;
  if (/^\s*GEOGCS\["(GCS_)?WGS[_ ](19)?84/i.test(text)) return 4326;
  return null;
}

/** LV95 mit den Formeln der App, WGS 84 unverändert; null für alles andere. */
export const builtinInverse = (epsg) =>
  epsg === 2056 ? (x, y) => lv95ToWgs84(x, y).slice(0, 2) : epsg === 4326 ? (x, y) => [x, y] : null;
