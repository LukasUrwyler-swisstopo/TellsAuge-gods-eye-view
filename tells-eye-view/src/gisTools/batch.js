import { formatNumber, t, tn } from '../i18n/index.js';
import { DRAW_CLIP } from './clipAreas.js';
import { arrangeFields, helpOf } from './fieldGuide.js';
import { applyValues, quietContext, usable, valuesOf } from './hiddenTool.js';
import { initDsmDiffTool } from '../geoprocessing/dsmDiffTool.js';
import { dsmDiffForm } from '../ui/toolForms.js';

/**
 * @file Stapelverarbeitung (Batch) für die rechnenden Werkzeuge: ein Pop-up mit
 * einer Zeile je Lauf (Eingabe, Polygon, Angaben, Name) und darunter den
 * Einstellungen, die für alle Zeilen gelten (Environments, erweiterte Angaben).
 *
 * Jede Zeile ist eine eigene, unsichtbare Instanz desselben Werkzeugs: Sie zeigt
 * dessen Felder und rechnet mit dessen "Berechnen". Ein Stapel kann deshalb nie
 * anders rechnen als ein einzelner Lauf. Gerechnet wird der Reihe nach; ein
 * Fehler betrifft nur seine Zeile. Kartenausschnitt und Polygone gelten so, wie
 * sie beim Öffnen (oder bei "Listen neu lesen") waren: Die Karte bleibt während
 * der Rechnung frei.
 * @module gisTools/batch
 */

/** Werkzeuge mit Stapelverarbeitung: solche, die ohne Klick in die Karte rechnen. */
export const BATCH_TOOLS = Object.freeze(['dsm-diff', 'hillshade', 'slope-aspect', 'contours', 'zonal-stats', 'pc-dsm', 'pc-stats', 'raster-tin', 'pc-tin', 'pc-splat', 'pc-wire', 'pc-brep', 'dsm-quality', 'coregister', 'volume-error', 'change-areas', 'mass-balance', 'm3c2', 'pc-ground', 'raster-calc', 'viewshed', 'flow', 'buffer', 'clip', 'overlay', 'dissolve']);
export const MAX_ROWS = 100;

const isEnvironment = (field) => field.section === 'environment';
/** Gilt für alle Zeilen (unter der Tabelle) statt als Spalte. */
const isShared = (field) => isEnvironment(field) || Boolean(field.advanced) || field.id === 'transparency' || field.id.startsWith('style:');
/** Das Feld für das Clipping-Polygon (clipAreas.js). */
const isArea = (field) => field.id === 'area' || field.id === 'maskId' || Boolean(field.isArea);
const labelOf = (field) => (field?.options ? (field.options.find((option) => option.value === field.value)?.label ?? '') : typeof field?.value === 'boolean' ? (field.value ? t('yes') : t('no')) : String(field?.value ?? ''));

