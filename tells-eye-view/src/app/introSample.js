/**
 * Die gezeigte Karte mit einem Pixel je Zelle des Zeichenrasters, für das
 * ASCII-Bild der Startansicht (app/loaderIntro.js). Gelesen wird gleich nach
 * einem gezeichneten Bild, solange der WebGL-Puffer noch gilt.
 * @param {object} viewer Cesium-Viewer
 * @param {number} cols
 * @param {number} rows
 * @param {{left: number, top: number, cell: number, width: number, height: number}} box Lage des Rasters im Fenster
 * @returns {Promise<Uint8ClampedArray|null>} RGBA, oder null ohne Bild
 * @module app/introSample
 */
export function sampleView(viewer, cols, rows, { left, top, cell }, { timeoutMs = 3000 } = {}) {
  const { scene } = viewer;
  return new Promise((resolve) => {
    let off = null;
    const done = (value) => {
      clearTimeout(timer);
      off?.();
      resolve(value);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    off = scene.postRender.addEventListener(() => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = cols;
        canvas.height = rows;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.imageSmoothingQuality = 'high';
        const view = scene.canvas.getBoundingClientRect();
        ctx.drawImage(scene.canvas, (view.left - left) / cell, (view.top - top) / cell, view.width / cell, view.height / cell);
        done(ctx.getImageData(0, 0, cols, rows).data);
      } catch (error) {
        console.warn('[Intro] view could not be read:', error);
        done(null);
      }
    });
    scene.requestRender?.();
  });
}
