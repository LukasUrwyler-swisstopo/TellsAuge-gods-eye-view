import proj4 from 'proj4';
import { register } from 'ol/proj/proj4.js';
import { get as getProjection } from 'ol/proj.js';
import { msg } from '../i18n/index.js';
import { addCustomProjections } from './customProjections.js';

/**
 * @file Die Projektionen der 2D-Karte (Ribbon ▸ Navigieren ▸ Projektion), wie
 * im Menü "Projektion" von RustGIS: die Schweizer Bezugsrahmen (LV95
 * EPSG:2056, Vorgabe in der Schweiz; LV03 EPSG:21781), Weltkarten,
 * Polar- und Regionalprojektionen, drei, die sich nach der Ansicht richten
 * (Kegelprojektionen, UTM-Zone), und jeder EPSG-Code ("Koordinatensystem…",
 * Definition von epsg.io).
 *
 * Definitionen als proj4-Zeichenketten (EPSG/ESRI-Register, epsg.io). LV95 /
 * LV03 mit der Dreiparameter-Transformation von swisstopo (towgs84
 * 674.374, 15.056, 405.346; Genauigkeit ~1 m, für die Darstellung genügend;
 * swisstopo (2016): Formeln und Konstanten für die Berechnung der
 * Schweizerischen schiefachsigen Zylinderprojektion). Natural Earth,
 * Winkel-Tripel und Eckert IV ergänzt customProjections.js.
 * @module map2d/projections
 */

addCustomProjections(proj4);

/** Die Projektion der Ansicht "Globus (3D)" (Cesium), keine 2D-Karte. */
export const GLOBE_ID = 'globe';

const WGS84 = '+datum=WGS84 +units=m +no_defs';
const SWISS_TOWGS84 = '+ellps=bessel +towgs84=674.374,15.056,405.346,0,0,0,0 +units=m +no_defs';

/** Gruppen des Menüs, in dieser Reihenfolge. */
export const PROJECTION_GROUPS = Object.freeze([
  Object.freeze({ id: 'swiss', label: msg('Switzerland') }),
  Object.freeze({ id: 'world', label: msg('World maps') }),
  Object.freeze({ id: 'polar', label: msg('Polar regions') }),
  Object.freeze({ id: 'regional', label: msg('Regions') }),
  Object.freeze({ id: 'view', label: msg('From the view') }),
]);

/** Gebiet der Schweizer Bezugsrahmen (WGS84 [W, S, O, N], swisstopo-WMTS). */
export const SWISS_AREA = Object.freeze([5.140242, 45.398181, 11.47757, 48.230651]);
const WORLD_AREA = Object.freeze([-180, -90, 180, 90]);
const MERCATOR_AREA = Object.freeze([-180, -85.06, 180, 85.06]);

const preset = (entry) => Object.freeze({ group: 'world', area: WORLD_AREA, ...entry });

/**
 * Die festen Projektionen. `code` ist der Name bei proj4/OpenLayers; `def`
 * fehlt bei den eingebauten (EPSG:3857, EPSG:4326). `extent` (Projektions-
 * einheiten) wird sonst aus `area` berechnet.
 */
