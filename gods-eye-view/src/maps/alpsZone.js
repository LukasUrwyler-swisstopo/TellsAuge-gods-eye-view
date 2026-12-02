import * as Cesium from 'cesium';

/**
 * @file Sind Alpen im Bild? Für die Basemap-Automatik: in den Alpen ist
 * swisstopo 3D (swissALTI3D + SWISSIMAGE) deutlich besser als Google 3D, in
 * Städten und Dörfern des Mittellands ist es umgekehrt.
 *
 * Der Perimeter ist eine vereinfachte Fläche (WGS84, Grad): im Norden der
 * Alpennordrand (Voralpen) von Montreux über Bulle, Thun, Schrattenflue,
 * Pilatus, Rigi, Einsiedeln, Walensee bis Alpstein/Rheintal; nach Süden,
 * Osten und Westen bis an den Datenbereich des swisstopo-Geländes
 * (`SWISS_TERRAIN_DATA_BOUNDS`), damit auch die angrenzenden Alpen (Chablais,
 * Vorarlberg, Aostatal) zählen. Jura und Mittelland liegen ausserhalb.
 * @module maps/alpsZone
 */

/** [Länge, Breite] im Uhrzeigersinn, Nordrand von West nach Ost. */
export const ALPS_PERIMETER = Object.freeze([
  [6.45, 46.36], // Genfersee Südufer (Thonon)
  [6.88, 46.45], // Montreux
  [6.95, 46.55], // Châtel-St-Denis
  [7.07, 46.6], // Bulle
  [7.2, 46.68], // La Berra
  [7.4, 46.73], // Gurnigel
  [7.6, 46.74], // Thun
  [7.8, 46.79], // Eriz / Sigriswil
  [7.97, 46.84], // Schrattenflue
  [8.15, 46.92], // Glaubenberg
  [8.27, 47.0], // Pilatus / Kriens
  [8.45, 47.04], // Rigi
  [8.6, 47.08], // Rossberg
  [8.78, 47.13], // Einsiedeln / Sihlsee
  [8.95, 47.15], // Wägital
  [9.1, 47.16], // Walensee
  [9.25, 47.22], // Churfirsten
  [9.4, 47.31], // Alpstein
  [9.62, 47.38], // Rheintal (Altstätten)
  [10.75, 47.38],
  [10.75, 45.65],
  [6.45, 45.65],
]);

/** Ob ein Punkt (Grad) im Alpen-Perimeter liegt (Strahlverfahren). */
export function pointInAlps(lon, lat, polygon = ALPS_PERIMETER) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Bis zu dieser Kamerahöhe (m über dem Ellipsoid) gilt die Alpen-Regel. */
export const ALPS_MAX_CAMERA_HEIGHT = 80_000;

/**
 * Ob eine Kamerapose (Grad, `alt` ellipsoidisch in m, wie im Share-Link)
 * über den Alpen steht und tief genug für die Alpen-Regel ist. Für die Wahl
 * der Basemap beim Laden, bevor der Viewer ein Bild hat (`alpsInView`
 * braucht eines).
 * @param {{lon: number, lat: number, alt: number}|null} pose
 */
export function poseInAlps(pose, { maxHeight = ALPS_MAX_CAMERA_HEIGHT } = {}) {
  if (!pose || ![pose.lon, pose.lat, pose.alt].every(Number.isFinite)) return false;
  return pose.alt <= maxHeight && pointInAlps(pose.lon, pose.lat);
}

/**
 * Ob ein Teil der Alpen im Bild ist: ein Raster von Bildpunkten wird auf das
 * Ellipsoid projiziert (Himmel zählt nicht) und gegen den Perimeter geprüft.
 * @param {object} viewer Cesium-Viewer.
 * @param {{grid?: number, maxHeight?: number}} [options]
 */
export function alpsInView(viewer, { grid = 6, maxHeight = ALPS_MAX_CAMERA_HEIGHT } = {}) {
  const camera = viewer?.camera;
  const canvas = viewer?.scene?.canvas;
  const height = camera?.positionCartographic?.height;
  if (!camera || !canvas || !(height <= maxHeight)) return false;
  const width = canvas.clientWidth || canvas.width;
  const tall = canvas.clientHeight || canvas.height;
  if (!width || !tall) return false;
  const ellipsoid = viewer.scene.globe?.ellipsoid ?? Cesium.Ellipsoid.WGS84;
  const screen = new Cesium.Cartesian2();
  for (let row = 0; row <= grid; row += 1)
    for (let col = 0; col <= grid; col += 1) {
      screen.x = (col / grid) * (width - 1);
      screen.y = (row / grid) * (tall - 1);
      const point = camera.pickEllipsoid(screen, ellipsoid);
      if (!point) continue;
      const carto = Cesium.Cartographic.fromCartesian(point, ellipsoid);
      if (carto && pointInAlps(Cesium.Math.toDegrees(carto.longitude), Cesium.Math.toDegrees(carto.latitude)))
        return true;
    }
  return false;
}
