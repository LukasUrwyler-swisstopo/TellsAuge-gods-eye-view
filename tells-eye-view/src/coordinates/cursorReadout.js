import * as Cesium from 'cesium';
import { ellipsoidalToLn02, inSwissPerimeter, wgs84ToLv95 } from '../data/lv95.js';

/**
 * @file Koordinaten des Mauszeigers für die Statusleiste (Layout ArcGIS Pro).
 *
 * In der Schweiz LV95 (CH1903+, EPSG:2056) und WGS 84 (EPSG:4326)
 * nebeneinander, sonst WGS 84. Die Höhe LN02 steht bei LV95, wenn
 * "swisstopo 3D" gewählt ist. Das swisstopo-Gelände
 *   (ch.swisstopo.terrain.3d, aus swissALTI3D) liefert LN02-Höhen; die App
 *   hebt seine Kacheln um den Zuschlag LN02 → WGS84 an (maps/swissTerrain.js).
 *   Hier wird umgekehrt gerechnet (`ellipsoidalToLn02`, REFRAME-Raster), die
 *   Höhe ist also wieder die LN02-Höhe des Geländemodells.
 *
 * Umrechnung WGS84 → LV95: `data/lv95.js` (strenge swisstopo-Formeln mit
 * Höhe, gegen REFRAME < 1 mm und gegen GDAL/PROJ ≤ 0.004 mm geprüft).
 * @module coordinates/cursorReadout
 */

/** Ab dieser Kamerahöhe (m) gilt die Ansicht als Globus. */
const GLOBE_HEIGHT = 1_500_000;

/** Meter mit Schweizer Tausendertrennung und einer Nachkommastelle. */
export function swissNumber(value, digits = 1) {
  const [whole, fraction] = Math.abs(value).toFixed(digits).split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, "'");
  return `${value < 0 ? '−' : ''}${grouped}${fraction ? `.${fraction}` : ''}`;
}

/**
 * Format der WGS-84-Angaben (Einstellungen ▸ Koordinaten): 'dd' Dezimalgrad
 * (46.94812° N) oder 'dms' Grad, Minuten, Sekunden (46° 56′ 53.2″ N).
 */
let wgs84Format = 'dd';
export function setCoordinateFormat(format) {
  wgs84Format = format === 'dms' ? 'dms' : 'dd';
}
export const coordinateFormat = () => wgs84Format;

/** Grad, Minuten, Sekunden (Sekunden auf 0.1), z.B. 46° 56′ 53.2″. */
export function dmsText(value) {
  const tenths = Math.round(Math.abs(value) * 36000);
  const degrees = Math.floor(tenths / 36000);
  const minutes = Math.floor((tenths % 36000) / 600);
  const seconds = (tenths % 600) / 10;
  return `${degrees}° ${String(minutes).padStart(2, '0')}′ ${seconds.toFixed(1).padStart(4, '0')}″`;
}

/** Grad mit Himmelsrichtung, z.B. 46.94812° N (bzw. 46° 56′ 53.2″ N). */
export function hemisphereDegrees(value, positive, negative, digits = 5, format = wgs84Format) {
  const side = value >= 0 ? positive : negative;
  return format === 'dms' ? `${dmsText(value)} ${side}` : `${Math.abs(value).toFixed(digits)}° ${side}`;
}

/**
 * Lage der Kamera für die Statusleiste (Punkt senkrecht unter ihr): WGS 84
 * immer, LV95 zusätzlich im Perimeter der Schweiz, auf den Meter.
 * @param {number} lon Länge in Grad (WGS 84).
 * @param {number} lat Breite in Grad (WGS 84).
 * @param {number} [height] Ellipsoidische Höhe der Kamera in m.
 * @returns {{system: string, text: string}[]}
 */
export function cameraPositionParts(lon, lat, height = 0) {
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return [];
  const parts = [
    {
      system: 'WGS 84 · EPSG:4326',
      text: `${hemisphereDegrees(lat, 'N', 'S')} ${hemisphereDegrees(lon, 'E', 'W')}`,
    },
  ];
  const [east, north] = wgs84ToLv95(lon, lat, Number.isFinite(height) ? height : 0);
  if (inSwissPerimeter(east, north))
    parts.push({ system: 'LV95 · EPSG:2056', text: `E ${swissNumber(east, 0)} N ${swissNumber(north, 0)}` });
  return parts;
}

