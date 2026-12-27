import proj4 from 'proj4';
import { lv95ToWgs84, wgs84ToLv95 } from './lv95.js';
import { PROJECTION_PRESETS, SWISS_AREA, customProjection, utmZone } from '../map2d/projections.js';

/**
 * @file Koordinatensysteme für Importe, Werkzeuge und Export: je EPSG-Code
 * vorwärts (WGS 84 → System) und rückwärts. LV95 rechnet nach den strengen
 * swisstopo-Formeln (data/lv95.js), alles andere proj4. Eingebaut sind LV95,
 * LV03, WGS 84, Web Mercator, ETRS89-LAEA und alle UTM-Zonen (WGS 84 und
 * ETRS89); jeden anderen Code liest `crsFor` einmal bei epsg.io nach (nur der
 * Code wird gesendet). WGS 84 und ETRS89 gelten als gleich (wie überall in
 * der Anwendung, Unterschied heute rund 0.9 m).
 * @module data/crsRegistry
 */

const LV03_DEF =
  '+proj=somerc +lat_0=46.9524055555556 +lon_0=7.43958333333333 +k_0=1 +x_0=600000 +y_0=200000 +ellps=bessel +towgs84=674.374,15.056,405.346,0,0,0,0 +units=m +no_defs';
const DEFS = {
  3857: '+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +no_defs',
  3035: '+proj=laea +lat_0=52 +lon_0=10 +x_0=4321000 +y_0=3210000 +ellps=GRS80 +units=m +no_defs',
  21781: LV03_DEF,
};
const NAMES = {
  2056: 'CH1903+ / LV95',
  21781: 'CH1903 / LV03',
  4326: 'WGS 84',
  3857: 'WGS 84 / Pseudo-Mercator',
  3035: 'ETRS89 / LAEA Europe',
};

/** proj4-Definition eines eingebauten Codes, sonst null. */
export function builtinDef(epsg) {
  if (DEFS[epsg]) return DEFS[epsg];
  const utm = /^(326|327|258)(\d\d)$/.exec(String(epsg));
  if (utm && Number(utm[2]) >= 1 && Number(utm[2]) <= 60) {
    const south = utm[1] === '327';
    const ellps = utm[1] === '258' ? '+ellps=GRS80 +towgs84=0,0,0,0,0,0,0' : '+datum=WGS84';
    return `+proj=utm +zone=${Number(utm[2])}${south ? ' +south' : ''} ${ellps} +units=m +no_defs`;
  }
  return null;
}

function nameOf(epsg) {
  if (NAMES[epsg]) return NAMES[epsg];
  const utm = /^(326|327|258)(\d\d)$/.exec(String(epsg));
  if (utm) return `${utm[1] === '258' ? 'ETRS89' : 'WGS 84'} / UTM ${Number(utm[2])}${utm[1] === '327' ? 'S' : 'N'}`;
  return `EPSG:${epsg}`;
}

/** Ein Koordinatensystem aus einer proj4-Definition. */
function fromDef(epsg, def, name) {
  const converter = proj4('EPSG:4326', def);
  const geographic = /\+proj=longlat/.test(def);
  return Object.freeze({
    epsg,
    name,
    geographic,
    def,
    forward: (lon, lat) => converter.forward([lon, lat]),
    inverse: (x, y) => converter.inverse([x, y]),
  });
}

const cache = new Map();

/** Ein eingebautes System sofort, sonst null (dann `crsFor`). */
export function crsSync(epsg) {
  const code = Number(epsg);
  if (!Number.isInteger(code) || code <= 0) return null;
  if (cache.has(code)) return cache.get(code);
  let crs = null;
  if (code === 2056)
    crs = Object.freeze({
      epsg: 2056,
      name: NAMES[2056],
      geographic: false,
      def: PROJECTION_PRESETS.find((entry) => entry.id === 'lv95').def.trim(),
      forward: (lon, lat) => wgs84ToLv95(lon, lat).slice(0, 2),
      inverse: (east, north) => lv95ToWgs84(east, north).slice(0, 2),
    });
  else if (code === 4326)
    crs = Object.freeze({ epsg: 4326, name: NAMES[4326], geographic: true, def: '+proj=longlat +datum=WGS84 +no_defs', forward: (lon, lat) => [lon, lat], inverse: (lon, lat) => [lon, lat] });
  else {
    const def = builtinDef(code);
    if (def) crs = fromDef(code, def, nameOf(code));
  }
  if (crs) cache.set(code, crs);
  return crs;
}

