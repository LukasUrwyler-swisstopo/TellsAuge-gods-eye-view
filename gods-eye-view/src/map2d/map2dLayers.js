import * as Cesium from 'cesium';
import Feature from 'ol/Feature.js';
import LineString from 'ol/geom/LineString.js';
import MultiPolygon from 'ol/geom/MultiPolygon.js';
import Point from 'ol/geom/Point.js';
import Polygon from 'ol/geom/Polygon.js';
import ImageTileSource from 'ol/source/ImageTile.js';
import { getTransform, transformExtent } from 'ol/proj.js';
import { Circle, Fill, Icon, Stroke, Style, Text } from 'ol/style.js';
import MultiLineString from 'ol/geom/MultiLineString.js';
import MultiPoint from 'ol/geom/MultiPoint.js';
import { pointKey, pointSymbol } from '../features/style.js';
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

const GEOMETRIES = { Point, MultiPoint, LineString, MultiLineString, Polygon, MultiPolygon };

/** Features eines Vektor-Layers des Hubs (features/featureHub.js `drawn()`) in `projection`. */
export function vectorFeatures(items, projection) {
  const toMap = getTransform('EPSG:4326', projection);
  const project = (value) => (typeof value[0] === 'number' ? toMap([value[0], value[1]]) : value.map(project));
  return items.flatMap(({ feature, style }) => {
    const Geometry = GEOMETRIES[feature.geometry.type];
    if (!Geometry) return [];
    const out = new Feature({ geometry: new Geometry(project(feature.geometry.coordinates)) });
    out.setId(feature.id);
    out.set('symbol', style);
    return [out];
  });
}

const rgba = (hex, alpha) => `rgba(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')}, ${alpha})`;

/** Muster einer Füllung (Schraffur, Raster) als Canvas-Muster. */
function fillOf(symbol) {
  const color = rgba(symbol.fillColor, symbol.fillOpacity);
  if (symbol.fillPattern === 'solid') return color;
  const size = 10;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  if (!context) return color;
  context.strokeStyle = color;
  context.lineWidth = 2;
  context.beginPath();
  context.moveTo(size / 2, 0);
  context.lineTo(size / 2, size);
  if (symbol.fillPattern === 'grid') {
    context.moveTo(0, size / 2);
    context.lineTo(size, size / 2);
  }
  context.stroke();
  return context.createPattern(canvas, 'repeat');
}

const symbols = new Map();
/** OpenLayers-Stil aus der Symbologie (features/style.js); Beschriftungen malt features/painters.js. */
export function vectorStyle(feature) {
  const s = feature.get('symbol');
  const type = feature.getGeometry()?.getType() || '';
  const kind = /Point/.test(type) ? 'point' : /Line/.test(type) ? 'line' : 'polygon';
  const key =
    kind === 'point'
      ? pointKey(s)
      : [kind, s.strokeColor, s.strokeOpacity, s.strokeWidth, s.strokeDash, kind === 'polygon' ? [s.fillPattern, s.fillColor, s.fillOpacity] : ''].join('|');
  if (symbols.has(key)) return symbols.get(key);
  if (symbols.size > 500) symbols.clear();
  let style;
  if (kind === 'point') {
    const { canvas } = pointSymbol(s);
    style = new Style({ image: new Icon({ img: canvas, size: [canvas.width, canvas.height], scale: 0.5, displacement: [0, s.pointShape === 'pin' ? s.pointSize / 2 : 0] }) });
  } else {
    const width = s.strokeWidth;
    style = new Style({
      stroke:
        s.strokeDash === 'none'
          ? undefined
          : new Stroke({ color: rgba(s.strokeColor, s.strokeOpacity), width, lineDash: s.strokeDash === 'dash' ? [10, 8] : s.strokeDash === 'dot' ? [1, width * 2] : undefined }),
      fill: kind === 'polygon' && s.fillPattern !== 'none' ? new Fill({ color: fillOf(s) }) : undefined,
    });
  }
  symbols.set(key, style);
  return style;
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
