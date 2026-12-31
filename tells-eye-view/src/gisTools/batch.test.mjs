// Stapelverarbeitung: jede Zeile eine eigene Instanz des Werkzeugs, gemeinsame Environments.
import test from 'node:test';
import assert from 'node:assert/strict';
import { BATCH_TOOLS, batchCsv, createBatch } from './batch.js';
import { valuesOf } from './hiddenTool.js';
import { createTerrainTool } from './terrainTools.js';
import { createZonalTool } from './rasterTools.js';
import { initGisTools } from './index.js';

const settle = async (n = 12) => {
  for (let i = 0; i < n; i += 1) await new Promise((resolve) => setImmediate(resolve));
};
const view = { wgs84: [7.9, 46.3, 8.1, 46.5], lv95: [2_630_000, 1_130_000, 2_660_000, 1_160_000] };
/** Ein Höhenraster im Speicher (Ergebnis eines Werkzeugs) als Quelle: schiefe Ebene. */
function result(id, name, slope) {
  const [width, height] = [40, 40];
  const values = new Float32Array(width * height);
  for (let i = 0; i < values.length; i += 1) values[i] = 1000 + (i % width) * slope;
  return { id, name, kind: 'grid', visible: true, unit: 'm', measure: 'height', bbox: [7.95, 46.35, 8.05, 46.45], grid: { originX: 2_640_000, originY: 1_145_000, width, height, res: 1, epsg: 2056, values } };
}

function setup({ marks = [], failOn = null } = {}) {
  const out = { view: null, results: [], toasts: [], exports: [] };
  const own = [result('r1', 'Ebene A', 1), result('r2', 'Ebene B', 2)];
  const module = { getResults: () => own };
  const ctx = {
    dataManager: { layers: new Map([['analysis-results', { module, enabled: true }]]) },
    annotations: { list: () => marks },
    index: { entries: () => [], ensure: async () => {} },
    imports: null,
    fetchImpl: async () => { throw new Error('kein Netz'); },
    area: () => view,
    toast: (text) => out.toasts.push(text),
    publish() {},
    getCog: async () => { throw new Error('kein COG'); },
    requestExport: (entry) => out.exports.push(entry),
    addAnalysisResult(entry) {
      if (failOn && entry.name.includes(failOn)) throw new Error('kaputt');
      out.results.push(entry);
      return `x${out.results.length}`;
    },
    addDsmDiff: () => null,
  };
  const batch = createBatch({ ctx, factories: { hillshade: (c) => createTerrainTool(c, 'hillshade'), 'zonal-stats': createZonalTool }, publish: (next) => (out.view = next) });
  return { batch, out, ctx, marks };
}
const optionsOf = (out, column) => out.view.rows[0].cells[column].options.map((option) => option.value);

test('Batch: je gewählter Eingabe eine Zeile, alle rechnen nacheinander mit dem Werkzeug selbst', async () => {
  const { batch, out } = setup();
  batch.open('hillshade', [{ id: 'altitude', type: 'number', value: 30 }, { id: 'name', type: 'text', value: 'nur einmal' }]);
  await settle();
  assert.equal(out.view.rows.length, 1);
  assert.equal(out.view.rows[0].cells.altitude.value, 30, 'Angaben des Werkzeugs übernommen');
  assert.equal(out.view.rows[0].cells.name.value, '', 'der Name nicht');
  assert.ok(!out.view.columns.some(({ id }) => id.startsWith('env:') || id === 'transparency'), 'Gemeinsames steht unter der Tabelle');
  assert.ok(out.view.environment.some(({ id }) => id === 'env:extent'));
  assert.ok(out.view.settings.some(({ id }) => id === 'transparency'));
  const sources = optionsOf(out, 'source');
  assert.equal(sources.length, 2);
  assert.ok(!optionsOf(out, 'area').includes('draw'), 'im Stapel wird nicht gezeichnet');
  batch.action('fillColumn', { column: 'source', values: sources });
  await settle();
  assert.deepEqual(out.view.rows.map((row) => row.cells.source.value), sources);
  assert.deepEqual(out.view.rows.map((row) => row.cells.altitude.value), [30, 30]);
  batch.shared('transparency', 20);
  batch.shared('batch:prefix', 'P1 ');
  await batch.action('run');
  await settle();
  assert.deepEqual(out.view.rows.map((row) => [row.status, row.message]), [['ok', ''], ['ok', '']]);
  assert.equal(out.results.length, 2);
  assert.ok(out.results.every((entry) => entry.opacity === 0.8 && entry.name.startsWith('P1 ')));
  assert.notEqual(out.results[0].name, out.results[1].name);
  assert.equal(out.view.pending, 0);
  // Eine geänderte Zeile rechnet allein neu.
  batch.cell(out.view.rows[1].id, 'altitude', 60);
  await settle();
  assert.equal(out.view.pending, 1);
  await batch.action('run');
  assert.equal(out.results.length, 3);
  batch.close();
  await settle();
  assert.equal(out.view, null);
});

