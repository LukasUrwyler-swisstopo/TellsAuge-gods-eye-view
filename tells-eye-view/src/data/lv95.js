/**
 * @file Schweizer Landeskoordinaten LV95 (EPSG:2056) <-> WGS84.
 *
 * Strenge Formeln der schiefachsigen winkeltreuen Zylinderprojektion nach
 * swisstopo, "Formeln und Konstanten für die Berechnung der Schweizerischen
 * schiefachsigen Zylinderprojektion und der Transformation zwischen
 * Koordinatensystemen" (2016), samt 3-Parameter-Datumsübergang
 * WGS84 <-> CH1903+ (dX 674.374, dY 15.056, dZ 405.346 m). LV95 ist über
 * genau diese drei Parameter an ETRS89 angeschlossen (FINELTRA braucht nur
 * das alte LV03); gegen REFRAME geprüft stimmt die Lage auf rund 1 cm. WGS84
 * und ETRS89 gelten dabei wie üblich als gleich (tatsächlich driften sie
 * wegen der Plattenbewegung um Dezimeter auseinander).
 *
 * Höhe: Gebrauchshöhen LN02 werden über ein Raster aus dem swisstopo-Dienst
 * REFRAME (HTRANS + Geoid CHGeo2004, `chHeightGrid.js`) auf das
 * Bessel-Ellipsoid und von dort streng auf das WGS84-Ellipsoid gebracht
 * (`ln02ToEllipsoidalOffset`). Die bekannte Näherungsformel
 * "h + 49.55 - 12.60 y' - 22.64 x'" gilt nur zwischen den Ellipsoiden und
 * lässt das Geoid weg (in den Alpen bis 3 m Fehler).
 * @module data/lv95
 */
import { CH_HEIGHT_GRID } from './chHeightGrid.js';

// Strenge Formeln nach swisstopo, "Formeln und Konstanten für die Berechnung
// der Schweizerischen schiefachsigen Zylinderprojektion" (2016), samt
// 3-Parameter-Datumsübergang WGS84 -> CH1903+ (dX 674.374, dY 15.056,
// dZ 405.346 m). Die Näherungsformeln genügen hier nicht: das Komposit reicht
// bis 5° östlich und westlich von Bern.
const WGS84_A = 6378137;
const WGS84_E2 = 0.00669437999014;
const BESSEL_A = 6377397.155;
const BESSEL_E2 = 0.006674372230614;
const BESSEL_E = Math.sqrt(BESSEL_E2);
const RAD = Math.PI / 180;
const PHI0 = 46.95240555555556 * RAD;
const LAMBDA0 = 7.439583333333333 * RAD;
const R_SPHERE =
  (BESSEL_A * Math.sqrt(1 - BESSEL_E2)) /
  (1 - BESSEL_E2 * Math.sin(PHI0) ** 2);
const ALPHA = Math.sqrt(
  1 + (BESSEL_E2 / (1 - BESSEL_E2)) * Math.cos(PHI0) ** 4,
);
const B0 = Math.asin(Math.sin(PHI0) / ALPHA);
const K =
  Math.log(Math.tan(Math.PI / 4 + B0 / 2)) -
  ALPHA * Math.log(Math.tan(Math.PI / 4 + PHI0 / 2)) +
  ((ALPHA * BESSEL_E) / 2) *
    Math.log(
      (1 + BESSEL_E * Math.sin(PHI0)) / (1 - BESSEL_E * Math.sin(PHI0)),
    );

/**
 * WGS84-Länge/-Breite (Grad) nach LV95 (EPSG:2056) umrechnen.
 *
 * Die Höhe gehört dazu: Die Normalen von WGS84- und Bessel-Ellipsoid sind in
 * der Schweiz um rund 5" gegeneinander geneigt. Wer einen Punkt in 3000 m
 * Höhe mit Höhe 0 umrechnet, verschiebt ihn um rund 8 cm (geprüft mit
 * REFRAME `lv95towgs84`).
 * @param {number} lonDeg Länge WGS84.
 * @param {number} latDeg Breite WGS84.
 * @param {number} [height] Ellipsoidische Höhe WGS84 in Metern.
 * @returns {[number, number, number]} [E, N] in Metern und die Höhe über dem
 *   Bessel-Ellipsoid.
 */
