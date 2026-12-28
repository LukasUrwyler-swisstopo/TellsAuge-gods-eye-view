// Attributtabelle: Feldtypen, Ausdrücke, Statistik, Ändern mit Rückgängig.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanField, coerce, fieldNameError, inferField, numberStats, typed } from './attributes.js';
import { ExpressionError, compileExpression } from './expression.js';
import { initAttributeTables } from './attributeController.js';
import { createFeatureHub, DRAWINGS_ID } from './featureHub.js';

const square = (lon, lat, size = 0.01) => ({ type: 'Polygon', coordinates: [[[lon, lat], [lon + size, lat], [lon + size, lat + size], [lon, lat + size], [lon, lat]]] });
const point = (lon, lat) => ({ type: 'Point', coordinates: [lon, lat] });
const value = (def, raw, options) => {
  const result = coerce(cleanField(def), raw, options);
  return result.ok ? result.value : 'FEHLER';
};

test('Feldtypen: Bereich, Rundung, Schweizer Zahlen, Datum', () => {
  assert.equal(value({ type: 'short' }, '32767'), 32767);
  assert.equal(value({ type: 'short' }, '32768'), 'FEHLER');
  assert.equal(value({ type: 'long' }, "2'600'000"), 2600000);
  assert.equal(value({ type: 'long' }, '1.5'), 'FEHLER');
  assert.equal(value({ type: 'long' }, 1.5, { round: true }), 2);
  assert.equal(value({ type: 'double' }, '1,25'), 1.25);
  assert.equal(value({ type: 'double' }, '1e-7'), 1e-7);
  assert.equal(value({ type: 'float' }, 0.123456789), 0.1234568);
  assert.equal(value({ type: 'numeric', precision: 5, scale: 2 }, '123.456'), 123.46);
  assert.equal(value({ type: 'numeric', precision: 5, scale: 2 }, 1000), 'FEHLER');
  assert.equal(value({ type: 'date' }, '26.12.2026'), '2026-12-26');
  assert.equal(value({ type: 'date' }, '31.02.2026'), 'FEHLER');
  assert.equal(value({ type: 'boolean' }, 'Ja'), true);
  assert.equal(value({ type: 'text', length: 3 }, 'abcd'), 'FEHLER');
  for (const type of ['long', 'date', 'boolean', 'text']) assert.equal(value({ type }, ' '), null, type);
  // Felder aus Dateien: Typ erkannt, wächst mit der Eingabe.
  assert.equal(inferField([1, null, 2]).type, 'long');
  assert.equal(inferField([1, 2.5]).type, 'double');
  assert.equal(inferField(['1', 2]).type, 'text');
  assert.deepEqual(typed({ type: 'long', typed: false }, '1.5', [1]), { ok: true, value: 1.5 });
  assert.equal(typed({ type: 'long', typed: true }, '1.5', [1]).ok, false);
  assert.ok(fieldNameError('höhe', ['Höhe']) && fieldNameError('@x') && !fieldNameError('Fläche ha', ['A']));
});

test('Ausdrücke: Vorrang, leere Werte, Texte, Geometrie, klare Fehler', () => {
  const feature = { id: 'a', name: 'Alp', geometry: square(7.44, 46.95), properties: { A: 4, B: null, 'Typ X': 'Wald', n: '7' } };
  const run = (source, index = 0) => compileExpression(source, ['A', 'B', 'Typ X', 'n'])(feature, index);
  assert.equal(run('2 + 3 * 2 ^ 2'), 14);
  assert.equal(run('2 ^ 3 ^ 2'), 512);
  assert.equal(run('-2 ^ 2'), -4);
  assert.equal(run('(1 + [A]) / 2 - 1'), 1.5);
  assert.equal(run('10 - 3 - 2'), 5);
  assert.equal(run('[A] + [B]'), null, 'leer bleibt leer');
  assert.equal(run('ifempty([B], 0) + [A]'), 4);
  assert.equal(run('1 / 0'), null);
  assert.equal(run('[n] * 2'), 14);
  assert.equal(run('"Nr. " & $id', 4), 'Nr. 5');
  assert.equal(run('upper([typ x]) + "!"'), 'WALD!');
  assert.equal(run('if([A] > 3 and not contains([Typ X], "see"), "ja", "nein")'), 'ja');
  assert.equal(run('round(2.345, 2)'), 2.35);
  assert.equal(run('$name'), 'Alp');
  assert.ok(run('$area') > 800_000 && run('$area') < 870_000);
  assert.ok(Math.abs(run('$x') - 2600500) < 1000 && Math.abs(run('$y') - 1200000) < 1500);
  for (const bad of ['', '1 +', '[C]', 'foo(1)', 'A + 1', '(1', '1 2', 'constructor(1)', '$foo', 'round()', '$constructor', '1 # 2'])
    assert.throws(() => run(bad), ExpressionError, bad);
});

