import { oriented, pathLength, polygonsOf, signedArea2 } from './features.js';

/**
 * @file Shapefile-Schreiber (ESRI Shapefile Technical Description, 1998),
 * ohne Zusatzbibliothek.
 *
 * Ein Shapefile hält nur einen Geometrietyp; die Formen werden darum nach
 * Fläche (Polygon, Typ 5), Linie (PolyLine, Typ 3) und Punkt (Typ 1)
 * getrennt. Je Typ entstehen .shp, .shx, .dbf (dBASE III, UTF-8), .prj
 * (ESRI-WKT) und .cpg. Äussere Ringe stehen im Uhrzeigersinn, Löcher dagegen,
 * wie die Spezifikation es verlangt.
 *
 * Attribute: ID, NAME, TYP, FARBE und in metrischen Bezugssystemen
 * FLAECHE_M2 und UMFANG_M (Flächen) bzw. LAENGE_M (Linien), planar im
 * gewählten System gerechnet.
 * @module export/shapefile
 */

const SHAPE_TYPE = Object.freeze({ polygon: 5, line: 3, point: 1 });

/** Geometrie ins Ziel-Bezugssystem; Polygone mit Shapefile-Drehrichtung. */
function projectParts(feature, project) {
  const map = (points) => points.map(([lon, lat]) => project(lon, lat));
  const { geometry } = feature;
  if (geometry.type === 'Point') return [[project(...geometry.coordinates)]];
  if (geometry.type === 'LineString') return [map(geometry.coordinates)];
  const parts = [];
  for (const rings of polygonsOf(geometry)) {
    rings.forEach((ring, index) =>
      // Aussen im Uhrzeigersinn (index 0), Löcher dagegen.
      parts.push(oriented(map(ring), index !== 0)),
    );
  }
  return parts;
}

function bounds(points) {
  let xMin = Infinity;
  let yMin = Infinity;
  let xMax = -Infinity;
  let yMax = -Infinity;
  for (const [x, y] of points) {
    if (x < xMin) xMin = x;
    if (x > xMax) xMax = x;
    if (y < yMin) yMin = y;
    if (y > yMax) yMax = y;
  }
  return [xMin, yMin, xMax, yMax];
}

/** Die 100 Byte des Dateikopfs (.shp und .shx). */
function writeHeader(view, fileBytes, shapeType, box) {
  view.setInt32(0, 9994, false);
  view.setInt32(24, fileBytes / 2, false);
  view.setInt32(28, 1000, true);
  view.setInt32(32, shapeType, true);
  box.forEach((value, index) => view.setFloat64(36 + index * 8, value, true));
  // Z und M: nicht verwendet.
}

/** Text in UTF-8, auf `bytes` gekürzt, ohne ein Zeichen zu zerschneiden. */
function utf8Field(text, bytes) {
  const encoder = new TextEncoder();
  let value = String(text ?? '');
  let encoded = encoder.encode(value);
  while (encoded.length > bytes) {
    value = value.slice(0, -1);
    encoded = encoder.encode(value);
  }
  return encoded;
}

/** dBASE-III-Tabelle. */
function writeDbf(fields, rows) {
  const headerLength = 32 + fields.length * 32 + 1;
  const recordLength = 1 + fields.reduce((sum, field) => sum + field.length, 0);
  const buffer = new ArrayBuffer(headerLength + rows.length * recordLength + 1);
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const now = new Date();
  view.setUint8(0, 0x03);
  view.setUint8(1, now.getFullYear() - 1900);
  view.setUint8(2, now.getMonth() + 1);
  view.setUint8(3, now.getDate());
  view.setUint32(4, rows.length, true);
  view.setUint16(8, headerLength, true);
  view.setUint16(10, recordLength, true);
  fields.forEach((field, index) => {
    const at = 32 + index * 32;
    bytes.set(new TextEncoder().encode(field.name.slice(0, 10)), at);
    bytes[at + 11] = field.type.charCodeAt(0);
    bytes[at + 16] = field.length;
    bytes[at + 17] = field.decimals || 0;
  });
  bytes[headerLength - 1] = 0x0d;
  rows.forEach((row, rowIndex) => {
    let at = headerLength + rowIndex * recordLength;
    bytes[at] = 0x20; // nicht gelöscht
    at += 1;
    for (const field of fields) {
      bytes.fill(0x20, at, at + field.length);
      const value = row[field.name];
      if (field.type === 'N') {
        if (Number.isFinite(value)) {
          const text = Number(value).toFixed(field.decimals || 0);
          const encoded = new TextEncoder().encode(text.slice(-field.length));
          bytes.set(encoded, at + field.length - encoded.length); // rechtsbündig
        }
      } else {
        bytes.set(utf8Field(value, field.length), at);
      }
      at += field.length;
    }
  });
  bytes[bytes.length - 1] = 0x1a;
  return bytes;
}

