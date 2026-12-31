/**
 * @file GeoPackage lesen (OGC 12-128) ohne Zusatzbibliothek: die Tabellen einer
 * SQLite-Datei und ihre Geometrien (WKB). Gelesen werden alle Feature-Tabellen;
 * Kachelpyramiden bleiben weg. Dateiformat: https://www.sqlite.org/fileformat2.html.
 * Gegenstück: export/geopackage.js.
 * @module import/geopackageReader
 */

const fail = (code) => {
  throw Object.assign(new Error(code), { code });
};

/** Zugriff auf die Tabellen einer SQLite-Datei. */
export function openSqlite(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 512 || new TextDecoder().decode(bytes.subarray(0, 15)) !== 'SQLite format 3') fail('not-sqlite');
  const pageSize = view.getUint16(16) === 1 ? 65_536 : view.getUint16(16);
  const usable = pageSize - bytes[20];
  const text = new TextDecoder(['utf-8', 'utf-8', 'utf-16le', 'utf-16be'][view.getUint32(56)] ?? 'utf-8');
  const pages = Math.floor(bytes.length / pageSize);

  /** [Wert, nächste Stelle]; ganze Zahlen über 2^53 verlieren Genauigkeit. */
  function varint(at) {
    let value = 0;
    for (let i = 0; i < 9; i += 1) {
      const byte = bytes[at + i];
      if (i === 8) return [(value >= 2 ** 55 ? value - 2 ** 56 : value) * 256 + byte, at + 9];
      value = value * 128 + (byte & 127);
      if (byte < 128) return [value, at + i + 1];
    }
    return [value, at + 9];
  }
  /** Die ganze Zeile, mit den Überlaufseiten. */
  function payloadOf(at, size) {
    const most = usable - 35;
    if (size <= most) return bytes.subarray(at, at + size);
    const least = Math.floor(((usable - 12) * 32) / 255) - 23;
    const k = least + ((size - least) % (usable - 4));
    const local = k <= most ? k : least;
    const out = new Uint8Array(size);
    out.set(bytes.subarray(at, at + local));
    let next = view.getUint32(at + local);
    let filled = local;
    while (next && filled < size) {
      const start = (next - 1) * pageSize;
      if (start + pageSize > bytes.length) fail('damaged');
      const part = bytes.subarray(start + 4, start + Math.min(usable, 4 + size - filled));
      out.set(part, filled);
      filled += part.length;
      next = view.getUint32(start);
    }
    return out;
  }
  function recordOf(payload) {
    const own = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    const read = (at) => {
      let value = 0;
      for (let i = 0; i < 9; i += 1) {
        value = value * 128 + (payload[at + i] & 127);
        if (payload[at + i] < 128) return [value, at + i + 1];
      }
      return [value, at + 9];
    };
    const [head, start] = read(0);
    const values = [];
    let at = start;
    let body = head;
    while (at < head) {
      const [type, next] = read(at);
      at = next;
      if (type === 0) values.push(null);
      else if (type <= 6) {
        const size = [0, 1, 2, 3, 4, 6, 8][type];
        let value = own.getInt8(body);
        for (let i = 1; i < size; i += 1) value = value * 256 + payload[body + i];
        values.push(value);
        body += size;
      } else if (type === 7) {
        values.push(own.getFloat64(body));
        body += 8;
      } else if (type === 8 || type === 9) values.push(type - 8);
      else {
        const size = Math.floor((type - 12) / 2);
        const part = payload.subarray(body, body + size);
        values.push(type % 2 ? text.decode(part) : part);
        body += size;
      }
    }
    return values;
  }
  /** Alle Zeilen einer Tabelle: `visit(rowid, Werte)`; `false` beendet das Lesen. */
  function eachRow(root, visit) {
    const seen = new Set();
    const walk = (number) => {
      if (number < 1 || number > pages || seen.has(number)) fail('damaged');
      seen.add(number);
      const page = (number - 1) * pageSize;
      const head = page + (number === 1 ? 100 : 0);
      const type = bytes[head];
      const count = view.getUint16(head + 3);
      if (type !== 13 && type !== 5) fail('damaged');
      for (let i = 0; i < count; i += 1) {
        const cell = page + view.getUint16(head + (type === 13 ? 8 : 12) + 2 * i);
        if (type === 5) {
          if (walk(view.getUint32(cell)) === false) return false;
          continue;
        }
        const [size, a] = varint(cell);
        const [id, b] = varint(a);
        if (visit(id, recordOf(payloadOf(b, size))) === false) return false;
      }
      return type === 5 ? walk(view.getUint32(head + 8)) : true;
    };
    walk(root);
  }
  const schema = new Map();
  eachRow(1, (_id, [kind, name, , root, sql]) => {
    if (kind === 'table') schema.set(String(name).toLowerCase(), { name, root, columns: columnsOf(sql) });
  });
  return {
    /** Name der Tabelle, wie er in der Datei steht, oder null. */
    has: (name) => schema.has(name.toLowerCase()),
    columns: (name) => schema.get(name.toLowerCase())?.columns.map(({ name: column }) => column) ?? [],
    /** Zeilen als Objekte Spalte → Wert. */
    each(name, visit) {
      const table = schema.get(name.toLowerCase());
      if (!table) fail('no-table');
      eachRow(table.root, (id, values) => visit(Object.fromEntries(table.columns.map(({ name: column, rowid }, i) => [column, rowid ? id : (values[i] ?? null)]))));
    },
    rows(name) {
      const out = [];
      if (schema.has(name.toLowerCase())) this.each(name, (row) => void out.push(row));
      return out;
    },
  };
}