test('Batch: gleiche Namen werden unterschieden, ein Fehler betrifft nur seine Zeile', async () => {
  const { batch, out } = setup({ failOn: 'Ebene A' });
  batch.open('hillshade');
  await settle();
  const sources = optionsOf(out, 'source');
  const good = out.view.rows[0].cells.source.options.find(({ label }) => label.includes('Ebene B')).value;
  batch.action('fillColumn', { column: 'source', values: sources });
  await settle();
  batch.action('copy', out.view.rows.find((row) => row.cells.source.value === good).id);
  await settle();
  assert.equal(out.view.rows.length, 3);
  await batch.action('run');
  await settle();
  const states = out.view.rows.map((row) => row.status);
  assert.equal(states.filter((state) => state === 'error').length, 1);
  assert.match(out.view.rows.find((row) => row.status === 'error').message, /kaputt/);
  const names = out.results.map((entry) => entry.name);
  assert.equal(names.length, 2);
  assert.equal(names[1], `${names[0]} (2)`);
});

test('Batch: Zonenstatistik für jedes Polygon mit jedem Raster, Kennzahlen als CSV', async () => {
  const square = (id, name, lon) => ({ id, manual: true, type: 'area', name, ring: [[lon, 46.4], [lon + 0.0002, 46.4], [lon + 0.0002, 46.4001], [lon, 46.4001]] });
  const { batch, out } = setup({ marks: [square('p1', 'Nord', 8), square('p2', 'Süd', 8.001)] });
  batch.open('zonal-stats');
  await settle();
  batch.action('fillColumn', { column: 'source', values: optionsOf(out, 'source') });
  await settle();
  batch.action('fillColumn', { column: 'area', values: ['p1', 'p2'], combine: true });
  await settle();
  const pairs = out.view.rows.map((row) => `${row.cells.source.value}×${row.cells.area.value}`);
  assert.equal(pairs.length, 4);
  assert.equal(new Set(pairs).size, 4, 'jede Verbindung einmal');
  // Abgewählt: diese Zeilen fallen weg.
  batch.action('fillColumn', { column: 'area', values: ['p2'], combine: true });
  await settle();
  assert.deepEqual(out.view.rows.map((row) => row.cells.area.value), ['p2', 'p2']);
});

test('Batch: ohne eigenen Namen steht das Polygon im Namen des Ergebnisses', async () => {
  const ring = [[7.9, 46.42], [8.02, 46.42], [8.02, 46.48], [7.9, 46.48]];
  const { batch, out } = setup({ marks: [{ id: 'p1', manual: true, type: 'area', name: 'Nord', ring }] });
  batch.open('hillshade');
  await settle();
  const row = out.view.rows[0];
  batch.cell(row.id, 'area', 'p1');
  await settle();
  await batch.action('run');
  await settle();
  assert.equal(out.results.length, 1);
  assert.match(out.results[0].name, / · Nord$/);
  assert.equal(out.view.environment.every((field) => !field.hint), true, 'Hinweise als Infotext');
});

test('Batch: CSV mit Zahlen und Einheit in der Kopfzeile', () => {
  const csv = batchCsv([{ id: 'area', label: 'Zone' }], [
    { inputs: { area: 'Nord' }, statusText: 'fertig', outputs: [], figures: [{ label: 'Mittel', value: '+1’234.5 m' }, { label: 'Volumen', value: '12 m³' }] },
    { inputs: { area: 'Süd "2"' }, statusText: 'fertig', outputs: ['x'], figures: [{ label: 'Mittel', value: '−2.5 m' }, { label: 'Volumen', value: '1.2 Mio. m³' }] },
  ]).split('\r\n');
  assert.match(csv[0], /"Mittel \(m\)";"Volumen"$/);
  assert.match(csv[1], /"1234\.5";"12 m³"$/);
  assert.match(csv[2], /"Süd ""2""".*"-2\.5";"1\.2 Mio\. m³"$/);
});

