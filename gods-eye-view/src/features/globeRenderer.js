import * as Cesium from 'cesium';
import { governorRequestRender } from '../renderGovernor.js';
import { partsOf } from './geometry.js';
import { pointKey, pointSymbol } from './style.js';

/**
 * @file Zeichnet die Vektor-Layer des Hubs (featureHub.js) auf dem Globus: auf
 * Gelände und 3D-Kacheln gelegt, je Feature eigene Cesium-Objekte. Neu gebaut
 * wird nur, was sich in Geometrie oder Stil geändert hat. Beschriftung und
 * Selektion malt overlay.js.
 * @module features/globeRenderer
 */

const cssColor = (value, alpha) => Cesium.Color.fromCssColorString(value).withAlpha(alpha);

function fillMaterial(style) {
  const color = cssColor(style.fillColor, style.fillOpacity);
  if (style.fillPattern === 'lines')
    return new Cesium.StripeMaterialProperty({ evenColor: color, oddColor: cssColor(style.fillColor, 0), repeat: 24, orientation: Cesium.StripeOrientation.VERTICAL });
  if (style.fillPattern === 'grid')
    return new Cesium.GridMaterialProperty({ color, cellAlpha: 0, lineCount: new Cesium.Cartesian2(14, 14), lineThickness: new Cesium.Cartesian2(1.5, 1.5) });
  return new Cesium.ColorMaterialProperty(color);
}
function lineMaterial(style) {
  const color = cssColor(style.strokeColor, style.strokeOpacity);
  if (style.strokeDash === 'dash') return new Cesium.PolylineDashMaterialProperty({ color, dashLength: 18 });
  if (style.strokeDash === 'dot') return new Cesium.PolylineDashMaterialProperty({ color, dashLength: 8, dashPattern: 0b1111000011110000 });
  return new Cesium.ColorMaterialProperty(color);
}

/** Welche Stil-Eigenschaften eine Geometrie sichtbar ändern. */
function styleKey(style, kinds) {
  const line = [style.strokeColor, style.strokeOpacity, style.strokeWidth, style.strokeDash];
  const fill = [style.fillPattern, style.fillColor, style.fillOpacity];
  return [...(kinds.points ? [pointKey(style)] : []), ...(kinds.lines || kinds.polygons ? line : []), ...(kinds.polygons ? fill : [])].join('|');
}

export function createGlobeRenderer({ viewer, hub }) {
  const source = new Cesium.CustomDataSource('gev-features');
  const attached = Promise.resolve(viewer.dataSources.add(source)).catch(() => null);
  /** Schlüssel → { geometry, key, entities }. */
  const drawn = new Map();
  const images = new Map();
  let destroyed = false;

  function imageOf(style) {
    const key = pointKey(style);
    if (!images.has(key)) {
      const { canvas, size } = pointSymbol(style);
      images.set(key, { url: canvas.toDataURL?.() || canvas, size });
    }
    return images.get(key);
  }

  function build(id, geometry, style, zIndex) {
    const { points, lines, polygons } = partsOf(geometry);
    const degrees = (list) => Cesium.Cartesian3.fromDegreesArray(list.flatMap(([lon, lat]) => [lon, lat]));
    const out = [];
    const put = (options) => out.push(source.entities.add({ properties: { featureKey: id }, ...options }));
    const outline = (list) => {
      if (style.strokeDash === 'none' || !(style.strokeOpacity > 0)) return;
      put({
        polyline: {
          positions: degrees(list),
          width: style.strokeWidth,
          material: lineMaterial(style),
          clampToGround: true,
          classificationType: Cesium.ClassificationType.BOTH,
          arcType: Cesium.ArcType.RHUMB,
          zIndex: zIndex + 1,
        },
      });
    };
    for (const rings of polygons) {
      if (style.fillPattern !== 'none' && style.fillOpacity > 0)
        put({
          polygon: {
            hierarchy: new Cesium.PolygonHierarchy(degrees(rings[0]), rings.slice(1).map((hole) => new Cesium.PolygonHierarchy(degrees(hole)))),
            material: fillMaterial(style),
            classificationType: Cesium.ClassificationType.BOTH,
            arcType: Cesium.ArcType.RHUMB,
            zIndex,
          },
        });
      for (const ring of rings) outline(ring);
    }
    for (const line of lines) outline(line);
    if (points.length) {
      const { url, size } = imageOf(style);
      for (const [lon, lat] of points)
        put({
          position: Cesium.Cartesian3.fromDegrees(lon, lat),
          billboard: {
            image: url,
            width: size,
            height: size,
            // Die Nadel steht mit der Spitze auf dem Punkt.
            pixelOffset: new Cesium.Cartesian2(0, style.pointShape === 'pin' ? -style.pointSize / 2 : 0),
            heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
          },
        });
    }
    return out;
  }

  const drop = (item) => {
    for (const entity of item.entities) source.entities.remove(entity);
  };

  function sync() {
    if (destroyed) return;
    const seen = new Set();
    source.entities.suspendEvents();
    try {
      hub.drawn().forEach(({ layer, items }, order) => {
        for (const { feature, style } of items) {
          const id = `${layer.id}|${feature.id}`;
          seen.add(id);
          const { points, lines, polygons } = partsOf(feature.geometry);
          const key = `${order}|${styleKey(style, { points: points.length, lines: lines.length, polygons: polygons.length })}`;
          const item = drawn.get(id);
          if (item && item.geometry === feature.geometry && item.key === key) continue;
          if (item) drop(item);
          let entities = [];
          try {
            entities = build(id, feature.geometry, style, order * 2);
          } catch (error) {
            console.warn('[Features] cannot draw', id, error);
          }
          drawn.set(id, { geometry: feature.geometry, key, entities });
        }
      });
      for (const [id, item] of drawn)
        if (!seen.has(id)) {
          drop(item);
          drawn.delete(id);
        }
    } finally {
      source.entities.resumeEvents();
    }
    governorRequestRender('features');
    viewer.scene?.requestRender?.();
  }

  const off = hub.subscribe(({ what }) => {
    if (what !== 'selection') sync();
  });
  sync();

  return {
    sync,
    diagnostics: () => ({ features: drawn.size, entities: source.entities.values.length }),
    destroy() {
      if (destroyed) return;
      destroyed = true;
      off();
      drawn.clear();
      images.clear();
      source.entities.removeAll();
      attached.then(() => {
        try {
          viewer.dataSources.remove(source, true);
        } catch {
          /* Viewer schon weg */
        }
      });
    },
  };
}
