/**
 * @file Zoom auf Layer (Contents Pane, Symbol rechts neben der Checkbox),
 * wie "Zoom To Layer" in ArcGIS Pro: die Kartenansicht (Globus oder 2D-Karte)
 * zeigt die ganze Ausdehnung des Layers. Ein Layer nennt sie mit
 * `getExtent()` ([W, S, O, N] in Grad, auch als Promise); bei mehreren
 * Assets (z.B. DOP-8BIT) ist das die Vereinigung ihrer Rechtecke. Ohne
 * Angabe: Schweizer Layer die Schweiz, alle anderen die ganze Welt.
 * Das Hinfliegen stellt gisTools/index.js bereit (Globus und 2D-Karte).
 * Liegt die Ausdehnung in der Schweiz, wird swisstopo 3D gewählt (nicht
 * Google 3D), damit die Schweizer Layer immer auf demselben Globus liegen.
 * @module ui/zoomToLayer
 */

export const SWISS_EXTENT = Object.freeze([5.96, 45.82, 10.49, 47.81]);
export const WORLD_EXTENT = Object.freeze([-180, -60, 180, 75]);

let zoomHandler = null;
let swissPreference = null;

/** Schweizer Zone für die Basemap-Wahl (wie maps/swissTerrainModel.js SWISS_AUTO_ZONE). */
const SWISS_ZONE = Object.freeze([5.9, 45.75, 10.55, 47.85]);

/** Wie swisstopo 3D gewählt wird (maps/basemapControl.js preferSwiss); gibt eine Abmeldung zurück. */
export function setSwissPreference(handler) {
  swissPreference = typeof handler === 'function' ? handler : null;
  return () => {
    if (swissPreference === handler) swissPreference = null;
  };
}

/** Ob die Mitte eines Rechtecks in der Schweiz liegt (dann swisstopo 3D). */
export function isSwissExtent(box) {
  if (!validBox(box)) return false;
  const lon = (box[0] + box[2]) / 2;
  const lat = (box[1] + box[3]) / 2;
  return lon >= SWISS_ZONE[0] && lon <= SWISS_ZONE[2] && lat >= SWISS_ZONE[1] && lat <= SWISS_ZONE[3];
}

/** Wie zu einem Rechteck geflogen wird; gibt eine Abmeldung zurück. */
export function setExtentZoom(handler) {
  zoomHandler = typeof handler === 'function' ? handler : null;
  return () => {
    if (zoomHandler === handler) zoomHandler = null;
  };
}

// Ribbon ▸ Ansicht ▸ "Letztes Asset" (ui/viewHistory.js).
let assetExtent = null;
const assetListeners = new Set();
/** Das zuletzt angeflogene Asset merken (Schweiz und Welt sind keines). */
export function rememberAssetExtent(box) {
  if (!validBox(box) || [SWISS_EXTENT, WORLD_EXTENT].some((all) => all.every((value, i) => value === box[i]))) return;
  assetExtent = box.slice(0, 4);
  for (const listener of [...assetListeners]) listener();
}
export const lastAssetExtent = () => assetExtent && [...assetExtent];
export function onAssetExtent(listener) {
  assetListeners.add(listener);
  return () => assetListeners.delete(listener);
}

// Wer zu etwas hinzoomt, will die Karte sehen, auch wenn gerade die
// Attributtabelle oder ein anderes Register davor steht (views/IntelHudView.vue).
const mapListeners = new Set();
export function onMapZoom(listener) {
  mapListeners.add(listener);
  return () => mapListeners.delete(listener);
}
export function announceMapZoom() {
  for (const listener of [...mapListeners]) listener();
}

/** Ob ein Rechteck [W, S, O, N] in Grad brauchbar ist. */
export function validBox(box) {
  if (!Array.isArray(box) || box.length < 4) return false;
  const [west, south, east, north] = box;
  return [west, south, east, north].every(Number.isFinite) && west <= east && south <= north && west >= -180 && east <= 180 && south >= -90 && north <= 90;
}

// Ob gerade die 2D-Karte gezeigt wird (gisTools/index.js): Dort bewegt ein Flug
// der Globus-Kamera nichts.
let flatMap = () => false;
export function setFlatMapState(read) {
  flatMap = read;
}

/** Zu einem Punkt auf der 2D-Karte, `radiusM` rundum; false auf dem Globus. */
export function zoomFlatMapTo(lat, lon, radiusM) {
  const dLat = radiusM / 111_320;
  const dLon = dLat / Math.max(0.1, Math.cos((lat * Math.PI) / 180));
  return zoomFlatMapToBox([lon - dLon, lat - dLat, lon + dLon, lat + dLat]);
}

/** Auf der 2D-Karte ein Rechteck zeigen; false auf dem Globus. */
export function zoomFlatMapToBox(box) {
  return flatMap() ? zoomToExtent(box) : false;
}

/** Vereinigung mehrerer Rechtecke; null ohne brauchbares. */
export function unionBoxes(boxes) {
  let out = null;
  for (const box of boxes || []) {
    if (!validBox(box)) continue;
    out = out ? [Math.min(out[0], box[0]), Math.min(out[1], box[1]), Math.max(out[2], box[2]), Math.max(out[3], box[3])] : box.slice(0, 4);
  }
  return out;
}

/** Zu einem Rechteck fliegen; false, wenn es nicht geht. */
export function zoomToExtent(box) {
  if (!validBox(box) || !zoomHandler) return false;
  try {
    // Schweizer Layer: swisstopo 3D, vor dem Flug gewählt (greift in der Zone).
    if (isSwissExtent(box)) swissPreference?.();
  } catch (error) {
    console.warn('[Data] swisstopo 3D preference failed:', error);
  }
  try {
    announceMapZoom();
    zoomHandler(box.slice(0, 4));
    return true;
  } catch (error) {
    console.warn('[Data] zoom to extent failed:', error);
    return false;
  }
}

/** Ausdehnung eines Layers: getExtent(), sonst die Schweiz bzw. die Welt. */
export async function layerExtent(id, module) {
  try {
    const box = await module?.getExtent?.();
    if (validBox(box)) return box.slice(0, 4);
  } catch (error) {
    console.warn(`[Data] ${id} getExtent failed:`, error);
  }
  const swiss = /^ch-/.test(String(id)) || /swisstopo|meteoswiss|meteoschweiz|geo\.admin|bafu|glamos|\bsbb\b/i.test(`${module?.source || ''} ${module?.name || ''}`);
  return [...(swiss ? SWISS_EXTENT : WORLD_EXTENT)];
}

/** Zoom auf einen Layer des Contents Pane. */
export async function zoomToLayer(id, module) {
  return zoomToExtent(await layerExtent(id, module));
}
