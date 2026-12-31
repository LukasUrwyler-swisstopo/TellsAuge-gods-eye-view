import { pngBytes } from '../export/svgTools.js';
import { formatNumber, msg, t, tn } from '../i18n/index.js';
import { FIELD_TYPES, cellText, cleanField, coerce, fieldNameError, isEmpty, isNumberType, numberStats, typeText, typed, valueCounts } from './attributes.js';
import { FUNCTION_NAMES, compileExpression } from './expression.js';
import { buildChart, chartCsv, chartSvg } from './charts.js';
import { kindOf } from './geometry.js';
import { VIRTUAL_FIELDS, fieldValue } from './style.js';

/**
 * @file Ribbon ▸ Attributtabelle: die Tabelle eines Vektor-Layers als eigenes
 * Register (ui/views/workspace/AttributeTableDocument.vue) und die Formulare
 * im Bereich "Werkzeuge": Feld hinzufügen, bearbeiten, berechnen, Statistik.
 *
 * Geändert wird nur der Hub (featureHub.js). Ist der Layer in Bearbeitung,
 * laufen die Änderungen über dessen Verlauf (editController.js), sonst über
 * einen eigenen je Layer.
 * @module features/attributeController
 */

export const ATTRIBUTE_PANES = Object.freeze(['attribute-table', 'add-field', 'edit-field', 'calculate-field', 'field-statistics']);
export const TABLE_TAB = 'attribute-table';
/** Register "Grafik - LAYER" (Visualize Statistics). */
export const CHART_TAB = 'attribute-chart';
const MAX_CHART_FIELDS = 6;
const tabId = (layerId) => `${TABLE_TAB}:${layerId}`;
const HISTORY = 50;
const BINS = 16;
const MAX_GROUPS = 100;
const MAX_VALUES = 20;

const TEMPLATES = Object.freeze([
  ['round($area, 1)', msg('Area in m²')],
  ['round($area / 10000, 4)', msg('Area in hectares')],
  ['round($length, 2)', msg('Length / perimeter in m')],
  ['round($length / 1000, 3)', msg('Length / perimeter in km')],
  ['round($x, 2)', msg('Easting LV95 (E) of the centre')],
  ['round($y, 2)', msg('Northing LV95 (N) of the centre')],
  ['$id', msg('Running number')],
  ['"Nr. " & $id', msg('Text with a running number')],
  ['if($area > 1000, "large", "small")', msg('Condition: large or small')],
]);
const VALUES = Object.freeze([
  ['$area', msg('Area (m²)')], ['$length', msg('Length / perimeter (m)')], ['$x', msg('Easting LV95 (E)')], ['$y', msg('Northing LV95 (N)')],
  ['$lon', msg('Longitude (°)')], ['$lat', msg('Latitude (°)')], ['$vertices', msg('Number of vertices')], ['$id', msg('Running number')], ['$name', msg('Name')],
]);

const number = (value) => formatNumber(value, { maximumFractionDigits: Math.abs(value) >= 1000 ? 2 : 4 });

/** Histogramm der Werte als SVG (nur aus Zahlen gebaut). */
export function histogramSvg(values, { min, max }) {
  if (values.length < 2 || min === max) return '';
  const counts = new Array(BINS).fill(0);
  for (const value of values) counts[Math.min(BINS - 1, Math.floor(((value - min) / (max - min)) * BINS))] += 1;
  const [w, h, base] = [320, 120, 100];
  const top = Math.max(...counts);
  const step = w / BINS;
  const bars = counts
    .map((count, i) => {
      const height = (count / top) * (base - 6);
      const from = min + ((max - min) * i) / BINS;
      const label = `${number(from)} – ${number(from + (max - min) / BINS)}: ${formatNumber(count)}`;
      return `<rect x="${(i * step + 1).toFixed(1)}" y="${(base - height).toFixed(1)}" width="${(step - 2).toFixed(1)}" height="${height.toFixed(1)}" fill="#4e9ee6"><title>${label}</title></rect>`;
    })
    .join('');
  const text = (x, anchor, value) => `<text x="${x}" y="115" text-anchor="${anchor}" fill="currentColor" font-size="10">${number(value)}</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="100%" role="img"><line x1="0" x2="${w}" y1="${base}" y2="${base}" stroke="#5d6673"/>${bars}${text(0, 'start', min)}${text(w, 'end', max)}</svg>`;
}

/**
 * @param {object} options
 * @param {object} options.hub featureHub.js
 * @param {object} options.editor editController.js (`session`, `commitTo`, `undo`, `redo`)
 * @param {object} options.workspace Register-Store (stores/workspace.js)
 * @param {(view: object) => void} options.publish
 * @param {(actions: object) => () => void} options.connect
 * @param {(descriptor: object) => void} [options.requestExport]
 */
