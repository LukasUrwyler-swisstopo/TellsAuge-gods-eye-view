import { t } from '../../i18n/index.js';
import { stacItemApiUrl } from '../../probe/probeModel.js';
import { SPECIAL_FLIGHTS_COLLECTION } from './model.js';

/**
 * @file Angaben aus der Beschreibung eines Assets der Spezialbefliegungen,
 * für Data-Info.
 *
 * Die STAC-Items tragen sie nicht als Properties, sondern als Text in der
 * `description` jedes Assets, z.B.
 *   "Area: SILVRETTA_2nd, TerrainModel: …, SourceReferenceSystem: (EPSG:2056)
 *    CH1903+ / LV95_LN02, CameraSystem: Leica ADS100, Acquisition time: …,
 *    LineId: …, Commentary: Digital OrthoPhoto - Mosaic RGB 8BIT"
 * Werte können selbst Kommas enthalten (Zeitlisten); ein neues Attribut
 * beginnt deshalb erst bei ", Name: " (Doppelpunkt mit Leerzeichen).
 * Das Item wird erst beim Klick geladen (einmal je Item, im Speicher
 * gemerkt), damit das Befliegungsverzeichnis im Browser klein bleibt.
 * @module layers/swissSpecialFlights/itemInfo
 */

const KEY_PATTERN = /(?:^|,\s*)([A-Z][A-Za-z ]{0,40}):\s/g;
const REQUEST_TIMEOUT_MS = 8000;

/**
 * "Name: Wert, Name: Wert, …" in ein Objekt zerlegen.
 * @param {string} text Asset-Beschreibung.
 * @returns {Record<string, string>}
 */
export function parseAssetDescription(text) {
  const result = {};
  if (typeof text !== 'string') return result;
  const matches = [...text.matchAll(KEY_PATTERN)];
  matches.forEach((match, index) => {
    const start = match.index + match[0].length;
    const end = index + 1 < matches.length ? matches[index + 1].index : text.length;
    const value = text.slice(start, end).replace(/\s+/g, ' ').trim();
    if (value) result[match[1].trim()] = value;
  });
  return result;
}

const items = new Map();

/**
 * Die Beschreibung des Assets `href` eines Items, zerlegt.
 * @param {string} itemId STAC-Item.
 * @param {string} href Adresse des Assets (z.B. das DOP-Mosaik).
 * @returns {Promise<Record<string, string>|null>} null, wenn nicht abrufbar.
 */
export async function fetchAssetInfo(
  itemId,
  href,
  { fetchImpl = (...args) => globalThis.fetch(...args) } = {},
) {
  let pending = items.get(itemId);
  if (!pending) {
    pending = Promise.resolve()
      .then(() =>
        fetchImpl(stacItemApiUrl(SPECIAL_FLIGHTS_COLLECTION, itemId), {
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        }),
      )
      .then((response) => {
        if (!response.ok) throw new Error(`STAC item ${response.status}`);
        return response.json();
      })
      .catch((error) => {
        // Später erneut versuchen dürfen.
        items.delete(itemId);
        console.warn('[SpecialFlights] item details unavailable:', error);
        return null;
      });
    items.set(itemId, pending);
  }
  const item = await pending;
  if (!item?.assets) return null;
  const assets = Object.values(item.assets);
  const fileName = String(href || '').split('/').pop();
  const asset =
    assets.find((entry) => entry?.href === href) ||
    assets.find((entry) => String(entry?.href || '').endsWith(`/${fileName}`)) ||
    assets.find((entry) => entry?.description);
  return asset?.description ? parseAssetDescription(asset.description) : null;
}

/**
 * Zeilen für Data-Info: "Area" kommt vor die Befliegung, die übrigen nach
 * hinten (Kamera, Bezugssystem der Quelle, Kommentar).
 * @param {Record<string, string>|null} info
 * @returns {{lead: object[], camera: object[], tail: object[]}}
 */
export function assetInfoRows(info) {
  const row = (label, key) =>
    info?.[key] ? [{ label, value: info[key] }] : [];
  return {
    // "Area" heisst sonst "Fläche" (Zeichnen); hier ist das Gebiet gemeint.
    lead: row(t('Area', { context: 'survey' }), 'Area'),
    camera: row(t('Camera system'), 'CameraSystem'),
    tail: [
      ...row(t('Source reference system'), 'SourceReferenceSystem'),
      ...row(t('Commentary'), 'Commentary'),
    ],
  };
}
