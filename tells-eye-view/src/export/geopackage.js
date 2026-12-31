/**
 * @file GeoPackage schreiben (OGC 12-128r17, Version 1.3) ohne Zusatzbibliothek:
 * eine SQLite-Datei mit den Pflichttabellen und je Layer einer Feature-Tabelle.
 * Das Dateiformat beschreibt https://www.sqlite.org/fileformat2.html; hier
 * genügt: Tabellen als B-Baum, lange Zeilen auf Überlaufseiten, die Indexe der
 * Schlüsselspalten auf je einer Seite. Gegenstück: import/geopackageReader.js.
 * @module export/geopackage
 */

const PAGE = 4096;
const encoder = new TextEncoder();

/** Ganzzahl variabler Länge (1 bis 9 Byte, höchstes Bit = Fortsetzung). */
function varint(value) {
  // Negativ: 9 Byte im Zweierkomplement.
  if (value < 0) {
    const bits = BigInt.asUintN(64, BigInt(value));
    return [...Array.from({ length: 8 }, (_, i) => Number((bits >> BigInt(57 - 7 * i)) & 127n) | 128), Number(bits & 255n)];
  }
  const out = [value % 128];
  let rest = Math.floor(value / 128);
  while (rest) {
    out.unshift((rest % 128) | 128);
    rest = Math.floor(rest / 128);
  }
  return out;
}

