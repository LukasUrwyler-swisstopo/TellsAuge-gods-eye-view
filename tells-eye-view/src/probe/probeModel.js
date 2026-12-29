import {
  ellipsoidalToLn02,
  inSwissPerimeter,
  ln02ToEllipsoidalOffset,
  wgs84ToLv95,
} from '../data/lv95.js';
import { lv95Format, lv95Text } from '../coordinates/lv95Format.js';

/**
 * @file Die Abfrage-Werkzeuge "Koordinaten" und "Data-Info": was ohne Karte
 * gerechnet werden kann (Punktbeschreibung, Formate, STAC-Verweise).
 *
 * Ein Pop-up besteht aus Abschnitten:
 *   { title, subtitle?, rows: [{ label, value, crs? }], links: [{ label, href }],
 *     note?, copy? }
 * @module probe/probeModel
 */

const STAC_BROWSER = 'https://data.geo.admin.ch/browser/index.html#';
const STAC_API = 'https://data.geo.admin.ch/api/stac/v1';

/** STAC-Browser: Seite einer Collection. */
export const stacCollectionBrowserUrl = (collection) =>
  `${STAC_BROWSER}/collections/${collection}?.language=en`;
/** STAC-Browser: Seite eines Items. */
export const stacItemBrowserUrl = (collection, itemId) =>
  `${STAC_BROWSER}/collections/${collection}/items/${itemId}`;
/** STAC-API: das Item als JSON. */
export const stacItemApiUrl = (collection, itemId) =>
  `${STAC_API}/collections/${collection}/items/${itemId}`;
/** STAC-API: die Items einer Collection, die einen Punkt enthalten. */
export const stacItemsAtUrl = (collection, lon, lat, limit = 20) =>
  `${STAC_API}/collections/${collection}/items?bbox=${lon},${lat},${lon},${lat}&limit=${limit}`;

/** Zahl mit fester Stellenzahl und schmalem Tausendertrenner (2 600 000.00). */
export function formatMetres(value, digits = 2) {
  if (!Number.isFinite(value)) return '–';
  const fixed = Math.abs(value).toFixed(digits);
  const [whole, fraction] = fixed.split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  // Kein Vorzeichen vor einer gerundeten Null ("−0.0").
  const negative = value < 0 && Number(fixed) !== 0;
  return `${negative ? '−' : ''}${grouped}${fraction ? `.${fraction}` : ''}`;
}

/** Grad dezimal mit 7 Stellen (≈ 1 cm). */
export const formatDegrees = (value) =>
  Number.isFinite(value) ? `${value.toFixed(7)}°` : '–';

/** Zeitpunkt als "25.08.2019 10:25 UTC". */
export function formatUtc(ms) {
  if (!Number.isFinite(ms)) return '–';
  const iso = new Date(ms).toISOString();
  return `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)} ${iso.slice(11, 16)} UTC`;
}

/**
 * Einen Punkt in allen Bezugssystemen beschreiben.
 * @param {object} point
 * @param {number} point.lon Länge WGS84 (Grad).
 * @param {number} point.lat Breite WGS84 (Grad).
 * @param {number|null} point.height Ellipsoidische Höhe WGS84 (m), falls bekannt.
 * @returns {{lon:number, lat:number, height:number|null, swiss:null|{east:number,
 *   north:number, ln02:number|null, offset:number|null}}}
 */
export function describePoint({ lon, lat, height = null }) {
  const point = {
    lon,
    lat,
    height: Number.isFinite(height) ? height : null,
    swiss: null,
  };
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return point;
  // Mit Höhe: in 3000 m verschiebt Höhe 0 die Lage um rund 8 cm.
  const [east, north] = wgs84ToLv95(lon, lat, point.height ?? 0);
  if (!inSwissPerimeter(east, north)) return point;
  const ln02 =
    point.height === null ? null : ellipsoidalToLn02(east, north, point.height);
  point.swiss = {
    east,
    north,
    ln02,
    offset:
      ln02 === null ? null : ln02ToEllipsoidalOffset(east, north, ln02),
  };
  return point;
}

/** Wert mit Vorzeichen ("+0.3" / "−1.9"), für Differenzen. */
export function formatSigned(value, digits = 1) {
  const text = formatMetres(value, digits);
  return value > 0 && Number(Math.abs(value).toFixed(digits)) !== 0
    ? `+${text}`
    : text;
}

