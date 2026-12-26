/**
 * @file Ladefortschritt der Startansicht abonnieren. Cesium meldet ihn je
 * Quelle unter einem anderen Namen: Google 3D (Cesium3DTileset) mit
 * `loadProgress` (angefragte und verarbeitete Kacheln), der Globus mit
 * `tileLoadProgressEvent` (Länge der Ladeschlange).
 * @module app/tileLoadProgress
 */

/**
 * @param {object|null} source Cesium3DTileset oder Globe.
 * @param {(pending: number) => void} listener Kacheln, die gerade laden.
 * @returns {() => void} Abmelden.
 */
export function onTileLoadProgress(source, listener) {
  const event = source?.loadProgress ?? source?.tileLoadProgressEvent;
  const off = event?.addEventListener?.((queued, processing = 0) =>
    listener((Number(queued) || 0) + (Number(processing) || 0)),
  );
  return typeof off === 'function' ? off : () => {};
}
