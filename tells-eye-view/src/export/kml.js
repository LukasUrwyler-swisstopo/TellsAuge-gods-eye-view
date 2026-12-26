import { DRAW_COLOR_CSS } from '../annotations/drawMarks.js';
import { oriented, polygonsOf } from './features.js';

/**
 * @file Gezeichnete Formen als KML 2.2 (OGC 12-007r2).
 *
 * KML kennt nur WGS 84 (Länge, Breite[, Höhe]); ein anderes Bezugssystem ist
 * im Format nicht vorgesehen. Äussere Ringe stehen gegen den Uhrzeigersinn,
 * innere im Uhrzeigersinn, wie die Norm es verlangt.
 * @module export/kml
 */

const escapeXml = (text) =>
  String(text).replace(
    /[<>&'"]/g,
    (char) =>
      ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[
        char
      ],
  );

const coordinates = (points) =>
  points.map(([lon, lat]) => `${lon.toFixed(8)},${lat.toFixed(8)},0`).join(' ');

/** KML-Farbe aabbggrr aus #rrggbb. */
function kmlColor(css, alpha) {
  const hex = String(css || '#8be9ff').replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => hex.slice(i, i + 2));
  return `${alpha}${b}${g}${r}`;
}

function polygonXml(rings) {
  const [outer, ...holes] = rings;
  return (
    '<Polygon><tessellate>1</tessellate><altitudeMode>clampToGround</altitudeMode>' +
    `<outerBoundaryIs><LinearRing><coordinates>${coordinates(oriented(outer, true))}</coordinates></LinearRing></outerBoundaryIs>` +
    holes
      .map(
        (hole) =>
          `<innerBoundaryIs><LinearRing><coordinates>${coordinates(oriented(hole, false))}</coordinates></LinearRing></innerBoundaryIs>`,
      )
      .join('') +
    '</Polygon>'
  );
}

function geometryXml(geometry) {
  switch (geometry.type) {
    case 'Point':
      return `<Point><coordinates>${coordinates([geometry.coordinates])}</coordinates></Point>`;
    case 'LineString':
      return `<LineString><tessellate>1</tessellate><altitudeMode>clampToGround</altitudeMode><coordinates>${coordinates(geometry.coordinates)}</coordinates></LineString>`;
    default: {
      const polygons = polygonsOf(geometry);
      return polygons.length > 1
        ? `<MultiGeometry>${polygons.map(polygonXml).join('')}</MultiGeometry>`
        : polygonXml(polygons[0]);
    }
  }
}

/** Id des Stils einer Farbe (Palette der Zeichnungen oder #rrggbb). */
const styleId = (color) => `draw-${escapeXml(String(color).replace('#', ''))}`;
const cssOf = (color) => DRAW_COLOR_CSS[color] || (/^#[0-9a-f]{6}$/i.test(color) ? color : DRAW_COLOR_CSS.primary);
/** Attribute, ohne die beiden eigenen Felder. */
const extendedData = (properties) =>
  Object.entries(properties || {})
    .filter(([key, value]) => key !== 'id' && key !== 'typ' && value !== null && value !== undefined)
    .map(([key, value]) => `<Data name="${escapeXml(key)}"><value>${escapeXml(String(value))}</value></Data>`)
    .join('');

/**
 * KML-Dokument für die Formen.
 * @param {object[]} features Aus `drawnFeatures`.
 * @param {{name?: string, created?: string}} [options]
 * @returns {string}
 */
export function toKml(features, { name = 'Zeichnung', created = '' } = {}) {
  const styles = [...new Set(features.map((feature) => feature.color))]
    .map((color) => {
      const css = cssOf(color);
      return (
        `<Style id="${styleId(color)}">` +
        `<LineStyle><color>${kmlColor(css, 'ff')}</color><width>2</width></LineStyle>` +
        `<PolyStyle><color>${kmlColor(css, '66')}</color></PolyStyle>` +
        `<IconStyle><color>${kmlColor(css, 'ff')}</color></IconStyle>` +
        '</Style>'
      );
    })
    .join('');
  const placemarks = features
    .map(
      (feature, index) =>
        '<Placemark>' +
        `<name>${escapeXml(feature.name)}</name>` +
        `<styleUrl>#${styleId(feature.color)}</styleUrl>` +
        '<ExtendedData>' +
        `<Data name="id"><value>${index + 1}</value></Data>` +
        `<Data name="typ"><value>${escapeXml(feature.kind)}</value></Data>` +
        extendedData(feature.properties) +
        '</ExtendedData>' +
        geometryXml(feature.geometry) +
        '</Placemark>',
    )
    .join('\n');
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<kml xmlns="http://www.opengis.net/kml/2.2">\n' +
    `<Document><name>${escapeXml(name)}</name>` +
    (created
      ? `<description>${escapeXml(`Tell’s Auge · ${created} · WGS 84 (EPSG:4326)`)}</description>`
      : '') +
    `${styles}\n${placemarks}\n</Document>\n</kml>\n`
  );
}
