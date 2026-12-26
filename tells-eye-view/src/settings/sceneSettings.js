import { QUALITY_LEVELS, RESOLUTION_LEVELS } from './appSettings.js';

/**
 * @file Die Karten-Einstellungen (Register "Einstellungen" ▸ Karte & 3D-Szene)
 * auf den Cesium-Viewer anwenden. Nur Eigenschaften, die Cesium dafür
 * vorsieht (Cesium 1.138):
 * - Geländeüberhöhung: `scene.verticalExaggeration` (Gelände und 3D-Kacheln;
 *   Punktwolken und gezeichnete Objekte bleiben unverändert).
 * - Detailstufe: `globe.maximumScreenSpaceError` und je 3D-Tileset dessen
 *   `maximumScreenSpaceError` (Faktor auf den eigenen Ausgangswert).
 * - Auflösung: `viewer.useBrowserRecommendedResolution`, `viewer.resolutionScale`.
 * - Atmosphäre: `skyAtmosphere.show`, `fog.enabled`, `globe.showGroundAtmosphere`.
 * - Sonnenlicht/Schatten: `globe.enableLighting`, `viewer.shadows` (Sonnenstand
 *   der Zeitachse, time/viewerClock.js).
 * - Tiefentest: `globe.depthTestAgainstTerrain`.
 * @module settings/sceneSettings
 */

/** Ob ein Primitive ein 3D-Tileset ist (Google 3D, swisstopo 3D-Gebäude …). */
const isTileset = (primitive) =>
  Boolean(primitive) &&
  typeof primitive.maximumScreenSpaceError === 'number' &&
  typeof primitive.tilesLoaded === 'boolean' &&
  !primitive.isDestroyed?.();

/** Alle 3D-Tilesets der Szene, auch in verschachtelten Sammlungen. */
export function tilesetsOf(scene) {
  const found = [];
  const visit = (collection, depth) => {
    if (!collection || depth > 4 || typeof collection.get !== 'function') return;
    for (let i = 0; i < (collection.length ?? 0); i += 1) {
      const primitive = collection.get(i);
      if (isTileset(primitive)) found.push(primitive);
      else if (primitive && typeof primitive.get === 'function' && 'length' in primitive) visit(primitive, depth + 1);
    }
  };
  visit(scene?.primitives, 0);
  return found;
}

/**
 * Detailstufe auf die Tilesets: ihr Ausgangswert wird beim ersten Mal gemerkt
 * (`baselines`), damit wiederholtes Anwenden nicht aufsummiert.
 */
export function applyTilesetQuality(scene, quality, baselines = new WeakMap()) {
  const factor = (QUALITY_LEVELS[quality] ?? QUALITY_LEVELS.normal).tileset;
  for (const tileset of tilesetsOf(scene)) {
    if (!baselines.has(tileset)) baselines.set(tileset, tileset.maximumScreenSpaceError);
    tileset.maximumScreenSpaceError = baselines.get(tileset) * factor;
  }
}

/** Ein Zugriff, der bei fehlender Eigenschaft (ältere Cesium, Test-Doubles) nichts tut. */
function assign(target, key, value) {
  try {
    if (target && key in target) target[key] = value;
  } catch (error) {
    console.warn(`[Einstellungen] ${key} nicht gesetzt:`, error);
  }
}

/**
 * Die Karten-Einstellungen anwenden. `keys`: nur diese (z. B. die eben
 * geänderten); ohne Angabe alle.
 * @param {object} viewer Cesium-Viewer
 * @param {object} settings aus settings/appSettings.js
 * @param {{keys?: string[], baselines?: WeakMap}} [options]
 */
export function applySceneSettings(viewer, settings, { keys = null, baselines = new WeakMap() } = {}) {
  const scene = viewer?.scene;
  if (!scene) return;
  const want = (key) => !keys || keys.includes(key);
  const globe = scene.globe;
  if (want('exaggeration')) assign(scene, 'verticalExaggeration', settings.exaggeration);
  if (want('quality')) {
    assign(globe, 'maximumScreenSpaceError', (QUALITY_LEVELS[settings.quality] ?? QUALITY_LEVELS.normal).globe);
    applyTilesetQuality(scene, settings.quality, baselines);
  }
  if (want('resolution')) {
    const level = RESOLUTION_LEVELS[settings.resolution] ?? RESOLUTION_LEVELS.standard;
    assign(viewer, 'useBrowserRecommendedResolution', level.browser);
    assign(viewer, 'resolutionScale', level.scale);
  }
  if (want('atmosphere')) {
    assign(scene.skyAtmosphere, 'show', settings.atmosphere);
    assign(scene.fog, 'enabled', settings.atmosphere);
    assign(globe, 'showGroundAtmosphere', settings.atmosphere);
  }
  if (want('lighting')) {
    assign(globe, 'enableLighting', settings.lighting);
    assign(viewer, 'shadows', settings.lighting);
    if (settings.lighting) {
      assign(viewer.shadowMap, 'softShadows', true);
      assign(viewer.shadowMap, 'darkness', 0.45);
    }
  }
  if (want('depthTest')) assign(globe, 'depthTestAgainstTerrain', settings.depthTest);
  scene.requestRender?.();
}
