import { formatDate, t } from '../i18n/index.js';

/**
 * @file Datum der Daten für Data-Info und Info-XYZ: aus dem STAC-Item
 * (`datetime` bzw. `start_datetime`/`end_datetime`), sonst aus dem
 * TIFF-Tag DateTime (306), sonst aus dem Namen (z.B. "2024-06-04t101559",
 * "20240604", "_2019_"). Angezeigt im Stil der Sprache, mit Uhrzeit (UTC),
 * wenn eine bekannt ist.
 * @module data/dataDate
 */

const valid = (ms) => Number.isFinite(ms) && ms > Date.UTC(1850, 0, 1) && ms < Date.UTC(2100, 0, 1);

/** TIFF-DateTime "YYYY:MM:DD HH:MM:SS" als ISO-Zeit; null, wenn unbrauchbar. */
export function tiffDateTime(text) {
  const match = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(String(text || '').trim());
  if (!match) return null;
  const ms = Date.UTC(+match[1], +match[2] - 1, +match[3], +match[4], +match[5], +match[6]);
  return valid(ms) ? new Date(ms).toISOString() : null;
}

/**
 * Ein Datum aus einem Namen: zuerst mit Uhrzeit (swisstopo "2024-06-04t101559",
 * "kry-2025-09-06t12150000"), dann Tag (2024-06-04, 20240604), dann Jahr.
 * @returns {{start: string, time: boolean, year?: boolean}|null}
 */
export function dateFromName(name) {
  const text = String(name || '');
  let match = /(\d{4})-(\d{2})-(\d{2})t(\d{2})(\d{2})(\d{2})?/i.exec(text);
  if (match) {
    const ms = Date.UTC(+match[1], +match[2] - 1, +match[3], +match[4], +match[5], +(match[6] || 0));
    if (valid(ms)) return { start: new Date(ms).toISOString(), time: true };
  }
  match = /(?<!\d)(\d{4})-?(\d{2})-?(\d{2})(?!\d)/.exec(text);
  if (match && +match[2] >= 1 && +match[2] <= 12 && +match[3] >= 1 && +match[3] <= 31) {
    const ms = Date.UTC(+match[1], +match[2] - 1, +match[3]);
    if (valid(ms)) return { start: new Date(ms).toISOString(), time: false };
  }
  // Nur ein Jahr bis nächstes Jahr: "_2056" in Dateinamen ist der EPSG-Code von LV95.
  const latest = new Date().getUTCFullYear() + 1;
  for (const found of text.matchAll(/(?<![\d.])((?:19[5-9]|20[0-9])\d)(?![\d.])/g)) {
    const year = Number(found[1]);
    if (year <= latest) return { start: new Date(Date.UTC(year, 0, 1)).toISOString(), time: false, year: true };
  }
  return null;
}

/**
 * Datum der Daten aus den verfügbaren Quellen, beste zuerst.
 * @param {{stac?: {datetime?: string, start_datetime?: string, end_datetime?: string}, tiff?: string, name?: string}} sources
 * @returns {{start: string, end?: string, time: boolean, year?: boolean, origin: 'stac'|'tiff'|'name'}|null}
 */
export function dataDateFrom({ stac = null, tiff = null, name = '' } = {}) {
  const at = (value) => {
    const ms = Date.parse(value || '');
    return valid(ms) ? new Date(ms).toISOString() : null;
  };
  const hasTime = (iso) => !/T00:00:00(\.000)?Z$/.test(iso);
  if (stac) {
    const single = at(stac.datetime);
    const start = at(stac.start_datetime);
    const end = at(stac.end_datetime);
    if (single) return { start: single, time: hasTime(single), origin: 'stac' };
    if (start) return { start, end: end && end !== start ? end : undefined, time: false, origin: 'stac' };
  }
  const fromTiff = tiffDateTime(tiff);
  if (fromTiff) return { start: fromTiff, time: hasTime(fromTiff), origin: 'tiff' };
  const fromName = dateFromName(name);
  return fromName ? { ...fromName, origin: 'name' } : null;
}

const DAY = Object.freeze({ day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
const TIME = Object.freeze({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'UTC' });

/** Das Datum als Text: "20.07.2009 10:09 UTC", "04.06.2024", "2019" oder eine Spanne. */
export function formatDataDate(date) {
  if (!date?.start) return '';
  const one = (iso, withTime) => {
    const when = new Date(iso);
    if (date.year) return String(when.getUTCFullYear());
    return withTime ? `${formatDate(when, DAY)} ${formatDate(when, TIME)} UTC` : formatDate(when, DAY);
  };
  const first = one(date.start, date.time);
  return date.end ? `${first} – ${one(date.end, false)}` : first;
}

/** Herkunft des Datums für die Anzeige. */
export function dataDateOrigin(date) {
  if (!date) return '';
  return { stac: t('from the STAC item'), tiff: t('from the GeoTIFF'), name: t('from the file name'), source: t('from the input data') }[date.origin] || '';
}
