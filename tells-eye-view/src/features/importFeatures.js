import * as Cesium from 'cesium';

/**
 * @file Features aus lokalen Dateien fürs Symbolisieren, Selektieren und
 * Editieren: aus GeoJSON/GPX mit ihren Attributen, aus KML/KMZ aus den
 * gezeichneten Objekten (mit deren Farben). Höhen der Stützpunkte bleiben für die
 * TIN-Werkzeuge und den Export; gezeichnet wird weiterhin auf dem Gelände.
 * @module features/importFeatures
 */

const MAX_FIELDS = 60;
const MAX_TEXT = 500;

/** Attribute als einfache Werte (Zahl, Text, Ja/Nein); Verschachteltes als Text. */
export function plainProperties(source) {
  const out = {};
  for (const [key, value] of Object.entries(source || {}).slice(0, MAX_FIELDS)) {
    if (value === undefined || typeof value === 'function') continue;
    if (value === null || typeof value === 'number' || typeof value === 'boolean') out[key] = value;
    else out[key] = String(typeof value === 'object' ? JSON.stringify(value) : value).slice(0, MAX_TEXT);
  }
  return out;
}

const NAME_KEYS = /^(name|bezeichnung|titel|title|label)$/i;
const nameOf = (properties) => {
  const key = Object.keys(properties).find((entry) => NAME_KEYS.test(entry) && properties[entry] !== null && properties[entry] !== '');
  return key ? String(properties[key]).slice(0, 120) : '';
};

/**
 * Koordinaten als Kopie, mit Höhe, wo es eine gibt. Sind alle Höhen 0, ist die Geometrie
 * 2D: So füllen viele Programme (und KML) eine fehlende Höhe auf.
 */
export function withHeights(coordinates) {
  let real = false;
  const copy = (value) => {
    if (typeof value[0] !== 'number') return value.map(copy);
    if (!Number.isFinite(value[2])) return [value[0], value[1]];
    if (value[2] !== 0) real = true;
    return [value[0], value[1], value[2]];
  };
  const flat = (value) => (typeof value[0] === 'number' ? [value[0], value[1]] : value.map(flat));
  const out = copy(coordinates);
  return real ? out : flat(out);
}

/** Features eines (geprüften) GeoJSON-Objekts, ohne es zu verändern. */
export function geoJsonFeatures(geojson) {
  const out = [];
  const add = (geometry, properties) => {
    if (!geometry) return;
    if (geometry.type === 'GeometryCollection') {
      for (const part of geometry.geometries) add(part, properties);
      return;
    }
    if (!geometry.coordinates?.length) return;
    out.push({ id: `f${out.length + 1}`, name: nameOf(properties), geometry: { type: geometry.type, coordinates: withHeights(geometry.coordinates) }, properties });
  };
  const list = geojson.type === 'FeatureCollection' ? geojson.features : [geojson.type === 'Feature' ? geojson : { geometry: geojson }];
  for (const feature of list) add(feature.geometry, plainProperties(feature.properties));
  return out;
}

const DEG = 180 / Math.PI;
const lonLat = (cartesian) => {
  const carto = Cesium.Cartographic.fromCartesian(cartesian);
  // Auf Millimeter: die Umrechnung über geozentrische Koordinaten rauscht.
  return carto ? [carto.longitude * DEG, carto.latitude * DEG, Math.round(carto.height * 1000) / 1000] : null;
};
const css = (color) => color?.toCssHexString?.().slice(0, 7);

/**
 * Features aus den Objekten einer Datenquelle (KML/KMZ).
 * @param {Map<object, object>} [placed] Punkte, die der Import aufs Gelände gesetzt hat, mit ihrer Lage in der Datei
 */
export function entityFeatures(dataSource, placed = new Map()) {
  const now = Cesium.JulianDate.now();
  const value = (property) => property?.getValue?.(now);
  const out = [];
  const add = (entity, type, coordinates, style) =>
    out.push({ id: `f${out.length + 1}`, name: entity.name || '', geometry: { type, coordinates: withHeights(coordinates) }, properties: {}, style: Object.fromEntries(Object.entries(style).filter(([, v]) => v !== undefined && v !== null)) });
  const lineStyle = (graphics) => {
    const color = value(graphics?.material)?.color;
    return { strokeColor: css(color), strokeOpacity: color?.alpha, strokeWidth: value(graphics?.width) };
  };
  for (const entity of dataSource?.importedEntities || dataSource?.entities?.values || []) {
    const position = value(entity.position);
    if (position && (entity.billboard || entity.point)) {
      const point = lonLat(placed.get(entity) ?? position);
      if (point) add(entity, 'Point', point, { pointColor: css(value(entity.billboard?.color) || value(entity.point?.color)) === '#ffffff' ? undefined : css(value(entity.billboard?.color) || value(entity.point?.color)) });
    }
    const line = value(entity.polyline?.positions)?.map(lonLat);
    if (line?.length > 1 && line.every(Boolean)) add(entity, 'LineString', line, lineStyle(entity.polyline));
    const hierarchy = value(entity.polygon?.hierarchy);
    if (hierarchy?.positions?.length > 2) {
      const ring = (positions) => {
        const points = positions.map(lonLat);
        const [first, last] = [points[0], points.at(-1)];
        return first[0] === last[0] && first[1] === last[1] ? points : [...points, [...first]];
      };
      const fill = value(entity.polygon.material)?.color;
      const outline = value(entity.polygon.outlineColor);
      add(entity, 'Polygon', [ring(hierarchy.positions), ...(hierarchy.holes || []).filter((hole) => hole.positions?.length > 2).map((hole) => ring(hole.positions))], {
        fillColor: css(fill),
        fillOpacity: fill?.alpha,
        strokeColor: css(outline || fill),
        strokeWidth: value(entity.polygon.outlineWidth),
      });
    }
  }
  return out;
}