/** Eine Zeile im Datensatz-Format: Typen im Kopf, danach die Werte. */
export function sqliteRecord(values) {
  const types = [];
  const parts = [];
  for (const value of values) {
    if (value === null || value === undefined || (typeof value === 'number' && Number.isNaN(value))) types.push(0);
    else if (typeof value === 'boolean') types.push(value ? 9 : 8);
    else if (value instanceof Uint8Array) {
      types.push(12 + 2 * value.length);
      parts.push(value);
    } else if (typeof value === 'string') {
      const bytes = encoder.encode(value);
      types.push(13 + 2 * bytes.length);
      parts.push(bytes);
    } else {
      const bytes = new Uint8Array(8);
      const view = new DataView(bytes.buffer);
      if (Number.isSafeInteger(value) && !Object.is(value, -0)) {
        types.push(6);
        view.setBigInt64(0, BigInt(value));
      } else {
        types.push(7);
        view.setFloat64(0, value);
      }
      parts.push(bytes);
    }
  }
  const head = types.flatMap(varint);
  // Die Länge des Kopfs zählt sich selbst mit.
  let size = head.length + 1;
  if (varint(size).length > 1) size = head.length + varint(size + 1).length;
  const lead = varint(size);
  const out = new Uint8Array(size + parts.reduce((sum, part) => sum + part.length, 0));
  out.set([...lead, ...head]);
  let at = size;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** Schreibt Seiten; Seite 1 trägt den Kopf und das Verzeichnis der Tabellen. */
function createDatabase() {
  const pages = [null];
  const add = () => {
    const page = new Uint8Array(PAGE);
    pages.push(page);
    return pages.length - 1;
  };
  /** Was auf der Seite bleibt und was überläuft (Regeln des Dateiformats). */
  const localSize = (size, most) => {
    if (size <= most) return size;
    const least = Math.floor(((PAGE - 12) * 32) / 255) - 23;
    const k = least + ((size - least) % (PAGE - 4));
    return k <= most ? k : least;
  };
  function cellOf(payload, prefix, most) {
    const local = localSize(payload.length, most);
    let next = null;
    if (local < payload.length) {
      const chunks = [];
      for (let at = local; at < payload.length; at += PAGE - 4) chunks.push(payload.subarray(at, at + PAGE - 4));
      const numbers = chunks.map(add);
      chunks.forEach((chunk, i) => {
        const page = pages[numbers[i]];
        new DataView(page.buffer).setUint32(0, numbers[i + 1] ?? 0);
        page.set(chunk, 4);
      });
      next = numbers[0];
    }
    const cell = new Uint8Array(prefix.length + local + (next ? 4 : 0));
    cell.set(prefix);
    cell.set(payload.subarray(0, local), prefix.length);
    if (next) new DataView(cell.buffer).setUint32(prefix.length + local, next);
    return cell;
  }
  /** Zellen auf eine Seite legen; `right`: rechte Kindseite eines Astes. */
  function fill(number, type, cells, right = null) {
    const page = pages[number];
    const start = number === 1 ? 100 : 0;
    const head = right === null ? 8 : 12;
    const view = new DataView(page.buffer);
    let end = PAGE;
    cells.forEach((cell, i) => {
      end -= cell.length;
      page.set(cell, end);
      view.setUint16(start + head + 2 * i, end);
    });
    page[start] = type;
    view.setUint16(start + 3, cells.length);
    view.setUint16(start + 5, end);
    if (right !== null) view.setUint32(start + 8, right);
  }
  /** Zellen auf so viele Seiten verteilen wie nötig. */
  function spread(cells, room) {
    const groups = [[]];
    let used = 0;
    for (const cell of cells) {
      if (used + cell.bytes.length + 2 > room && groups.at(-1).length) {
        groups.push([]);
        used = 0;
      }
      groups.at(-1).push(cell);
      used += cell.bytes.length + 2;
    }
    return groups;
  }
  /** Tabelle aus [rowid, Datensatz] in aufsteigender Folge; `at`: feste Wurzelseite. */
  function table(rows, at = null) {
    const cells = rows.map(([id, payload]) => ({ id, bytes: cellOf(payload, [...varint(payload.length), ...varint(id)], PAGE - 35) }));
    const first = at === 1 ? 100 : 0;
    let groups = spread(cells, PAGE - 8 - first);
    let type = 13;
    let level = groups;
    if (groups.length === 1) {
      const number = at ?? add();
      fill(number, type, groups[0].map(({ bytes }) => bytes));
      return number;
    }
    let children = level.map((group) => {
      const number = add();
      fill(number, type, group.map(({ bytes }) => bytes));
      return { number, id: group.at(-1).id };
    });
    type = 5;
    for (;;) {
      // Äste: je Kind seine grösste Zeilennummer; das letzte steht als rechte Seite im Kopf.
      const branch = children.map(({ number, id }) => {
        const bytes = new Uint8Array(4 + varint(id).length);
        new DataView(bytes.buffer).setUint32(0, number);
        bytes.set(varint(id), 4);
        return { number, id, bytes };
      });
      groups = spread(branch, PAGE - 12 - first);
      // Ein Ast braucht mindestens zwei Kinder.
      if (groups.length > 1 && groups.at(-1).length === 1) groups.at(-1).unshift(groups.at(-2).pop());
      level = groups.map((group) => {
        const number = groups.length === 1 && at ? at : add();
        fill(number, type, group.slice(0, -1).map(({ bytes }) => bytes), group.at(-1).number);
        return { number, id: group.at(-1).id };
      });
      if (level.length === 1) return level[0].number;
      children = level;
    }
  }
  /** Index mit wenigen Einträgen auf einer Seite: [Schlüssel …, rowid], sortiert nach den Bytes der Texte. */
  function index(entries) {
    const number = add();
    const sorted = [...entries].sort((a, b) => {
      for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
      return 0;
    });
    fill(number, 10, sorted.map((entry) => {
      const payload = sqliteRecord(entry);
      return cellOf(payload, varint(payload.length), Math.floor(((PAGE - 12) * 64) / 255) - 23);
    }));
    return number;
  }
  add();
  return {
    table,
    index,
    finish(schema) {
      table(schema.map((row, i) => [i + 1, sqliteRecord(row)]), 1);
      const head = pages[1];
      const view = new DataView(head.buffer);
      head.set(encoder.encode('SQLite format 3\0'));
      view.setUint16(16, PAGE);
      head.set([1, 1, 0, 64, 32, 32], 18);
      view.setUint32(24, 1);
      view.setUint32(28, pages.length - 1);
      view.setUint32(40, 1);
      view.setUint32(44, 4);
      view.setUint32(56, 1);
      // 1.3.0 und "GPKG".
      view.setUint32(60, 10300);
      view.setUint32(68, 0x47504b47);
      view.setUint32(92, 1);
      view.setUint32(96, 3045000);
      const out = new Uint8Array((pages.length - 1) * PAGE);
      pages.slice(1).forEach((page, i) => out.set(page, i * PAGE));
      return out;
    },
  };
}

const WKB = { Point: 1, LineString: 2, Polygon: 3, MultiPoint: 4, MultiLineString: 5, MultiPolygon: 6 };
/** Geometrie im GeoPackage-Format: Kopf mit Rechteck, dann WKB (kleines Ende zuerst); `z`: mit Höhe. */
export function geometryBlob({ type, coordinates }, srs, z = false) {
  const bytes = [];
  const scratch = new DataView(new ArrayBuffer(8));
  const put = (size, write) => {
    write();
    for (let i = 0; i < size; i += 1) bytes.push(scratch.getUint8(i));
  };
  const u32 = (v) => put(4, () => scratch.setUint32(0, v, true));
  const f64 = (v) => put(8, () => scratch.setFloat64(0, v, true));
  const box = [Infinity, -Infinity, Infinity, -Infinity];
  const point = (p) => {
    f64(p[0]);
    f64(p[1]);
    if (z) f64(Number.isFinite(p[2]) ? p[2] : 0);
    box[0] = Math.min(box[0], p[0]);
    box[1] = Math.max(box[1], p[0]);
    box[2] = Math.min(box[2], p[1]);
    box[3] = Math.max(box[3], p[1]);
  };
  const path = (list) => {
    u32(list.length);
    list.forEach(point);
  };
  const shape = (kind, coords) => {
    bytes.push(1);
    u32(WKB[kind] + (z ? 1000 : 0));
    if (kind === 'Point') point(coords);
    else if (kind === 'LineString') path(coords);
    else if (kind === 'Polygon') {
      u32(coords.length);
      coords.forEach(path);
    } else {
      u32(coords.length);
      for (const part of coords) shape(kind.slice(5), part);
    }
  };
  shape(type, coordinates);
  const out = new Uint8Array(40 + bytes.length);
  const view = new DataView(out.buffer);
  // "GP", Version 0, kleines Ende zuerst mit Rechteck [x0, x1, y0, y1].
  out.set([0x47, 0x50, 0, 3]);
  view.setInt32(4, srs, true);
  box.forEach((value, i) => view.setFloat64(8 + 8 * i, value, true));
  out.set(bytes, 40);
  return { blob: out, box };
}

const quote = (name) => `"${String(name).replaceAll('"', '""')}"`;
const FAMILIES = { Point: 'POINT', MultiPoint: 'POINT', LineString: 'LINE', MultiLineString: 'LINE', Polygon: 'POLYGON', MultiPolygon: 'POLYGON' };

/** Spaltentyp aus den Werten: ganze Zahlen, Zahlen, ja/nein, sonst Text. */
function columnType(values) {
  const known = values.filter((v) => v !== null && v !== undefined && v !== '');
  if (known.length && known.every((v) => typeof v === 'boolean')) return 'BOOLEAN';
  if (known.length && known.every((v) => typeof v === 'number')) return known.every(Number.isSafeInteger) ? 'INTEGER' : 'REAL';
  return 'TEXT';
}

const WGS84 = 'GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563,AUTHORITY["EPSG","7030"]],AUTHORITY["EPSG","6326"]],PRIMEM["Greenwich",0,AUTHORITY["EPSG","8901"]],UNIT["degree",0.0174532925199433,AUTHORITY["EPSG","9122"]],AUTHORITY["EPSG","4326"]]';

/**
 * @param {{name: string, features: {name?: string, geometry: object, properties?: object}[]}[]} layers Koordinaten im System `srs`
 * @param {{epsg: number, name: string, wkt?: string|null, now?: Date}} srs
 * @returns {Uint8Array} die Datei; Punkte, Linien und Polygone eines Layers stehen in eigenen Tabellen
 */
export function writeGeoPackage(layers, { epsg, name: srsName, wkt = null, now = new Date() }) {
  const db = createDatabase();
  const schema = [];
  const stamp = now.toISOString();
  const define = (kind, name, on, root, sql) => schema.push([kind, name, on, root, sql]);

  const srsRows = [
    ['Undefined cartesian SRS', -1, 'NONE', -1, 'undefined', 'undefined cartesian coordinate reference system'],
    ['Undefined geographic SRS', 0, 'NONE', 0, 'undefined', 'undefined geographic coordinate reference system'],
    ['WGS 84 geodetic', 4326, 'EPSG', 4326, WGS84, 'longitude/latitude coordinates in decimal degrees on the WGS 84 spheroid'],
    ...(epsg === 4326 ? [] : [[srsName, epsg, 'EPSG', epsg, wkt || 'undefined', null]]),
  ];
  // srs_id ist INTEGER PRIMARY KEY, also die Zeilennummer; Zeilen aufsteigend (−1 zuerst).
  define('table', 'gpkg_spatial_ref_sys', 'gpkg_spatial_ref_sys', db.table(srsRows.map(([label, id, ...rest]) => [id, sqliteRecord([label, null, ...rest])]).sort((x, y) => x[0] - y[0])), 'CREATE TABLE gpkg_spatial_ref_sys (srs_name TEXT NOT NULL,srs_id INTEGER NOT NULL PRIMARY KEY,organization TEXT NOT NULL,organization_coordsys_id INTEGER NOT NULL,definition TEXT NOT NULL,description TEXT)');

  const tables = [];
  const taken = new Set();
  for (const layer of layers) {
    const families = Map.groupBy ? Map.groupBy(layer.features, (f) => FAMILIES[f.geometry?.type]) : new Map();
    if (!Map.groupBy) for (const f of layer.features) families.set(FAMILIES[f.geometry?.type], [...(families.get(FAMILIES[f.geometry?.type]) ?? []), f]);
    families.delete(undefined);
    const suffix = { POINT: 'punkte', LINE: 'linien', POLYGON: 'polygone' };
    for (const [family, features] of families) {
      const base = `${layer.name || 'layer'}${families.size > 1 ? `_${suffix[family]}` : ''}`.replace(/^gpkg_/i, 'layer_');
      let table = base;
      for (let n = 2; taken.has(table.toLowerCase()); n += 1) table = `${base}_${n}`;
      taken.add(table.toLowerCase());
      tables.push({ table, family, features });
    }
  }
  const contents = [];
  const geometries = [];
  for (const { table, family, features } of tables) {
    const multi = features.some((f) => f.geometry.type.startsWith('Multi'));
    const single = { POINT: 'Point', LINE: 'LineString', POLYGON: 'Polygon' }[family];
    const type = multi ? `Multi${single}` : single;
    const z = features.some((f) => hasHeight(f.geometry.coordinates));
    // Spaltennamen unterscheiden sich in SQLite nicht nach Gross und Klein.
    const used = new Set(['fid', 'geom']);
    const columns = [];
    const named = features.some((f) => f.name) && !features.some((f) => f.properties && Object.keys(f.properties).some((key) => key.toLowerCase() === 'name'));
    if (named) {
      columns.push({ column: 'name', type: 'TEXT', of: (f) => f.name || null });
      used.add('name');
    }
    for (const key of new Set(features.flatMap((f) => Object.keys(f.properties || {})))) {
      let column = key || 'feld';
      for (let n = 2; used.has(column.toLowerCase()); n += 1) column = `${key || 'feld'}_${n}`;
      used.add(column.toLowerCase());
      const values = features.map((f) => f.properties?.[key]);
      const kind = columnType(values);
      const plain = (v) => (v === null || v === undefined ? null : kind === 'TEXT' ? (typeof v === 'object' ? JSON.stringify(v) : String(v)) : v === '' ? null : v);
      columns.push({ column, type: kind, of: (f) => plain(f.properties?.[key]) });
    }
    const box = [Infinity, -Infinity, Infinity, -Infinity];
    const rows = features.map((feature, i) => {
      const geometry = multi && !feature.geometry.type.startsWith('Multi') ? { type, coordinates: [feature.geometry.coordinates] } : feature.geometry;
      const { blob, box: own } = geometryBlob(geometry, epsg, z);
      box[0] = Math.min(box[0], own[0]);
      box[1] = Math.max(box[1], own[1]);
      box[2] = Math.min(box[2], own[2]);
      box[3] = Math.max(box[3], own[3]);
      return [i + 1, sqliteRecord([null, blob, ...columns.map(({ of }) => of(feature))])];
    });
    define('table', table, table, db.table(rows), `CREATE TABLE ${quote(table)} (fid INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,geom ${type.toUpperCase()}${columns.map(({ column, type: kind }) => `,${quote(column)} ${kind}`).join('')})`);
    contents.push([table, 'features', table, '', stamp, box[0], box[2], box[1], box[3], epsg]);
    geometries.push([table, 'geom', type.toUpperCase(), epsg, z ? 1 : 0, 0]);
  }
  define('table', 'sqlite_sequence', 'sqlite_sequence', db.table(tables.map(({ table, features }, i) => [i + 1, sqliteRecord([table, features.length])])), 'CREATE TABLE sqlite_sequence(name,seq)');
  define('table', 'gpkg_contents', 'gpkg_contents', db.table(contents.map((row, i) => [i + 1, sqliteRecord(row)])), "CREATE TABLE gpkg_contents (table_name TEXT NOT NULL PRIMARY KEY,data_type TEXT NOT NULL,identifier TEXT UNIQUE,description TEXT DEFAULT '',last_change DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),min_x DOUBLE,min_y DOUBLE,max_x DOUBLE,max_y DOUBLE,srs_id INTEGER,CONSTRAINT fk_gc_r_srs_id FOREIGN KEY (srs_id) REFERENCES gpkg_spatial_ref_sys(srs_id))");
  define('index', 'sqlite_autoindex_gpkg_contents_1', 'gpkg_contents', db.index(contents.map((row, i) => [row[0], i + 1])), null);
  define('index', 'sqlite_autoindex_gpkg_contents_2', 'gpkg_contents', db.index(contents.map((row, i) => [row[2], i + 1])), null);
  define('table', 'gpkg_geometry_columns', 'gpkg_geometry_columns', db.table(geometries.map((row, i) => [i + 1, sqliteRecord(row)])), 'CREATE TABLE gpkg_geometry_columns (table_name TEXT NOT NULL,column_name TEXT NOT NULL,geometry_type_name TEXT NOT NULL,srs_id INTEGER NOT NULL,z TINYINT NOT NULL,m TINYINT NOT NULL,CONSTRAINT pk_geom_cols PRIMARY KEY (table_name, column_name),CONSTRAINT uk_gc_table_name UNIQUE (table_name),CONSTRAINT fk_gc_tn FOREIGN KEY (table_name) REFERENCES gpkg_contents(table_name),CONSTRAINT fk_gc_srs FOREIGN KEY (srs_id) REFERENCES gpkg_spatial_ref_sys (srs_id))');
  define('index', 'sqlite_autoindex_gpkg_geometry_columns_1', 'gpkg_geometry_columns', db.index(geometries.map((row, i) => [row[0], row[1], i + 1])), null);
  define('index', 'sqlite_autoindex_gpkg_geometry_columns_2', 'gpkg_geometry_columns', db.index(geometries.map((row, i) => [row[0], i + 1])), null);
  return db.finish(schema);
}

const hasHeight = (coordinates) => (typeof coordinates?.[0] === 'number' ? coordinates.length > 2 && Number.isFinite(coordinates[2]) : Array.isArray(coordinates) && coordinates.some(hasHeight));
