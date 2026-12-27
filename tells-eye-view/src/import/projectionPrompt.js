import { crsFor, crsSync, transformBox } from '../data/crsRegistry.js';
import { SWISS_AREA } from '../map2d/projections.js';
import { inLv95 } from '../export/exportDialog.js';
import { formatNumber, t } from '../i18n/index.js';

/**
 * @file Pop-up "Projektion wechseln?" nach einem Import, dessen Daten nicht in
 * einem Schweizer System vorliegen: die Karte in das System der Daten
 * umschalten (2D-Karte) oder die Ansicht behalten; dann werden die Daten
 * umgerechnet gezeigt. (Vorgabe von Lukas, 2026-12-27)
 * @module import/projectionPrompt
 */

/** Schweizer und weltweite Systeme: kein Wechsel nötig. */
const NEUTRAL = new Set([2056, 21781, 4326, 3857]);
const outside = ([w, s, e, n]) => (w + e) / 2 < SWISS_AREA[0] || (w + e) / 2 > SWISS_AREA[2] || (s + n) / 2 < SWISS_AREA[1] || (s + n) / 2 > SWISS_AREA[3];
const isUtm = (epsg) => /^(326|327|258)\d\d$/.test(String(epsg));

/**
 * Ob gefragt wird: Landessysteme anderer Länder immer (`SWISS_AREA` reicht
 * über die Grenze), UTM nur ausserhalb davon (z.B. Sentinel-2 in der Schweiz).
 */
export const needsPrompt = ({ epsg, bbox }) => Boolean(epsg && bbox) && !NEUTRAL.has(epsg) && (!isUtm(epsg) || outside(bbox));

/** Vorschläge im Pop-up "Welches Koordinatensystem?". */
const SUGGESTIONS = [2056, 21781, 25832, 32632, 2154, 31287, 3857];

export function initProjectionPrompt({ map2d, imports, viewer = null, publish, connect, toast = () => {} }) {
  let request = null;
  const present = (next) => {
    request = next;
    publish(next);
  };
  const codeNow = () => map2d.diagnostics().code;

  /** Eine Datei ohne Koordinatensystem: den EPSG-Code erfragen. @returns {Promise<number|null>} */
  let answer = null;
  let queue = Promise.resolve();
  const ask = (file) => (queue = queue.then(() => new Promise((resolve) => {
    answer = resolve;
    present({ ask: true, name: file.name, box: file.box, corner: [file.box[0], file.box[1]].map((v) => formatNumber(v, { maximumFractionDigits: 2 })).join(' / '), code: '', error: '', suggestions: SUGGESTIONS.map((code) => ({ code, label: `EPSG:${code} · ${crsSync(code)?.name ?? (code === 2154 ? 'RGF93 / Lambert-93' : code === 31287 ? 'MGI / Austria Lambert' : '')}` })) });
  })));
  function answered(epsg) {
    const done = answer;
    answer = null;
    present(null);
    done?.(epsg);
  }
  /** Der gewählte Code muss die Datei an einen Ort auf der Erde legen. */
  async function confirm(code) {
    if (!request?.ask) return;
    const { box } = request;
    const epsg = Number(String(code).replace(/\D/g, ''));
    const crs = await crsFor(epsg).catch(() => null);
    if (!request?.ask) return;
    let error = crs ? '' : t('Unknown coordinate system EPSG:{code}.', { code: code || '–' });
    if (crs) {
      let area = null;
      try {
        area = transformBox(box, crs, crsSync(4326));
      } catch {
        /* Koordinaten ausserhalb des Systems */
      }
      if (!area || Math.abs(area[0]) > 180 || Math.abs(area[2]) > 180 || Math.abs(area[1]) > 90 || Math.abs(area[3]) > 90) error = t('The coordinates of the file do not fit EPSG:{code}.', { code: epsg });
    }
    if (error) present({ ...request, code: String(code), error });
    else answered(epsg);
  }

  async function arrived({ id, name, epsg, bbox }) {
    if (!bbox || request?.ask) return;
    if (!needsPrompt({ epsg, bbox }) || codeNow() === `EPSG:${epsg}`) {
      if (map2d.active) show(bbox);
      return;
    }
    const crs = await crsFor(epsg).catch(() => null);
    present({ id, name, epsg, bbox, swiss: inLv95(bbox), crsName: crs?.name && crs.name !== `EPSG:${epsg}` ? crs.name : '', current: codeNow() || t('Globe') });
  }

  /** Die Daten in der 2D-Karte zeigen; LV95/LV03 reichen nicht über die Schweiz hinaus. */
  function show(bbox) {
    if (outside(bbox) && /^EPSG:(2056|21781)$/.test(codeNow() ?? '')) map2d.choose('web-mercator');
    map2d.fitWgs84(bbox);
  }

  async function switchTo() {
    if (!request || request.ask) return;
    const { epsg, bbox } = request;
    present(null);
    viewer?.camera?.cancelFlight?.();
    if (await map2d.lookup(String(epsg))) map2d.fitWgs84(bbox);
    else toast(t('This projection cannot be shown: {error}', { error: `EPSG:${epsg}` }));
  }
  /** Die Daten als Datei in LV95 mit LN02-Höhen speichern (Export-Eigenschaften mit Vorgaben). */
  function transformFile() {
    const id = request?.id;
    keep();
    if (id) imports.exportEntry?.(id, { crs: '2056', heights: 'auto' });
  }
  function keep() {
    if (request?.ask) {
      answered(null);
      return;
    }
    const bbox = request?.bbox;
    present(null);
    if (bbox && map2d.active) show(bbox);
  }

  imports.setCrsAsker?.(ask);
  const off = imports.onArrival((entry) => void arrived(entry));
  const disconnect = connect({ switchImportProjection: () => void switchTo(), keepImportProjection: keep, transformImport: transformFile, confirmImportCrs: (code) => void confirm(code) });
  return {
    destroy() {
      off();
      imports.setCrsAsker?.(null);
      answer?.(null);
      disconnect?.();
      publish(null);
    },
  };
}