export const PROJECTION_PRESETS = Object.freeze([
  preset({
    id: 'lv95',
    group: 'swiss',
    label: 'CH1903+ / LV95',
    code: 'EPSG:2056',
    def: `+proj=somerc +lat_0=46.9524055555556 +lon_0=7.43958333333333 +k_0=1 +x_0=2600000 +y_0=1200000 ${SWISS_TOWGS84}`,
    area: SWISS_AREA,
    // Ausdehnung des LV95-Kachelrasters von swisstopo (WMTS 2056).
    extent: Object.freeze([2420000, 1030000, 2900000, 1350000]),
    swiss: true,
  }),
  preset({
    id: 'lv03',
    group: 'swiss',
    label: 'CH1903 / LV03',
    code: 'EPSG:21781',
    def: `+proj=somerc +lat_0=46.9524055555556 +lon_0=7.43958333333333 +k_0=1 +x_0=600000 +y_0=200000 ${SWISS_TOWGS84}`,
    area: SWISS_AREA,
    extent: Object.freeze([420000, 30000, 900000, 350000]),
    swiss: true,
  }),
  preset({ id: 'web-mercator', label: 'Web Mercator', code: 'EPSG:3857', area: MERCATOR_AREA }),
  preset({ id: 'plate-carree', label: msg('Plate carrée (equidistant cylindrical)'), code: 'EPSG:4326' }),
  preset({ id: 'miller', label: msg('Miller cylindrical projection'), code: 'ESRI:54003', def: `+proj=mill +lon_0=0 +x_0=0 +y_0=0 +R_A ${WGS84}` }),
  preset({ id: 'mollweide', label: msg('Mollweide (equal-area world map)'), code: 'ESRI:54009', def: `+proj=moll +lon_0=0 +x_0=0 +y_0=0 ${WGS84}` }),
  preset({ id: 'lambert-cea', label: msg('Lambert cylindrical equal-area'), code: 'ESRI:54034', def: `+proj=cea +lon_0=0 +lat_ts=0 +x_0=0 +y_0=0 ${WGS84}` }),
  preset({ id: 'robinson', label: 'Robinson', code: 'ESRI:54030', def: `+proj=robin +lon_0=0 +x_0=0 +y_0=0 ${WGS84}` }),
  preset({ id: 'equal-earth', label: 'Equal Earth', code: 'EPSG:8857', def: `+proj=eqearth +lon_0=0 +x_0=0 +y_0=0 ${WGS84}` }),
  preset({ id: 'natural-earth', label: 'Natural Earth', code: 'ESRI:54077', def: `+proj=natearth +lon_0=0 +x_0=0 +y_0=0 ${WGS84}` }),
  preset({ id: 'winkel-tripel', label: msg('Winkel Tripel'), code: 'ESRI:54042', def: `+proj=wintri +lon_0=0 +x_0=0 +y_0=0 ${WGS84}` }),
  preset({ id: 'eckert4', label: msg('Eckert IV (equal-area world map)'), code: 'ESRI:54012', def: `+proj=eck4 +lon_0=0 +x_0=0 +y_0=0 ${WGS84}` }),
  preset({
    id: 'polar-north',
    group: 'polar',
    label: msg('Polar stereographic projection (north)'),
    code: 'EPSG:3995',
    def: `+proj=stere +lat_0=90 +lat_ts=71 +lon_0=0 +k=1 +x_0=0 +y_0=0 ${WGS84}`,
    area: Object.freeze([-180, 30, 180, 90]),
  }),
  preset({
    id: 'polar-south',
    group: 'polar',
    label: msg('Polar stereographic projection (south)'),
    code: 'EPSG:3031',
    def: `+proj=stere +lat_0=-90 +lat_ts=-71 +lon_0=0 +k=1 +x_0=0 +y_0=0 ${WGS84}`,
    area: Object.freeze([-180, -90, 180, -30]),
  }),
  preset({
    id: 'europe-laea',
    group: 'regional',
    label: msg('Europe equal-area (ETRS89 LAEA)'),
    code: 'EPSG:3035',
    def: '+proj=laea +lat_0=52 +lon_0=10 +x_0=4321000 +y_0=3210000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
    area: Object.freeze([-35.58, 24.6, 44.83, 84.73]),
  }),
  preset({
    id: 'usa-albers',
    group: 'regional',
    label: msg('USA equal-area Albers projection'),
    code: 'EPSG:5070',
    def: '+proj=aea +lat_0=23 +lon_0=-96 +lat_1=29.5 +lat_2=45.5 +x_0=0 +y_0=0 +datum=NAD83 +units=m +no_defs',
    area: Object.freeze([-124.79, 24.41, -66.91, 49.38]),
  }),
  preset({ id: 'albers-view', group: 'view', label: msg('Albers equal-area conic (region in view)'), dynamic: 'aea' }),
  preset({ id: 'lcc-view', group: 'view', label: msg('Lambert conformal conic (region in view)'), dynamic: 'lcc' }),
  preset({ id: 'utm-view', group: 'view', label: msg('UTM zone of the view'), dynamic: 'utm' }),
]);