/** "12.5 m" → [12.5 als Text ohne Trennzeichen, "m"]; anderes null. */
function numberAndUnit(text) {
  const match = /^([+−-]?)([\d’'\s]+(?:[.,]\d+)?)\s*(m³|m²|km²|ha|km|m|°|%|Mio\. m³)?$/.exec(String(text).trim());
  return match && /\d/.test(match[2]) ? [`${match[1] === '−' || match[1] === '-' ? '-' : ''}${match[2].replace(/[’'\s]/g, '').replace(',', '.')}`, match[3] ?? ''] : null;
}

/** Die Kennzahlen aller Zeilen als CSV (Semikolon); einheitliche Einheiten stehen in der Kopfzeile. */
export function batchCsv(columns, rows) {
  const labels = [...new Set(rows.flatMap((row) => row.figures.map(({ label }) => label)))];
  const figures = labels.map((label) => {
    const texts = rows.map((row) => row.figures.find((entry) => entry.label === label)?.value ?? '');
    const parts = texts.map((text) => (text === '' ? ['', null] : numberAndUnit(text)));
    const units = new Set(parts.filter((part) => part && part[1] !== null).map((part) => part?.[1]));
    const plain = parts.every(Boolean) && units.size === 1;
    const [unit] = units;
    return { head: plain && unit ? `${label} (${unit})` : label, cells: plain ? parts.map(([value]) => value) : texts };
  });
  const quote = (value) => `"${String(value).replaceAll('"', '""')}"`;
  const lines = [
    [t('Row'), ...columns.map(({ label }) => label), t('Status'), t('Output', { context: 'batch' }), ...figures.map(({ head }) => head)],
    ...rows.map((row, i) => [i + 1, ...columns.map(({ id }) => row.inputs[id] ?? ''), row.statusText, row.outputs.join(' | '), ...figures.map(({ cells }) => cells[i])]),
  ];
  return `\uFEFF${lines.map((line) => line.map(quote).join(';')).join('\r\n')}\r\n`;
}

/** Die DSM-Differenz (eigener Rahmen) in der Form der übrigen Werkzeuge. */
export function createDiffTool(ctx) {
  let actions = null;
  let moved = () => {};
  const listener = (run) => {
    moved = run;
    return () => {};
  };
  const tool = initDsmDiffTool({
    viewer: { camera: { moveEnd: { addEventListener: listener }, flyTo() {} } },
    dataManager: ctx.dataManager,
    map2d: { active: true, viewExtent: () => ctx.area() },
    annotations: ctx.annotations,
    index: ctx.index,
    fetchImpl: ctx.fetchImpl,
    publish: (view) => ctx.publish('dsm-diff', dsmDiffForm(view)),
    connect: (next) => {
      actions = next;
      return () => {};
    },
  });
  return {
    open: () => tool.open(),
    // Nach dem Öffnen ist die Liste schon gelesen; später liest sie die "Kartenbewegung" neu.
    refresh: () => moved(),
    field: (id, value) => actions.setDsmDiff({ [id === 'name' ? 'outputName' : id]: value }),
    action: (id) => (id === 'compute' ? actions.computeDsmDiff() : id === 'cancel' ? actions.cancelDsmDiff() : undefined),
    close: () => tool.destroy(),
  };
}

/**
 * @param {object} options
 * @param {object} options.ctx Werkzeug-Kontext (gisTools/index.js)
 * @param {Record<string, (ctx: object) => object>} options.factories Werkzeug-Id → Erzeuger
 * @param {(view: object|null) => void} options.publish
 */
export function createBatch({ ctx, factories, publish }) {
  const make = { 'dsm-diff': createDiffTool, ...factories };
  let session = null;
  let serial = 0;
  let queued = false;

  /** Viele Meldungen der Zeilen ergeben ein Bild. */
  function schedule() {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      present();
    });
  }

  const fieldsOf = (row) => (row.view?.fields ?? []).filter(usable);
  const fieldOf = (row, id) => fieldsOf(row).find((field) => field.id === id) ?? null;
  const mainOf = (row) => arrangeFields(session.toolId, fieldsOf(row).filter((field) => !isShared(field)), { sections: true });
  /** Spalten: die Felder aller Zeilen, jedes neue hinter seinem Vorgänger. */
  function columnsOf(forms) {
    const columns = [];
    for (const fields of forms)
      fields.forEach((field, i) => {
        if (columns.some(({ id }) => id === field.id)) return;
        const at = i ? columns.findIndex(({ id }) => id === fields[i - 1].id) + 1 : 0;
        columns.splice(at, 0, { id: field.id, label: field.label, title: field.title ?? '', type: field.type, many: field.type === 'select' && field.options?.length > 1, wide: field.id === 'name' || Boolean(field.pick) || isArea(field) });
      });
    return columns;
  }
  /** Gemeinsame Felder; ihr Hinweis steht wie die Erklärung im Infotext (sie stehen nebeneinander). */
  const sharedFields = () => {
    const seen = new Map();
    for (const row of session.rows) for (const field of fieldsOf(row)) if (isShared(field) && !seen.has(field.id)) seen.set(field.id, { ...field, title: [helpOf(session.toolId, field), field.hint].filter(Boolean).join('\n'), hint: '' });
    return [...seen.values()];
  };
  /** Name des gewählten Polygons einer Zeile, oder ''. */
  const polygonOf = (row) => {
    const field = fieldsOf(row).find(isArea);
    return field?.options.find((option) => option.value === field.value && option.group)?.label ?? '';
  };
  const statusText = (row) => ({ idle: t('open', { context: 'batch' }), waiting: t('waiting'), busy: t('calculating'), ok: t('done', { context: 'batch' }), error: t('failed', { context: 'batch' }) })[row.status];

  /** Erklärt, weshalb eine Zeile nicht rechnen kann. */
  const problemOf = (row) => fieldsOf(row).map((field) => field.warning).find(Boolean) || (row.view?.message?.kind !== 'ok' && row.view?.message?.text) || t('Input missing: choose a value in every column.');

  function present() {
    if (!session) {
      publish(null);
      return;
    }
    const forms = session.rows.map(mainOf);
    const shared = sharedFields();
    const open = session.rows.filter((row) => row.status !== 'ok').length;
    const failed = session.rows.filter((row) => row.status === 'error').length;
    publish({
      open: true,
      toolId: session.toolId,
      columns: columnsOf(forms),
      rows: session.rows.map((row, i) => ({
        id: row.id,
        cells: Object.fromEntries(forms[i].filter((field) => field.value !== undefined).map((field) => [field.id, { ...field, options: field.options?.filter((option) => option.value !== DRAW_CLIP && !option.hidden) }])),
        loading: row.loading,
        status: row.status,
        statusText: statusText(row),
        progress: row.status === 'busy' ? row.view?.progress ?? null : null,
        message: row.message,
        warn: row.warn,
        outputs: row.outputs,
        report: Boolean(row.view?.report),
      })),
      environment: [
        ...shared.filter(isEnvironment).map(({ section: _section, ...field }) => field),
        { id: 'batch:prefix', type: 'text', lazy: true, label: t('Text in front of every output name'), title: t('E.g. the project or the date. It is put in front of the name of every result.'), value: session.prefix, placeholder: t('none', { context: 'batch' }) },
      ],
      settings: shared.filter((field) => !isEnvironment(field)),
      busy: session.busy,
      pending: open,
      done: session.rows.length - open,
      failed,
      full: session.rows.length >= MAX_ROWS,
      hasFigures: session.rows.some((row) => row.status === 'ok' && row.view?.rows?.length),
    });
  }

  /** Ein Name, den es in diesem Stapel noch nicht gibt; ohne eigenen Namen mit dem Polygon. */
  function nameFor(row, name) {
    const polygon = row.named ? '' : polygonOf(row);
    const base = `${session.prefix}${name}${polygon && !name.includes(polygon) ? ` · ${polygon}` : ''}`;
    let unique = base;
    for (let n = 2; session.names.has(unique); n += 1) unique = `${base} (${n})`;
    session.names.add(unique);
    row.outputs.push(unique);
    return unique;
  }

  function addRow(values = [], at = session.rows.length) {
    const own = session;
    const row = { id: (serial += 1), view: null, status: 'idle', message: '', warn: false, outputs: [], loading: true, named: false, settle: null, groups: new Map() };
    const put = (value) => ({ value, enumerable: true });
    row.tool = make[own.toolId](
      Object.create(quietContext(ctx, own), {
        publish: put((_id, view) => {
          row.view = view;
          if (!view?.busy) row.settle?.();
          if (session === own) schedule();
        }),
        addAnalysisResult: put((result) => {
          if (!result.group) return ctx.addAnalysisResult({ ...result, name: nameFor(row, result.name) });
          // Mehrere Teile eines Laufs (TIN und Raster) teilen sich einen Gruppennamen.
          if (!row.groups.has(result.group.id)) row.groups.set(result.group.id, nameFor(row, result.group.name));
          return ctx.addAnalysisResult({ ...result, group: { ...result.group, name: row.groups.get(result.group.id) } });
        }),
        addFeatureLayer: put((layer) => ctx.addFeatureLayer({ ...layer, name: nameFor(row, layer.name) })),
        addDsmDiff: put((result, options) => ctx.addDsmDiff(result, { ...options, name: nameFor(row, options.name) })),
      }),
    );
    own.rows.splice(at, 0, row);
    row.ready = (async () => {
      try {
        await row.tool.open();
        await row.tool.refresh?.();
      } catch (error) {
        console.warn('[Batch] sources failed:', error);
      }
      if (session !== own || !own.rows.includes(row)) return;
      applyValues(row.tool, () => row.view?.fields, values);
      row.loading = false;
      schedule();
    })();
    return row;
  }

  const touch = (row) => {
    row.status = 'idle';
    row.message = '';
    row.warn = false;
    row.outputs = [];
  };
  function removeRow(row) {
    session.rows = session.rows.filter((entry) => entry !== row);
    row.tool.close();
  }

  function setCell(row, id, value) {
    row.tool.field(id, value);
    if (id === 'name') row.named = Boolean(String(value).trim());
    touch(row);
  }

  /** Vergleich zweier Zeilen ohne die Spalte `except` und den Namen. */
  const signature = (row, except) => JSON.stringify(mainOf(row).filter(({ id }) => id !== except && id !== 'name').map(({ id, value }) => [id, value]));

  /**
   * Je gewähltem Wert der Spalte eine Zeile: fehlende kommen dazu, Zeilen mit abgewählten
   * Werten fallen weg. `combine`: jeder neue Wert mit jeder vorhandenen Zeile.
   */
  function fillColumn({ column, values, combine = false }) {
    const rows = session.rows.filter((row) => !row.loading);
    if (!values.length || !rows.length) return;
    const used = new Set(rows.map((row) => fieldOf(row, column)?.value));
    const bases = combine ? [...new Map(rows.map((row) => [signature(row, column), row])).values()] : [rows.at(-1)];
    const copies = bases.map((row) => valuesOf(row.view.fields));
    const have = new Set(rows.map((row) => `${signature(row, column)}|${fieldOf(row, column)?.value}`));
    const keys = bases.map((row) => signature(row, column));
    let cut = false;
    for (const value of values)
      copies.forEach((copy, i) => {
        if (combine ? have.has(`${keys[i]}|${value}`) : used.has(value)) return;
        // Zeilen mit abgewähltem Wert zählen nicht mehr.
        if (session.rows.filter((row) => row.loading || values.includes(fieldOf(row, column)?.value)).length >= MAX_ROWS) {
          cut = true;
          return;
        }
        // Die Spalte zuerst: Eine neue Eingabe setzt abhängige Angaben zurück.
        addRow([[column, value], ...copy.filter(([id]) => id !== column)]);
      });
    for (const row of rows) if (!values.includes(fieldOf(row, column)?.value)) removeRow(row);
    if (cut) ctx.toast(t('A batch has at most {n} rows.', { n: MAX_ROWS }));
  }

  async function runRow(row) {
    const own = session;
    await row.ready;
    if (session !== own) return;
    const button = row.view?.actions?.find(({ id }) => id === 'compute');
    if (!button || button.disabled) {
      Object.assign(row, { status: 'error', message: problemOf(row) });
      return;
    }
    Object.assign(row, { status: 'busy', message: '', warn: false, outputs: [] });
    row.groups.clear();
    // Die DSM-Differenz legt ihr Ergebnis selbst ab: ihr Name steht vorher fest.
    if (own.toolId === 'dsm-diff') row.tool.field('name', nameFor(row, String(fieldOf(row, 'name')?.value ?? 'DSM-DIFF')));
    present();
    const running = row.tool.action('compute');
    if (running?.then) await running;
    else if (row.view?.busy) await new Promise((resolve) => (row.settle = resolve));
    row.settle = null;
    // Die letzte Meldung kommt mit dem Ende des Laufs.
    await Promise.resolve();
    if (session !== own) return;
    const message = row.view?.message ?? null;
    row.named = false;
    if (own.stop) touch(row);
    else if (message?.kind === 'error' || !(row.outputs.length || row.view?.rows?.length)) Object.assign(row, { status: 'error', message: message?.text || t('No result.'), outputs: [] });
    else Object.assign(row, { status: 'ok', warn: message?.kind === 'warn', message: message?.kind === 'warn' ? message.text : '' });
  }

  async function run() {
    const own = session;
    if (own.busy || !own.rows.length) return;
    const open = own.rows.filter((row) => row.status !== 'ok');
    const list = open.length ? open : [...own.rows];
    own.busy = true;
    own.stop = false;
    for (const row of list) {
      touch(row);
      row.status = 'waiting';
    }
    present();
    for (const row of list) {
      if (own.stop || session !== own) break;
      own.current = row;
      try {
        await runRow(row);
      } catch (error) {
        console.warn('[Batch] row failed:', error);
        Object.assign(row, { status: 'error', message: error?.message || String(error) });
      }
      if (session === own) present();
    }
    if (session !== own) return;
    for (const row of own.rows) if (row.status === 'waiting') row.status = 'idle';
    Object.assign(own, { busy: false, current: null });
    present();
    const [ok, failed] = ['ok', 'error'].map((status) => list.filter((row) => row.status === status).length);
    if (!own.stop) ctx.toast(failed ? t('Batch finished: {ok} rows done, {failed} failed.', { ok: formatNumber(ok), failed: formatNumber(failed) }) : tn(ok, 'Batch finished: {count} row done.', 'Batch finished: {count} rows done.'));
  }

  /** Kartenausschnitt, Polygone und Eingaben neu lesen; die Angaben der Zeilen bleiben. */
  async function reread() {
    const own = session;
    const values = new Map(own.rows.map((row) => [row, valuesOf(row.view?.fields)]));
    freeze(own);
    await Promise.all(
      own.rows.map(async (row) => {
        await row.ready;
        await row.tool.refresh?.();
        for (const [id, value] of values.get(row)) if (session === own && isArea(fieldOf(row, id) ?? {}) && fieldOf(row, id).value !== value) row.tool.field(id, value);
      }),
    );
    if (session === own) present();
  }
  function freeze(own) {
    own.area = ctx.area();
    own.areas = [...(ctx.annotations?.list?.() ?? [])];
  }

  function exportFigures() {
    const rows = session.rows.map((row, i) => ({
      figures: row.status === 'ok' ? (row.view?.rows ?? []).map(({ label, value }) => ({ label, value })) : [],
      inputs: Object.fromEntries(mainOf(row).map((field) => [field.id, labelOf(field)])),
      statusText: `${statusText(row)}${row.message ? `: ${row.message}` : ''}`,
      outputs: row.outputs,
      i,
    }));
    const csv = batchCsv(columnsOf(session.rows.map(mainOf)).filter(({ id }) => id !== 'name'), rows);
    ctx.requestExport({ kind: 'files', title: t('Batch processing'), baseName: `batch_${session.toolId}`, bbox: null, files: async (name) => [{ name: `${name || `batch_${session?.toolId ?? ''}`}.csv`, bytes: new TextEncoder().encode(csv), type: 'text/csv' }] });
  }

  function close() {
    const own = session;
    session = null;
    if (own) {
      own.stop = true;
      for (const row of own.rows) row.tool.close();
    }
    present();
  }

  const rowById = (id) => session?.rows.find((row) => row.id === id) ?? null;
  const ACTIONS = {
    add: () => session.rows.length < MAX_ROWS && addRow(valuesOf(session.rows.at(-1)?.view?.fields)),
    copy: (id) => rowById(id) && session.rows.length < MAX_ROWS && addRow(valuesOf(rowById(id).view?.fields), session.rows.indexOf(rowById(id)) + 1),
    remove: (id) => rowById(id) && session.rows.length > 1 && removeRow(rowById(id)),
    /** Den Wert der ersten Zeile in alle übrigen schreiben. */
    fillDown: (column) => {
      const value = fieldOf(session.rows[0], column)?.value;
      if (value !== undefined && value !== null) for (const row of session.rows.slice(1)) if (fieldOf(row, column)?.value !== value) setCell(row, column, value);
    },
    fillColumn,
    reread,
    report: (id) => rowById(id)?.tool.action('reportPdf'),
  };

  return {
    /** Öffnen mit den Angaben des Werkzeugs (`fields` seines Formulars) in der ersten Zeile. */
    open(toolId, fields = []) {
      if (!make[toolId] || !BATCH_TOOLS.includes(toolId)) return;
      if (session?.busy) {
        ctx.toast(t('A batch is still running: wait for it or cancel it.'));
        return;
      }
      close();
      session = { toolId, rows: [], busy: false, stop: false, current: null, prefix: '', names: new Set(), area: null, areas: [] };
      freeze(session);
      addRow(valuesOf(fields));
      present();
    },
    close,
    cell(rowId, id, value) {
      const row = rowById(rowId);
      if (!row || session.busy) return;
      setCell(row, id, value);
      present();
    },
    shared(id, value) {
      if (!session || session.busy) return;
      if (id === 'batch:prefix') session.prefix = String(value).slice(0, 60);
      else for (const row of session.rows) row.tool.field(id, value);
      for (const row of session.rows) touch(row);
      present();
    },
    action(id, payload) {
      if (!session) return undefined;
      if (id === 'close') return close();
      if (id === 'csv') return exportFigures();
      if (id === 'cancel') {
        session.stop = true;
        session.current?.tool.action('cancel');
        session.current?.settle?.();
        return undefined;
      }
      if (session.busy) return undefined;
      if (id === 'run') return run();
      const result = ACTIONS[id]?.(payload);
      present();
      return result;
    },
    get session() {
      return session;
    },
  };
}