test('Statistik: Stichproben-Standardabweichung und Quartile', () => {
  const stats = numberStats([1, 2, 3, 4]);
  assert.deepEqual([stats.sum, stats.mean, stats.median, stats.q1, stats.q3], [10, 2.5, 2.5, 1.75, 3.25]);
  assert.ok(Math.abs(stats.std - 1.2909944) < 1e-6);
  assert.equal(numberStats([]), null);
});

function setup(hub = createFeatureHub()) {
  let view = null;
  let actions = {};
  const tabs = [];
  const workspace = {
    tabs, active: null,
    open(tab, { show }) {
      const at = tabs.findIndex((entry) => entry.id === tab.id);
      if (at < 0) tabs.push(tab);
      else tabs[at] = tab;
      if (show) workspace.active = tab.id;
    },
    close: (id) => tabs.splice(tabs.findIndex((tab) => tab.id === id), 1)[0]?.onClose?.(),
  };
  const tables = initAttributeTables({ hub, workspace, editor: { session: null, commitTo: () => false }, publish: (next) => (view = next), connect: (next) => ((actions = next), () => {}) });
  return { hub, tables, tabs, act: (name, ...args) => actions[name](...args), view: () => view };
}

test('Tabelle: Feld anlegen, berechnen, umbenennen, löschen, rückgängig', () => {
  const { hub, act, view, tabs } = setup();
  const layer = hub.createLayer({ name: 'Parzellen', geometry: 'polygon', features: [{ id: 'a', name: 'A', geometry: square(7.44, 46.95), properties: {} }, { id: 'b', name: 'B', geometry: square(7.5, 46.95, 0.02), properties: {} }] });
  act('openAttributeTable', layer.id);
  assert.equal(tabs[0].kind, 'attribute-table');
  const set = (pane, fields) => Object.entries(fields).forEach(([key, next]) => act('attributePaneField', pane, key, next));
  set('add-field', { name: 'ha', type: 'numeric', precision: 8, scale: 1 });
  act('attributePaneAction', 'add-field', 'add');
  assert.deepEqual(hub.fieldDefs(layer.id).map(({ name, type, scale }) => [name, type, scale]), [['ha', 'numeric', 1]]);
  set('calculate-field', { template: 'round($area / 10000, 4)' });
  assert.equal(view().panes['calculate-field'].rows.length, 2, 'Vorschau');
  act('attributePaneAction', 'calculate-field', 'run');
  const [a, b] = hub.featuresOf(layer.id).map((feature) => feature.properties.ha);
  assert.ok(a > 80 && a < 90 && b > 320 && b < 345 && Number.isInteger(Math.round(a * 10) - a * 10 + 0));
  assert.equal(view().panes['field-statistics'].rows.find((row) => row.value && /Max/.test(row.label)) !== undefined, true);

  // Symbologie folgt dem umbenannten Feld; Löschen setzt sie zurück.
  hub.setStyle(layer.id, { mode: 'graduated', field: 'ha', label: true, labelField: 'ha' });
  set('edit-field', { field: 'ha', name: 'Hektaren' });
  act('attributePaneAction', 'edit-field', 'apply');
  assert.deepEqual(hub.fieldsOf(layer.id), ['Hektaren']);
  assert.equal(layer.style.field, 'Hektaren');
  act('attributePaneAction', 'edit-field', 'delete');
  assert.deepEqual([hub.fieldsOf(layer.id).length, layer.style.mode, layer.style.labelField], [0, 'single', '@name']);
  act('undoAttributes', layer.id);
  assert.deepEqual([layer.style.mode, layer.style.field, hub.featuresOf(layer.id)[0].properties.Hektaren], ['graduated', 'Hektaren', a]);
  act('undoAttributes', layer.id);
  act('undoAttributes', layer.id);
  assert.equal(hub.featuresOf(layer.id)[0].properties.ha, null, 'vor dem Berechnen');
  act('undoAttributes', layer.id);
  assert.deepEqual(hub.fieldsOf(layer.id), []);
  act('redoAttributes', layer.id);
  assert.equal(hub.fieldDefs(layer.id)[0].type, 'numeric');

  // Von Hand: falsche Werte ändern nichts und werden gemeldet.
  act('setAttributeCell', layer.id, 'a', 'ha', 'viel');
  assert.equal(hub.featuresOf(layer.id)[0].properties.ha, null);
  assert.ok(view().tables[layer.id].message);
  act('setAttributeCell', layer.id, 'a', 'ha', '12,34');
  assert.equal(hub.featuresOf(layer.id)[0].properties.ha, 12.3);
  assert.equal(view().tables[layer.id].message, null);
});

