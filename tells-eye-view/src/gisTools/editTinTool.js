import { crsSync } from '../data/crsRegistry.js';
import { formatNumber, msg, t } from '../i18n/index.js';
import { ANALYSIS_LAYER_ID } from './analysisLayer.js';
import { advanced, numberOrNull } from './environment.js';
import { crsText } from './rasterTools.js';
import { buffersOf, connectTinWorker } from './tinSession.js';
import { tinInfo, tinRows } from './tinFields.js';
import { EDIT_ROLES, TYPED, additionsAbout, createTinAdditions, reportText } from './tinInputs.js';

/**
 * @file Ribbon ▸ Create/Edit Features ▸ Edit TIN: ein TIN aus dem Contents Pane mit Punkten,
 * Bruchkanten und Polygonen bearbeiten, wie "Edit TIN" und der TIN-Editor in
 * ArcGIS Pro (hart/weich; Replace, Erase, Clip, Tag-Werte). Linien, Punkte und Polygone sind
 * einzeln oder zusammen wählbar (tinInputs.js) und gelten als ein Schritt. Rechnung: tinEdit.js
 * im Worker; das Höhenraster des TIN folgt. Rückgängig und Wiederholen je TIN.
 * @module gisTools/editTinTool
 */

const ID = 'edit-tin';
/** Speicher für frühere Stände (Bytes); der letzte bleibt immer. */
const UNDO_BYTES = 512 * 1024 * 1024;

const EXTENDS = new Set(['mass-points', 'line', 'outline', 'replace']);
const DEFAULTS = Object.freeze({ tinId: null, step: '', extend: false });
const count = (value) => formatNumber(value, { maximumFractionDigits: 0 });
const bytesOf = (tin) => buffersOf(tin).reduce((sum, buffer) => sum + buffer.byteLength, 0);

