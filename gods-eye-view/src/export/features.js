import { drawMarkFallbackName, drawMarkGeometry } from '../annotations/drawMarks.js';

/**
 * @file Gezeichnete Formen als Export-Objekte (GeoJSON-artig, WGS 84).
 * @module export/features
 */

/** Die von Hand gezeichneten Formen der Annotation-Engine. */
export function drawnFeatures(marks = []) {
  const features = [];
  for (const mark of marks) {
    if (mark?.manual !== true) continue;
    let geometry = null;
    if (mark.type === 'pin') {
      const lon = Number(mark.longitude ?? mark.anchor?.lon);
      const lat = Number(mark.latitude ?? mark.anchor?.lat);
      if (Number.isFinite(lon) && Number.isFinite(lat))
        geometry = { type: 'Point', coordinates: [lon, lat] };
    } else {
      geometry = drawMarkGeometry(mark);
    }
    if (!geometry) continue;
    features.push({
      id: String(mark.id),
      name: String(mark.name || mark.label || drawMarkFallbackName(mark)),
      kind:
        geometry.type === 'Point'
          ? 'point'
          : geometry.type === 'LineString'
            ? 'line'
            : 'polygon',
      color: mark.symbol?.[geometry.type === 'Point' ? 'pointColor' : 'strokeColor'] || mark.color || 'primary',
      ...(mark.properties ? { properties: mark.properties } : {}),
      geometry,
    });
  }
  return features;
}

/** Alle Punkte einer Geometrie als [Länge, Breite]. */
export function geometryPoints(geometry) {
  switch (geometry?.type) {
    case 'Point':
      return [geometry.coordinates];
    case 'LineString':
      return geometry.coordinates;
    case 'Polygon':
      return geometry.coordinates.flat();
    case 'MultiPolygon':
      return geometry.coordinates.flat(2);
    default:
      return [];
  }
}

/** Polygone einer Geometrie als Liste von Ringlisten. */
export const polygonsOf = (geometry) =>
  geometry.type === 'MultiPolygon' ? geometry.coordinates : [geometry.coordinates];

/** Doppelte Fläche eines Rings (positiv = gegen den Uhrzeigersinn). */
export function signedArea2(ring) {
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i += 1)
    sum += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  return sum;
}

/** Den Ring in der gewünschten Drehrichtung. */
export function oriented(ring, counterClockwise) {
  const ccw = signedArea2(ring) > 0;
  return ccw === counterClockwise ? ring : [...ring].reverse();
}

/** Planare Länge einer Punktfolge. */
export function pathLength(points) {
  let length = 0;
  for (let i = 1; i < points.length; i += 1)
    length += Math.hypot(
      points[i][0] - points[i - 1][0],
      points[i][1] - points[i - 1][1],
    );
  return length;
}

/** Ein Dateiname ohne Zeichen, die Windows nicht erlaubt. */
export function safeFileName(name, fallback = 'zeichnung') {
  const cleaned = String(name || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')
    .replace(/\.+$/, '')
    .trim()
    .slice(0, 100);
  return cleaned || fallback;
}
