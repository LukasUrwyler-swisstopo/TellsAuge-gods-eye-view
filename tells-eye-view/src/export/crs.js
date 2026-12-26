import { inSwissPerimeter, wgs84ToLv95 } from '../data/lv95.js';

/**
 * @file Koordinatensysteme für den Export gezeichneter Formen.
 *
 * Die Formen liegen in WGS 84 (Länge/Breite). Angeboten werden:
 *  - EPSG:2056 CH1903+ / LV95 (nur wenn alle Punkte im Perimeter der Schweiz
 *    liegen; strenge Formeln swisstopo, siehe `data/lv95.js`)
 *  - EPSG:4326 WGS 84 geografisch
 *  - EPSG:3857 WGS 84 / Pseudo-Mercator (Web-Karten)
 *  - EPSG:326zz / 327zz WGS 84 / UTM, Zone aus der Mitte der Formen
 *  - EPSG:258zz ETRS89 / UTM (Zonen 28–38 Nord, Europa)
 *
 * WGS 84 und ETRS89 werden gleichgesetzt, wie in der ganzen Anwendung (die
 * Daten stammen aus Web-Karten; der Unterschied beträgt heute rund 0.9 m durch
 * die Plattenbewegung). UTM nach Krüger (Reihen bis n⁴, Karney 2011: Fehler
 * unter 1 mm in der Zone); geprüft gegen PROJ. Die Sonderzonen um Norwegen
 * und Spitzbergen sind nicht berücksichtigt.
 *
 * Die `.prj`-Texte sind ESRI-WKT, wie ArcGIS sie schreibt; GDAL erkennt sie
 * als die genannten EPSG-Codes.
 * @module export/crs
 */

const RAD = Math.PI / 180;
const WGS84 = Object.freeze({ a: 6378137, f: 1 / 298.257223563 });
const GRS80 = Object.freeze({ a: 6378137, f: 1 / 298.257222101 });

const GCS_WGS84 =
  'GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]';
const GCS_ETRS89 =
  'GEOGCS["GCS_ETRS_1989",DATUM["D_ETRS_1989",SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]';
const PRJ_LV95 =
  'PROJCS["CH1903+_LV95",GEOGCS["GCS_CH1903+",DATUM["D_CH1903+",SPHEROID["Bessel_1841",6377397.155,299.1528128]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Hotine_Oblique_Mercator_Azimuth_Center"],PARAMETER["False_Easting",2600000.0],PARAMETER["False_Northing",1200000.0],PARAMETER["Scale_Factor",1.0],PARAMETER["Azimuth",90.0],PARAMETER["Longitude_Of_Center",7.439583333333333],PARAMETER["Latitude_Of_Center",46.95240555555556],UNIT["Meter",1.0]]';
const PRJ_WEB_MERCATOR = `PROJCS["WGS_1984_Web_Mercator_Auxiliary_Sphere",${GCS_WGS84},PROJECTION["Mercator_Auxiliary_Sphere"],PARAMETER["False_Easting",0.0],PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",0.0],PARAMETER["Standard_Parallel_1",0.0],PARAMETER["Auxiliary_Sphere_Type",0.0],UNIT["Meter",1.0]]`;

/**
 * Transversale Mercator-Abbildung nach Krüger (n-Reihen bis 4. Ordnung).
 * @returns {(lon: number, lat: number) => [number, number]}
 */
function transverseMercator({ a, f }, centralMeridian, falseEasting, falseNorthing, k0) {
  const n = f / (2 - f);
  const n2 = n * n;
  const n3 = n2 * n;
  const n4 = n3 * n;
  const A = (a / (1 + n)) * (1 + n2 / 4 + n4 / 64);
  const alpha = [
    n / 2 - (2 * n2) / 3 + (5 * n3) / 16 + (41 * n4) / 180,
    (13 * n2) / 48 - (3 * n3) / 5 + (557 * n4) / 1440,
    (61 * n3) / 240 - (103 * n4) / 140,
    (49561 * n4) / 161280,
  ];
  const e = Math.sqrt(f * (2 - f));
  return (lon, lat) => {
    const phi = lat * RAD;
    const lambda = (lon - centralMeridian) * RAD;
    const sinPhi = Math.sin(phi);
    const t = Math.sinh(Math.atanh(sinPhi) - e * Math.atanh(e * sinPhi));
    const xi0 = Math.atan2(t, Math.cos(lambda));
    const eta0 = Math.atanh(Math.sin(lambda) / Math.sqrt(1 + t * t));
    let xi = xi0;
    let eta = eta0;
    for (let j = 1; j <= 4; j += 1) {
      xi += alpha[j - 1] * Math.sin(2 * j * xi0) * Math.cosh(2 * j * eta0);
      eta += alpha[j - 1] * Math.cos(2 * j * xi0) * Math.sinh(2 * j * eta0);
    }
    return [falseEasting + k0 * A * eta, falseNorthing + k0 * A * xi];
  };
}