export function createEditTinTool(ctx, { createWorker = () => new Worker(new URL('./tin.worker.js', import.meta.url), { type: 'module' }) } = {}) {
  let state = null;
  let job = null;
  let offs = [];
  /** Eingaben, die "Rückgängig" wieder gewählt hat. */
  let offered = [];
  /** Je TIN frühere und zurückgenommene Stände mit ihren Eingaben: {tin, info, method, used}. Bleibt, wenn das Werkzeug zugeht. */
  const history = new Map();
  const layer = () => ctx.dataManager?.layers?.get(ANALYSIS_LAYER_ID)?.module ?? null;
  const tins = () => layer()?.tins?.() ?? [];
  const tinOf = () => {
    const list = tins();
    return list.find(({ id }) => id === state.tinId) ?? list[0] ?? null;
  };
  const additions = createTinAdditions(ctx, ID, () => state && !job && present(), { roles: EDIT_ROLES, heading: msg('Improve the TIN'), typeAlways: true });

  function present() {
    if (!state) {
      ctx.annotations?.release?.(ID);
      ctx.publish(ID, { open: false, icon: 'edit', startLabel: t('Edit TIN') });
      return;
    }
    const list = tins();
    const tin = tinOf();
    // Zuerst: Verschwundene Layer fallen dabei weg.
    const fields = additions.fields();
    state.tinId = tin?.id ?? null;
    const kinds = additions.kinds();
    const any = (set) => [...set].some((kind) => kinds.has(kind));
    const steps = tin && history.get(tin.id);
    const busy = Boolean(job);
    const plain = (id, label, hint = '', placeholder = '–') => ({ id, type: 'text', lazy: true, label, value: state[id], placeholder, hint });
    ctx.publish(ID, {
      open: true,
      note: t('Changes a TIN of the Contents Pane with points, breaklines and polygons. The height raster of the TIN follows; every step can be undone.'),
      fields: [
        { id: 'tin', type: 'select', label: t('TIN to edit'), value: state.tinId, options: list.map(({ id, name }) => ({ value: id, label: name })), hint: list.length ? '' : t('No visible TIN: create one with "TIN" in the DEM raster or DEM point cloud tools.') },
        ...fields,
        // Erweitert (Abschnitt "Erweiterte Einstellungen").
        ...(any(EXTENDS) ? [advanced({ id: 'extend', type: 'check', label: t('Extend the TIN beyond its edge'), value: state.extend }, false)] : []),
        ...(any(TYPED) ? [advanced(plain('step', t('Largest distance of the nodes along the line (m)'), '', t('only its vertices')), '')] : []),
      ],
      busy,
      progress: null,
      message: state.message,
      rows: state.rows,
      actions: [
        { id: 'close', label: t('Close') },
        ...(busy ? [{ id: 'cancel', label: t('Cancel') }] : []),
        { id: 'undo', label: t('Undo'), disabled: busy || !steps?.undo.length },
        { id: 'redo', label: t('Redo'), disabled: busy || !steps?.redo.length },
        { id: 'compute', label: t('Apply'), primary: true, disabled: busy || additions.isDrawing() || !tin || !kinds.size },
      ],
    });
  }

  function cancel() {
    job?.controller.abort();
    job?.link?.close();
    job = null;
  }

  /** Einen Auftrag im Worker ausführen; `done(result)` nur, wenn er noch gilt. */
  async function run(task, payload, done) {
    cancel();
    const own = { controller: new AbortController(), link: null };
    job = own;
    state.message = { kind: 'info', text: t('Editing the TIN …') };
    state.rows = null;
    present();
    try {
      own.link = connectTinWorker(createWorker, { signal: own.controller.signal });
      const result = await own.link.run(task, payload);
      if (job === own && state) done(result);
    } catch (error) {
      if (error?.name !== 'AbortError' && state) state.message = { kind: 'error', text: error?.message || String(error) };
    } finally {
      own.link?.close();
      if (job === own) job = null;
      if (state) present();
    }
  }

  /** Eingaben prüfen; wirft mit Text. */
  function editsFor(tin) {
    const step = numberOrNull(state.step);
    if (state.step.trim() && !(step > 0)) throw new Error(t('Thresholds: numbers greater than zero, or leave the field empty.'));
    const crs = crsSync(tin.epsg);
    if (!crs) throw new Error(t('Unknown coordinate system EPSG:{code}.', { code: tin.epsg }));
    const edits = additions.edits((lon, lat) => crs.forward(lon, lat));
    if (!edits.length) throw new Error(t('Choose or draw a geometry first.'));
    for (const { op } of edits) Object.assign(op, { extend: EXTENDS.has(op.kind) && state.extend, step: step ?? 0 });
    return edits;
  }

  /** Den bisherigen Stand merken; ältere fallen weg, wenn der Speicher knapp wird. */
  function remember(id, step) {
    const entry = history.get(id) ?? { undo: [], redo: [] };
    entry.undo.push(step);
    entry.redo = [];
    let bytes = 0;
    for (let i = entry.undo.length - 1; i >= 0; i -= 1) {
      bytes += bytesOf(entry.undo[i].tin);
      if (bytes > UNDO_BYTES && i < entry.undo.length - 1) {
        entry.undo.splice(0, i + 1);
        break;
      }
    }
    history.set(id, entry);
  }
  const stepOf = (id) => {
    const { tin, info, method } = layer().getResultById(id);
    return { tin, info, method };
  };
  const frameOf = ({ grid }) => grid && { originX: grid.originX, originY: grid.originY, width: grid.width, height: grid.height, res: grid.res };

  async function compute() {
    const tin = tinOf();
    if (!tin) return undefined;
    let edits;
    try {
      edits = editsFor(tin);
    } catch (error) {
      state.message = { kind: 'error', text: error.message };
      present();
      return undefined;
    }
    const used = additions.chosen();
    return run('edit', { tin: tin.tin, edits: edits.map(({ op }) => op), grid: frameOf(tin) }, ({ tin: next, reports, stats, grid }) => {
      const text = edits.map(({ name }, i) => (edits.length > 1 ? `${name}: ` : '') + reportText(reports[i])).join(' – ');
      if (!reports.some(({ done }) => done)) {
        state.message = { kind: 'warn', text: `${t('The TIN was not changed.')} ${text}` };
        return;
      }
      if (!stats.faces) {
        state.message = { kind: 'warn', text: t('Nothing would be left of the TIN; it was not changed.') };
        return;
      }
      const before = stepOf(tin.id);
      // Angewendet ist angewendet: Ein zweiter Klick soll nicht nochmals absenken.
      remember(tin.id, { ...before, used });
      additions.drop(used);
      const { rows, texts } = additionsAbout(edits, reports);
      layer().replaceTin(tin.id, { tin: next, grid, info: tinInfo(stats), method: [before.method, ...texts].filter(Boolean).join(' · ') });
      state.message = { kind: reports.some(({ done, noHeight, outside, failed }) => !done || noHeight || outside || failed) ? 'warn' : 'ok', text };
      state.rows = [
        ...rows,
        ...tinRows(stats),
        { label: t('Hard edges'), value: count(stats.hard) },
        { label: t('Soft edges'), value: count(stats.soft) },
        ...(tin.grid ? [{ label: t('Height raster'), value: grid ? t('updated') : t('not updated: too many cells') }] : []),
        { label: t('Reference system'), value: crsText(tin.epsg) },
      ];
    });
  }

  function travel(from, to) {
    const tin = tinOf();
    const entry = tin && history.get(tin.id);
    const step = entry?.[from].at(-1);
    if (!step) return undefined;
    const apply = (grid) => {
      const { used, ...before } = entry[from].pop();
      entry[to].push({ ...stepOf(tin.id), used });
      layer().replaceTin(tin.id, { ...before, grid });
      // Zurückgenommenes lässt sich ändern und nochmals anwenden.
      additions.drop(offered);
      offered = from === 'undo' ? used : [];
      additions.restore(offered);
      state.message = { kind: 'ok', text: from === 'undo' ? t('Last change undone.') : t('Change restored.') };
      state.rows = null;
    };
    if (tin.grid) return run('raster', { tin: step.tin, grid: frameOf(tin) }, apply);
    apply(null);
    present();
    return undefined;
  }

  return {
    id: ID,
    /** Karte bewegt: die Listen hängen nur vom Contents Pane ab. */
    refresh: () => undefined,
    open() {
      state ||= { ...DEFAULTS, message: null, rows: null };
      if (!offs.length) {
        const watch = () => {
          for (const id of history.keys()) if (!layer()?.getResultById?.(id)) history.delete(id);
          if (state && !job) present();
        };
        offs = [layer()?.subscribe?.(watch)].filter((off) => typeof off === 'function');
      }
      additions.open();
      present();
    },
    close() {
      cancel();
      additions.close();
      for (const off of offs) off();
      offs = [];
      state = null;
      present();
    },
    get isOpen() {
      return Boolean(state);
    },
    field(id, value) {
      if (!state) return;
      if (id === 'tin') state.tinId = value;
      else if (id === 'extend') state.extend = Boolean(value);
      else if (id === 'step') state.step = String(value).slice(0, 20);
      else additions.set(id, value);
      state.message = null;
      present();
    },
    action(id) {
      if (id === 'compute') return compute();
      if (id === 'undo') return travel('undo', 'redo');
      if (id === 'redo') return travel('redo', 'undo');
      if (id === 'cancel') {
        cancel();
        state.message = null;
        present();
      } else if (id === 'close') this.close();
      return undefined;
    },
    present: () => {
      if (!job) present();
    },
  };
}