test('Batch: Name, gesperrte und gezeichnete Angaben gehen nicht in andere Zeilen', () => {
  assert.deepEqual(valuesOf([{ id: 'name', type: 'text', value: 'x' }, { id: 'a', type: 'check', value: false }, { id: 'b', type: 'text', value: '1', disabled: true }, { id: 'add:x', type: 'select', value: 'y' }, { id: 'c', type: 'info', value: 'z' }]), [['a', false]]);
});

test('Batch: jedes Werkzeug lässt sich ohne Karte als Zeile öffnen und bietet Spalten', async () => {
  const views = {};
  let actions = null;
  let batchView = null;
  const tools = initGisTools({ viewer: null, dataManager: { layers: new Map(), setEnabled: async () => {} }, publish: (id, next) => (views[id] = next), publishBatch: (next) => (batchView = next), connect: (next) => ((actions = next), () => {}), index: { entries: () => [], ensure: async () => {}, subscribe: () => () => {} } });
  for (const id of BATCH_TOOLS) {
    actions.openBatch(id, []);
    await settle();
    assert.ok(batchView?.columns.length >= 2, id);
    assert.ok(batchView.columns.some((column) => ['source', 'cloud', 'aId', 'A', 'inputLayer', 'layerA'].includes(column.id)), `${id}: Eingabe`);
    await actions.batchAction('run');
    await settle();
    assert.equal(batchView.rows[0].status, 'error', `${id}: ohne Eingabe`);
    assert.ok(batchView.rows[0].message, id);
  }
  actions.openGisTool('hillshade');
  assert.equal(views.hillshade.batch, true);
  actions.openGisTool('stac-search');
  assert.equal(views['stac-search'].batch, undefined);
  tools.destroy();
});

test('Batch: Abbrechen beendet die laufende Zeile und startet keine weitere; danach rechnet er wieder', async () => {
  let view = null;
  const started = [];
  let finish = null;
  // Werkzeug, das erst auf Zuruf fertig wird; Abbrechen löscht seine Meldung (wie runJob).
  const slow = (own) => {
    const state = { source: 'a', busy: false, message: null, rows: null };
    const present = () => own.publish('hillshade', { open: true, fields: [{ id: 'source', type: 'select', value: state.source, options: ['a', 'b', 'c'].map((value) => ({ value, label: value })) }], busy: state.busy, message: state.message, rows: state.rows, actions: [{ id: 'compute' }] });
    const end = (rows) => {
      Object.assign(state, { busy: false, rows });
      present();
    };
    return {
      open: present,
      close() {},
      field: (_id, value) => ((state.source = value), present()),
      action(id) {
        if (id === 'compute') {
          started.push(state.source);
          state.busy = true;
          finish = () => end([{ label: 'x', value: '1 m' }]);
          present();
        } else if (id === 'cancel') end(null);
      },
    };
  };
  const batch = createBatch({ ctx: { area: () => null, annotations: null, toast() {} }, factories: { hillshade: slow }, publish: (next) => (view = next) });
  batch.open('hillshade');
  await settle();
  batch.action('fillColumn', { column: 'source', values: ['a', 'b', 'c'] });
  await settle();
  const running = batch.action('run');
  await settle();
  finish();
  await settle();
  assert.deepEqual(view.rows.map((row) => row.status), ['ok', 'busy', 'waiting']);
  assert.equal(view.busy, true);
  batch.action('cancel');
  await running;
  await settle();
  assert.equal(view.busy, false);
  assert.deepEqual(view.rows.map((row) => row.status), ['ok', 'idle', 'idle']);
  assert.deepEqual(started, ['a', 'b']);
  const again = batch.action('run');
  for (let i = 0; i < 2; i += 1) {
    await settle();
    finish();
  }
  await again;
  await settle();
  assert.deepEqual(started, ['a', 'b', 'b', 'c'], 'nur die offenen Zeilen');
  assert.equal(view.pending, 0);
});
