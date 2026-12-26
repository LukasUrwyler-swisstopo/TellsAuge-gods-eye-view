import { CRS_LV95, CRS_WEB_MERCATOR, CRS_WGS84 } from './crs.js';
import { worldFile } from './geotiff.js';

/**
 * @file Schreiber für das Export-Pop-up (exportDialog.js), ohne
 * Abhängigkeiten: Vektoren (GeoJSON, GPX, DXF R12, CSV mit WKT), Raster
 * (ESRI ASCII Grid, XYZ, Worldfile) und Punktwolken (LAS 1.2, Punktformat 0,
 * mit EPSG im GeoKeyDirectory; XYZ). GeoTIFF/COG: geotiff.js, KML: kml.js,
 * Shapefile: shapefile.js. `.prj` (ESRI-WKT): eingebaut für LV95, WGS 84 und
 * Web Mercator, sonst von epsg.io.
 * Quellen: ASPRS LAS 1.2 (2008); Autodesk DXF Reference R12; ESRI ASCII
 * Raster Format; OGC Simple Features (WKT); RFC 7946 (GeoJSON).
 * @module export/exportFormats
 */

const encoder = new TextEncoder();
export const textBytes = (text) => encoder.encode(text);

/** Zahl mit fester Stellenzahl, ohne "-0". */
const fixed = (value, digits) => {
  const text = Number(value).toFixed(digits);
  return /^-0\.?0*$/.test(text) ? text.slice(1) : text;
};

/** Koordinaten einer Geometrie mit `project(x, y)` umrechnen (Z bleibt). */
export function projectGeometry(geometry, project) {
  const point = (p) => {
    const [x, y] = project(p[0], p[1]);
    return p.length > 2 ? [x, y, p[2]] : [x, y];
  };
  const map = (coords, depth) => (depth === 0 ? point(coords) : coords.map((c) => map(c, depth - 1)));
  const depth = { Point: 0, MultiPoint: 1, LineString: 1, MultiLineString: 2, Polygon: 2, MultiPolygon: 3 }[geometry.type];
  if (depth === undefined) throw new Error(`Unsupported geometry ${geometry.type}`);
  return { type: geometry.type, coordinates: map(geometry.coordinates, depth) };
}

/**
 * GeoJSON; ausser WGS 84 mit dem alten `crs`-Eintrag, den GDAL/QGIS lesen.
 * @param {object[]} features `{name, properties, geometry}` schon im Zielsystem
 */
export function geoJsonText(features, epsg, digits) {
  const collection = {
    type: 'FeatureCollection',
    ...(epsg !== 4326 ? { crs: { type: 'name', properties: { name: `urn:ogc:def:crs:EPSG::${epsg}` } } } : {}),
    features: features.map((feature, index) => ({
      type: 'Feature',
      id: index + 1,
      properties: { name: feature.name, ...(feature.properties || {}) },
      geometry: feature.geometry,
    })),
  };
  return JSON.stringify(collection, (key, value) => (typeof value === 'number' && !Number.isInteger(value) ? Number(value.toFixed(digits)) : value));
}

const xml = (text) => String(text).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]);

