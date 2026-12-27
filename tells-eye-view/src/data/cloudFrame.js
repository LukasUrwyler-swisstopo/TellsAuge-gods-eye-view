import { crsFor, crsSync } from './crsRegistry.js';
import { ensureGeoidReady, geoidHeight } from './geoid.js';
import { ellipsoidalToLn02, lv95Ln02ToWgs84, wgs84ToLv95 } from './lv95.js';

/**
 * @file Bezugssystem einer Punktwolke: Koordinaten der Datei ↔ WGS 84.
 *
 * LV95/LN02 rechnet wie bisher streng (data/lv95.js). Jedes andere projizierte
 * System steht als EPSG-Code in der WKT der Datei (sonst im STAC-Item) und
 * rechnet über data/crsRegistry.js. Höhen gelten als Höhen über Meer: die
 * ellipsoidische Höhe kommt aus dem Geoid EGM96, Landeshöhensysteme (z.B.
 * NGF-IGN69) weichen davon höchstens um rund einen Meter ab. Ellipsoidische
 * Höhensysteme bleiben unverändert.
 * @module data/cloudFrame
 */

export const LV95_FRAME = Object.freeze({
  epsg: 2056,
  crs: crsSync(2056),
  label: 'LV95 (EPSG:2056)',
  heights: 'LN02',
  // Meter je Einheit der Datei (Lage, Höhe).
  unit: 1,
  zUnit: 1,
  metric: true,
  toWgs84: lv95Ln02ToWgs84,
  fromWgs84(lon, lat, height) {
    const [east, north] = wgs84ToLv95(lon, lat, height);
    return [east, north, ellipsoidalToLn02(east, north, height)];
  },
});

/** Ein WKT-Knoten `NAME[…]` ab seinem Schlüsselwort: die Teile auf oberster Ebene, oder null. */
function wktNode(wkt, names) {
  const match = new RegExp(`(?:^|[^A-Z_])(?:${names})\\s*\\[`, 'i').exec(wkt);
  if (!match) return null;
  const parts = [];
  let depth = 1;
  let quoted = false;
  let start = match.index + match[0].length;
  for (let i = start; i < wkt.length; i += 1) {
    const c = wkt[i];
    if (c === '"') quoted = !quoted;
    if (quoted) continue;
    if (c === '[') depth += 1;
    else if (c === ']') depth -= 1;
    if (!depth || (c === ',' && depth === 1)) {
      parts.push(wkt.slice(start, i).trim());
      start = i + 1;
      if (!depth) return parts;
    }
  }
  return null;
}
const codeOf = (parts) => Number(parts?.map((part) => /^(?:AUTHORITY|ID)\s*\[\s*"EPSG"\s*,\s*"?(\d+)"?/i.exec(part)?.[1]).filter(Boolean).at(-1)) || null;
function unitOf(parts) {
  const own = parts?.map((part) => /^(?:LENGTH)?UNIT\s*\[\s*"[^"]*"\s*,\s*([\d.eE+-]+)/i.exec(part)?.[1]).find(Boolean);
  // WKT2 nennt die Einheit auch erst bei den Achsen.
  const axis = own ? null : parts?.map((part) => /^AXIS\b.*LENGTHUNIT\s*\[\s*"[^"]*"\s*,\s*([\d.eE+-]+)/is.exec(part)?.[1]).find(Boolean);
  return Number(own ?? axis) || null;
}
const nameOf = (parts) => String(parts?.[0] ?? '').replace(/^"|"$/g, '').slice(0, 80);

/** Was eine WKT über Lage und Höhe sagt: EPSG-Code, Einheiten (m), Höhensystem. */
export function readWkt(wkt) {
  const text = String(wkt || '');
  const projected = wktNode(text, 'PROJCS|PROJCRS|PROJECTEDCRS');
  const vertical = wktNode(text, 'VERT_CS|VERTCS|VERTCRS|VERTICALCRS');
  const unit = unitOf(projected);
  return {
    epsg: codeOf(projected),
    projected: Boolean(projected),
    name: nameOf(projected),
    unit,
    zUnit: unitOf(vertical) ?? unit,
    heights: nameOf(vertical),
  };
}

/** EPSG-Code der STAC-Erweiterung "projection" (`proj:code`, `proj:epsg`), oder null. */
export const stacEpsg = (properties) => Number(/(\d+)$/.exec(String(properties?.['proj:code'] ?? properties?.['proj:epsg'] ?? ''))?.[1]) || null;

/**
 * Das Bezugssystem einer Punktwolke.
 * @param {{wkt: string|null, centre: number[], fallbackEpsg?: number|null, fetchImpl?: Function}} options
 *   `centre`: Mitte der Datei in ihren eigenen Koordinaten
 * @throws {Error} mit `code`: 'no-crs', 'unknown-crs' (`epsg`) oder 'geographic'
 */
export async function cloudFrame({ wkt, centre, fallbackEpsg = null, fetchImpl }) {
  const fail = (code, epsg = null) => Object.assign(new Error(code), { code, epsg });
  const info = readWkt(wkt);
  const epsg = info.epsg ?? (/CH1903\+\s*\/\s*LV95/i.test(info.name) ? 2056 : fallbackEpsg);
  if (!epsg) throw fail('no-crs');
  if (epsg === 2056) return LV95_FRAME;
  let crs;
  try {
    crs = await crsFor(epsg, { fetchImpl });
  } catch {
    throw fail('unknown-crs', epsg);
  }
  if (crs.geographic || (wkt && !info.projected)) throw fail('geographic', epsg);
  await ensureGeoidReady();
  const ellipsoidal = /ellipsoid/i.test(info.heights);
  // Web-Mercator ist um 1/cos(Breite) gedehnt.
  const unit = epsg === 3857 ? Math.cos((crs.inverse(...centre)[1] * Math.PI) / 180) : (info.unit ?? 1);
  const zUnit = info.zUnit ?? 1;
  const undulation = (lon, lat) => (ellipsoidal ? 0 : geoidHeight(lat, lon));
  return Object.freeze({
    epsg,
    crs,
    label: `${crs.name} (EPSG:${epsg})`.replace(`EPSG:${epsg} (EPSG:${epsg})`, `EPSG:${epsg}`),
    heights: info.heights,
    unit,
    zUnit,
    // Flächen und Distanzen in der Datei sind Meter (für die Werkzeuge).
    metric: Math.abs(unit - 1) < 0.01 && Math.abs(zUnit - 1) < 0.01,
    toWgs84(x, y, z) {
      const [lon, lat] = crs.inverse(x, y);
      return [lon, lat, z * zUnit + undulation(lon, lat)];
    },
    fromWgs84(lon, lat, height) {
      const [x, y] = crs.forward(lon, lat);
      return [x, y, (height - undulation(lon, lat)) / zUnit];
    },
  });
}