/**
 * Felder für die Attribute der Objekte: Zahlen als N (mit Nachkommastellen,
 * wenn nötig), sonst Text; Namen auf 10 Zeichen gekürzt und eindeutig (dBASE).
 */
export function attributeFields(features, taken = []) {
  const keys = [...new Set(features.flatMap((feature) => Object.keys(feature.properties || {})))].slice(0, 100);
  const used = new Set(taken.map((name) => name.toUpperCase()));
  return keys.map((key) => {
    const base = key.normalize('NFKD').replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 10) || 'FELD';
    let name = base;
    for (let i = 1; used.has(name.toUpperCase()); i += 1) name = `${base.slice(0, 10 - String(i).length)}${i}`;
    used.add(name.toUpperCase());
    const values = features.map((feature) => feature.properties?.[key]).filter((value) => value !== null && value !== undefined);
    if (values.length && values.every((value) => typeof value === 'number' && Math.abs(value) < 1e15))
      return { key, field: { name, type: 'N', length: 20, decimals: values.every(Number.isInteger) ? 0 : 4 } };
    const length = Math.min(254, Math.max(1, ...values.map((value) => new TextEncoder().encode(String(value)).length)));
    return { key, field: { name, type: 'C', length } };
  });
}

/**
 * Ein Shapefile für Formen desselben Typs.
 * @param {object[]} features Aus `drawnFeatures`, alle gleichen `kind`s.
 * @param {object} crs Aus `export/crs.js`.
 * @returns {{shp: Uint8Array, shx: Uint8Array, dbf: Uint8Array, prj: Uint8Array, cpg: Uint8Array}}
 */
