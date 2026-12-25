import * as Cesium from 'cesium';
import Feature from 'ol/Feature.js';
import LineString from 'ol/geom/LineString.js';
import MultiPolygon from 'ol/geom/MultiPolygon.js';
import Point from 'ol/geom/Point.js';
import Polygon from 'ol/geom/Polygon.js';
import ImageTileSource from 'ol/source/ImageTile.js';
import { getTransform, transformExtent } from 'ol/proj.js';
import { Circle, Fill, Stroke, Style, Text } from 'ol/style.js';
import { DRAW_COLOR_CSS, drawMarkFallbackName, drawMarkGeometry } from '../annotations/drawMarks.js';

/**
 * @file Ebenen der 2D-Karte, die aus dem Globus kommen (map2dView.js):
 * - Kachelquellen von Cesium (`ImageryProvider` im Web-Mercator-Raster:
 *   Spezialbefliegungen, DSM-DIFF, importierte COG jedes Anbieters (STAC),
 *   temporäre Ergebnisse, Niederschlagsradar) als
 *   OpenLayers-Quelle. Dieselben Kacheln wie im Globus, gerechnet von
 *   denselben Lesern (COG über HTTP-Range); OpenLayers projiziert sie in die
 *   Projektion der Karte um.
 * - Die Zeichnungen (Werkzeug Zeichnen) als Vektoren in ihrer Farbe.
 * @module map2d/map2dLayers
 */

const DEG = 180 / Math.PI;

/** Leere Kachel (Cesium liefert für "nichts hier" kein Bild). */
function blankTile(size) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  return canvas;
}

/**
 * Ein Kachelbild für OpenLayers: OpenLayers 10 zeichnet nur Image, Canvas,
 * Video und ImageBitmap (ol/DataTile `asImageLike`). Importe (styledRaster.js)
 * liefern ein OffscreenCanvas, das Cesium nimmt, OpenLayers aber still
 * verwirft – daher als ImageBitmap (Kopie) weitergeben; ebenso ImageData.
 */
export async function asOlImage(image) {
  if (!image) return null;
  const offscreen = typeof OffscreenCanvas !== 'undefined' && image instanceof OffscreenCanvas;
  const data = typeof ImageData !== 'undefined' && image instanceof ImageData;
  return offscreen || data ? createImageBitmap(image) : image;
}

/** Text einer Cesium-Quellenangabe (ohne HTML). */
function creditText(provider) {
  const html = provider?.credit?.html;
  return typeof html === 'string' ? html.replace(/<[^>]*>/g, '').trim() : '';
}

/**
 * Eine Cesium-Kachelquelle als OpenLayers-Quelle; null, wenn sie nicht im
 * Web-Mercator-Raster liegt (das andere kommt in Tell’s Auge nicht vor).
 * @param {object} provider Cesium-`ImageryProvider` mit `requestImage(x, y, level)`.
 */
export function cesiumTileSource(provider) {
  const scheme = provider?.tilingScheme;
  if (!scheme || !(scheme instanceof Cesium.WebMercatorTilingScheme) || typeof provider.requestImage !== 'function')
    return null;
  const size = provider.tileWidth || 256;
  return new ImageTileSource({
    // Dasselbe Kachelraster wie Cesium (x, y ab Nordwesten, Stufe = z).
    loader: async (z, x, y) => {
      try {
        const image = await asOlImage(await provider.requestImage(x, y, z));
        return image || blankTile(size);
      } catch {
        return blankTile(size);
      }
    },
    tileSize: size,
    minZoom: provider.minimumLevel ?? 0,
    maxZoom: Math.min(provider.maximumLevel ?? 22, 22),
    projection: 'EPSG:3857',
    wrapX: false,
    transition: 0,
    attributions: creditText(provider) || undefined,
  });
}

/** Ausdehnung einer Cesium-Kachelquelle in der Projektion der Karte, oder undefined. */
export function providerExtent(provider, projection) {
  const rect = provider?.rectangle;
  if (!rect) return undefined;
  try {
    const extent = transformExtent(
      [rect.west * DEG, Math.max(rect.south * DEG, -85.05), rect.east * DEG, Math.min(rect.north * DEG, 85.05)],
      'EPSG:4326',
      projection,
    );
    return extent.every(Number.isFinite) ? extent : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Die gezeichneten Formen als OpenLayers-Features in `projection`: Fläche,
 * Linie, Pin, mit Farbe und Name; versteckte und nicht von Hand gezeichnete
 * (Sprachassistent) bleiben weg.
 * @param {object[]} marks `annotations.list()`
 * @param {import('ol/proj/Projection.js').default|string} projection
 */
export function drawingFeatures(marks, projection) {
  const toMap = getTransform('EPSG:4326', projection);
  const point = ([lon, lat]) => toMap([lon, lat]);
  const features = [];
  for (const mark of Array.isArray(marks) ? marks : []) {
    if (mark?.manual !== true || mark.hidden) continue;
    let geometry = null;
    if (mark.type === 'pin') {
      const anchor = mark.anchor;
      if (Number.isFinite(anchor?.lon) && Number.isFinite(anchor?.lat)) geometry = new Point(point([anchor.lon, anchor.lat]));
    } else {
      const shape = drawMarkGeometry(mark);
      if (shape?.type === 'LineString') geometry = new LineString(shape.coordinates.map(point));
      else if (shape?.type === 'Polygon') geometry = new Polygon(shape.coordinates.map((ring) => ring.map(point)));
      else if (shape?.type === 'MultiPolygon')
        geometry = new MultiPolygon(shape.coordinates.map((rings) => rings.map((ring) => ring.map(point))));
    }
    if (!geometry) continue;
    const feature = new Feature({ geometry });
    feature.setId(mark.id);
    feature.set('color', DRAW_COLOR_CSS[mark.color] || DRAW_COLOR_CSS.primary);
    feature.set('label', mark.name || (mark.type === 'pin' ? '' : drawMarkFallbackName(mark)));
    feature.set('kind', mark.type);
    features.push(feature);
  }
  return features;
}

const styles = new Map();
/** Stil einer Zeichnung: Fläche halbtransparent, Linie kräftig, Pin als Punkt mit Namen. */
export function drawingStyle(feature) {
  const color = feature.get('color');
  const kind = feature.get('kind');
  const label = kind === 'pin' ? feature.get('label') || '' : '';
  const key = `${kind}|${color}|${label}`;
  if (!styles.has(key)) {
    const stroke = new Stroke({ color, width: kind === 'route' ? 3 : 2 });
    styles.set(
      key,
      new Style({
        stroke,
        fill: kind === 'area' ? new Fill({ color: `${color}33` }) : undefined,
        image:
          kind === 'pin'
            ? new Circle({ radius: 6, fill: new Fill({ color }), stroke: new Stroke({ color: '#111', width: 1.5 }) })
            : undefined,
        text: label
          ? new Text({
              text: label,
              offsetY: -14,
              font: '12px "Segoe UI", sans-serif',
              fill: new Fill({ color: '#fff' }),
              stroke: new Stroke({ color: '#111', width: 3 }),
            })
          : undefined,
      }),
    );
  }
  return styles.get(key);
}
