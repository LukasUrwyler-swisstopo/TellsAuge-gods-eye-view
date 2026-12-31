import * as Cesium from 'cesium';
import { footprintContains, footprintIntersects } from '../layers/swissSpecialFlights/model.js';

/**
 * @file Was die Karte wirklich zeigt, für die Auswahllisten der Werkzeuge:
 * der Punkt in der Bildmitte und der Umriss des sichtbaren Geländes. Das
 * umschliessende Rechteck (`viewExtent`) reicht bei schräger Kamera weit über
 * das Bild hinaus. Danach geordnet: das nächste Gebiet zuerst, darin das
 * Neuste (Vorgabe von Lukas, 2026-12-27).
 * @module geoprocessing/viewFocus
 */

const DEG = 180 / Math.PI;
const STEPS = 4;

/**
 * Das Ellipsoid auf der Höhe des Geländes in der Bildmitte. Auf Meereshöhe gerechnet wäre
 * der Ausschnitt im Gebirge zu gross und bei schräger Kamera um Kilometer verschoben.
 */
export function groundEllipsoid(viewer) {
  const { scene } = viewer ?? {};
  const base = scene?.globe?.ellipsoid ?? Cesium.Ellipsoid.WGS84;
  let height = 0;
  try {
    const middle = new Cesium.Cartesian2(scene.canvas.clientWidth / 2, scene.canvas.clientHeight / 2);
    // Ohne Globus (3D-Kacheln als Hintergrund) sagt nur das Bild selbst, wie hoch der Boden liegt.
    const hit = scene.globe?.show ? scene.globe.pick(viewer.camera.getPickRay(middle), scene) : scene.pickPositionSupported ? scene.pickPosition(middle) : null;
    height = hit ? Cesium.Cartographic.fromCartesian(hit, base).height : 0;
  } catch {
    height = 0;
  }
  const { x, y, z } = base.radii;
  // Höchstens Berghöhe: ein Fehlgriff ins Leere darf den Ausschnitt nicht verderben.
  return height > 1 && height < 9000 ? new Cesium.Ellipsoid(x + height, y + height, z + height) : base;
}

/**
 * @param {object} viewer
 * @param {object} [ellipsoid] Ersatz für das Gelände, wo keines geladen ist (`groundEllipsoid`)
 * @returns {{centre: number[]|null, ring: number[]|null}} Bildmitte [lon, lat]
 *   und Umriss [x0, y0, x1, y1 …] in Grad; null, wo der Himmel im Bild ist.
 */
export function viewFocus(viewer, ellipsoid = groundEllipsoid(viewer)) {
  const { scene, camera } = viewer ?? {};
  const width = scene?.canvas?.clientWidth;
  const height = scene?.canvas?.clientHeight;
  if (!width || !height || !camera?.getPickRay) return { centre: null, ring: null };
  const at = (x, y) => {
    try {
      const ray = camera.getPickRay(new Cesium.Cartesian2(x, y));
      const hit = (scene.globe?.show && ray && scene.globe.pick(ray, scene)) || camera.pickEllipsoid(new Cesium.Cartesian2(x, y), ellipsoid);
      const carto = hit && Cesium.Cartographic.fromCartesian(hit);
      return carto ? [carto.longitude * DEG, carto.latitude * DEG] : null;
    } catch {
      return null;
    }
  };
  const edge = [];
  const [w, h] = [width - 1, height - 1];
  for (let i = 0; i < STEPS; i += 1) edge.push([(w * i) / STEPS, 0]);
  for (let i = 0; i < STEPS; i += 1) edge.push([w, (h * i) / STEPS]);
  for (let i = 0; i < STEPS; i += 1) edge.push([w - (w * i) / STEPS, h]);
  for (let i = 0; i < STEPS; i += 1) edge.push([0, h - (h * i) / STEPS]);
  const points = edge.map(([x, y]) => at(x, y));
  return { centre: at(width / 2, height / 2), ring: points.every(Boolean) ? [...points, points[0]].flat() : null };
}