const BY_ID = new Map(PROJECTION_PRESETS.map((entry) => [entry.id, entry]));

const round = (value, step) => Math.round(value / step) * step;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/** UTM-Zone (1–60) einer Länge. */
export const utmZone = (lon) => clamp(Math.floor((wrapDeg(lon) + 180) / 6) + 1, 1, 60);
const wrapDeg = (lon) => ((((lon + 180) % 360) + 360) % 360) - 180;

/**
 * Die Projektion zu einer Auswahl, mit Code, Definition und Gebiet. Die
 * Projektionen "aus der Ansicht" richten sich nach `center` (Grad).
 * @param {string} id Preset-Id oder `epsg:<code>` (mit `custom`).
 * @param {{center?: {lon: number, lat: number}, custom?: object}} [options]
 * @returns {object|null}
 */
export function resolveProjection(id, { center = { lon: 8.23, lat: 46.8 }, custom = null } = {}) {
  if (custom && id === custom.id) return custom;
  const entry = BY_ID.get(id);
  if (!entry) return null;
  if (!entry.dynamic) return entry;
  const lon = round(wrapDeg(center.lon), 0.5);
  const lat = clamp(round(center.lat, 0.5), -80, 80);
  if (entry.dynamic === 'utm') {
    const zone = utmZone(center.lon);
    const south = center.lat < 0;
    const west = -180 + (zone - 1) * 6;
    return Object.freeze({
      ...entry,
      code: `EPSG:${south ? 327 : 326}${String(zone).padStart(2, '0')}`,
      def: `+proj=utm +zone=${zone}${south ? ' +south' : ''} ${WGS84}`,
      // Etwas über die Zone hinaus, damit der Rand sichtbar bleibt.
      area: Object.freeze([west - 6, south ? -80 : -10, west + 12, south ? 10 : 84]),
      detail: `${zone}${south ? 'S' : 'N'}`,
    });
  }
  // Kegel: Standardparallelen ±8° um die Mitte. Am Äquator lägen sie
  // symmetrisch (Kegelkonstante n = 0, entartet): dann beide auf einer Seite.
  let lat1 = clamp(lat - 8, -85, 85);
  let lat2 = clamp(lat + 8, -85, 85);
  if (Math.abs(lat1 + lat2) < 4) {
    const side = lat >= 0 ? 1 : -1;
    lat1 = side * 2;
    lat2 = side * 14;
  }
  const name = entry.dynamic;
  return Object.freeze({
    ...entry,
    code: `TA:${name.toUpperCase()}:${lon}:${lat}`,
    def: `+proj=${name} +lat_0=${lat} +lon_0=${lon} +lat_1=${lat1} +lat_2=${lat2} +x_0=0 +y_0=0 ${WGS84}`,
    area: Object.freeze([lon - 60, clamp(lat - 35, -89, 89), lon + 60, clamp(lat + 35, -89, 89)]),
    detail: `${lon}° / ${lat}°`,
  });
}

/**
 * Ausdehnung in Projektionseinheiten aus einem Gebiet in Grad: ein Raster von
 * Punkten (mit den Rändern), vorwärts gerechnet, umschliessend.
 * @param {(lonLat: number[]) => number[]} forward
 * @param {number[]} area [W, S, O, N]
 */
export function extentFromArea(forward, [west, south, east, north], steps = 40) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i <= steps; i += 1)
    for (let j = 0; j <= steps; j += 1) {
      const lon = west + ((east - west) * i) / steps;
      const lat = south + ((north - south) * j) / steps;
      let xy;
      try {
        xy = forward([lon, lat]);
      } catch {
        continue;
      }
      if (!xy || !Number.isFinite(xy[0]) || !Number.isFinite(xy[1])) continue;
      minX = Math.min(minX, xy[0]);
      minY = Math.min(minY, xy[1]);
      maxX = Math.max(maxX, xy[0]);
      maxY = Math.max(maxY, xy[1]);
    }
  return Number.isFinite(minX) ? [minX, minY, maxX, maxY] : null;
}

