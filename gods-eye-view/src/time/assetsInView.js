/**
 * @file Zeitachse: Welche Assets der eingeschalteten Layer liegen im
 * Kartenausschnitt? Sie erscheinen als gelbe Markierungen; ein Klick stellt
 * die Zeit auf ihr Datum. Der Ausschnitt wird nach jeder Kamerabewegung und
 * bei jedem Layerwechsel neu ausgewertet.
 * @module time/assetsInView
 */
import * as Cesium from 'cesium';

/** Erst wenn die Karte so lange ruht (ms), wird neu ausgewertet. */
const SETTLE_MS = 250;
/** Bildpunkte je Achse für den Ausschnitt in Schrägansicht. */
const GRID = 7;
/** Weiter weg als das Vielfache der Distanz zur Bildmitte zählt als Hintergrund. */
const FAR_FACTOR = 4;

/**
 * Der sichtbare Boden als [West, Süd, Ost, Nord] (Grad), ohne den fernen
 * Hintergrund am Horizont; null, wenn nur Himmel zu sehen ist.
 */
export function groundBox(viewer) {
  const { camera, canvas, globe } = viewer?.scene ?? {};
  if (!camera?.pickEllipsoid || !canvas) return null;
  // Auf der Höhe des Geländes statt auf Meereshöhe: sonst ist der Ausschnitt
  // in den Alpen bei tiefer Kamera verschoben.
  const ground = Math.max(0, globe?.getHeight?.(camera.positionCartographic) || 0);
  const { x, y, z } = Cesium.Ellipsoid.WGS84.radii;
  const ellipsoid = ground < camera.positionCartographic.height ? new Cesium.Ellipsoid(x + ground, y + ground, z + ground) : Cesium.Ellipsoid.WGS84;
  const at = (u, v) => {
    const point = camera.pickEllipsoid(new Cesium.Cartesian2(u * canvas.clientWidth, v * canvas.clientHeight), ellipsoid);
    return point && { point, distance: Cesium.Cartesian3.distance(point, camera.positionWC) };
  };
  const hits = [];
  for (let i = 0; i < GRID; i += 1) for (let j = 0; j < GRID; j += 1) hits.push(at(i / (GRID - 1), j / (GRID - 1)));
  const seen = hits.filter(Boolean);
  if (!seen.length) return null;
  const nearest = Math.min(...seen.map((hit) => hit.distance));
  const limit = FAR_FACTOR * (at(0.5, 0.5)?.distance ?? nearest * 2);
  const lonLat = seen.filter((hit) => hit.distance <= Math.max(limit, nearest)).map((hit) => Cesium.Cartographic.fromCartesian(hit.point, ellipsoid));
  const deg = Cesium.Math.toDegrees;
  const lons = lonLat.map((c) => deg(c.longitude));
  const lats = lonLat.map((c) => deg(c.latitude));
  // Über die Datumsgrenze: der ganze Streifen.
  const wraps = Math.max(...lons) - Math.min(...lons) > 180;
  return [wraps ? -180 : Math.min(...lons), Math.min(...lats), wraps ? 180 : Math.max(...lons), Math.max(...lats)];
}

/**
 * Assets mit gleichem Tag (DSM, Hillshade, DOP derselben Befliegung) zu einer
 * Markierung zusammenfassen, nach Zeit geordnet.
 * @param {Array<{time: number, id: string, source: string, label: string, year?: boolean}>} assets
 */
export function groupAssets(assets) {
  const marks = new Map();
  for (const asset of assets) {
    const key = `${asset.year ? 'y' : 'd'}${Math.floor(asset.time / 86_400_000)}`;
    const mark = marks.get(key);
    if (mark) mark.assets.push(asset);
    else marks.set(key, { key, time: asset.time, year: Boolean(asset.year), assets: [asset] });
  }
  return [...marks.values()].sort((a, b) => a.time - b.time);
}

/**
 * @param {object} options
 * @param {object} options.viewer
 * @param {object|null} options.map2d
 * @param {object} options.clock Weltzeit (`assetsIn(box)`)
 * @param {(marks: object[]) => void} options.publish
 */
export function initAssetsInView({ viewer, map2d = null, clock, publish, settle = SETTLE_MS, boxOf = groundBox }) {
  let timer = null;
  let last = '';
  const update = () => {
    timer = null;
    let box = null;
    try {
      box = map2d?.active ? map2d.viewExtent?.()?.wgs84 ?? null : boxOf(viewer);
    } catch (error) {
      console.warn('[Timeline] view extent failed:', error);
    }
    const marks = box ? groupAssets(clock.assetsIn(box)) : [];
    const key = marks.map((mark) => `${mark.key}:${mark.assets.map((asset) => `${asset.source}/${asset.id}`).join(',')}`).join('|');
    if (key === last) return;
    last = key;
    publish(marks);
  };
  // Die Kamerafahrt schiebt die Auswertung hinaus, die Uhr (läuft beim
  // Abspielen je Bild) nicht.
  const settled = () => {
    clearTimeout(timer);
    timer = setTimeout(update, settle);
  };
  const soon = () => {
    timer ??= setTimeout(update, settle);
  };
  const offs = [viewer?.camera?.moveEnd?.addEventListener(settled), map2d?.onMoveEnd?.(settled), clock.subscribe(soon)];
  soon();
  return {
    refresh: settled,
    destroy() {
      clearTimeout(timer);
      for (const off of offs) off?.();
    },
  };
}