/** Ob ein Rechteck [W, S, O, N] im Bild sichtbar ist (auch nur angeschnitten). */
export const boxVisible = (box, area) =>
  !box || !area?.wgs84 || (box[0] < area.wgs84[2] && box[2] > area.wgs84[0] && box[1] < area.wgs84[3] && box[3] > area.wgs84[1] && (!area.ring || footprintIntersects([area.ring], box)));

const centreOf = (area) => area?.centre ?? (area?.wgs84 ? [(area.wgs84[0] + area.wgs84[2]) / 2, (area.wgs84[1] + area.wgs84[3]) / 2] : null);

/** Abstand² eines Punkts zu einer Strecke, in Grad Breite. */
function toSegment(px, py, x0, y0, x1, y1) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const t = Math.max(0, Math.min(1, ((px - x0) * dx + (py - y0) * dy) / (dx * dx + dy * dy || 1)));
  return (px - x0 - t * dx) ** 2 + (py - y0 - t * dy) ** 2;
}

/** [Abstand der Bildmitte zum Gebiet (0 = darin), Abstand zu seiner Mitte]. */
function distances([lon, lat], box, rings) {
  if (!box) return [Infinity, Infinity];
  const k = Math.cos(lat / DEG);
  const middle = (((box[0] + box[2]) / 2 - lon) * k) ** 2 + ((box[1] + box[3]) / 2 - lat) ** 2;
  if (!rings?.length) {
    const dx = Math.max(box[0] - lon, 0, lon - box[2]) * k;
    const dy = Math.max(box[1] - lat, 0, lat - box[3]);
    return [dx * dx + dy * dy, middle];
  }
  if (footprintContains(rings, lon, lat)) return [0, middle];
  let best = Infinity;
  for (const ring of rings) for (let i = 0; i + 3 < ring.length; i += 2) best = Math.min(best, toSegment(lon * k, lat, ring[i] * k, ring[i + 1], ring[i + 2] * k, ring[i + 3]));
  return [best, middle];
}

/** Gebietsname ohne Zusatz der Wiederholung: "SILVRETTA_2nd" → "SILVRETTA". */
export const areaKey = (name) => String(name || '').toUpperCase().replace(/[\s_-]+\d+(ST|ND|RD|TH)?$/, '').trim();

/**
 * Nach Gebieten geordnet, das nächste zur Bildmitte zuerst; decken mehrere
 * die Bildmitte ab, das mit dem neusten Stand dort. Im Gebiet das Neuste
 * zuerst. Ohne Namen gelten alle Einträge unter der Bildmitte als ein Gebiet.
 * @param {object[]} items
 * @param {{centre?: number[], wgs84?: number[]}|null} area Ausschnitt; ohne: unverändert
 * @param {(item) => {name?: string, time?: number, box?: number[], rings?: number[][]}} describe
 */
export function rankByFocus(items, area, describe) {
  const centre = centreOf(area);
  if (!centre) return items;
  const groups = new Map();
  items.forEach((item, index) => {
    const { name = '', time, box, rings } = describe(item);
    const [outside, middle] = distances(centre, box, rings);
    const key = areaKey(name) || (outside === 0 ? '@centre' : `@${index}`);
    const group = groups.get(key) ?? { outside: Infinity, middle: Infinity, newest: -Infinity, members: [] };
    group.outside = Math.min(group.outside, outside);
    group.middle = Math.min(group.middle, middle);
    const when = Number.isFinite(time) ? time : -Infinity;
    if (outside === 0) group.newest = Math.max(group.newest, when);
    group.members.push({ item, time: when });
    groups.set(key, group);
  });
  const down = (a, b) => (a === b ? 0 : a < b ? -1 : 1);
  return [...groups.values()]
    .sort((a, b) => down(a.outside, b.outside) || down(b.newest, a.newest) || down(a.middle, b.middle))
    .flatMap((group) => group.members.sort((a, b) => down(b.time, a.time)).map(({ item }) => item));
}

/** Assets der Befliegungen (`assetsInView`) nach `rankByFocus`. */
export const rankAssets = (assets, area) => rankByFocus(assets, area, (asset) => ({ name: asset.area, time: asset.time, box: asset.bbox, rings: asset.footprint }));