/**
 * Ein Koordinatensystem für einen EPSG-Code (eingebaut oder von epsg.io).
 * @returns {Promise<{epsg: number, name: string, geographic: boolean, forward: Function, inverse: Function}>}
 * @throws {Error} wenn der Code unbekannt ist.
 */
export async function crsFor(epsg, { fetchImpl } = {}) {
  const known = crsSync(epsg);
  if (known) return known;
  const code = Number(epsg);
  if (!Number.isInteger(code) || code <= 0) throw new Error(`Unknown coordinate system ${epsg}`);
  const spec = await customProjection(code, fetchImpl ? { fetchImpl } : {});
  const crs = fromDef(code, spec.def, spec.label || `EPSG:${code}`);
  cache.set(code, crs);
  return crs;
}

/** Ob ein WGS-84-Rechteck in der Mitte in der Schweiz (samt Rand) liegt. */
export function inSwissArea([west, south, east, north]) {
  const lon = (west + east) / 2;
  const lat = (south + north) / 2;
  return lon >= SWISS_AREA[0] && lon <= SWISS_AREA[2] && lat >= SWISS_AREA[1] && lat <= SWISS_AREA[3];
}

/**
 * Das Rechensystem der Werkzeuge für ein Gebiet: LV95 in der Schweiz, sonst
 * die UTM-Zone der Mitte (metrisch, wenig verzerrt).
 * @param {number[]} bbox WGS 84 [W, S, O, N]
 */
export function workCrsFor(bbox) {
  if (!bbox || inSwissArea(bbox)) return crsSync(2056);
  const lon = (bbox[0] + bbox[2]) / 2;
  const lat = (bbox[1] + bbox[3]) / 2;
  return crsSync((lat < 0 ? 32700 : 32600) + utmZone(lon));
}

/**
 * Ein Rechteck von einem System ins andere (umschliessend, mit Randpunkten).
 * @param {number[]} box [xmin, ymin, xmax, ymax] in `from`
 */
export function transformBox(box, from, to, steps = 8) {
  if (from.epsg === to.epsg) return [...box];
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = 0; i <= steps; i += 1)
    for (let j = 0; j <= steps; j += 1) {
      if (i !== 0 && i !== steps && j !== 0 && j !== steps) continue;
      const x = box[0] + ((box[2] - box[0]) * i) / steps;
      const y = box[1] + ((box[3] - box[1]) * j) / steps;
      const [lon, lat] = from.inverse(x, y);
      const [px, py] = to.forward(lon, lat);
      if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
      x0 = Math.min(x0, px);
      y0 = Math.min(y0, py);
      x1 = Math.max(x1, px);
      y1 = Math.max(y1, py);
    }
  return Number.isFinite(x0) ? [x0, y0, x1, y1] : null;
}

/**
 * Koordinaten eines regelmässigen Rasters in einem anderen System: die
 * Knoten (alle `step` Zellen) streng, dazwischen bilinear (schnell für
 * Millionen Zellen, Fehler bei 16 Zellen weit unter einer Zelle).
 * @param {{originX: number, originY: number, res: number, width: number, height: number}} grid in `from`
 * @returns {(col: number, row: number) => [number, number]} Zellmitte in `to`
 */
export function gridTransform(grid, from, to, step = 16) {
  if (from.epsg === to.epsg) return (col, row) => [grid.originX + (col + 0.5) * grid.res, grid.originY - (row + 0.5) * grid.res];
  const cols = Math.ceil(grid.width / step) + 1;
  const rows = Math.ceil(grid.height / step) + 1;
  const xs = new Float64Array(cols * rows);
  const ys = new Float64Array(cols * rows);
  for (let r = 0; r < rows; r += 1)
    for (let c = 0; c < cols; c += 1) {
      const [lon, lat] = from.inverse(grid.originX + (c * step + 0.5) * grid.res, grid.originY - (r * step + 0.5) * grid.res);
      const [x, y] = to.forward(lon, lat);
      xs[r * cols + c] = x;
      ys[r * cols + c] = y;
    }
  return (col, row) => {
    const c = Math.min(cols - 2, Math.floor(col / step));
    const r = Math.min(rows - 2, Math.floor(row / step));
    const fx = (col - c * step) / step;
    const fy = (row - r * step) / step;
    const i = r * cols + c;
    const j = i + cols;
    return [
      (xs[i] * (1 - fx) + xs[i + 1] * fx) * (1 - fy) + (xs[j] * (1 - fx) + xs[j + 1] * fx) * fy,
      (ys[i] * (1 - fx) + ys[i + 1] * fx) * (1 - fy) + (ys[j] * (1 - fx) + ys[j + 1] * fx) * fy,
    ];
  };
}
