/**
 * @file Regeln rund um das swisstopo-Gelände, ohne Cesium (testbar).
 *
 * Der Geländedienst `ch.swisstopo.terrain.3d` (Quantized Mesh, abgeleitet aus
 * swissALTI3D) hat zwei Eigenheiten, die hier berücksichtigt werden – beide
 * am Dienst gemessen (Zürich HB 408.0 m, Bern Zytglogge 540.6 m; Vergleich
 * mit einem ellipsoidischen Weltgelände):
 *  1. Die Höhen sind Gebrauchshöhen LN02, nicht ellipsoidisch wie in Cesium
 *     üblich. Unkorrigiert läge das Gelände 46–53 m zu tief.
 *  2. Echte Daten gibt es nur in einem Rechteck um die Schweiz (im Inland bis
 *     Kachelstufe 18, im Grenzgebiet bis 14); ausserhalb liefert der Dienst
 *     Füllwerte auf Meereshöhe.
 * @module maps/swissTerrainModel
 */

/**
 * Rechteck (Grad) mit echten Höhen im swisstopo-Dienst, mit etwas Abstand zum
 * gemessenen Rand (West 5.4–5.6, Ost 10.8–11.0, Süd 45.5–45.6, Nord 48.0–48.1).
 */
export const SWISS_TERRAIN_DATA_BOUNDS = Object.freeze({
  west: 5.7,
  south: 45.65,
  east: 10.75,
  north: 47.95,
});

/** Ob eine Kachel (Rechteck in Grad) ganz im Datenbereich liegt. */
export function tileInsideSwissData(
  west,
  south,
  east,
  north,
  bounds = SWISS_TERRAIN_DATA_BOUNDS,
) {
  return (
    west >= bounds.west &&
    east <= bounds.east &&
    south >= bounds.south &&
    north <= bounds.north
  );
}

/** Ob eine Kachel (Rechteck in Grad) den Datenbereich berührt. */
export function tileTouchesSwissData(
  west,
  south,
  east,
  north,
  bounds = SWISS_TERRAIN_DATA_BOUNDS,
) {
  return (
    west < bounds.east &&
    east > bounds.west &&
    south < bounds.north &&
    north > bounds.south
  );
}

/**
 * Ob ein Ort sicher von swisstopo-Kacheln bedient wird: im Datenbereich und
 * mindestens eine Kachel der Stufe 10 (0.18°) vom Rand entfernt.
 */
export function pointInsideSwissData(
  lon,
  lat,
  bounds = SWISS_TERRAIN_DATA_BOUNDS,
  margin = 0.2,
) {
  return (
    lon >= bounds.west + margin &&
    lon <= bounds.east - margin &&
    lat >= bounds.south + margin &&
    lat <= bounds.north - margin
  );
}

/**
 * Wo die Basemap "swisstopo 3D" gilt und wählbar ist (`basemapControl.js`):
 * Kamera über der Schweiz (Landesgrenze als Rechteck) und höchstens so hoch,
 * dass die ganze Schweiz gerade ins Bild passt (gemessen: bei 300 km
 * Kamerahöhe zeigt das Bild rund 300 x 140 km, die Schweiz misst
 * 350 x 220 km). Eintritt und Austritt sind versetzt, damit die Karte am
 * Rand nicht hin- und herspringt.
 */
export const SWISS_AUTO_ZONE = Object.freeze({
  west: 5.9,
  south: 45.75,
  east: 10.55,
  north: 47.85,
  /** Zusätzlicher Rand, bevor die Zone wieder verlassen wird (Grad). */
  exitMargin: 0.35,
  /** Kamerahöhe über dem Ellipsoid: darunter ein-, erst darüber austreten. */
  enterHeight: 500_000,
  exitHeight: 600_000,
});

/**
 * Ob die Kamera in der Schweizer Zone ist.
 * @param {number} lon Länge des Kamerafusspunkts (Grad).
 * @param {number} lat Breite (Grad).
 * @param {number} height Kamerahöhe über dem Ellipsoid (m).
 * @param {boolean} inside Ob sie zuletzt schon in der Zone war.
 */
export function inSwissAutoZone(lon, lat, height, inside, zone = SWISS_AUTO_ZONE) {
  if (![lon, lat, height].every(Number.isFinite)) return false;
  const margin = inside ? zone.exitMargin : 0;
  const limit = inside ? zone.exitHeight : zone.enterHeight;
  return (
    height <= limit &&
    lon >= zone.west - margin &&
    lon <= zone.east + margin &&
    lat >= zone.south - margin &&
    lat <= zone.north + margin
  );
}