/** UTM-Zone (1–60) einer Länge. */
export const utmZone = (lon) =>
  Math.min(60, Math.max(1, Math.floor((((lon + 180) % 360) + 360) % 360 / 6) + 1));

function utmCrs({ zone, south, etrs }) {
  const centralMeridian = zone * 6 - 183;
  const ellipsoid = etrs ? GRS80 : WGS84;
  const code = etrs ? 25800 + zone : (south ? 32700 : 32600) + zone;
  const hemisphere = south ? 'S' : 'N';
  const datum = etrs ? 'ETRS89' : 'WGS 84';
  const prjName = `${etrs ? 'ETRS_1989' : 'WGS_1984'}_UTM_Zone_${zone}${hemisphere}`;
  return {
    id: `EPSG:${code}`,
    label: `EPSG:${code} · ${datum} / UTM ${zone}${hemisphere}`,
    projected: true,
    project: transverseMercator(
      ellipsoid,
      centralMeridian,
      500000,
      south ? 10000000 : 0,
      0.9996,
    ),
    prj: `PROJCS["${prjName}",${etrs ? GCS_ETRS89 : GCS_WGS84},PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",500000.0],PARAMETER["False_Northing",${south ? '10000000.0' : '0.0'}],PARAMETER["Central_Meridian",${centralMeridian.toFixed(1)}],PARAMETER["Scale_Factor",0.9996],PARAMETER["Latitude_Of_Origin",0.0],UNIT["Meter",1.0]]`,
  };
}

export const CRS_LV95 = Object.freeze({
  id: 'EPSG:2056',
  label: 'EPSG:2056 · CH1903+ / LV95',
  projected: true,
  project: (lon, lat) => {
    const [east, north] = wgs84ToLv95(lon, lat);
    return [east, north];
  },
  prj: PRJ_LV95,
});
export const CRS_WGS84 = Object.freeze({
  id: 'EPSG:4326',
  label: 'EPSG:4326 · WGS 84',
  projected: false,
  project: (lon, lat) => [lon, lat],
  prj: GCS_WGS84,
});
export const CRS_WEB_MERCATOR = Object.freeze({
  id: 'EPSG:3857',
  label: 'EPSG:3857 · WGS 84 / Pseudo-Mercator',
  // Flächen und Längen sind dort stark verzerrt: keine Masse ausgeben.
  projected: false,
  project: (lon, lat) => [
    WGS84.a * lon * RAD,
    WGS84.a * Math.log(Math.tan(Math.PI / 4 + (lat * RAD) / 2)),
  ],
  prj: PRJ_WEB_MERCATOR,
});

/**
 * Die Bezugssysteme, die für diese Punkte taugen, und die Vorgabe.
 * @param {Array<[number, number]>} points Alle Punkte [Länge, Breite].
 * @returns {{options: object[], defaultId: string}}
 */
export function exportCrsOptions(points) {
  const valid = (points || []).filter(
    ([lon, lat]) => Number.isFinite(lon) && Number.isFinite(lat),
  );
  const inSwitzerland =
    valid.length > 0 &&
    valid.every(([lon, lat]) => {
      const [east, north] = wgs84ToLv95(lon, lat);
      return inSwissPerimeter(east, north);
    });
  // UTM-Zone aus der Mitte der Formen.
  let lonSum = 0;
  let latSum = 0;
  for (const [lon, lat] of valid) {
    lonSum += lon;
    latSum += lat;
  }
  const lon = valid.length ? lonSum / valid.length : 0;
  const lat = valid.length ? latSum / valid.length : 0;
  const zone = utmZone(lon);
  const south = lat < 0;
  const options = [];
  if (inSwitzerland) options.push(CRS_LV95);
  options.push(utmCrs({ zone, south, etrs: false }));
  if (!south && zone >= 28 && zone <= 38 && lat >= 34 && lat <= 72)
    options.push(utmCrs({ zone, south, etrs: true }));
  options.push(CRS_WGS84, CRS_WEB_MERCATOR);
  return { options, defaultId: options[0].id };
}