test('Tabelle: Dateityp ändern meldet Verluste, Layer weg schliesst das Register', async () => {
  const { hub, act, view, tabs } = setup();
  const layer = hub.createLayer({ features: [{ id: 'a', name: '', geometry: point(7, 46), properties: { Nr: '12' } }, { id: 'b', name: '', geometry: point(7, 46), properties: { Nr: 'x' } }] });
  act('openAttributeTable', layer.id);
  act('attributePaneField', 'edit-field', 'field', 'Nr');
  assert.equal(view().panes['edit-field'].fields[1].value, 'Nr');
  act('attributePaneField', 'edit-field', 'type', 'long');
  assert.equal(view().panes['edit-field'].message.kind, 'warn');
  act('attributePaneAction', 'edit-field', 'apply');
  assert.deepEqual(hub.featuresOf(layer.id).map((feature) => feature.properties.Nr), [12, null]);
  // Statistik nach Gruppen selektiert auf Klick.
  act('chooseAttributeField', layer.id, 'Nr');
  void view().panes['field-statistics'];
  act('attributePaneAction', 'field-statistics', 'pick-value', '12');
  assert.deepEqual(hub.selectedIds(layer.id), ['a']);
  hub.removeLayer(layer.id);
  await Promise.resolve();
  assert.equal(tabs.length, 0);
});

test('Tabelle der Zeichnungen (KML-draw) schreibt auf das Whiteboard', () => {
  const hub = createFeatureHub();
  let marks = [{ id: 'm1', manual: true, type: 'pin', anchor: { lon: 7, lat: 46 }, name: 'P' }];
  let notify = () => {};
  hub.attachBoard({
    list: () => marks,
    onChange: (listener) => ((notify = listener), () => {}),
    putManual: ({ id, name, properties }) => ((marks = marks.map((mark) => (mark.id === id ? { ...mark, name, properties } : mark))), notify()),
    remove: () => {},
  });
  const { act, view } = setup(hub);
  act('openAttributeTable', DRAWINGS_ID);
  const types = view().panes['add-field'].fields.find((field) => field.id === 'type');
  assert.deepEqual([types.type, types.options.length], ['segmented', 9], 'alle Feldtypen offen zur Wahl');
  act('attributePaneField', 'add-field', 'name', 'Höhe');
  act('attributePaneField', 'add-field', 'type', 'double');
  act('attributePaneField', 'add-field', 'value', '560,5');
  act('attributePaneAction', 'add-field', 'add');
  assert.equal(marks[0].properties.Höhe, 560.5);
  act('undoAttributes', DRAWINGS_ID);
  assert.deepEqual(hub.fieldsOf(DRAWINGS_ID), []);
});

test('Grafik: die Feldliste nennt jedes Feld mit Namen und Häkchen', () => {
  const { hub, act, view } = setup();
  hub.createLayer({ name: 'P', geometry: 'point', features: [{ id: 'a', name: 'A', geometry: { type: 'Point', coordinates: [7, 46] }, properties: { Hoehe: 5, Typ: 'x' } }], fields: [{ name: 'Hoehe', type: 'double' }, { name: 'Typ', type: 'text' }] });
  act('openAttributeChart');
  const list = () => view().chart.fields.slice(0, 2).map(({ name, label, numeric, on }) => [name, label, numeric, on]);
  assert.deepEqual(list(), [['Hoehe', 'Hoehe', true, true], ['Typ', 'Typ', false, false]]);
  act('setAttributeChart', 'field', 'Typ');
  assert.deepEqual(list().map((entry) => entry[3]), [true, true]);
});
