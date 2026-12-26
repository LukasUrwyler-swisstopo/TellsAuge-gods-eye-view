import * as Cesium from 'cesium';

/**
 * @file Start auf swisstopo 3D (Startansicht Aletschgletscher): die
 * Grundebene des Stacks (Esri World Imagery) bleibt aus, bis die
 * Startansicht geladen ist. SWISSIMAGE (maps/basemapControl.js) deckt die
 * Startansicht ganz ab, und eine ausgeblendete Imagery-Ebene fordert in
 * Cesium keine Kacheln an (Cesium legt Kachelbilder nur für Ebenen mit
 * `show` an). Danach erscheint Esri für die Gebiete ausserhalb von
 * SWISSIMAGE – spätestens nach `timeoutMs`.
 * @module app/startupBaseImagery
 */

/**
 * @param {object} [options]
 * @param {(provider: object) => object} [options.createLayer] Neue Imagery-Ebene.
 * @param {() => void} [options.requestRender]
 * @returns {{create: (provider: object) => object, release: () => boolean}}
 *   `create` als `createImageryLayer` der Kartensteuerung; `release` zeigt
 *   die zurückgehaltenen Ebenen (true, wenn welche erschienen sind).
 */
export function holdStartupBaseImagery({
  createLayer = (provider) => new Cesium.ImageryLayer(provider),
  requestRender = () => {},
  timeoutMs = 90_000,
  setTimer = globalThis.setTimeout.bind(globalThis),
  clearTimer = globalThis.clearTimeout.bind(globalThis),
} = {}) {
  const held = new Set();
  let holding = true;
  const timer = setTimer(() => release(), timeoutMs);

  /** @returns {boolean} Ob jetzt Ebenen erschienen sind. */
  function release() {
    if (!holding) return false;
    holding = false;
    clearTimer(timer);
    let shown = false;
    for (const layer of held)
      if (!layer.isDestroyed?.()) {
        layer.show = true;
        shown = true;
      }
    held.clear();
    requestRender();
    return shown;
  }

  return {
    create(provider) {
      const layer = createLayer(provider);
      if (holding) {
        layer.show = false;
        held.add(layer);
      }
      return layer;
    },
    release,
  };
}