export function wgs84ToLv95(lonDeg, latDeg, height = 0) {
  // 1) WGS84 geografisch -> geozentrisch
  const lon = lonDeg * RAD;
  const lat = latDeg * RAD;
  const sinLat = Math.sin(lat);
  const nWgs = WGS84_A / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat);
  const x = (nWgs + height) * Math.cos(lat) * Math.cos(lon) - 674.374;
  const y = (nWgs + height) * Math.cos(lat) * Math.sin(lon) - 15.056;
  const z = (nWgs * (1 - WGS84_E2) + height) * sinLat - 405.346;
  // 2) geozentrisch -> geografisch auf Bessel 1841 (iterativ)
  const p = Math.hypot(x, y);
  const lambda = Math.atan2(y, x);
  let phi = Math.atan2(z, p * (1 - BESSEL_E2));
  let besselHeight = 0;
  for (let i = 0; i < 5; i += 1) {
    const sinPhi = Math.sin(phi);
    const n = BESSEL_A / Math.sqrt(1 - BESSEL_E2 * sinPhi * sinPhi);
    besselHeight = p / Math.cos(phi) - n;
    phi = Math.atan2(z, p * (1 - (BESSEL_E2 * n) / (n + besselHeight)));
  }
  // 3) Ellipsoid -> Kugel -> schiefachsiger Zylinder
  const sinPhi = Math.sin(phi);
  const s =
    ALPHA * Math.log(Math.tan(Math.PI / 4 + phi / 2)) -
    ((ALPHA * BESSEL_E) / 2) *
      Math.log((1 + BESSEL_E * sinPhi) / (1 - BESSEL_E * sinPhi)) +
    K;
  const b = 2 * (Math.atan(Math.exp(s)) - Math.PI / 4);
  const l = ALPHA * (lambda - LAMBDA0);
  const lBar = Math.atan2(
    Math.sin(l),
    Math.sin(B0) * Math.tan(b) + Math.cos(B0) * Math.cos(l),
  );
  const bBar = Math.asin(
    Math.cos(B0) * Math.sin(b) - Math.sin(B0) * Math.cos(b) * Math.cos(l),
  );
  const east = R_SPHERE * lBar + 2_600_000;
  const north =
    (R_SPHERE / 2) * Math.log((1 + Math.sin(bBar)) / (1 - Math.sin(bBar))) +
    1_200_000;
  return [east, north, besselHeight];
}

/**
 * LV95 (EPSG:2056) nach WGS84 umrechnen.
 * @param {number} east LV95-Ostwert.
 * @param {number} north LV95-Nordwert.
 * @param {number} [besselHeight] Höhe über dem Bessel-Ellipsoid (m).
 * @returns {[number, number, number]} [Länge, Breite] in Grad und die
 *   ellipsoidische Höhe WGS84. Mit Bessel-Höhe 0 ist sie der Abstand der
 *   beiden Ellipsoide an diesem Ort.
 */
