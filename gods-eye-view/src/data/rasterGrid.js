/**
 * @file Gemeinsame Rasterlogik, damit Ergebnisse Zelle für Zelle mit GDAL,
 * QGIS und ArcGIS vergleichbar sind: bilineare Abtastung, Ausrichtung am
 * Gitter des Eingangsrasters ("Snap Raster") und Zellgrösse in Metern für
 * geografische Raster.
 * @module data/rasterGrid
 */

/** Unter diesem Bruchteil einer Zelle gelten zwei Lagen als gleich (Rundung). */
const SNAP = 1e-6;
const RAD = Math.PI / 180;
const WGS84_A = 6378137;
const WGS84_E2 = 0.00669437999014;

/**
 * Bilinear an der gebrochenen Lage (fc, fr), 0 = Mitte der Zelle 0. Nachbarn
 * mit Gewicht 0 zählen nicht: auf einer Zellmitte kommt genau der
 * Originalwert, auch neben NoData und am Rand.
 * @param {(col: number, row: number) => number} pixel NaN = keine Daten
 * @param {boolean} [nearest] fehlt ein Nachbar: nächster Wert statt NaN
 */
export function bilinearAt(pixel, fc, fr, nearest = true) {
  let c = Math.floor(fc);
  let r = Math.floor(fr);
  let wx = fc - c;
  let wy = fr - r;
  if (wx > 1 - SNAP) {
    c += 1;
    wx = 0;
  } else if (wx < SNAP) wx = 0;
  if (wy > 1 - SNAP) {
    r += 1;
    wy = 0;
  } else if (wy < SNAP) wy = 0;
  const v00 = pixel(c, r);
  if (wx === 0 && wy === 0) return v00;
  const v10 = wx ? pixel(c + 1, r) : v00;
  const v01 = wy ? pixel(c, r + 1) : v00;
  const v11 = wx ? (wy ? pixel(c + 1, r + 1) : v10) : v01;
  if (v00 !== v00 || v10 !== v10 || v01 !== v01 || v11 !== v11)
    return nearest ? pixel(Math.round(fc), Math.round(fr)) : Number.NaN;
  return (v00 * (1 - wx) + v10 * wx) * (1 - wy) + (v01 * (1 - wx) + v11 * wx) * wy;
}

/** Ob zwei Zellgrössen bis auf Rundung (Eingabefeld: 6 Ziffern) gleich sind. */
export const sameRes = (a, b) => Math.abs(a - b) <= 1e-5 * Math.abs(b);

/**
 * Bezugspunkt des Zielgitters: der Ursprung des Eingangs, wenn System und
 * Zellgrösse gleich bleiben (dann wird nichts interpoliert), sonst [0, 0]
 * (Vielfache der Zellgrösse).
 * @param {{originX: number, originY: number}} source COG oder Raster im Speicher
 */
export const gridAnchor = (source, sourceRes, res, sameCrs = true) =>
  sameCrs && sameRes(res, sourceRes) ? [source.originX, source.originY] : [0, 0];

/** Rechteck nach aussen auf das Gitter gelegt (`anchor`: eine Zellecke). */
export function snapGridOut(box, res, [ax, ay] = [0, 0]) {
  const originX = ax + Math.floor((box[0] - ax) / res + SNAP) * res;
  const originY = ay + Math.ceil((box[3] - ay) / res - SNAP) * res;
  return {
    originX,
    originY,
    width: Math.max(1, Math.ceil((box[2] - originX) / res - SNAP)),
    height: Math.max(1, Math.ceil((originY - box[1]) / res - SNAP)),
    res,
  };
}

/** Rechteck nach innen auf das Gitter gelegt (nur ganze Zellen). */
export function snapGridIn(box, res, [ax, ay] = [0, 0]) {
  const originX = ax + Math.ceil((box[0] - ax) / res - SNAP) * res;
  const originY = ay + Math.floor((box[3] - ay) / res + SNAP) * res;
  return {
    originX,
    originY,
    width: Math.max(0, Math.floor((box[2] - originX) / res + SNAP)),
    height: Math.max(0, Math.floor((originY - box[1]) / res + SNAP)),
    res,
  };
}

/**
 * Meter je Grad [Ost-West, Nord-Süd] auf dem WGS84-Ellipsoid, aus dem Quer-
 * und dem Meridiankrümmungsradius. Die beiden unterscheiden sich bei 47°
 * Breite um rund den Faktor 1.46.
 */
export function metresPerDegree(latDeg) {
  const sin = Math.sin(latDeg * RAD);
  const w = 1 - WGS84_E2 * sin * sin;
  return [
    (WGS84_A / Math.sqrt(w)) * Math.cos(latDeg * RAD) * RAD,
    ((WGS84_A * (1 - WGS84_E2)) / w ** 1.5) * RAD,
  ];
}
