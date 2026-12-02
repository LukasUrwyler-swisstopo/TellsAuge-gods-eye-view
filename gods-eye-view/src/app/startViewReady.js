/**
 * @file Wann die Startansicht fertig geladen ist: die Kamera steht und die
 * gezeigte Quelle – Google 3D oder der Globus (swisstopo 3D am
 * Aletschgletscher, mit Gelände und Orthofoto) – hat alle Kacheln des Blicks
 * in der gewählten Detailstufe geladen, und das seit `quietMs` (zwischen zwei
 * Ladeschüben meldet Cesium kurz "geladen"). Bis dahin bleibt die
 * Ladeanzeige mit der Tell-ASCII-Art stehen (app/startupChrome.js).
 * @module app/startViewReady
 */
import { onTileLoadProgress } from './tileLoadProgress.js';

/** Kamera als Zahlen, um Stillstand zu erkennen. */
function pose(camera) {
  const p = camera?.positionWC ?? camera?.position;
  return p ? [p.x, p.y, p.z, camera.heading ?? 0, camera.pitch ?? 0] : null;
}

/** Hat sich die Kamera seit `before` um mehr als ~0.5 m bzw. 0.001 rad bewegt? */
export function cameraMoved(before, after) {
  if (!before || !after) return true;
  const metres = Math.hypot(after[0] - before[0], after[1] - before[1], after[2] - before[2]);
  return metres > 0.5 || Math.abs(after[3] - before[3]) > 0.001 || Math.abs(after[4] - before[4]) > 0.001;
}

/**
 * @param {object} options
 * @param {object} options.viewer Cesium-Viewer.
 * @param {object|null} [options.tileset] Der gezeigte Kachelsatz (Google 3D);
 *   null, wenn der Globus gezeigt wird.
 * @param {(pending: number) => void} [options.onProgress] Ausstehende Kacheln.
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<boolean>} true, sobald geladen; false bei Abbruch.
 */
export function waitForStartView({
  viewer,
  tileset = null,
  onProgress = () => {},
  signal = null,
  quietMs = 1500,
  minFrames = 6,
  pollMs = 250,
  now = () => globalThis.performance.now(),
  setRepeat = globalThis.setInterval.bind(globalThis),
  clearRepeat = globalThis.clearInterval.bind(globalThis),
}) {
  const globe = viewer?.scene?.globe;
  const source = tileset || globe;
  if (!viewer?.camera || !source) return Promise.resolve(true);
  const scene = viewer.scene;
  return new Promise((resolve) => {
    let pending = 0;
    let lastPose = pose(viewer.camera);
    let readySince = null;
    // Gerenderte Bilder in Folge mit "alles geladen": `tilesLoaded` wird nur
    // beim Rendern neu bestimmt (Cesium rendert im Ruhemodus nur auf Abruf),
    // ein einzelner alter Wert sagt nichts über die nächste, feinere Stufe.
    let loadedFrames = 0;
    const loadedNow = () =>
      source.tilesLoaded === true &&
      !(pending > 0) &&
      // Unter Google 3D ist der Globus meist aus; sonst muss auch er stehen.
      (!globe?.show || globe === source || globe.tilesLoaded !== false);
    const offProgress = onTileLoadProgress(source, (count) => {
      pending = count;
      if (pending > 0) loadedFrames = 0;
      onProgress(pending);
    });
    const offRender =
      scene?.postRender?.addEventListener?.(() => {
        loadedFrames = loadedNow() ? loadedFrames + 1 : 0;
      }) ?? null;
    const done = (value) => {
      clearRepeat(timer);
      offProgress();
      offRender?.();
      signal?.removeEventListener?.('abort', aborted);
      resolve(value);
    };
    const aborted = () => done(false);
    signal?.addEventListener?.('abort', aborted, { once: true });
    const timer = setRepeat(() => {
      // Während des Wartens immer weiter rendern lassen.
      scene?.requestRender?.();
      const nextPose = pose(viewer.camera);
      const moving = cameraMoved(lastPose, nextPose);
      lastPose = nextPose;
      const framesOk = !offRender || loadedFrames >= minFrames;
      if (moving || !loadedNow() || !framesOk) {
        if (moving || !loadedNow()) {
          readySince = null;
          loadedFrames = 0;
        }
        return;
      }
      readySince ??= now();
      if (now() - readySince >= quietMs) done(true);
    }, pollMs);
    if (signal?.aborted) done(false);
  });
}