export function lv95ToWgs84(east, north, besselHeight = 0) {
  // 1) Zylinder -> Kugel
  const y = east - 2_600_000;
  const x = north - 1_200_000;
  const lBar = y / R_SPHERE;
  const bBar = 2 * (Math.atan(Math.exp(x / R_SPHERE)) - Math.PI / 4);
  const b = Math.asin(
    Math.cos(B0) * Math.sin(bBar) + Math.sin(B0) * Math.cos(bBar) * Math.cos(lBar),
  );
  const l = Math.atan2(
    Math.sin(lBar),
    Math.cos(B0) * Math.cos(lBar) - Math.sin(B0) * Math.tan(bBar),
  );
  // 2) Kugel -> Bessel-Ellipsoid (iterativ)
  const lambda = LAMBDA0 + l / ALPHA;
  let phi = b;
  for (let i = 0; i < 6; i += 1) {
    const s =
      (Math.log(Math.tan(Math.PI / 4 + b / 2)) - K) / ALPHA +
      BESSEL_E *
        Math.log(Math.tan(Math.PI / 4 + Math.asin(BESSEL_E * Math.sin(phi)) / 2));
    phi = 2 * Math.atan(Math.exp(s)) - Math.PI / 2;
  }
  // 3) Bessel geografisch -> geozentrisch -> WGS84 geografisch (Höhe 0)
  const sinPhi = Math.sin(phi);
  const n = BESSEL_A / Math.sqrt(1 - BESSEL_E2 * sinPhi * sinPhi);
  const gx = (n + besselHeight) * Math.cos(phi) * Math.cos(lambda) + 674.374;
  const gy = (n + besselHeight) * Math.cos(phi) * Math.sin(lambda) + 15.056;
  const gz = (n * (1 - BESSEL_E2) + besselHeight) * sinPhi + 405.346;
  const p = Math.hypot(gx, gy);
  let lat = Math.atan2(gz, p * (1 - WGS84_E2));
  let h = 0;
  for (let i = 0; i < 4; i += 1) {
    const sinLat = Math.sin(lat);
    const nw = WGS84_A / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat);
    h = p / Math.cos(lat) - nw;
    lat = Math.atan2(gz, p * (1 - (WGS84_E2 * nw) / (nw + h)));
  }
  return [Math.atan2(gy, gx) / RAD, lat / RAD, h];
}

/** Rasterwert "Bessel-Höhe minus LN02" (m), bilinear, am Rand festgehalten. */
function gridDifference(east, north, height) {
  const grid = CH_HEIGHT_GRID;
  const fx = Math.min(Math.max((east - grid.east0) / grid.step, 0), grid.columns - 1);
  const fy = Math.min(Math.max((north - grid.north0) / grid.step, 0), grid.rows - 1);
  const column = Math.min(Math.floor(fx), grid.columns - 2);
  const row = Math.min(Math.floor(fy), grid.rows - 2);
  const tx = fx - column;
  const ty = fy - row;
  const i = row * grid.columns + column;
  const at = (values) =>
    (values[i] * (1 - tx) + values[i + 1] * tx) * (1 - ty) +
    (values[i + grid.columns] * (1 - tx) + values[i + grid.columns + 1] * tx) * ty;
  const low = at(grid.low);
  const high = at(grid.high);
  return (low + ((high - low) * height) / grid.referenceHeight) / 100;
}

/**
 * Zuschlag von der Gebrauchshöhe LN02 zur ellipsoidischen Höhe WGS84 (m).
 * Genauigkeit gegenüber REFRAME: wenige Zentimeter an den Rasterknoten
 * (10 km), dazwischen im Dezimeterbereich.
 * @param {number} east LV95-Ostwert.
 * @param {number} north LV95-Nordwert.
 * @param {number} [height] Gebrauchshöhe LN02 in Metern.
 * @param {number} [ellipsoidShift] Abstand der Ellipsoide, falls schon
 *   gerechnet (drittes Element von `lv95ToWgs84`).
 */
export function ln02ToEllipsoidalOffset(east, north, height = 0, ellipsoidShift) {
  const shift = ellipsoidShift ?? lv95ToWgs84(east, north)[2];
  return shift + gridDifference(east, north, height);
}

/**
 * LV95 mit Gebrauchshöhe LN02 nach WGS84 mit ellipsoidischer Höhe.
 * @returns {[number, number, number]} [Länge°, Breite°, Höhe m].
 */