export function writeShapefile(features, crs) {
  const kind = features[0]?.kind;
  const shapeType = SHAPE_TYPE[kind];
  if (!shapeType || features.some((feature) => feature.kind !== kind))
    throw new Error('A shapefile holds one geometry type');
  const projected = features.map((feature) => projectParts(feature, crs.project));
  const allPoints = projected.flat(2);
  const box = bounds(allPoints);
  // Inhaltslängen in Byte je Datensatz.
  const contents = projected.map((parts) => {
    if (shapeType === SHAPE_TYPE.point) return 20;
    const points = parts.reduce((sum, part) => sum + part.length, 0);
    return 44 + 4 * parts.length + 16 * points;
  });
  const shpBytes = 100 + contents.reduce((sum, length) => sum + 8 + length, 0);
  const shxBytes = 100 + 8 * contents.length;
  const shp = new ArrayBuffer(shpBytes);
  const shx = new ArrayBuffer(shxBytes);
  const shpView = new DataView(shp);
  const shxView = new DataView(shx);
  writeHeader(shpView, shpBytes, shapeType, box);
  writeHeader(shxView, shxBytes, shapeType, box);
  let at = 100;
  projected.forEach((parts, index) => {
    shxView.setInt32(100 + index * 8, at / 2, false);
    shxView.setInt32(104 + index * 8, contents[index] / 2, false);
    shpView.setInt32(at, index + 1, false);
    shpView.setInt32(at + 4, contents[index] / 2, false);
    at += 8;
    shpView.setInt32(at, shapeType, true);
    if (shapeType === SHAPE_TYPE.point) {
      shpView.setFloat64(at + 4, parts[0][0][0], true);
      shpView.setFloat64(at + 12, parts[0][0][1], true);
      at += 20;
      return;
    }
    const points = parts.flat();
    bounds(points).forEach((value, i) =>
      shpView.setFloat64(at + 4 + i * 8, value, true),
    );
    shpView.setInt32(at + 36, parts.length, true);
    shpView.setInt32(at + 40, points.length, true);
    let offset = 0;
    parts.forEach((part, i) => {
      shpView.setInt32(at + 44 + i * 4, offset, true);
      offset += part.length;
    });
    let pointAt = at + 44 + 4 * parts.length;
    for (const [x, y] of points) {
      shpView.setFloat64(pointAt, x, true);
      shpView.setFloat64(pointAt + 8, y, true);
      pointAt += 16;
    }
    at = pointAt;
  });

  // Attribute; Masse nur in metrischen, wenig verzerrten Systemen.
  const fields = [
    { name: 'ID', type: 'N', length: 10 },
    { name: 'NAME', type: 'C', length: 100 },
    { name: 'TYP', type: 'C', length: 10 },
    { name: 'FARBE', type: 'C', length: 10 },
  ];
  const measured = crs.projected === true;
  if (measured && kind === 'polygon')
    fields.push(
      { name: 'FLAECHE_M2', type: 'N', length: 18, decimals: 2 },
      { name: 'UMFANG_M', type: 'N', length: 15, decimals: 2 },
    );
  if (measured && kind === 'line')
    fields.push({ name: 'LAENGE_M', type: 'N', length: 15, decimals: 2 });
  const attributes = attributeFields(features, fields.map((field) => field.name));
  fields.push(...attributes.map((entry) => entry.field));
  const typeName = { polygon: 'Flaeche', line: 'Linie', point: 'Punkt' }[kind];
  const rows = features.map((feature, index) => {
    const parts = projected[index];
    const row = {
      ID: index + 1,
      NAME: feature.name,
      TYP: typeName,
      FARBE: feature.color,
    };
    if (measured && kind === 'polygon') {
      // Aussenringe im Uhrzeigersinn (negativ), Löcher positiv.
      row.FLAECHE_M2 = Math.abs(
        parts.reduce((sum, ring) => sum + signedArea2(ring) / 2, 0),
      );
      row.UMFANG_M = parts.reduce((sum, ring) => sum + pathLength(ring), 0);
    }
    if (measured && kind === 'line') row.LAENGE_M = pathLength(parts[0]);
    for (const { key, field } of attributes) row[field.name] = feature.properties?.[key] ?? null;
    return row;
  });
  const text = new TextEncoder();
  return {
    shp: new Uint8Array(shp),
    shx: new Uint8Array(shx),
    dbf: writeDbf(fields, rows),
    prj: text.encode(crs.prj),
    cpg: text.encode('UTF-8'),
  };
}

/**
 * Die Dateien eines Shapefile-Exports: je Geometrietyp ein Satz. Gibt es nur
 * einen Typ, heissen die Dateien wie der gewählte Name, sonst mit Zusatz.
 * @returns {Array<{name: string, bytes: Uint8Array}>}
 */
export function shapefileFiles(features, crs, baseName) {
  const groups = ['polygon', 'line', 'point']
    .map((kind) => [kind, features.filter((feature) => feature.kind === kind)])
    .filter(([, list]) => list.length);
  const suffix = { polygon: '_flaechen', line: '_linien', point: '_punkte' };
  const files = [];
  for (const [kind, list] of groups) {
    const name = groups.length > 1 ? `${baseName}${suffix[kind]}` : baseName;
    const parts = writeShapefile(list, crs);
    for (const extension of ['shp', 'shx', 'dbf', 'prj', 'cpg'])
      files.push({ name: `${name}.${extension}`, bytes: parts[extension] });
  }
  return files;
}