/** GPX 1.1 (WGS 84): Punkte als Wegpunkte, Linien und Flächenränder als Tracks. */
export function gpxText(features, { name = '', digits = 7 } = {}) {
  const pt = (tag, p) => `<${tag} lat="${fixed(p[1], digits)}" lon="${fixed(p[0], digits)}">${p.length > 2 && Number.isFinite(p[2]) ? `<ele>${fixed(p[2], 2)}</ele>` : ''}</${tag}>`;
  const parts = [];
  for (const feature of features) {
    const g = feature.geometry;
    if (g.type === 'Point') parts.push(pt('wpt', g.coordinates).replace('</wpt>', `<name>${xml(feature.name)}</name></wpt>`));
    else {
      const lines = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : g.type === 'Polygon' ? g.coordinates : g.type === 'MultiPolygon' ? g.coordinates.flat() : [];
      parts.push(`<trk><name>${xml(feature.name)}</name>${lines.map((line) => `<trkseg>${line.map((p) => pt('trkpt', p)).join('')}</trkseg>`).join('')}</trk>`);
    }
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Tell's Auge" xmlns="http://www.topografix.com/GPX/1/1"><metadata><name>${xml(name)}</name></metadata>${parts.join('')}</gpx>\n`;
}

/** WKT einer Geometrie (OGC Simple Features), Z wenn vorhanden. */
export function wkt(geometry, digits) {
  const p = (c) => c.slice(0, c.length > 2 && Number.isFinite(c[2]) ? 3 : 2).map((v) => fixed(v, digits)).join(' ');
  const ring = (r) => `(${r.map(p).join(', ')})`;
  const z = (coords) => (JSON.stringify(coords).match(/\[[^[\]]*\]/)?.[0].split(',').length > 2 ? ' Z' : '');
  const c = geometry.coordinates;
  switch (geometry.type) {
    case 'Point':
      return `POINT${z(c)} (${p(c)})`;
    case 'LineString':
      return `LINESTRING${z(c)} ${ring(c)}`;
    case 'MultiLineString':
      return `MULTILINESTRING${z(c)} (${c.map(ring).join(', ')})`;
    case 'Polygon':
      return `POLYGON${z(c)} (${c.map(ring).join(', ')})`;
    case 'MultiPolygon':
      return `MULTIPOLYGON${z(c)} (${c.map((poly) => `(${poly.map(ring).join(', ')})`).join(', ')})`;
    default:
      return '';
  }
}

/** CSV (Semikolon, UTF-8 mit BOM für Excel): Name, Attribute, WKT. */
export function csvText(features, digits) {
  const keys = [...new Set(features.flatMap((feature) => Object.keys(feature.properties || {})))];
  const cell = (value) => {
    const text = value == null ? '' : String(value);
    return /[;"\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const rows = [['name', ...keys, 'wkt'].join(';')];
  for (const feature of features) rows.push([feature.name, ...keys.map((key) => feature.properties?.[key]), wkt(feature.geometry, digits)].map(cell).join(';'));
  return `\ufeff${rows.join('\r\n')}\r\n`;
}

/**
 * DXF R12 (ASCII), von jedem CAD und GIS lesbar: Punkte als POINT, Linien
 * und Ränder als 3D-POLYLINE (Z aus der Geometrie oder dem Attribut
 * `elevation`, z.B. Höhenlinien), Layer = Attribut `layer` oder "0".
 */
export function dxfText(features, digits = 3) {
  const out = ['0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1009', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES'];
  const num = (v) => fixed(Number.isFinite(v) ? v : 0, digits);
  for (const feature of features) {
    const layer = String(feature.properties?.layer || '0').replace(/[^\w-]/g, '_').slice(0, 31) || '0';
    const elevation = Number(feature.properties?.elevation);
    const zOf = (p) => (p.length > 2 && Number.isFinite(p[2]) ? p[2] : Number.isFinite(elevation) ? elevation : 0);
    const g = feature.geometry;
    if (g.type === 'Point' || g.type === 'MultiPoint') {
      for (const p of g.type === 'Point' ? [g.coordinates] : g.coordinates) out.push('0', 'POINT', '8', layer, '10', num(p[0]), '20', num(p[1]), '30', num(zOf(p)));
      continue;
    }
    const lines = g.type === 'LineString' ? [[g.coordinates, false]] : g.type === 'MultiLineString' ? g.coordinates.map((l) => [l, false]) : g.type === 'Polygon' ? g.coordinates.map((r) => [r, true]) : g.type === 'MultiPolygon' ? g.coordinates.flat().map((r) => [r, true]) : [];
    for (const [line, closed] of lines) {
      out.push('0', 'POLYLINE', '8', layer, '66', '1', '10', '0', '20', '0', '30', '0', '70', String(8 | (closed ? 1 : 0)));
      const points = closed && line.length > 1 ? line.slice(0, -1) : line;
      for (const p of points) out.push('0', 'VERTEX', '8', layer, '10', num(p[0]), '20', num(p[1]), '30', num(zOf(p)), '70', '32');
      out.push('0', 'SEQEND', '8', layer);
    }
  }
  out.push('0', 'ENDSEC', '0', 'EOF');
  return `${out.join('\r\n')}\r\n`;
}

/** ESRI ASCII Grid (.asc) eines Bands; Lücken = NODATA_value. */
export function ascText({ values, width, height, originX, originY, res }, noData = -9999, digits = 3) {
  const lines = [`ncols ${width}`, `nrows ${height}`, `xllcorner ${fixed(originX, 6)}`, `yllcorner ${fixed(originY - height * res, 6)}`, `cellsize ${res}`, `NODATA_value ${noData}`];
  for (let row = 0; row < height; row += 1) {
    const cells = new Array(width);
    for (let col = 0; col < width; col += 1) {
      const v = values[row * width + col];
      cells[col] = Number.isFinite(v) ? fixed(v, digits) : String(noData);
    }
    lines.push(cells.join(' '));
  }
  return `${lines.join('\n')}\n`;
}

/** XYZ (Zellmitte x y z, Leerzeichen), Lücken weggelassen. */
export function xyzText({ values, width, height, originX, originY, res }, digits = 3, coordDigits = 3) {
  const lines = [];
  for (let row = 0; row < height; row += 1)
    for (let col = 0; col < width; col += 1) {
      const v = values[row * width + col];
      if (Number.isFinite(v)) lines.push(`${fixed(originX + (col + 0.5) * res, coordDigits)} ${fixed(originY - (row + 0.5) * res, coordDigits)} ${fixed(v, digits)}`);
    }
  return `${lines.join('\n')}\n`;
}

export { worldFile };

/**
 * LAS 1.2, Punktformat 0 (X, Y, Z, Klasse), mit dem EPSG-Code im
 * GeoKeyDirectory (VLR "LASF_Projection" 34735).
 * @param {{x: Float64Array, y: Float64Array, z: Float64Array, cls: Uint8Array, count: number}} points
 * @param {{epsg: number, geographic?: boolean}} crs
 */
export function writeLas(points, { epsg, geographic = false }) {
  const { x, y, z, cls, count } = points;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < count; i += 1) {
    minX = Math.min(minX, x[i]);
    maxX = Math.max(maxX, x[i]);
    minY = Math.min(minY, y[i]);
    maxY = Math.max(maxY, y[i]);
    minZ = Math.min(minZ, z[i]);
    maxZ = Math.max(maxZ, z[i]);
  }
  const scaleXY = geographic ? 1e-7 : 0.001;
  const offX = Math.floor(minX);
  const offY = Math.floor(minY);
  const offZ = Math.floor(minZ);
  const keys = geographic ? [1, 1, 0, 3, 1024, 0, 1, 2, 1025, 0, 1, 1, 2048, 0, 1, epsg] : [1, 1, 0, 3, 1024, 0, 1, 1, 1025, 0, 1, 1, 3072, 0, 1, epsg];
  const vlrLength = keys.length * 2;
  const header = 227;
  const offsetToPoints = header + 54 + vlrLength;
  const bytes = new Uint8Array(offsetToPoints + count * 20);
  const view = new DataView(bytes.buffer);
  const ascii = (at, text, size) => {
    for (let i = 0; i < size; i += 1) bytes[at + i] = i < text.length ? text.charCodeAt(i) & 0x7f : 0;
  };
  ascii(0, 'LASF', 4);
  view.setUint16(4, 0, true); // File Source ID
  view.setUint16(6, 0, true); // Global Encoding
  bytes[24] = 1;
  bytes[25] = 2;
  ascii(26, "Tell's Auge", 32);
  ascii(58, "Tell's Auge", 32);
  const now = new Date();
  const day = Math.floor((now - new Date(now.getFullYear(), 0, 0)) / 86_400_000);
  view.setUint16(90, day, true);
  view.setUint16(92, now.getFullYear(), true);
  view.setUint16(94, header, true);
  view.setUint32(96, offsetToPoints, true);
  view.setUint32(100, 1, true); // VLRs
  bytes[104] = 0; // Punktformat 0
  view.setUint16(105, 20, true);
  view.setUint32(107, count, true);
  view.setUint32(111, count, true); // Rückgabe 1
  view.setFloat64(131, scaleXY, true);
  view.setFloat64(139, scaleXY, true);
  view.setFloat64(147, 0.001, true);
  view.setFloat64(155, offX, true);
  view.setFloat64(163, offY, true);
  view.setFloat64(171, offZ, true);
  view.setFloat64(179, count ? maxX : 0, true);
  view.setFloat64(187, count ? minX : 0, true);
  view.setFloat64(195, count ? maxY : 0, true);
  view.setFloat64(203, count ? minY : 0, true);
  view.setFloat64(211, count ? maxZ : 0, true);
  view.setFloat64(219, count ? minZ : 0, true);
  // VLR: GeoKeyDirectoryTag
  let at = header;
  ascii(at + 2, 'LASF_Projection', 16);
  view.setUint16(at + 18, 34735, true);
  view.setUint16(at + 20, vlrLength, true);
  ascii(at + 22, 'GeoKeyDirectoryTag', 32);
  at += 54;
  keys.forEach((value, i) => view.setUint16(at + i * 2, value, true));
  at = offsetToPoints;
  for (let i = 0; i < count; i += 1, at += 20) {
    view.setInt32(at, Math.round((x[i] - offX) / scaleXY), true);
    view.setInt32(at + 4, Math.round((y[i] - offY) / scaleXY), true);
    view.setInt32(at + 8, Math.round((z[i] - offZ) / 0.001), true);
    bytes[at + 14] = 0b00001001; // Rückgabe 1 von 1
    bytes[at + 15] = cls ? cls[i] & 31 : 0;
  }
  return bytes;
}

/** Punkte als XYZ-Text (x y z Klasse). */
export function pointsXyzText({ x, y, z, cls, count }, coordDigits = 3) {
  const lines = new Array(count);
  for (let i = 0; i < count; i += 1) lines[i] = `${fixed(x[i], coordDigits)} ${fixed(y[i], coordDigits)} ${fixed(z[i], 3)} ${cls ? cls[i] : 0}`;
  return `${lines.join('\n')}\n`;
}

/**
 * ESRI-WKT (.prj) eines Systems: eingebaut für LV95, WGS 84, Web Mercator,
 * sonst von epsg.io (nur der Code wird gesendet); null, wenn nicht erhältlich.
 */
export async function prjFor(epsg, fetchImpl = (...args) => globalThis.fetch(...args)) {
  const builtin = { 2056: CRS_LV95.prj, 4326: CRS_WGS84.prj, 3857: CRS_WEB_MERCATOR.prj }[epsg];
  if (builtin) return builtin;
  try {
    const response = await fetchImpl(`https://epsg.io/${epsg}.esriwkt`);
    if (!response.ok) return null;
    const text = (await response.text()).trim();
    return /^(PROJCS|GEOGCS)\[/.test(text) ? text : null;
  } catch {
    return null;
  }
}