export function lv95Ln02ToWgs84(east, north, height) {
  // LN02 -> Höhe über Bessel (REFRAME-Raster), dann streng nach WGS84.
  return lv95ToWgs84(east, north, height + gridDifference(east, north, height));
}

/**
 * Ellipsoidische Höhe WGS84 -> Gebrauchshöhe LN02 (Umkehrung von
 * `ln02ToEllipsoidalOffset`). Der Zuschlag hängt schwach von der Höhe selbst
 * ab; zwei Schritte genügen für den Millimeter.
 */
export function ellipsoidalToLn02(east, north, ellipsoidalHeight) {
  const shift = lv95ToWgs84(east, north)[2];
  let height = ellipsoidalHeight - ln02ToEllipsoidalOffset(east, north, 0, shift);
  height = ellipsoidalHeight - ln02ToEllipsoidalOffset(east, north, height, shift);
  return height;
}

/**
 * Gültigkeitsbereich von LV95 (EPSG:2056): Schweiz und Liechtenstein samt
 * Grenzstreifen. Ausserhalb sind LV95-Koordinaten und LN02-Höhen nicht
 * definiert.
 */
export const LV95_PERIMETER = Object.freeze({
  eastMin: 2_485_000,
  eastMax: 2_834_000,
  northMin: 1_075_000,
  northMax: 1_296_000,
});

/** Ob ein LV95-Punkt im Perimeter der Schweiz liegt. */
export function inSwissPerimeter(east, north, perimeter = LV95_PERIMETER) {
  return (
    east >= perimeter.eastMin &&
    east <= perimeter.eastMax &&
    north >= perimeter.northMin &&
    north <= perimeter.northMax
  );
}

/** Derselbe Zuschlag für einen Ort in WGS84 (Grad), z.B. eine Kachelmitte. */
export function ln02OffsetAtWgs84(lonDeg, latDeg, height = 0) {
  const [east, north] = wgs84ToLv95(lonDeg, latDeg);
  return ln02ToEllipsoidalOffset(east, north, height);
}

/**
 * LV95-Koordinaten der Pixel einer Web-Mercator-Kachel (XYZ, y = 0 im Norden)
 * auf einem groben Gitter: streng gerechnet an den Knoten, dazwischen
 * interpoliert der Aufrufer bilinear (`lv95At`).
 */
export function mercatorTileLattice(x, y, level, size = 256, step = 8, project = wgs84ToLv95) {
  const n = 2 ** level;
  const nodes = Math.ceil(size / step) + 1;
  const eastAt = new Float64Array(nodes * nodes);
  const northAt = new Float64Array(nodes * nodes);
  let eastMin = Infinity;
  let eastMax = -Infinity;
  let northMin = Infinity;
  let northMax = -Infinity;
  for (let r = 0; r < nodes; r += 1) {
    const py = r * step + 0.5;
    const lat =
      Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + py / size)) / n))) / RAD;
    for (let c = 0; c < nodes; c += 1) {
      const lon = ((x + (c * step + 0.5) / size) / n) * 360 - 180;
      // `project`: LV95 als Vorgabe, sonst ein anderes System (Importe, Werkzeuge).
      const [east, north] = project(lon, lat);
      eastAt[r * nodes + c] = east;
      northAt[r * nodes + c] = north;
      if (east < eastMin) eastMin = east;
      if (east > eastMax) eastMax = east;
      if (north < northMin) northMin = north;
      if (north > northMax) northMax = north;
    }
  }
  return { size, step, nodes, eastAt, northAt, eastMin, eastMax, northMin, northMax };
}

/** Geografisches Rechteck [West, Süd, Ost, Nord] einer XYZ-Kachel in Grad. */
export function mercatorTileBounds(x, y, level) {
  const n = 2 ** level;
  const lat = (row) =>
    Math.atan(Math.sinh(Math.PI * (1 - (2 * row) / n))) / RAD;
  return [(x / n) * 360 - 180, lat(y + 1), ((x + 1) / n) * 360 - 180, lat(y)];
}