export function initAttributeTables({ hub, editor, workspace, publish, connect, requestExport = () => {} }) {
  /** Offene Tabellen: Layer-Id → { message, revision }. */
  const open = new Map();
  /** Eigener Verlauf je Layer (ohne Editier-Sitzung). */
  const histories = new Map();
  let destroyed = false;
  const blankField = () => ({ name: '', type: 'text', length: 255, precision: 10, scale: 2, value: '' });
  const forms = {
    layer: '',
    add: blankField(),
    edit: { field: '', name: '', type: 'text', length: 255, precision: 10, scale: 2, for: null },
    calc: { field: '', expression: '', selected: false },
    stats: { field: '', group: '', selected: false },
    // Grafik: gewählte Felder (auch per Ctrl+Klick auf Spaltenköpfe der Tabelle).
    chart: { fields: [], type: 'auto', group: '', stat: 'mean', selected: false },
    messages: {},
  };
  let chartOpen = false;

  const say = (pane, kind, text) => {
    forms.messages = { [pane]: { kind, text } };
  };

  // ── Layer-Wahl ──
  const layers = () => hub.layers();
  /** Der Layer der Formulare: gewählt, sonst der der vordersten Tabelle, der editierte, der erste. */
  function layerId() {
    const ids = layers().map((layer) => layer.id);
    if (!ids.includes(forms.layer)) forms.layer = [editor.session?.layerId, ...open.keys(), ids[0]].find((id) => ids.includes(id)) ?? '';
    return forms.layer;
  }
  const layerField = (editable = false) => {
    const list = layers();
    return {
      id: 'layer',
      type: 'select',
      label: t('Vector layer'),
      value: layerId(),
      options: list.map((layer) => ({ value: layer.id, label: hub.nameOf(layer) })),
      hint: !list.length
        ? t('There is no vector layer yet: "Create new Feature" makes one, or add a file with "Add Data".')
        : editable && !writable(layerId())
          ? t('This result is read-only. "Start Editing" makes a copy you can edit.')
          : '',
    };
  };
  const writable = (id) => hub.canEdit(id);
  const defsOf = (id) => hub.fieldDefs(id);
  const defOf = (id, name) => defsOf(id).find((def) => def.name === name) ?? null;
  const fieldOption = (def) => ({ value: def.name, label: `${def.name} (${typeText(def)})` });
  /** Berechnete Felder, die es für die Geometrien des Layers gibt. */
  function virtualFields(id) {
    const kinds = new Set(hub.featuresOf(id).map((feature) => kindOf(feature.geometry)));
    return ['@name', ...(kinds.has('polygon') ? ['@area'] : []), ...(kinds.has('polygon') || kinds.has('line') ? ['@length'] : [])];
  }

  // ── Ändern und Verlauf ──
  function historyOf(id) {
    const entry = histories.get(id);
    if (entry) {
      // Anderswo geändert (Editieren, Zeichnen): der Verlauf passt nicht mehr.
      if (entry.after === hub.featuresOf(id)) return entry;
      histories.delete(id);
    }
    return { undo: [], redo: [] };
  }
  function commit(id, next, change = {}) {
    if (editor.commitTo(id, next, change)) return;
    const history = historyOf(id);
    const undo = [...history.undo, hub.snapshot(id)].slice(-HISTORY);
    hub.replaceFeatures(id, next, change);
    histories.set(id, { undo, redo: [], after: hub.featuresOf(id) });
  }
  function step(id, from, to) {
    if (editor.session?.layerId === id) return from === 'undo' ? editor.undo() : editor.redo();
    const history = historyOf(id);
    if (!history[from].length) return undefined;
    const now = hub.snapshot(id);
    const entry = history[from].at(-1);
    hub.restore(id, entry);
    histories.set(id, { ...history, [from]: history[from].slice(0, -1), [to]: [...history[to], now], after: hub.featuresOf(id) });
    return present();
  }
  /** Vollständige Feldliste; nur festgelegte Typen bleiben festgelegt. */
  const fieldList = (id) => defsOf(id).map(({ typed: fixed, name, ...def }) => (fixed ? { name, ...def } : { name }));

  // ── Formulare ──
  /** `open`: alle Feldtypen offen untereinander statt im Dropdown ("Add Field", Vorgabe von Lukas, 2026-12-28). */
  function typeFields(form, { open: listed = false } = {}) {
    return [
      { id: 'type', type: listed ? 'segmented' : 'select', label: t('Field type'), value: form.type, options: Object.entries(FIELD_TYPES).map(([value, { label, note }]) => ({ value, label: t(label), title: t(note) })), hint: t(FIELD_TYPES[form.type].note) },
      ...(form.type === 'text' ? [{ id: 'length', type: 'number', label: t('Length (characters)'), value: form.length, min: 1, max: 10_000, step: 1 }] : []),
      ...(form.type === 'numeric'
        ? [
            { id: 'precision', type: 'number', label: t('Digits in total'), value: form.precision, min: 1, max: 15, step: 1 },
            { id: 'scale', type: 'number', label: t('of which decimals'), value: form.scale, min: 0, max: 15, step: 1, hint: t('Largest value: {value}', { value: largest(form) }) },
          ]
        : []),
    ];
  }
  const largest = (form) => {
    const { precision, scale } = cleanField({ ...form, type: 'numeric' });
    return `${'9'.repeat(precision - scale) || '0'}${scale ? `.${'9'.repeat(scale)}` : ''}`;
  };

  function openPane() {
    const id = layerId();
    return {
      open: true,
      note: t('Shows the attributes of a layer as a table in a tab of its own, next to the map viewer.'),
      fields: [layerField()],
      rows: id ? [{ label: t('Features'), value: formatNumber(hub.featuresOf(id).length) }, { label: t('Fields'), value: formatNumber(defsOf(id).length) }] : [],
      actions: [{ id: 'open', label: t('Open table'), icon: 'table_view', primary: true, disabled: !id }],
    };
  }

  function addPane() {
    const id = layerId();
    const form = forms.add;
    const error = form.name ? fieldNameError(form.name, hub.fieldsOf(id)) : '';
    return {
      open: true,
      note: t('Adds a new column to the table of the layer.'),
      fields: [
        layerField(true),
        { id: 'name', type: 'text', label: t('Field name'), value: form.name, submit: 'add', hint: error },
        ...typeFields(form, { open: true }),
        { id: 'value', type: 'text', label: t('Value for all features'), value: form.value, placeholder: t('Optional'), submit: 'add' },
      ],
      message: forms.messages['add-field'],
      actions: [{ id: 'add', label: t('Add field'), icon: 'add', primary: true, disabled: !writable(id) || !form.name.trim() || Boolean(error) }],
    };
  }
  function addField() {
    const id = layerId();
    const form = forms.add;
    const name = form.name.trim();
    const error = fieldNameError(name, hub.fieldsOf(id));
    if (!writable(id)) return;
    if (error) return say('add-field', 'warn', error);
    const def = cleanField(form);
    const parsed = coerce(def, form.value);
    if (!parsed.ok) return say('add-field', 'warn', parsed.error);
    commit(id, hub.featuresOf(id).map((feature) => ({ ...feature, properties: { ...feature.properties, [name]: parsed.value } })), { fields: [...fieldList(id), { name, ...def }] });
    forms.add = { ...blankField(), type: form.type, length: form.length, precision: form.precision, scale: form.scale };
    forms.calc.field = name;
    forms.edit.field = name;
    forms.stats.field = name;
    say('add-field', 'ok', t('Field "{name}" added. Fill it in the table or with "Calculate Field".', { name }));
  }

  /** Das Formular "Feld bearbeiten" auf das gewählte Feld stellen. */
  function syncEdit(id) {
    const form = forms.edit;
    const defs = defsOf(id);
    const def = defs.find((entry) => entry.name === form.field) ?? defs[0] ?? null;
    form.field = def?.name ?? '';
    const key = def && JSON.stringify([id, def]);
    if (def && form.for !== key) Object.assign(form, { length: 255, precision: 10, scale: 2 }, def, { for: key });
    return def;
  }
  /** Werte im neuen Typ; `lost` zählt, was darin keinen Platz hat. */
  function convert(id, form) {
    const next = cleanField(form);
    const before = defOf(id, form.field);
    let lost = 0;
    const values = new Map();
    const same = before && before.type === next.type && before.length === next.length && before.precision === next.precision && before.scale === next.scale;
    if (!same)
      for (const feature of hub.featuresOf(id)) {
        const value = feature.properties?.[form.field];
        const parsed = coerce(next, typeof value === 'object' && value ? JSON.stringify(value) : value, { round: true });
        if (!parsed.ok) lost += 1;
        values.set(feature.id, parsed.value);
      }
    return { next, same, lost, values };
  }
  function editPane() {
    const id = layerId();
    const def = syncEdit(id);
    const form = forms.edit;
    if (!def) return { open: true, note: t('Rename a field, change its type or delete it.'), fields: [layerField(true)], message: id ? { kind: 'info', text: t('This layer has no fields yet: "Add Field" makes one.') } : null };
    const { lost } = convert(id, form);
    const error = fieldNameError(form.name, hub.fieldsOf(id).filter((name) => name !== form.field));
    return {
      open: true,
      note: t('Rename a field, change its type or delete it.'),
      fields: [
        layerField(true),
        { id: 'field', type: 'select', label: t('Field'), value: form.field, options: defsOf(id).map(fieldOption) },
        { id: 'name', type: 'text', label: t('Field name'), value: form.name, hint: error },
        ...typeFields(form),
      ],
      message: lost ? { kind: 'warn', text: tn(lost, '{count} value does not fit this type and would be emptied.', '{count} values do not fit this type and would be emptied.', { count: formatNumber(lost) }) } : forms.messages['edit-field'],
      actions: [
        { id: 'delete', label: t('Delete field'), icon: 'delete', disabled: !writable(id) },
        { id: 'apply', label: t('Apply'), icon: 'check', primary: true, disabled: !writable(id) || Boolean(error) },
      ],
    };
  }
  function applyEdit() {
    const id = layerId();
    if (!syncEdit(id) || !writable(id)) return;
    const form = forms.edit;
    const from = form.field;
    const to = form.name.trim();
    const error = fieldNameError(to, hub.fieldsOf(id).filter((name) => name !== from));
    if (error) return say('edit-field', 'warn', error);
    const { next, same, values } = convert(id, form);
    if (same && from === to) return say('edit-field', 'info', t('Nothing to change.'));
    const features = hub.featuresOf(id).map((feature) => {
      if (!Object.hasOwn(feature.properties || {}, from)) return feature;
      const properties = Object.fromEntries(Object.entries(feature.properties).map(([key, value]) => (key === from ? [to, same ? value : values.get(feature.id)] : [key, value])));
      return { ...feature, properties };
    });
    const fields = fieldList(id).map((field) => (field.name === from ? { ...(same ? field : next), name: to } : field));
    // Erst merken, dann ändern: das Formular bleibt auf dem umbenannten Feld.
    for (const other of [forms.edit, forms.calc, forms.stats]) if (other.field === from) other.field = to;
    commit(id, features, { fields, renamed: from === to ? null : [from, to] });
    say('edit-field', 'ok', t('Field "{name}" changed.', { name: to }));
  }
  function deleteField(id, name) {
    if (!writable(id) || !defOf(id, name)) return;
    commit(
      id,
      hub.featuresOf(id).map((feature) => {
        const { [name]: gone, ...properties } = feature.properties || {};
        return gone === undefined ? feature : { ...feature, properties };
      }),
      { fields: fieldList(id).filter((field) => field.name !== name) },
    );
    say('edit-field', 'ok', t('Field "{name}" deleted. "Undo" in the table brings it back.', { name }));
  }

  const selectionCheck = (id, value) => {
    const count = hub.selectedIds(id).length;
    return count ? [{ id: 'selected', type: 'check', label: t('Only the selected features ({count})', { count: formatNumber(count) }), value }] : [];
  };
  /** Features mit ihrer Nummer in der Tabelle, auf Wunsch nur selektierte. */
  function rowsOf(id, onlySelected) {
    const ids = onlySelected ? new Set(hub.selectedIds(id)) : null;
    return hub.shownOf(id).map((feature, index) => ({ feature, index })).filter(({ feature }) => !ids?.size || ids.has(feature.id));
  }

  function calcTarget(id) {
    const form = forms.calc;
    const names = [...hub.fieldsOf(id), '@name'];
    if (!names.includes(form.field)) [form.field] = names;
    return form.field === '@name' ? { name: t('Name'), type: 'text', length: 120 } : defOf(id, form.field);
  }
  /** Bei Feldern ohne festgelegten Typ bleibt das Ergebnis, wie es ist. */
  const fit = (def, value) => (def.typed === false && !isEmpty(value) ? { ok: true, value } : coerce(def, value, { round: true }));
  function calcPane() {
    const id = layerId();
    const form = forms.calc;
    const def = id ? calcTarget(id) : null;
    let message = forms.messages['calculate-field'];
    let rows = [];
    let ready = false;
    if (form.expression.trim() && def) {
      try {
        const run = compileExpression(form.expression, hub.fieldsOf(id));
        rows = rowsOf(id, form.selected).slice(0, 3).map(({ feature, index }) => {
          let value;
          try {
            const result = fit(def, run(feature, index));
            value = result.ok ? cellText(def, result.value) || t('(empty)') : result.error;
          } catch (error) {
            value = error.message;
          }
          return { label: t('Preview, row {number}', { number: index + 1 }), value };
        });
        ready = true;
      } catch (error) {
        message = { kind: 'warn', text: error.message };
      }
    }
    const insert = (key, label, options) => ({ id: key, type: 'select', label, value: '', options: [{ value: '', label: t('Insert …') }, ...options] });
    return {
      open: true,
      note: t('Fills a field for all features with an expression, e.g. round($area / 10000, 2). Fields stand in [ ], text in quotes.'),
      fields: [
        layerField(true),
        { id: 'field', type: 'select', label: t('Field to fill'), value: form.field, options: id ? [...defsOf(id).map(fieldOption), { value: '@name', label: t('Name') }] : [] },
        { id: 'template', type: 'select', label: t('Common calculations'), value: TEMPLATES.some(([value]) => value === form.expression) ? form.expression : '', options: [{ value: '', label: t('Choose …') }, ...TEMPLATES.map(([value, label]) => ({ value, label: t(label) }))] },
        { id: 'expression', type: 'text', label: form.field === '@name' ? `${t('Name')} =` : def ? `${form.field} =` : t('Expression'), value: form.expression, submit: 'run', placeholder: '[A] + [B]' },
        insert('insert', t('Field or geometry value'), [
          ...(id ? hub.fieldsOf(id) : []).map((name) => ({ value: `[${name}]`, label: name, group: t('Fields') })),
          ...VALUES.map(([value, label]) => ({ value, label: `${t(label)} – ${value}`, group: t('From the geometry') })),
        ]),
        insert('function', t('Function'), FUNCTION_NAMES.map((name) => ({ value: `${name}(`, label: `${name}( )` }))),
        ...selectionCheck(id, form.selected),
      ],
      rows,
      message,
      actions: [{ id: 'run', label: t('Calculate'), icon: 'calculate', primary: true, disabled: !ready || !writable(id) }],
    };
  }
  function calculate() {
    const id = layerId();
    const form = forms.calc;
    const def = id ? calcTarget(id) : null;
    if (!def || !writable(id)) return;
    let run;
    try {
      run = compileExpression(form.expression, hub.fieldsOf(id));
    } catch (error) {
      return say('calculate-field', 'warn', error.message);
    }
    const results = new Map();
    let failed = 0;
    let reason = '';
    for (const { feature, index } of rowsOf(id, form.selected)) {
      let result;
      try {
        result = fit(def, run(feature, index));
      } catch (error) {
        result = { ok: false, error: error.message };
      }
      if (result.ok) results.set(feature.id, result.value);
      else {
        failed += 1;
        reason ||= result.error;
      }
    }
    if (results.size)
      commit(
        id,
        hub.featuresOf(id).map((feature) => {
          if (!results.has(feature.id)) return feature;
          const value = results.get(feature.id);
          return form.field === '@name' ? { ...feature, name: value ?? '' } : { ...feature, properties: { ...feature.properties, [form.field]: value } };
        }),
      );
    const done = tn(results.size, '{count} value calculated.', '{count} values calculated.', { count: formatNumber(results.size) });
    if (failed) say('calculate-field', 'warn', `${done} ${tn(failed, '{count} stays as it was: {reason}', '{count} stay as they were: {reason}', { count: formatNumber(failed), reason })}`);
    else say('calculate-field', 'ok', done);
  }

  const isNumeric = (id, field) => field === '@area' || field === '@length' || isNumberType(defOf(id, field)?.type);
  function statsPane() {
    const id = layerId();
    const form = forms.stats;
    const virtual = id ? virtualFields(id) : [];
    const options = [...(id ? defsOf(id).map(fieldOption) : []), ...virtual.map((value) => ({ value, label: t(VIRTUAL_FIELDS[value]) }))];
    if (!options.some((option) => option.value === form.field)) form.field = (options.find((option) => isNumeric(id, option.value)) ?? options[0])?.value ?? '';
    const groups = [{ value: '', label: t('No grouping') }, ...(id ? hub.fieldsOf(id) : []).filter((name) => name !== form.field).map((name) => ({ value: name, label: name })), ...(form.field === '@name' ? [] : [{ value: '@name', label: t('Name') }])];
    if (!groups.some((option) => option.value === form.group)) form.group = '';
    const view = {
      open: true,
      note: t('Key figures of a field; optionally for each value of a second field.'),
      fields: [
        layerField(),
        { id: 'field', type: 'select', label: t('Field'), value: form.field, options },
        { id: 'group', type: 'select', label: t('Group by'), value: form.group, options: groups },
        ...selectionCheck(id, form.selected),
      ],
    };
    const rows = id ? rowsOf(id, form.selected) : [];
    if (!rows.length) return { ...view, message: id ? { kind: 'info', text: t('The layer has no features yet.') } : null };
    const def = defOf(id, form.field);
    const values = rows.map(({ feature }) => fieldValue(feature, form.field));
    const filled = values.filter((value) => !isEmpty(value));
    const numeric = isNumeric(id, form.field);
    const counts = valueCounts(filled);
    view.rows = [
      { label: t('Features'), value: formatNumber(rows.length) },
      { label: t('with a value'), value: formatNumber(filled.length) },
      { label: t('empty'), value: formatNumber(rows.length - filled.length) },
      { label: t('different values'), value: formatNumber(counts.length) },
    ];
    const stats = numeric ? numberStats(filled) : null;
    if (stats) {
      view.rows.push(
        ...[['sum', t('Sum')], ['min', t('Minimum')], ['max', t('Maximum')], ['mean', t('Mean')], ['median', t('Median')], ['std', t('Standard deviation'), t('Of the sample (n − 1)')], ['q1', t('1st quartile (25 %)')], ['q3', t('3rd quartile (75 %)')]]
          .filter(([key]) => stats[key] !== null)
          .map(([key, label, hint]) => ({ label, value: number(stats[key]), hint })),
      );
      view.svg = histogramSvg(filled, stats);
    }
    const nameOf = (value) => (typeof value === 'number' ? number(value) : cellText(form.group ? defOf(id, form.group) : def, value));
    if (form.group) {
      const byGroup = new Map();
      rows.forEach(({ feature }, i) => {
        const raw = fieldValue(feature, form.group);
        const key = isEmpty(raw) ? '' : cellText(defOf(id, form.group), raw);
        if (!byGroup.has(key)) byGroup.set(key, []);
        byGroup.get(key).push(values[i]);
      });
      view.list = {
        title: `${t('By {field}', { field: form.group === '@name' ? t('Name') : form.group })}${byGroup.size > MAX_GROUPS ? ` · ${t('first {shown} of {count}', { shown: MAX_GROUPS, count: formatNumber(byGroup.size) })}` : ''}`,
        empty: '',
        items: [...byGroup].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true })).slice(0, MAX_GROUPS).map(([key, list]) => {
          const part = numeric ? numberStats(list) : null;
          return {
            id: key,
            title: `${key || t('(empty)')} · ${formatNumber(list.length)}`,
            subtitle: part ? t('Sum {sum} · mean {mean} · {min} to {max}', { sum: number(part.sum), mean: number(part.mean), min: number(part.min), max: number(part.max) }) : tn(valueCounts(list).length, '{count} different value', '{count} different values', { count: formatNumber(valueCounts(list).length) }),
            click: 'pick-group',
          };
        }),
      };
    } else if (!numeric)
      view.list = {
        title: `${t('Most frequent values')}${counts.length > MAX_VALUES ? ` · ${t('first {shown} of {count}', { shown: MAX_VALUES, count: formatNumber(counts.length) })}` : ''}`,
        empty: t('(empty)'),
        items: counts.slice(0, MAX_VALUES).map(([value, count]) => ({ id: cellText(def, value), title: `${nameOf(value)} · ${formatNumber(count)}`, click: 'pick-value' })),
      };
    return view;
  }
  /** Klick auf eine Gruppe oder einen Wert der Statistik: diese Features selektieren. */
  function pickValue(field, text) {
    const id = layerId();
    const def = defOf(id, field);
    hub.select(rowsOf(id, false).filter(({ feature }) => cellText(def, fieldValue(feature, field)) === text).map(({ feature }) => [id, feature.id]));
  }

  // ── Grafik ──
  function chartFields(id) {
    const form = forms.chart;
    const names = new Set([...hub.fieldsOf(id), ...virtualFields(id)]);
    form.fields = form.fields.filter((name) => names.has(name));
    if (form.group && !names.has(form.group)) form.group = '';
    return [
      ...defsOf(id).map((def) => ({ name: def.name, label: def.name, note: typeText(def), numeric: isNumberType(def.type), def })),
      ...virtualFields(id).map((name) => ({ name, label: t(VIRTUAL_FIELDS[name]), note: t('Calculated from the geometry'), numeric: name !== '@name', def: null })),
    ];
  }
  /** Beim Öffnen ohne Wahl: das Feld der Statistik, sonst das erste Zahlenfeld. */
  function defaultChartField(id) {
    if (forms.chart.fields.length) return;
    const list = chartFields(id);
    const first = list.find((field) => field.name === forms.stats.field) ?? list.find((field) => field.numeric) ?? list[0];
    if (first) forms.chart.fields = [first.name];
  }
  function chartView() {
    const id = layerId();
    const form = forms.chart;
    const fields = id ? chartFields(id) : [];
    const selected = id ? hub.selectedIds(id).length : 0;
    const chosen = form.fields.map((name) => fields.find((field) => field.name === name));
    const rows = id ? rowsOf(id, form.selected) : [];
    const chart = buildChart({
      rows: rows.map(({ feature }) => feature),
      fields: chosen,
      group: fields.find((field) => field.name === form.group) ?? null,
      type: form.type,
      stat: form.stat,
      valueOf: (feature, field) => fieldValue(feature, field.name),
      textOf: (value, field) => (typeof value === 'number' && field.numeric ? number(value) : cellText(field.def, value)),
    });
    return {
      // Zuerst: `fields` des Formulars sind nur die Namen, unten steht die Liste.
      ...form,
      layers: layers().map((layer) => ({ value: layer.id, label: hub.nameOf(layer) })),
      layer: id,
      name: id ? hub.nameOf(hub.get(id)) : '',
      fields: fields.map(({ name, label, note, numeric }) => ({ name, label, note, numeric, on: form.fields.includes(name) })),
      full: form.fields.length >= MAX_CHART_FIELDS,
      selectedCount: selected,
      count: rows.length,
      chart: { ...chart, ...chartSvg(chart) },
    };
  }
  function openChart(id = null) {
    if (id && hub.get(id)) forms.layer = id;
    const current = layerId();
    if (current) defaultChartField(current);
    chartOpen = true;
    showChartTab(true);
    present();
  }
  function showChartTab(show) {
    const layer = hub.get(layerId());
    const text = layer ? t('Chart - {name}', { name: hub.nameOf(layer) }) : t('Chart');
    if (!show && workspace.tabs.find((tab) => tab.id === CHART_TAB)?.title === text) return;
    workspace.open({ id: CHART_TAB, kind: CHART_TAB, title: text, onClose: () => (chartOpen = false) }, { show });
  }
  function setChart(field, value) {
    const form = forms.chart;
    if (field === 'layer') {
      forms.layer = value;
      form.selected = false;
      form.fields = [];
      defaultChartField(value);
    } else if (field === 'field') toggleChartField(value);
    else if (field in form) form[field] = value;
    present();
  }
  function toggleChartField(name) {
    const form = forms.chart;
    if (form.fields.includes(name)) form.fields = form.fields.filter((entry) => entry !== name);
    else if (form.fields.length < MAX_CHART_FIELDS) form.fields = [...form.fields, name];
  }
  function exportChart(kind) {
    const view = chartView();
    const { svg, width, height } = view.chart;
    if (!svg) return;
    const name = `${t('Chart - {name}', { name: view.name })}`.replace(/[^\wäöüÄÖÜ.-]+/g, '_');
    requestExport({
      kind: 'files',
      title: t('Chart - {name}', { name: view.name }),
      baseName: name,
      bbox: hub.bbox(view.layer),
      files: async () => [kind === 'csv' ? { name: `${name}.csv`, bytes: new TextEncoder().encode(`\ufeff${chartCsv(view.chart)}`), type: 'text/csv' } : { name: `${name}.png`, bytes: await pngBytes(svg, { width, height }), type: 'image/png' }],
    });
  }

  function setPaneField(pane, field, value) {
    forms.messages = {};
    if (field === 'layer') {
      forms.layer = value;
      forms.stats.selected = false;
      forms.calc.selected = false;
      forms.chart.fields = [];
    } else if (pane === 'add-field') forms.add[field] = value;
    else if (pane === 'edit-field') {
      syncEdit(layerId());
      forms.edit[field] = value;
      syncEdit(layerId());
    }
    else if (pane === 'field-statistics') forms.stats[field] = value;
    else if (pane === 'calculate-field') {
      const form = forms.calc;
      if (field === 'template') form.expression = value || form.expression;
      else if (field === 'insert' || field === 'function') form.expression = `${form.expression}${form.expression && !/[\s(]$/.test(form.expression) ? ' ' : ''}${value}`;
      else form[field] = value;
    }
    present();
  }
  function runPaneAction(pane, action, payload) {
    if (action === 'open') openTable(layerId());
    else if (action === 'add') addField();
    else if (action === 'apply') applyEdit();
    else if (action === 'delete') deleteField(layerId(), forms.edit.field);
    else if (action === 'run') calculate();
    else if (action === 'pick-group') pickValue(forms.stats.group, payload);
    else if (action === 'pick-value') pickValue(forms.stats.field, payload);
    present();
  }

  // ── Tabellen ──
  const title = (layer) => t('Attribute table - {name}', { name: hub.nameOf(layer) });
  function openTab(layer, show) {
    workspace.open({ id: tabId(layer.id), kind: TABLE_TAB, layerId: layer.id, title: title(layer), onClose: () => (open.delete(layer.id), present()) }, { show });
  }
  function openTable(id) {
    const layer = hub.get(id);
    if (!layer) return;
    forms.layer = id;
    if (!open.has(id)) open.set(id, { message: null, revision: 0, title: title(layer) });
    openTab(layer, true);
    present();
  }
  function setCell(id, featureId, name, raw) {
    const entry = open.get(id);
    const feature = hub.feature(id, featureId);
    if (!entry || !feature || !writable(id)) return;
    entry.message = null;
    entry.revision += 1;
    const values = hub.featuresOf(id);
    const parsed = name === '@name' ? { ok: true, value: String(raw).trim().slice(0, 120) } : typed(defOf(id, name), raw, values.map((other) => other.properties?.[name]));
    const before = name === '@name' ? feature.name || '' : feature.properties?.[name] ?? null;
    if (!parsed.ok) entry.message = { kind: 'warn', text: `${name}: ${parsed.error}` };
    else if (parsed.value !== before) {
      const next = name === '@name' ? { ...feature, name: parsed.value } : { ...feature, properties: { ...feature.properties, [name]: parsed.value } };
      commit(id, values.map((other) => (other === feature ? next : other)));
    }
    present();
  }

  function tableView(id) {
    const layer = hub.get(id);
    const entry = open.get(id);
    const editing = editor.session?.layerId === id;
    const history = editing ? { undo: { length: editor.session.undo }, redo: { length: editor.session.redo } } : historyOf(id);
    return {
      layerId: id,
      name: hub.nameOf(layer),
      features: hub.shownOf(id),
      columns: [
        { name: '@name', label: t('Name'), type: 'text', note: '', editable: writable(id) },
        ...defsOf(id).map((def) => ({ ...def, label: def.name, note: typeText(def), editable: writable(id) })),
        ...virtualFields(id).slice(1).map((field) => ({ name: field, label: t(VIRTUAL_FIELDS[field]), type: 'double', note: t('Calculated from the geometry'), editable: false, computed: true })),
      ],
      selected: new Set(hub.selectedIds(id)),
      /** Für Statistik und Grafik gewählte Spalten. */
      chosen: forms.layer === id ? forms.chart.fields : [],
      readOnly: !writable(id),
      canUndo: history.undo.length > 0,
      canRedo: history.redo.length > 0,
      message: entry.message,
      revision: entry.revision,
    };
  }

  function present() {
    if (destroyed) return;
    const tables = {};
    for (const [id, entry] of [...open]) {
      const layer = hub.get(id);
      if (!layer) {
        workspace.close(tabId(id));
        continue;
      }
      // Umbenannter Layer: das Register heisst gleich.
      if (entry.title !== title(layer)) {
        entry.title = title(layer);
        openTab(layer, false);
      }
      tables[id] = tableView(id);
    }
    if (chartOpen) showChartTab(false);
    publish({
      tables,
      get chart() { return chartView(); },
      // Erst gerechnet, wenn das Formular offen ist (Statistik grosser Layer).
      panes: {
        get 'attribute-table'() { return openPane(); },
        get 'add-field'() { return addPane(); },
        get 'edit-field'() { return editPane(); },
        get 'calculate-field'() { return calcPane(); },
        get 'field-statistics'() { return statsPane(); },
      },
    });
  }

  let queued = false;
  const later = () => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      present();
    });
  };
  const offHub = hub.subscribe(later);
  const disconnect = connect({
    openAttributeTable: openTable,
    attributePaneField: setPaneField,
    attributePaneAction: runPaneAction,
    setAttributeCell: setCell,
    openAttributeChart: openChart,
    setAttributeChart: setChart,
    exportAttributeChart: exportChart,
    /** Klick auf Balken oder Punkt der Grafik: diese Features selektieren. */
    selectChartMark: (ids, mode = 'new') => hub.select(ids.map((featureId) => [layerId(), featureId]), mode),
    /**
     * Spalte der Tabelle gewählt: die Feld-Werkzeuge nehmen sie. `add`
     * (Ctrl+Klick) nimmt sie für die Grafik dazu oder weg.
     */
    chooseAttributeField(id, field, add = false) {
      if (forms.layer !== id) forms.chart.fields = [];
      forms.layer = id;
      if (add) {
        toggleChartField(field);
        present();
        return;
      }
      forms.chart.fields = [field];
      forms.stats.field = field;
      if (!field.startsWith('@')) {
        forms.edit.field = field;
        forms.calc.field = field;
      }
      forms.messages = {};
      present();
    },
    selectAttributeRows: (id, featureIds, mode = 'new') => hub.select(featureIds.map((featureId) => [id, featureId]), mode),
    undoAttributes: (id) => step(id, 'undo', 'redo'),
    redoAttributes: (id) => step(id, 'redo', 'undo'),
    exportAttributes: (id) => {
      const selected = hub.selectedIds(id);
      requestExport(hub.exportDescriptor(id, selected.length ? selected : null));
    },
  });
  present();

  return {
    /** Layer der Formulare (im Contents Pane gewählt). */
    setLayer(id) {
      if (forms.layer === id) return;
      forms.layer = id;
      forms.chart.fields = [];
      forms.messages = {};
      present();
    },
    /** Ein anderes Register ist vorne: seine Tabelle bestimmt den Layer der Formulare. */
    tabChanged() {
      const tab = workspace.tabs.find((entry) => entry.id === workspace.active);
      if (tab?.kind !== TABLE_TAB || forms.layer === tab.layerId) return;
      forms.layer = tab.layerId;
      forms.chart.fields = [];
      present();
    },
    destroy() {
      destroyed = true;
      offHub();
      disconnect?.();
      for (const id of [...open.keys()]) workspace.close(tabId(id));
      if (chartOpen) workspace.close(CHART_TAB);
    },
  };
}
