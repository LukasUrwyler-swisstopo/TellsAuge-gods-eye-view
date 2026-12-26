import * as Cesium from 'cesium';
import { pickSurface } from '../geoprocessing/sketch.js';

/**
 * @file Die Kartenansicht für Selektion, Editieren und Beschriftung, gleich
 * für Globus und 2D-Karte: Bildpunkte (CSS-Pixel ab der Ecke der Karte) ↔
 * Länge/Breite. `{element, toLonLat({x, y}), toScreen([lon, lat]), setZoomOnDoubleClick}`.
 * @module features/surface
 */

const DEG = 180 / Math.PI;
/** So viele teure Höhenabfragen (nur 3D-Kacheln, ohne Globus) je Bild. */
const SAMPLES_PER_FRAME = 24;
const MAX_POSITIONS = 60_000;

export function createGlobeSurface(viewer) {
  const { scene } = viewer;
  /** "lon,lat" → { position, version }: Lage auf dem Gelände. */
  const positions = new Map();
  let version = 1;
  let budget = SAMPLES_PER_FRAME;
  let lastHeight = 0;
  const stale = () => {
    version += 1;
  };
  // Nach jeder Bewegung und mit neuen Kacheln sind die Höhen genauer.
  const removers = [viewer.camera?.moveEnd?.addEventListener?.(stale), scene.globe?.tileLoadProgressEvent?.addEventListener?.((left) => left === 0 && stale())];
  const occluder = new Cesium.EllipsoidalOccluder(Cesium.Ellipsoid.WGS84, Cesium.Cartesian3.ZERO);

  function heightAt(carto) {
    if (scene.globe?.show) return scene.globe.getHeight(carto);
    if (!scene.sampleHeightSupported || budget <= 0) return undefined;
    budget -= 1;
    try {
      return scene.sampleHeight(carto);
    } catch {
      return undefined;
    }
  }

  function positionOf([lon, lat]) {
    const key = `${lon},${lat}`;
    let entry = positions.get(key);
    if (!entry || entry.version !== version) {
      const carto = Cesium.Cartographic.fromDegrees(lon, lat);
      const height = heightAt(carto);
      if (Number.isFinite(height)) lastHeight = height;
      if (!Number.isFinite(height) && entry) return entry.position;
      carto.height = Number.isFinite(height) ? height : lastHeight;
      if (positions.size > MAX_POSITIONS) positions.clear();
      entry = { position: Cesium.Cartographic.toCartesian(carto), version: Number.isFinite(height) ? version : 0 };
      positions.set(key, entry);
    }
    return entry.position;
  }

  return {
    kind: 'globe',
    element: scene.canvas,
    beginFrame() {
      budget = SAMPLES_PER_FRAME;
      occluder.cameraPosition = scene.camera.positionWC;
    },
    toLonLat({ x, y }) {
      const hit = pickSurface(viewer, new Cesium.Cartesian2(x, y));
      const carto = hit && Cesium.Cartographic.fromCartesian(hit);
      return carto ? [carto.longitude * DEG, carto.latitude * DEG] : null;
    },
    toScreen(lonLat) {
      const position = positionOf(lonLat);
      if (!occluder.isPointVisible(position) && Cesium.Cartesian3.magnitude(scene.camera.positionWC) > 6_500_000) return null;
      const point = Cesium.SceneTransforms.worldToWindowCoordinates(scene, position);
      return point ? { x: point.x, y: point.y } : null;
    },
    /** Ruft nach jedem Bild `listener`. */
    onFrame(listener) {
      const remove = scene.postRender.addEventListener(listener);
      return () => remove?.();
    },
    requestFrame: () => scene.requestRender?.(),
    setZoomOnDoubleClick: () => {},
    destroy() {
      for (const remove of removers) remove?.();
      positions.clear();
    },
  };
}