/**
 * Die Anzeige für einen Punkt: in der Schweiz LV95 (mit LN02-Höhe, wenn
 * `swiss`, d.h. swisstopo-Gelände) und WGS 84, sonst nur WGS 84.
 * @param {{lon: number, lat: number, height: number|null}} point WGS84,
 *   Höhe ellipsoidisch.
 * @param {{swiss: boolean}} mode `swiss`: Höhe LN02 aus dem swisstopo-Gelände.
 * @returns {{system: string, parts: string[], groups: {system: string, parts: string[]}[]}}
 *   `groups`: alle Systeme; `system`/`parts`: das vorrangige (LV95 mit
 *   swisstopo in der Schweiz, sonst WGS 84).
 */
export function cursorText(point, { swiss }) {
  const groups = [];
  const [east, north] = wgs84ToLv95(point.lon, point.lat, point.height ?? 0);
  if (inSwissPerimeter(east, north)) {
    const parts = [`E ${swissNumber(east)}`, `N ${swissNumber(north)}`];
    if (swiss && Number.isFinite(point.height)) {
      const ln02 = ellipsoidalToLn02(east, north, point.height);
      if (Number.isFinite(ln02)) parts.push(`H ${swissNumber(ln02)} m LN02`);
    }
    groups.push({ system: 'LV95 · EPSG:2056', parts });
  }
  groups.push({
    system: 'WGS 84 · EPSG:4326',
    parts: [hemisphereDegrees(point.lat, 'N', 'S'), hemisphereDegrees(point.lon, 'E', 'W')],
  });
  const primary = swiss && groups.length > 1 ? groups[0] : groups.at(-1);
  return { system: primary.system, parts: primary.parts, groups };
}

/**
 * @param {object} options
 * @param {Cesium.Viewer} options.viewer
 * @param {{getState?: () => object}} [options.basemap] Basemap-Steuerung.
 * @param {(view: object|null) => void} options.publish
 */
export function initCursorReadout({ viewer, basemap, publish }) {
  const { scene, camera } = viewer;
  const canvas = scene.canvas;
  let frame = null;
  let last = null;
  let destroyed = false;

  const swissBasemap = () => {
    try {
      return basemap?.getState?.()?.options?.some((option) => option.selected && option.id === 'swisstopo');
    } catch {
      return false;
    }
  };

  /** Der Oberflächenpunkt unter dem Zeiger (Gelände/3D-Kacheln, sonst Ellipsoid). */
  function surfaceAt(position, swiss) {
    const ray = camera.getPickRay(position);
    // swisstopo 3D: genau auf dem geladenen Geländenetz.
    if (swiss && ray && scene.globe?.show) {
      const hit = scene.globe.pick(ray, scene);
      if (hit) return { cartesian: hit, onSurface: true };
    }
    if (scene.pickPositionSupported) {
      try {
        const hit = scene.pickPosition(position);
        if (hit) {
          const carto = Cesium.Cartographic.fromCartesian(hit);
          // Tiefenpuffer-Ausreisser (Himmel, Kameraflug) verwerfen.
          if (carto && carto.height > -1000 && carto.height < 10000)
            return { cartesian: hit, onSurface: true };
        }
      } catch {
        /* weiter mit dem Ellipsoid */
      }
    }
    const hit = camera.pickEllipsoid(position, scene.globe?.ellipsoid);
    return hit ? { cartesian: hit, onSurface: false } : null;
  }

  function update() {
    frame = null;
    if (destroyed) return;
    if (!last) {
      publish(null);
      return;
    }
    const globeView = (camera.positionCartographic?.height ?? 0) > GLOBE_HEIGHT;
    const swiss = !globeView && swissBasemap();
    const hit = surfaceAt(last, swiss);
    if (!hit) {
      publish({ system: '', parts: [] });
      return;
    }
    const carto = Cesium.Cartographic.fromCartesian(hit.cartesian);
    const point = {
      lon: Cesium.Math.toDegrees(carto.longitude),
      lat: Cesium.Math.toDegrees(carto.latitude),
      height: hit.onSurface ? carto.height : null,
    };
    publish(cursorText(point, { swiss }));
  }

  const schedule = () => {
    if (frame === null) frame = requestAnimationFrame(update);
  };
  const onMove = (event) => {
    const rect = canvas.getBoundingClientRect();
    last = new Cesium.Cartesian2(event.clientX - rect.left, event.clientY - rect.top);
    schedule();
  };
  const onLeave = () => {
    last = null;
    schedule();
  };
  canvas.addEventListener('pointermove', onMove, { passive: true });
  canvas.addEventListener('pointerleave', onLeave, { passive: true });
  publish(null);

  return {
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (frame !== null) cancelAnimationFrame(frame);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerleave', onLeave);
      publish(null);
    },
  };
}
