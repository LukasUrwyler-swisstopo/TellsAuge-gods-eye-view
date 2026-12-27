/**
 * @file Öffentliche STAC-Dateien, die der Browser so nicht lesen könnte:
 *
 * 1. `withPublicCopies`: Der Swiss Data Cube nennt für einzelne Collections nur
 *    Pfade auf seinem internen Server (`file:///altair/…`). Es sind Kopien von
 *    swisstopo-Daten; das Original liegt öffentlich auf data.geo.admin.ch und
 *    wird dem Item als Asset angehängt.
 * 2. `readableUrl`: Server ohne CORS-Freigabe liest der lokale Server von
 *    Tell’s Auge (server/standalone/assetProxy.js).
 * @module gisTools/publicCopies
 */

const SWISSTOPO = 'https://data.geo.admin.ch';
const COG_TYPE = 'image/tiff; application=geotiff; profile=cloud-optimized';

/**
 * Rapid Mapping: Datum der Kachel → Spezialbefliegung. Alle Items (250) sind
 * Kacheln dieses einen Flugs; seine Fluglinien stehen in beiden Katalogen gleich
 * (20220813_0805_12501 …).
 */
const RAPID_FLIGHTS = Object.freeze({ 20220813: 'ram-2022-08-13t08050000' });

/** Assets des Originals zu einem internen Pfad, oder null ohne bekanntes Original. */
export function publicCopy(href) {
  const path = String(href || '');
  const rapid = /\/RapidMapping\/(\d{8})_/.exec(path);
  const flight = rapid && RAPID_FLIGHTS[rapid[1]];
  if (flight) {
    const base = `${SWISSTOPO}/ch.swisstopo.spezialbefliegungen/${flight}/${flight}`;
    const shared = { type: COG_TYPE, roles: ['data'], gsd: 0.25, 'proj:epsg': 2056 };
    return {
      visual: { ...shared, title: 'DOP RGB (swisstopo)', href: `${base}-rgb-mosaic.tif`, original: `${flight} · RGB` },
      nrg: { ...shared, title: 'QDOP NRG (swisstopo)', href: `${base}-qdop-nrg-mosaic.tif`, original: `${flight} · NRG` },
    };
  }
  const tile = /\/swissimagedop10\/(\d{4})_(\d{4}-\d{4})_(0\.1|2)_2056\//.exec(path);
  if (tile) {
    const id = `swissimage-dop10_${tile[1]}_${tile[2]}`;
    return { visual: { type: COG_TYPE, roles: ['data'], gsd: Number(tile[3]), 'proj:epsg': 2056, title: 'SWISSIMAGE (swisstopo)', href: `${SWISSTOPO}/ch.swisstopo.swissimage-dop10/${id}/${id}_${tile[3]}_2056.tif`, original: id } };
  }
  return null;
}

/** Ob ein Asset nur auf dem internen Server des Anbieters liegt. */
export const isInternal = (asset) => /^file:/i.test(String(asset?.href || ''));

/** Das Item, um die öffentlichen Originale seiner internen Dateien ergänzt (sonst unverändert). */
export function withPublicCopies(item) {
  const internal = Object.values(item?.assets || {}).find(isInternal);
  const copies = internal && publicCopy(internal.href);
  return copies ? { ...item, assets: { ...copies, ...item.assets } } : item;
}

/** Server ohne CORS → Kürzel in server/standalone/assetProxy.js. */
const LOCAL_HOSTS = Object.freeze({ 'sdc-storage.unepgrid.s3.unige.ch': 'sdc' });

/** Die Adresse zum Lesen: bei Servern ohne CORS über den lokalen Server. */
export function readableUrl(url, origin = globalThis.location?.origin) {
  const match = /^https:\/\/([^/]+)(\/[^?#]*)/.exec(typeof url === 'string' ? url : '');
  const id = match && Object.hasOwn(LOCAL_HOSTS, match[1]) ? LOCAL_HOSTS[match[1]] : null;
  return id && origin ? `${origin}/stac-asset/${id}${match[2]}` : url;
}