/** Spalten aus dem CREATE TABLE: Namen, und welche die Zeilennummer ist (INTEGER PRIMARY KEY). */
export function columnsOf(sql) {
  const source = String(sql ?? '').replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ');
  const body = source.slice(source.indexOf('(') + 1, source.lastIndexOf(')'));
  const parts = [];
  let [depth, quote, from] = [0, '', 0];
  for (let i = 0; i < body.length; i += 1) {
    const c = body[i];
    if (quote) {
      if (c === quote) quote = '';
    } else if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '[') quote = ']';
    else if (c === '(') depth += 1;
    else if (c === ')') depth -= 1;
    else if (c === ',' && !depth) {
      parts.push(body.slice(from, i));
      from = i + 1;
    }
  }
  parts.push(body.slice(from));
  const key = parts.map((part) => /^\s*(?:CONSTRAINT\s+\S+\s+)?PRIMARY\s+KEY\s*\(\s*["'`[]?([^"'`\],)\s]+)["'`\]]?(?:\s+(?:ASC|DESC|AUTOINCREMENT))*\s*\)/i.exec(part)?.[1]).find(Boolean)?.trim().toLowerCase();
  return parts
    .map((part) => part.trim())
    .filter((part) => part && !/^(CONSTRAINT|PRIMARY\s+KEY|UNIQUE|CHECK|FOREIGN\s+KEY)\b/i.test(part))
    .map((part) => {
      const match = /^(?:"((?:[^"]|"")*)"|`([^`]*)`|\[([^\]]*)\]|'([^']*)'|([^\s(]+))\s*([\s\S]*)$/.exec(part);
      const name = (match[1]?.replaceAll('""', '"') ?? match[2] ?? match[3] ?? match[4] ?? match[5]).trim();
      const type = /^(\w+)/.exec(match[6])?.[1]?.toUpperCase() ?? '';
      return { name, type, rowid: type === 'INTEGER' && (/\bPRIMARY\s+KEY\b/i.test(match[6]) || name.toLowerCase() === key) };
    });
}

