/**
 * @file Data-Info für eine Verkehrskamera: Name, Betreiber, Quelltyp und
 * die Seite bzw. Datei des Betreibers.
 * @module layers/cctv/describe
 */

/**
 * @param {object} layerState Zustand des Layers (`_recordById`).
 * @param {string} pickedId Kennung der angeklickten Kamera.
 * @returns {object|null} `{ name, sourceKind, rows, links }`, oder null.
 */
export function describeCctvCamera(layerState, pickedId) {
  const camera = layerState?._recordById?.get?.(pickedId)?.camera;
  if (!camera) return null;
  const rows = [
    ['Camera', camera.name],
    ['Camera ID', camera.id],
    ['Operator', camera.provider],
    ['Source type', camera.sourceKind],
  ].filter(([, value]) => value !== null && value !== undefined && value !== '');
  const links = [];
  if (typeof camera.sourceUrl === 'string' && /^https?:\/\//.test(camera.sourceUrl))
    links.push({ label: camera.provider || camera.sourceUrl, href: camera.sourceUrl });
  return { name: camera.name, sourceKind: camera.sourceKind, rows, links };
}