/**
 * Die Projektion bei proj4 und OpenLayers anmelden (einmal je Code) und mit
 * Ausdehnung und Gebiet versehen; gibt die OpenLayers-Projektion zurück.
 * @param {object} spec Aus `resolveProjection` oder `customProjection`.
 */
export function ensureProjection(spec) {
  if (!spec?.code) throw new TypeError('A projection with a code is required');
  let projection = getProjection(spec.code);
  if (!projection) {
    if (!spec.def) throw new Error(`Unknown projection ${spec.code}`);
    proj4.defs(spec.code, spec.def);
    register(proj4);
    projection = getProjection(spec.code);
    if (!projection) throw new Error(`Projection ${spec.code} could not be registered`);
  }
  if (spec.def && !projection.getExtent()) {
    const forward = proj4('EPSG:4326', spec.code).forward;
    const extent = spec.extent ? [...spec.extent] : extentFromArea(forward, spec.area || WORLD_AREA);
    if (extent) projection.setExtent(extent);
  }
  if (spec.area && !projection.getWorldExtent()) projection.setWorldExtent([...spec.area]);
  return projection;
}

/** Vorwärts (Grad → Projektion) und rückwärts für eine angemeldete Projektion. */
export function transformerFor(spec) {
  if (spec.code === 'EPSG:4326') return { forward: (p) => [...p], inverse: (p) => [...p] };
  ensureProjection(spec);
  const converter = proj4('EPSG:4326', spec.code);
  return { forward: (p) => converter.forward(p), inverse: (p) => converter.inverse(p) };
}

/** Ein EPSG-Code aus einer Eingabe ("2056", "EPSG:2056", "epsg 2056"), sonst null. */
export function parseEpsgCode(text) {
  const match = /^\s*(?:epsg\s*[: ]?\s*)?(\d{4,6})\s*$/i.exec(String(text || ''));
  return match ? Number(match[1]) : null;
}

/**
 * Einen EPSG-Code bei epsg.io nachschlagen (proj4-Definition und Gebiet);
 * nur der Code wird gesendet. Bekannte Codes der Liste kommen ohne Abruf.
 * @param {number} code
 * @param {{fetchImpl?: Function, signal?: AbortSignal}} [options]
 * @returns {Promise<object>} Wie `resolveProjection`, mit `id` `epsg:<code>`.
 * @throws {Error} mit einer Meldung für die Anzeige.
 */
export async function customProjection(code, { fetchImpl = (...args) => globalThis.fetch(...args), signal } = {}) {
  const known = PROJECTION_PRESETS.find((entry) => entry.code === `EPSG:${code}`);
  if (known) return known;
  const base = `https://epsg.io/${code}`;
  const [defResponse, infoResponse] = await Promise.all([
    fetchImpl(`${base}.proj4`, { signal }),
    fetchImpl(`${base}.json`, { signal }).catch(() => null),
  ]);
  if (!defResponse?.ok) throw new Error(`EPSG:${code}: HTTP ${defResponse?.status ?? '—'}`);
  const def = (await defResponse.text()).trim();
  if (!/^\+proj=/.test(def)) throw new Error(`EPSG:${code}: no proj4 definition`);
  let name = `EPSG:${code}`;
  let area = WORLD_AREA;
  try {
    const info = infoResponse?.ok ? await infoResponse.json() : null;
    if (typeof info?.name === 'string' && info.name.trim()) name = info.name.trim().slice(0, 120);
    const box = info?.bbox;
    const values = box && [box.west_longitude, box.south_latitude, box.east_longitude, box.north_latitude].map(Number);
    if (values?.every(Number.isFinite)) {
      // Über die Datumsgrenze: die Welt statt eines verkehrten Rechtecks.
      area = values[0] <= values[2] ? Object.freeze(values) : WORLD_AREA;
    }
  } catch {
    /* ohne Gebiet: die Welt */
  }
  return Object.freeze({
    id: `epsg:${code}`,
    group: 'custom',
    label: name,
    code: `EPSG:${code}`,
    def,
    area,
  });
}