/**
 * Die Abschnitte des Koordinaten-Pop-ups.
 *
 * Schema (Schweiz):
 *   E, N                                      CH1903+ / LV95
 *   <Ziel>-Z in LN02 [reframed – Ellipsoid]   aus der 3D-Szene zurückgerechnet
 *   swissALTI3D-Z in LN02 [Original-Z LN02]   Höhendienst swisstopo
 *   Differenz swissALTI3D zu <Ziel>           <Ziel> − swissALTI3D
 *   Zuschlag LN02 → ellipsoidisch             REFRAME (HTRANS + CHGeo2004)
 * <Ziel> ist, was der Klick traf: "PointCloud", die Oberfläche der Basemap
 * (z.B. "Google 3D") oder ein anderes Objekt.
 * @param {ReturnType<typeof describePoint>} point Der angeklickte Punkt.
 * @param {object} context
 * @param {(key: string, params?: object) => string} context.t Übersetzer.
 * @param {string} context.target Name des Ziels (siehe oben).
 * @param {string} [context.targetHint] Zusatz zum Ziel (z.B. Befliegung).
 * @param {boolean} [context.original] E, N und Z stammen direkt aus der
 *   Datei (Punktwolke), nicht aus der 3D-Szene.
 * @param {string} context.heightSource Woher die Höhe stammt (Klartext).
 * @param {number|null} [context.terrainLn02] swissALTI3D (LN02) aus dem
 *   Höhendienst, falls abgefragt.
 */
export function coordinateSections(
  point,
  { t, target, targetHint = '', heightSource, terrainLn02 = null, original = false },
) {
  const sections = [];
  const hasHeight = point.height !== null;
  if (point.swiss) {
    const { east, north, ln02, offset } = point.swiss;
    const rows = [
      { label: 'E', value: `${lv95Text(east, { tools: true })} m`, crs: 'EPSG:2056' },
      { label: 'N', value: `${lv95Text(north, { tools: true })} m`, crs: 'EPSG:2056' },
      {
        label: original
          ? t('{name} Z in LN02 [original Z LN02]', { name: target })
          : t('{name} Z in LN02 [reframed – ellipsoid]', { name: target }),
        hint: targetHint,
        value: ln02 === null ? '–' : `${formatMetres(ln02)} m`,
        crs: 'EPSG:5728',
      },
    ];
    if (Number.isFinite(terrainLn02)) {
      rows.push({
        label: t('swissALTI3D Z in LN02 [original Z LN02]'),
        hint: t('swisstopo height service'),
        value: `${formatMetres(terrainLn02, 1)} m`,
        crs: 'EPSG:5728',
      });
      if (ln02 !== null)
        rows.push({
          label: t('Difference swissALTI3D to {name}', { name: target }),
          hint: `${target} − swissALTI3D`,
          value: `${formatSigned(ln02 - terrainLn02)} m`,
        });
    }
    if (offset !== null)
      rows.push({
        label: t('LN02 to ellipsoidal'),
        hint: 'REFRAME (HTRANS + CHGeo2004)',
        value: `+${formatMetres(offset)} m`,
      });
    sections.push({
      title: 'CH1903+ / LV95 · LN02',
      rows,
      copy: [east.toFixed(lv95Format().tools), north.toFixed(lv95Format().tools), ln02 === null ? '' : ln02.toFixed(2)]
        .filter(Boolean)
        .join('\t'),
    });
  }
  sections.push({
    title: 'WGS 84',
    rows: [
      { label: t('Longitude'), value: formatDegrees(point.lon), crs: 'EPSG:4326' },
      { label: t('Latitude'), value: formatDegrees(point.lat), crs: 'EPSG:4326' },
      {
        label: t('Ellipsoidal height'),
        hint: target,
        value: hasHeight ? `${formatMetres(point.height)} m` : '–',
        crs: 'EPSG:4979',
      },
    ],
    copy: [point.lon.toFixed(7), point.lat.toFixed(7), hasHeight ? point.height.toFixed(2) : '']
      .filter(Boolean)
      .join('\t'),
  });
  sections.push({ title: t('Height source'), rows: [], note: heightSource });
  return sections;
}