/** GeoPackage-Geometrie → GeoJSON mit `project(x, y)`; null bei leeren oder gekrümmten Geometrien. */
export function blobGeometry(blob, project = (x, y) => [x, y]) {
  if (!(blob instanceof Uint8Array) || blob.length < 13 || blob[0] !== 0x47 || blob[1] !== 0x50) return null;
  const flags = blob[3];
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  let at = 8 + [0, 32, 48, 48, 64][(flags >> 1) & 7];
  const shape = () => {
    const little = view.getUint8(at) === 1;
    const raw = view.getUint32(at + 1, little);
    at += 5;
    // ISO: +1000 Z, +2000 M, +3000 ZM; EWKB: hohe Bits.
    const kind = (raw & 0xffff) % 1000;
    const thousand = Math.floor((raw & 0xffff) / 1000);
    const z = thousand === 1 || thousand === 3 || Boolean(raw & 0x80000000);
    const m = thousand === 2 || thousand === 3 || Boolean(raw & 0x40000000);
    if (raw & 0x20000000) at += 4;
    const count = () => {
      const n = view.getUint32(at, little);
      at += 4;
      if (n > blob.length) fail('damaged');
      return n;
    };
    const point = () => {
      const [x, y] = [view.getFloat64(at, little), view.getFloat64(at + 8, little)];
      const height = z ? view.getFloat64(at + 16, little) : Number.NaN;
      at += 16 + (z ? 8 : 0) + (m ? 8 : 0);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
      return [...project(x, y), ...(Number.isFinite(height) ? [height] : [])];
    };
    const path = () => Array.from({ length: count() }, point);
    if (kind === 1) {
      const coordinates = point();
      return coordinates && { type: 'Point', coordinates };
    }
    if (kind === 2) return { type: 'LineString', coordinates: path() };
    if (kind === 3) return { type: 'Polygon', coordinates: Array.from({ length: count() }, path) };
    if (kind >= 4 && kind <= 7) {
      const parts = Array.from({ length: count() }, shape).filter(Boolean);
      if (kind === 7) return parts.length ? { type: 'GeometryCollection', geometries: parts } : null;
      return { type: ['MultiPoint', 'MultiLineString', 'MultiPolygon'][kind - 4], coordinates: parts.map(({ coordinates }) => coordinates) };
    }
    return fail('curved');
  };
  try {
    const geometry = shape();
    const empty = !geometry || (geometry.coordinates && !geometry.coordinates.length);
    return empty ? null : geometry;
  } catch (error) {
    // Gekrümmt, beschädigt oder zu kurz: dieses Objekt auslassen, die übrigen lesen.
    if (error.code || error instanceof RangeError) return null;
    throw error;
  }
}

/**
 * Die Feature-Tabellen eines GeoPackage.
 * @param {Uint8Array} bytes
 * @returns {{layers: {name: string, epsg: number|null, box: number[]|null, read: (project: Function, options?: {within?: number[]|null}) => object[]}[], tiles: number}}
 *   `read` liefert GeoJSON-Features; `within`: nur solche, deren Rechteck diesen Bereich berührt (Koordinaten der Datei)
 */
export function readGeoPackage(bytes) {
  const db = openSqlite(bytes);
  if (!db.has('gpkg_contents')) fail('not-geopackage');
  const systems = new Map(db.rows('gpkg_spatial_ref_sys').map((row) => [row.srs_id, /^EPSG$/i.test(row.organization ?? '') ? row.organization_coordsys_id : null]));
  const columns = new Map(db.rows('gpkg_geometry_columns').map((row) => [String(row.table_name).toLowerCase(), row]));
  const contents = db.rows('gpkg_contents');
  const layers = contents
    .filter((row) => row.data_type === 'features' && db.has(row.table_name) && columns.has(String(row.table_name).toLowerCase()))
    .map((row) => {
      const { column_name: field, srs_id: srs } = columns.get(String(row.table_name).toLowerCase());
      const box = [row.min_x, row.min_y, row.max_x, row.max_y];
      return {
        name: row.identifier || row.table_name,
        epsg: systems.get(srs) ?? null,
        box: box.every(Number.isFinite) ? box : null,
        read(project, { within = null } = {}) {
          const features = [];
          const id = db.columns(row.table_name)[0];
          db.each(row.table_name, (record) => {
            const blob = record[field];
            if (within && !touches(blob, within)) return;
            const geometry = blobGeometry(blob, project);
            if (!geometry) return;
            const properties = {};
            for (const [key, value] of Object.entries(record)) if (key !== field && !(key === id && /^(fid|ogc_fid|id)$/i.test(key)) && !(value instanceof Uint8Array)) properties[key] = value;
            features.push({ type: 'Feature', properties, geometry });
          });
          return features;
        },
      };
    });
  return { layers, tiles: contents.filter(({ data_type: type }) => /tiles|gridded/.test(type ?? '')).length };
}

/** Rechteck im Kopf der Geometrie gegen [x0, y0, x1, y1]; ohne Rechteck: ja. */
function touches(blob, [x0, y0, x1, y1]) {
  if (!(blob instanceof Uint8Array) || !((blob[3] >> 1) & 7)) return true;
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  const little = Boolean(blob[3] & 1);
  const [a, b, c, d] = [8, 16, 24, 32].map((at) => view.getFloat64(at, little));
  return !(a > x1 || b < x0 || c > y1 || d < y0);
}
