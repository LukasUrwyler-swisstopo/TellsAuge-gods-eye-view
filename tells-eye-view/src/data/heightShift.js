import { ellipsoidalToLn02, inSwissPerimeter, ln02OffsetAtWgs84, wgs84ToLv95 } from './lv95.js';
import { ensureGeoidReady, geoidHeight } from './geoid.js';

/**
 * @file Höhen von einem Höhensystem ins andere, für den Export: LN02
 * (EPSG:5728), ellipsoidisch (WGS 84/ETRS89) oder Höhen über Meer.
 * LN02 ↔ Ellipsoid rechnet wie die Karte (data/lv95.js, einige cm bis dm);
 * Höhen anderer Länder gelten als Höhen über dem Geoid EGM96 (data/geoid.js),
 * ihr Landesnetz weicht davon bis rund einen Meter ab.
 * Der Zuschlag ändert sich langsam: streng an Knoten, dazwischen bilinear.
 * @module data/heightShift
 */

const LOW = 0;
const HIGH = 4000;

/** Höhe eines Rasters (Quelle) über dem Ellipsoid; LV95 und LV03 führen LN02. */
export async function rasterHeights(epsg) {
  if (epsg === 2056 || epsg === 21781) return (lon, lat, h) => h + ln02OffsetAtWgs84(lon, lat, h);
  await ensureGeoidReady();
  return (lon, lat, h) => h + geoidHeight(lat, lon);
}

/** Ellipsoidische Höhe → LN02; NaN ausserhalb des Perimeters von LV95. */
function toLn02(lon, lat, height) {
  const [east, north] = wgs84ToLv95(lon, lat, height);
  return inSwissPerimeter(east, north) ? ellipsoidalToLn02(east, north, height) : Number.NaN;
}

/**
 * @param {object} options
 * @param {object} options.crs System der Koordinaten x, y (data/crsRegistry.js)
 * @param {(lon: number, lat: number, h: number) => number} options.toEllipsoid Quelle → Ellipsoid
 * @param {'ln02'|'ellipsoid'} options.target
 * @returns {(x: number, y: number, h: number) => number} umgerechnete Höhe
 */
export function createHeightShift({ crs, toEllipsoid, target }) {
  const step = crs.geographic ? 0.0025 : 250;
  const nodes = new Map();
  const node = (c, r) => {
    const key = `${c}|${r}`;
    let found = nodes.get(key);
    if (!found) {
      const [lon, lat] = crs.inverse(c * step, r * step);
      found = [LOW, HIGH].map((h) => {
        const ellipsoidal = toEllipsoid(lon, lat, h);
        return (target === 'ln02' ? toLn02(lon, lat, ellipsoidal) : ellipsoidal) - h;
      });
      nodes.set(key, found);
    }
    return found;
  };
  let [lastC, lastR, a, b, c2, d] = [Number.NaN, Number.NaN];
  return (x, y, h) => {
    const [fc, fr] = [x / step, y / step];
    const [c, r] = [Math.floor(fc), Math.floor(fr)];
    if (c !== lastC || r !== lastR) {
      [a, b, c2, d] = [node(c, r), node(c + 1, r), node(c, r + 1), node(c + 1, r + 1)];
      [lastC, lastR] = [c, r];
    }
    const [u, v] = [fc - c, fr - r];
    const at = (k) => (a[k] * (1 - u) + b[k] * u) * (1 - v) + (c2[k] * (1 - u) + d[k] * u) * v;
    const low = at(0);
    return h + low + ((at(1) - low) * (h - LOW)) / (HIGH - LOW);
  };
}
